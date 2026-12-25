// Claude-powered enrichment (summaries, scoring, leader detection) and weekly digest.
//
// Two engines, picked by LLM_PROVIDER (default "auto"):
//   api         - Claude API via @anthropic-ai/sdk (needs ANTHROPIC_API_KEY or an `ant auth login` profile)
//   claude-code - the local Claude Code CLI in non-interactive mode, using whatever account it is
//                 signed in with (e.g. a Claude Enterprise subscription). No API key needed.
//   auto        - "api" when ANTHROPIC_API_KEY is set, otherwise "claude-code" when the CLI is installed.
// Falls back to simple heuristics when neither works.
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

export const CATEGORIES = ["news", "practical", "interview", "research", "career"];

const SUMMARY_LANGUAGE = process.env.SUMMARY_LANGUAGE || "English";

let engine = null; // "api" | "claude-code"
let client = null;
let claudeBin = null;
let disabled = process.env.NO_LLM === "1";
let MODEL = process.env.AI_MODEL || "claude-opus-5-5";

export const engineName = () => (disabled ? "heuristic" : engine === "api" ? MODEL : `claude-code${process.env.AI_MODEL ? `:${MODEL}` : ""}`);

function findClaudeBin() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  try {
    const finder = process.platform === "win32" ? "where.exe" : "which";
    const hits = execFileSync(finder, ["claude"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split(/\r?\n/)
      .filter(Boolean);
    if (process.platform !== "win32") return hits[0] || null;
    // npm installs a .cmd shim on Windows; spawn the real executable it points at (no shell quoting issues).
    for (const h of hits) {
      if (/\.exe$/i.test(h)) return h;
      const cmd = h.endsWith(".cmd") ? h : fs.existsSync(`${h}.cmd`) ? `${h}.cmd` : null;
      if (!cmd) continue;
      const m = fs.readFileSync(cmd, "utf8").match(/"%dp0%\\([^"]+?claude\.exe)"/i);
      if (m && fs.existsSync(path.join(path.dirname(cmd), m[1]))) return path.join(path.dirname(cmd), m[1]);
    }
  } catch {}
  return null;
}

export async function initLLM() {
  if (disabled) return false;
  const want = process.env.LLM_PROVIDER || "auto";

  if (want === "api" || (want === "auto" && process.env.ANTHROPIC_API_KEY)) {
    try {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      client = new Anthropic();
      engine = "api";
      console.log(`  engine: Claude API (${MODEL})`);
      return true;
    } catch (err) {
      console.warn(`! Claude API not available (${err.message}).`);
      if (want === "api") return !(disabled = true);
    }
  }

  if (want === "claude-code" || want === "auto") {
    claudeBin = findClaudeBin();
    if (claudeBin) {
      engine = "claude-code";
      if (!process.env.AI_MODEL) MODEL = null; // use the account's default model
      console.log(`  engine: Claude Code CLI (${claudeBin})`);
      return true;
    }
    console.warn("! Claude Code CLI not found (set CLAUDE_BIN to its path).");
  }
  console.warn("! No Claude engine available: using heuristic summaries.");
  disabled = true;
  return false;
}

function askJson(system, payload, schema, maxTokens) {
  return engine === "claude-code" ? askJsonClaudeCode(system, payload, schema) : askJsonApi(system, payload, schema, maxTokens);
}

