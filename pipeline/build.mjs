// Weekly pipeline: collect -> enrich with Claude -> rank (recency-weighted) -> write app/data/feed.json
//
//   node pipeline/build.mjs [full]       collect + summarize via Claude API / Claude Code CLI + rank
//   node pipeline/build.mjs prepare      collect + rank, write items needing summaries to data/handoff/in/
//   node pipeline/build.mjs merge        import data/handoff/out/ summaries (written by a Claude app session) + rank
//   NO_LLM=1 node pipeline/build.mjs     skip Claude, heuristic summaries only
//
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { fetchText, parseFeed, parseYouTube, resolveChannelId, youtubeFeedUrl } from "./feeds.mjs";
import {
  initLLM, enrich, writeDigest, matchLeaders, heuristic,
  CATEGORIES, ENRICH_SYSTEM, ENRICH_SCHEMA, DIGEST_SYSTEM, DIGEST_SCHEMA,
} from "./llm.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// Optional local .env (git-ignored), e.g. ANTHROPIC_API_KEY=... ; real environment variables win.
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined)
      process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}
const CACHE_FILE = path.join(root, "data", "cache.json");
const OUT_FILE = path.join(root, "app", "data", "feed.json");

const DAY = 86400000;
const WINDOW_DAYS = 183; // ~6 months
const HALF_LIFE_DAYS = Number(process.env.HALF_LIFE_DAYS || 30); // score halves every 30 days
const MAX_ITEMS = 400;
const LEADER_BONUS = 3;
const MAX_PER_SOURCE = 40; // newest N per source within the 6-month window

const now = Date.now();
const sources = JSON.parse(fs.readFileSync(path.join(here, "sources.json"), "utf8"));
const cache = fs.existsSync(CACHE_FILE)
  ? JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"))
  : { channelIds: {}, items: {}, digests: [] };
cache.digests ||= [];

const idOf = (url) => crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
const normTitle = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

async function pool(tasks, size = 6) {
  const results = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < tasks.length) {
        const n = i++;
        results[n] = await tasks[n]();
      }
    })
  );
  return results;
}

