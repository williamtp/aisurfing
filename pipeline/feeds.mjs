// Fetching and parsing of RSS / Atom / YouTube feeds. No dependencies.

const UA = "AI-Surfing-Reader/1.0 (personal feed reader)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries rate-limit / server errors (403/429/5xx) a couple of times with backoff.
export async function fetchText(url, timeoutMs = 20000, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "*/*" },
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "follow",
      });
      if (res.ok) return res.text();
      const retryable = res.status === 403 || res.status === 429 || res.status >= 500;
      if (!retryable || i >= attempts) throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (i >= attempts || /^HTTP 4(0[0-24-9]|[1-9]\d)/.test(e.message)) throw e;
    }
    await sleep(1500 * i * i);
  }
}

// ---------- tiny XML helpers (good enough for RSS/Atom) ----------

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function unwrap(s) {
  if (s == null) return "";
  const cdata = s.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return cdata ? cdata[1] : decodeEntities(s);
}

export function stripHtml(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function blocks(xml, tag) {
  const re = new RegExp(`<${esc(tag)}[\\s>][\\s\\S]*?</${esc(tag)}>`, "g");
  return xml.match(re) || [];
}

function tagText(block, tag) {
  const m = block.match(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`));
  return m ? unwrap(m[1]).trim() : "";
}

function attr(block, tag, name, extra = "") {
  const re = new RegExp(`<${esc(tag)}\\b(?=[^>]*${extra})[^>]*\\b${esc(name)}="([^"]*)"`);
  const m = block.match(re);
  return m ? decodeEntities(m[1]) : "";
}

function toIso(s) {
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString();
}

// ---------- generic RSS / Atom ----------

export function parseFeed(xml, source) {
  const out = [];
  const isAtom = /<feed[\s>]/.test(xml) && !/<rss[\s>]/.test(xml);
  const entries = isAtom ? blocks(xml, "entry") : blocks(xml, "item");

  for (const e of entries) {
    const title = stripHtml(tagText(e, "title"));
    let url = isAtom
      ? attr(e, "link", "href", 'rel="alternate"') || attr(e, "link", "href")
      : tagText(e, "link") || tagText(e, "guid");
    const published = toIso(
      tagText(e, "published") || tagText(e, "pubDate") || tagText(e, "updated") || tagText(e, "dc:date")
    );
    const rawDesc =
      tagText(e, "content:encoded") || tagText(e, "content") || tagText(e, "description") || tagText(e, "summary");
    const enclosure = attr(e, "enclosure", "url");
    const enclosureType = attr(e, "enclosure", "type");
    const image =
      attr(e, "media:thumbnail", "url") ||
      attr(e, "media:content", "url", 'medium="image"') ||
      attr(e, "itunes:image", "href") ||
      (enclosureType.startsWith("image/") ? enclosure : "") ||
      (rawDesc.match(/<img[^>]+src="([^"]+)"/i) || [])[1] ||
      "";

    if (!title || !url || !published) continue;
    const isAudio = enclosure && /audio\//.test(enclosureType);

    out.push({
      type: isAudio ? "audio" : "article",
      title,
      url: url.trim(),
      published,
      description: stripHtml(rawDesc),
      thumbnail: image,
      audioUrl: isAudio ? enclosure : undefined,
      source: source.name,
      kind: source.kind,
      lang: source.lang || "en",
    });
  }
  return out;
}

// ---------- YouTube ----------

export async function resolveChannelId(handle) {
  const html = await fetchText(`https://www.youtube.com/${handle}`);
  const m =
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
    html.match(/"externalId":"(UC[\w-]{22})"/) ||
    html.match(/"channelId":"(UC[\w-]{22})"/);
  if (!m) throw new Error("channel id not found on page");
  return m[1];
}

export function parseYouTube(xml, source) {
  const out = [];
  for (const e of blocks(xml, "entry")) {
    const videoId = tagText(e, "yt:videoId");
    const url = attr(e, "link", "href", 'rel="alternate"');
    if (!videoId || /\/shorts\//.test(url)) continue; // skip Shorts
    out.push({
      type: "video",
      title: stripHtml(tagText(e, "title")),
      url: `https://www.youtube.com/watch?v=${videoId}`,
      videoId,
      published: toIso(tagText(e, "published")),
      description: stripHtml(tagText(e, "media:description")),
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      views: Number(attr(e, "media:statistics", "views")) || undefined,
      source: source.name,
      kind: source.kind,
      lang: source.lang || "en",
    });
  }
  return out;
}

export const youtubeFeedUrl = (channelId) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