// Runs `claude -p` with no tools, no MCP servers and no saved session: a plain structured-output call.
function askJsonClaudeCode(system, payload, schema) {
  const args = [
    "-p",
    "--output-format", "json",
    "--json-schema", JSON.stringify(schema),
    "--system-prompt", system,
    "--tools", "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--effort", "low",
  ];
  if (MODEL) args.push("--model", MODEL);
  // Behave like a normal terminal run even when started from inside a Claude app session.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID|CLAUDE_EFFORT|ANTHROPIC_BASE_URL)/.test(k))
  );
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin, args, { env, cwd: process.cwd(), windowsHide: true });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => (clearTimeout(timer), reject(e)));
    child.on("close", (code) => {
      clearTimeout(timer);
      let res;
      try {
        res = JSON.parse(out);
      } catch {
        return reject(new Error(`claude exited ${code}: ${(err || out).trim().slice(0, 300)}`));
      }
      if (res.is_error || !res.structured_output) {
        const e = new Error(String(res.result || res.terminal_reason || "no structured output").slice(0, 300));
        e.status = res.api_error_status;
        return reject(e);
      }
      resolve(res.structured_output);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function askJsonApi(system, payload, schema, maxTokens = 16000) {
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content: JSON.stringify(payload) }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("model declined this batch");
  if (msg.stop_reason === "max_tokens") throw new Error("response hit max_tokens");
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

// ---------------- enrichment ----------------

export const ENRICH_SYSTEM = `You curate an AI news app for a senior software engineer who wants to keep up with AI:
the latest developments, practical ways to use AI in engineering work and daily life, how AI changes the
software profession, and above all interviews and talks with AI leaders (CEOs, founders, chief scientists,
renowned researchers).

For every input item, return:
- summary: 2-3 plain sentences in ${SUMMARY_LANGUAGE} saying what it is and why it matters. No hype.
- takeaways: 2-4 short, concrete bullets in ${SUMMARY_LANGUAGE} (what was said, decided, released, or how to apply it).
- title_en: the title translated to ${SUMMARY_LANGUAGE} if it is in another language, otherwise the original title.
- category: one of news | practical | interview | research | career.
  interview = conversation, podcast or talk featuring a notable person; practical = how-to, tools, workflows;
  career = impact on jobs, teams, the engineering profession.
- leaders: full names of notable AI leaders who appear or speak in the item (guests, speakers, authors).
  Do not list people merely mentioned in passing. Use the provided leader list spelling when they match.
- relevance: integer 1-10 for this reader. 9-10 = major release or must-watch leader interview;
  7-8 = clearly useful; 4-6 = nice to know; 1-3 = marginal. Use 1 for items unrelated to AI.
- is_ai: false if the item is not about AI at all.
Return items in the same order with the same id.`;

export const ENRICH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "takeaways", "title_en", "category", "leaders", "relevance", "is_ai"],
        properties: {
          id: { type: "string" },
          summary: { type: "string" },
          takeaways: { type: "array", items: { type: "string" } },
          title_en: { type: "string" },
          category: { type: "string", enum: CATEGORIES },
          leaders: { type: "array", items: { type: "string" } },
          relevance: { type: "integer" },
          is_ai: { type: "boolean" },
        },
      },
    },
  },
};

// Descriptions can be full article bodies; the first ~4000 characters are plenty for a summary.
const DESC_LIMIT = 4000;

export function matchLeaders(text, leaders) {
  const found = new Set();
  for (const l of leaders) {
    for (const n of [l.name, ...(l.aliases || [])]) {
      if (n && new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu").test(text)) {
        found.add(l.name);
        break;
      }
    }
  }
  return [...found];
}

export function heuristic(item, leaders) {
  const desc = item.description || "";
  const firstSentences = desc.split(/(?<=[.!?。])\s+/).slice(0, 3).join(" ");
  return {
    summary: firstSentences.slice(0, 400) || item.title,
    takeaways: [],
    title_en: item.title,
    category: item.kind,
    leaders: matchLeaders(`${item.title}\n${desc.slice(0, 600)}`, leaders),
    relevance: item.kind === "interview" ? 6 : 5,
    is_ai: true,
    enrichedBy: "heuristic",
  };
}