// ---------- 1. collect ----------
async function collect() {
  const problems = [];
  const tasks = [];

  for (const yt of sources.youtube) {
    tasks.push(async () => {
      try {
        let cid = yt.channelId || cache.channelIds[yt.handle];
        if (!cid) {
          cid = await resolveChannelId(yt.handle);
          cache.channelIds[yt.handle] = cid;
        }
        // "UULF" playlist = the channel's long-form uploads only (no Shorts / live clips),
        // so the 15-entry feed limit isn't used up by Shorts. Fall back to the full channel feed.
        try {
          const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${cid.slice(2)}`);
          const items = parseYouTube(xml, yt);
          if (items.length) return items;
        } catch {}
        return parseYouTube(await fetchText(youtubeFeedUrl(cid)), yt);
      } catch (e) {
        problems.push(`YouTube ${yt.handle}: ${e.message}`);
        return [];
      }
    });
  }

  const aiRe = new RegExp(`\\b(${sources.aiKeywords.join("|")})\\b`, "i");
  for (const f of sources.feeds) {
    tasks.push(async () => {
      try {
        let items = parseFeed(await fetchText(f.url), f);
        if (f.requireAiKeyword) items = items.filter((it) => aiRe.test(it.title));
        return items;
      } catch (e) {
        problems.push(`Feed ${f.name}: ${e.message}`);
        return [];
      }
    });
  }

  const all = (await pool(tasks)).flat();
  return { all, problems };
}

// ---------- 2. rank ----------
function score(item) {
  const ageDays = Math.max(0, (now - Date.parse(item.published)) / DAY);
  let base = item.relevance ?? 5;
  if (item.leaders?.length) base += LEADER_BONUS;
  if (item.category === "interview" && item.type !== "article") base += 1;
  return +(base * Math.pow(0.5, ageDays / HALF_LIFE_DAYS)).toFixed(4);
}

function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t - yearStart) / DAY + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// ---------- collect + dedupe ----------
const cutoff = now - WINDOW_DAYS * DAY;

async function collectFresh() {
  console.log("Collecting sources...");
  const { all, problems } = await collect();
  problems.forEach((p) => console.warn(`  ! ${p}`));

  const seenUrl = new Set();
  const seenTitle = new Set();
  const perSource = {};
  const fresh = [];
  // Newest first; at equal dates prefer video > audio > article so the playable version wins a duplicate.
  const typeRank = { video: 0, audio: 1, article: 2 };
  const ordered = all.sort(
    (a, b) => Date.parse(b.published) - Date.parse(a.published) || typeRank[a.type] - typeRank[b.type]
  );
  // The same episode is often published as video, audio and transcript within a few days.
  const dupKeyOf = (it) => normTitle(it.title.replace(/^#?\d+\s*[–—:-]\s*/, "")).slice(0, 48);
  const preferred = new Map(); // dupKey -> best item
  for (const it of ordered) {
    const k = dupKeyOf(it);
    const cur = preferred.get(k);
    if (!cur || (typeRank[it.type] < typeRank[cur.type] && Math.abs(Date.parse(it.published) - Date.parse(cur.published)) < 7 * DAY))
      preferred.set(k, it);
  }
  for (const it of ordered) {
    const t = Date.parse(it.published);
    if (!(t > cutoff && t <= now + DAY)) continue;
    const k = dupKeyOf(it);
    if (preferred.get(k) !== it) continue;
    if (seenUrl.has(it.url) || seenTitle.has(k)) continue;
    perSource[it.source] = (perSource[it.source] || 0) + 1;
    if (perSource[it.source] > MAX_PER_SOURCE) continue; // stop one prolific feed from flooding the app
    seenUrl.add(it.url);
    seenTitle.add(k);
    fresh.push({ id: idOf(it.url), ...it });
  }
  console.log(`  ${all.length} fetched, ${fresh.length} within the last ${WINDOW_DAYS} days`);
  return { fresh, problems };
}

// ---------- handoff to a Claude app session (no API key needed) ----------
const HANDOFF_IN = path.join(root, "data", "handoff", "in");
const HANDOFF_OUT = path.join(root, "data", "handoff", "out");
const HANDOFF_BATCH = 25;
const HANDOFF_DESC = 1500; // characters of description handed over per item

function writeHandoffInstructions() {
  const md = `# Summaries handoff

Files in \`in/\` need summaries. For each \`in/batch-NNN.json\`, write \`out/batch-NNN.json\`.
For \`in/digest-WEEK.json\` (if present), write \`out/digest-WEEK.json\`.
Write only JSON (UTF-8, no comments, no Markdown fences). Do not edit or delete files in \`in/\`.
Then run \`npm run merge\` from the project root.

## Batch files

Input: \`{ "known_leaders": [...], "items": [{ "id", "title", "source", "type", "description" }] }\`
Output: an object matching the schema below, one entry per input item, same ids.

${ENRICH_SYSTEM}

\`\`\`json
${JSON.stringify(ENRICH_SCHEMA, null, 2)}
\`\`\`

## Digest file

Input: \`{ "week", "items": [...] }\` (the week's top-ranked items, already summarized).
Output: an object matching the schema below.

${DIGEST_SYSTEM}

\`\`\`json
${JSON.stringify(DIGEST_SCHEMA, null, 2)}
\`\`\`
`;
  fs.writeFileSync(path.join(root, "data", "handoff", "INSTRUCTIONS.md"), md);
}

function writeHandoffBatches() {
  fs.mkdirSync(HANDOFF_IN, { recursive: true });
  fs.mkdirSync(HANDOFF_OUT, { recursive: true });
  for (const f of fs.readdirSync(HANDOFF_IN)) if (f.startsWith("batch-")) fs.unlinkSync(path.join(HANDOFF_IN, f));
  const todo = Object.values(cache.items)
    .filter((it) => it.enrichedBy === "heuristic" && Date.parse(it.published) >= cutoff)
    .sort((a, b) => Date.parse(b.published) - Date.parse(a.published)); // newest first
  const leaderNames = sources.leaders.map((l) => `${l.name} (${l.org})`);
  let n = 0;
  for (let i = 0; i < todo.length; i += HANDOFF_BATCH) {
    const batch = todo.slice(i, i + HANDOFF_BATCH).map((it) => ({
      id: it.id,
      title: it.title,
      source: it.source,
      type: it.type,
      description: (it.description || "").slice(0, HANDOFF_DESC),
    }));
    const name = `batch-${String(++n).padStart(3, "0")}.json`;
    fs.writeFileSync(path.join(HANDOFF_IN, name), JSON.stringify({ known_leaders: leaderNames, items: batch }, null, 1));
  }
  writeHandoffInstructions();
  return { items: todo.length, batches: n };
}

const validEnriched = (r) =>
  r && typeof r.id === "string" && typeof r.summary === "string" && r.summary.length > 0 &&
  Array.isArray(r.takeaways) && r.takeaways.every((t) => typeof t === "string") &&
  typeof r.title_en === "string" && CATEGORIES.includes(r.category) &&
  Array.isArray(r.leaders) && r.leaders.every((t) => typeof t === "string") &&
  Number.isFinite(r.relevance) && typeof r.is_ai === "boolean";

function importHandoff() {
  if (!fs.existsSync(HANDOFF_OUT)) return { imported: 0, rejected: 0, digests: {} };
  let imported = 0, rejected = 0;
  const digests = {};
  for (const f of fs.readdirSync(HANDOFF_OUT).filter((f) => f.endsWith(".json"))) {
    const file = path.join(HANDOFF_OUT, f);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      console.warn(`  ! ${f}: not valid JSON (${e.message}); left in place`);
      continue;
    }
    if (f.startsWith("digest-")) {
      if (data?.headline && Array.isArray(data.sections)) digests[f.slice(7, -5)] = { ...data, generatedBy: "claude-app" };
      else console.warn(`  ! ${f}: missing headline/sections; ignored`);
    } else {
      for (const r of data.items || []) {
        const target = cache.items[r?.id];
        if (!target || !validEnriched(r)) { rejected++; continue; }
        const { id, ...rest } = r;
        rest.relevance = Math.max(1, Math.min(10, Math.round(rest.relevance)));
        Object.assign(target, rest, { enrichedBy: "claude-app" });
        imported++;
      }
    }
    fs.unlinkSync(file);
    const inFile = path.join(HANDOFF_IN, f);
    if (fs.existsSync(inFile)) fs.unlinkSync(inFile);
  }
  return { imported, rejected, digests };
}

// ---------- rank + write ----------
async function rankAndWrite({ digestOverride } = {}) {
  for (const [id, it] of Object.entries(cache.items)) {
    if (Date.parse(it.published) < cutoff) delete cache.items[id];
  }
  const ranked = Object.values(cache.items)
    .filter((it) => it.is_ai !== false)
    .map((it) => {
      const leaders = new Set([...(it.leaders || []), ...matchLeaders(it.title, sources.leaders)]);
      const known = new Set(sources.leaders.map((l) => l.name));
      // keep only names from our leader list so filtering in the app stays clean
      const cleaned = [...leaders].filter((n) => known.has(n));
      const out = { ...it, leaders: cleaned };
      delete out.description; // keep the payload small; the summary replaces it
      out.score = score(out);
      return out;
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ITEMS);

  const week = isoWeek(new Date(now));
  const weekItems = ranked.filter((it) => now - Date.parse(it.published) < 7 * DAY).slice(0, 25);
  const existing = cache.digests.find((d) => d.week === week);
  let body;
  if (digestOverride) body = digestOverride;
  else if (existing && existing.generatedBy !== "heuristic" && !engineReady) body = existing; // keep a Claude-written digest
  else body = await writeDigest(weekItems);
  const digest = { ...body, week, date: new Date(now).toISOString() };
  cache.digests = [digest, ...cache.digests.filter((d) => d.week !== week)].slice(0, 12);

  const leaderStats = sources.leaders
    .map((l) => ({ ...l, count: ranked.filter((it) => it.leaders.includes(l.name)).length }))
    .filter((l) => l.count > 0)
    .sort((a, b) => b.count - a.count);

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  fs.writeFileSync(
    OUT_FILE,
    JSON.stringify({ generated: new Date(now).toISOString(), halfLifeDays: HALF_LIFE_DAYS, digests: cache.digests, leaders: leaderStats, items: ranked })
  );
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 1));
  console.log(`Wrote ${ranked.length} items, digest ${week} (${digest.generatedBy}) -> ${path.relative(root, OUT_FILE)}`);
  return { ranked, week, weekItems, digest };
}

// ---------- modes ----------
let engineReady = false;

function addFresh(fresh) {
  let added = 0;
  for (const it of fresh) {
    const c = cache.items[it.id];
    if (!c) {
      cache.items[it.id] = { ...it, ...heuristic(it, sources.leaders) };
      added++;
    } else c.views = it.views; // keep changing metadata (view counts) current
  }
  return added;
}

const mode = process.argv[2] || "full";

async function main() {
  if (mode === "full") {
    // Collect + summarize with the Claude API or Claude Code CLI (see llm.mjs) + rank, in one go.
    const { fresh, problems } = await collectFresh();
    engineReady = await initLLM();
    const todo = fresh.filter((it) => {
      const c = cache.items[it.id];
      return !c || (engineReady && c.enrichedBy === "heuristic");
    });
    console.log(`Summarizing ${todo.length} items (${fresh.length - todo.length} cached)...`);
    const enriched = await enrich(todo, sources.leaders);
    for (const it of todo) cache.items[it.id] = { ...it, ...enriched.get(it.id) };
    addFresh(fresh);
    await rankAndWrite();
    if (problems.length) console.log(`(${problems.length} sources failed; see warnings above)`);
  } else if (mode === "prepare") {
    // Collect, then hand items that still need summaries to a Claude app session.
    const { fresh, problems } = await collectFresh();
    const added = addFresh(fresh);
    await rankAndWrite();
    const { items, batches } = writeHandoffBatches();
    console.log(`${added} new items. ${items} need summaries -> ${batches} batch file(s) in data/handoff/in/`);
    if (problems.length) console.log(`(${problems.length} sources failed; see warnings above)`);
    console.log(batches ? "NEXT: write data/handoff/out/batch-*.json per data/handoff/INSTRUCTIONS.md, then `npm run merge`." : "NEXT: `npm run merge`.");
  } else if (mode === "merge") {
    // Import summaries written by the Claude session, re-rank, and hand over the weekly digest.
    const { imported, rejected, digests } = importHandoff();
    console.log(`Imported ${imported} summaries${rejected ? `, rejected ${rejected} invalid/unknown entries` : ""}.`);
    const week = isoWeek(new Date(now));
    const { weekItems, digest } = await rankAndWrite({ digestOverride: digests[week] });
    const remaining = fs.existsSync(HANDOFF_IN) ? fs.readdirSync(HANDOFF_IN).filter((f) => f.startsWith("batch-")).length : 0;
    if (remaining) console.log(`${remaining} batch file(s) still waiting in data/handoff/in/ (digest comes after those).`);
    else if (digest.generatedBy === "heuristic" && weekItems.length) {
      fs.mkdirSync(HANDOFF_IN, { recursive: true });
      const payload = {
        week,
        items: weekItems.map((it) => ({
          id: it.id, title: it.title_en || it.title, source: it.source, category: it.category,
          leaders: it.leaders, summary: it.summary, takeaways: it.takeaways,
        })),
      };
      fs.writeFileSync(path.join(HANDOFF_IN, `digest-${week}.json`), JSON.stringify(payload, null, 1));
      writeHandoffInstructions();
      console.log(`NEXT: write data/handoff/out/digest-${week}.json, then \`npm run merge\` again.`);
    } else console.log("All done.");
  } else {
    console.error(`Unknown mode "${mode}". Use: full | prepare | merge`);
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