export async function enrich(items, leaders, { batchSize = 12, concurrency = 4 } = {}) {
  const results = new Map();
  if (disabled || !engine) {
    for (const it of items) results.set(it.id, heuristic(it, leaders));
    return results;
  }
  const leaderNames = leaders.map((l) => `${l.name} (${l.org})`);
  const starts = [];
  for (let i = 0; i < items.length; i += batchSize) starts.push(i);
  let next = 0;
  // A few batches in flight at once; the SDK retries rate limits on its own.
  const worker = async () => {
    while (next < starts.length) await runBatch(starts[next++]);
  };
  const runBatch = async (i) => {
    const batch = items.slice(i, i + batchSize);
    if (disabled) {
      for (const it of batch) results.set(it.id, heuristic(it, leaders));
      return;
    }
    const payload = {
      known_leaders: leaderNames,
      items: batch.map((it) => ({
        id: it.id,
        title: it.title,
        source: it.source,
        type: it.type,
        description: (it.description || "").slice(0, DESC_LIMIT),
      })),
    };
    const label = `  items ${i + 1}-${i + batch.length} of ${items.length}:`;
    try {
      const out = await askJson(ENRICH_SYSTEM, payload, ENRICH_SCHEMA);
      for (const r of out.items) {
        const { id, ...rest } = r;
        rest.relevance = Math.max(1, Math.min(10, rest.relevance));
        results.set(id, { ...rest, enrichedBy: engineName() });
      }
      console.log(`${label} ok`);
    } catch (err) {
      console.log(`${label} failed (${err.message}); using heuristics for this batch`);
      if (err?.status === 401 || err?.status === 403 || /api.?key|credential|auth|credit balance|log ?in|billing/i.test(err?.message || "")) {
        console.warn("! No valid Claude credentials: continuing without the LLM.");
        disabled = true;
      }
    }
    for (const it of batch) if (!results.has(it.id)) results.set(it.id, heuristic(it, leaders));
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, starts.length) }, worker));
  return results;
}

// ---------------- weekly digest ----------------

export const DIGEST_SYSTEM = `You write "This Week in AI", a weekly briefing for a senior software engineer.
Input: the week's top-ranked items (already summarized). Write in ${SUMMARY_LANGUAGE}.
- headline: one punchy line capturing the week.
- intro: 2-3 sentences on the big picture.
- sections: 3-5 sections (e.g. "Leaders said", "Big releases", "Use it at work", "Research", "Your career").
  Each has 2-5 bullets; each bullet is one or two sentences and cites the item ids it draws on.
- action: one concrete thing the reader could try this week.
Only use facts present in the input.`;

export const DIGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "intro", "sections", "action"],
  properties: {
    headline: { type: "string" },
    intro: { type: "string" },
    action: { type: "string" },
    sections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "bullets"],
        properties: {
          title: { type: "string" },
          bullets: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["text", "itemIds"],
              properties: { text: { type: "string" }, itemIds: { type: "array", items: { type: "string" } } },
            },
          },
        },
      },
    },
  },
};

export async function writeDigest(weekItems) {
  if (!disabled && engine && weekItems.length) {
    try {
      const payload = weekItems.map((it) => ({
        id: it.id,
        title: it.title_en || it.title,
        source: it.source,
        category: it.category,
        leaders: it.leaders,
        summary: it.summary,
        takeaways: it.takeaways,
      }));
      const d = await askJson(DIGEST_SYSTEM, payload, DIGEST_SCHEMA);
      return { ...d, generatedBy: engineName() };
    } catch (err) {
      console.warn(`! digest generation failed (${err.message}); using a simple digest`);
    }
  }
  const pick = (cat) => weekItems.filter((i) => i.category === cat).slice(0, 4);
  const sections = [
    ["Leaders & interviews", pick("interview")],
    ["News", pick("news")],
    ["Use it at work", pick("practical")],
    ["Research", pick("research")],
    ["Your career", pick("career")],
  ]
    .filter(([, list]) => list.length)
    .map(([title, list]) => ({
      title,
      bullets: list.map((i) => ({ text: i.title_en || i.title, itemIds: [i.id] })),
    }));
  return {
    headline: "This week in AI",
    intro: `${weekItems.length} notable items this week, ranked by relevance and recency.`,
    sections,
    action: "",
    generatedBy: "heuristic",
  };
}
