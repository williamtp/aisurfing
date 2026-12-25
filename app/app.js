// AI Surfing: phone-first reader for the weekly AI feed. No framework, no build step.

const DAY = 86400000;
const CATEGORIES = [
  ["all", "All"],
  ["interview", "Interviews"],
  ["news", "News"],
  ["practical", "Practical"],
  ["research", "Research"],
  ["career", "Career"],
];
const TYPES = [
  ["any", "Any format"],
  ["video", "Videos"],
  ["article", "Articles"],
  ["audio", "Podcasts"],
];

const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
};

const state = {
  data: null,
  byId: new Map(),
  tab: "week",
  category: "all",
  type: "any",
  leader: null,
  query: "",
  digestIndex: 0,
  read: new Set(store.get("read", [])),
  saved: new Set(store.get("saved", [])),
  openId: null,
};

const $ = (sel) => document.querySelector(sel);
const view = $("#view");

// ---------- helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
const initials = (name) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();

function ago(iso) {
  const d = (Date.now() - Date.parse(iso)) / DAY;
  if (d < 1) return "today";
  if (d < 2) return "yesterday";
  if (d < 7) return `${Math.floor(d)} days ago`;
  if (d < 30) return `${Math.floor(d / 7)} wk ago`;
  return `${Math.floor(d / 30)} mo ago`;
}
const isNew = (it) => Date.now() - Date.parse(it.published) < 7 * DAY;
const title = (it) => it.title_en || it.title;

const ICON_PLAY = `<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>`;
const ICON_AUDIO = `<svg viewBox="0 0 24 24"><path d="M12 3a4 4 0 0 0-4 4v5a4 4 0 0 0 8 0V7a4 4 0 0 0-4-4zM5 11a7 7 0 0 0 14 0h-2a5 5 0 0 1-10 0z"/></svg>`;

// ---------- rendering ----------
function card(it, { hero = false } = {}) {
  const thumb = safeUrl(it.thumbnail);
  const badge = it.type === "video" ? ICON_PLAY : it.type === "audio" ? ICON_AUDIO : "";
  const thumbHtml = thumb
    ? `<div class="thumb" style="background-image:url('${esc(thumb)}')">${badge ? `<span class="badge">${badge}</span>` : ""}</div>`
    : `<div class="thumb text">${it.type === "article" ? "Aa" : badge}</div>`;
  const tags = [
    isNew(it) ? `<span class="tag new">NEW</span>` : "",
    ...(it.leaders || []).slice(0, 3).map((l) => `<span class="tag leader">${esc(l)}</span>`),
  ].join("");
  return `<button class="card ${hero ? "hero" : ""} ${state.read.has(it.id) ? "read" : ""}" data-id="${esc(it.id)}">
    ${thumbHtml}
    <div class="body">
      <p class="title">${esc(title(it))}</p>
      <div class="meta">${esc(it.source)} · ${ago(it.published)}</div>
      <div>${tags}</div>
    </div>
  </button>`;
}

function chips(list, active, attr) {
  return `<div class="chips">${list
    .map(([k, label]) => `<button class="chip ${k === active ? "active" : ""}" data-${attr}="${k}">${label}</button>`)
    .join("")}</div>`;
}

function filtered(items) {
  const q = state.query.trim().toLowerCase();
  return items.filter((it) => {
    if (state.category !== "all" && it.category !== state.category) return false;
    if (state.type !== "any" && it.type !== state.type) return false;
    if (state.leader && !(it.leaders || []).includes(state.leader)) return false;
    if (q) {
      const hay = `${it.title} ${it.title_en || ""} ${it.summary || ""} ${(it.leaders || []).join(" ")} ${it.source}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderWeek() {
  const { digests = [], items } = state.data;
  const d = digests[state.digestIndex];
  let html = "";
  if (d) {
    const sections = (d.sections || [])
      .map(
        (s) => `<h3>${esc(s.title)}</h3><ul>${s.bullets
          .map((b) => {
            const refs = (b.itemIds || [])
              .filter((id) => state.byId.has(id))
              .map((id, n) => `<a href="#" data-id="${esc(id)}">[${n + 1}]</a>`)
              .join("");
            return `<li>${esc(b.text)}<span class="refs">${refs}</span></li>`;
          })
          .join("")}</ul>`
      )
      .join("");
    html += `<section class="digest">
      <div class="week">${esc(d.week)} · ${new Date(d.date).toLocaleDateString()}</div>
      <h2>${esc(d.headline)}</h2>
      <p>${esc(d.intro)}</p>
      ${sections}
      ${d.action ? `<div class="action"><strong>Try this week:</strong> ${esc(d.action)}</div>` : ""}
    </section>`;
    if (digests.length > 1) {
      html += `<div class="chips past-digests">${digests
        .map((x, i) => `<button class="chip ${i === state.digestIndex ? "active" : ""}" data-digest="${i}">${esc(x.week)}</button>`)
        .join("")}</div>`;
    }
  }
  const interviews = items.filter((it) => it.leaders?.length && it.type !== "article").slice(0, 4);
  if (interviews.length) {
    html += `<div class="section-title">Hear from the leaders</div>`;
    html += card(interviews[0], { hero: true }) + interviews.slice(1).map((it) => card(it)).join("");
  }
  const shown = new Set(interviews.map((i) => i.id));
  const top = items.filter((it) => isNew(it) && !shown.has(it.id)).slice(0, 15);
  html += `<div class="section-title">Top this week</div>`;
  html += top.length ? top.map((it) => card(it)).join("") : `<p class="empty">Nothing new this week yet.</p>`;
  html += `<p class="footer-note">Updated ${new Date(state.data.generated).toLocaleString()} · ranked by relevance × recency</p>`;
  view.innerHTML = html;
}

function renderLeaders() {
  const { leaders = [], items } = state.data;
  let html = `<div class="leader-grid">${leaders
    .map(
      (l) => `<button class="leader-card ${state.leader === l.name ? "active" : ""}" data-leader="${esc(l.name)}">
        <div class="avatar">${esc(initials(l.name))}</div>
        <div class="name">${esc(l.name)}</div>
        <div class="org">${esc(l.org)}</div>
        <div class="count">${l.count} item${l.count > 1 ? "s" : ""}</div>
      </button>`
    )
    .join("")}</div>`;
  if (!leaders.length) html = `<p class="empty">No leader appearances found yet.</p>`;
  const list = state.leader
    ? items.filter((it) => it.leaders?.includes(state.leader))
    : items.filter((it) => it.leaders?.length);
  html += `<div class="section-title">${state.leader ? esc(state.leader) : "All leader appearances"}</div>`;
  html += list.map((it) => card(it)).join("") || `<p class="empty">Nothing yet.</p>`;
  view.innerHTML = html;
}

function renderFeed() {
  const list = filtered(state.data.items);
  let html = chips(CATEGORIES, state.category, "cat") + chips(TYPES, state.type, "type");
  if (state.leader) html += `<div class="chips"><button class="chip active" data-clear-leader>${esc(state.leader)} ✕</button></div>`;
  html += list.length ? list.map((it) => card(it)).join("") : `<p class="empty">No matching items.</p>`;
  view.innerHTML = html;
}

function renderSaved() {
  const list = state.data.items.filter((it) => state.saved.has(it.id));
  view.innerHTML = list.length
    ? list.map((it) => card(it)).join("")
    : `<p class="empty">Tap the bookmark icon on any item to save it here.</p>`;
}

function render() {
  if (!state.data) return;
  if (state.query && state.tab !== "feed") state.tab = "feed";
  const titles = { week: "This Week", leaders: "AI Leaders", feed: "Feed", saved: "Saved" };
  $("#page-title").textContent = titles[state.tab];
  document.querySelectorAll(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.tab));
  ({ week: renderWeek, leaders: renderLeaders, feed: renderFeed, saved: renderSaved })[state.tab]();
}

// ---------- detail sheet ----------
function openItem(id, push = true) {
  const it = state.byId.get(id);
  if (!it) return;
  state.openId = id;
  state.read.add(id);
  store.set("read", [...state.read]);

  let media = "";
  if (it.type === "video" && it.videoId) {
    const src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(it.videoId)}?playsinline=1&rel=0&modestbranding=1`;
    media = `<iframe class="player" src="${src}" title="${esc(title(it))}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`;
  } else if (safeUrl(it.thumbnail)) {
    media = `<img class="hero-img" src="${esc(it.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`;
  }
  const audio = it.type === "audio" && safeUrl(it.audioUrl) ? `<audio controls preload="none" src="${esc(it.audioUrl)}"></audio>` : "";
  const takeaways = it.takeaways?.length ? `<ul class="takeaways">${it.takeaways.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : "";
  const leaders = (it.leaders || []).map((l) => `<span class="tag leader">${esc(l)}</span>`).join("");
  const origTitle = it.title_en && it.title_en !== it.title ? `<div class="orig-title">${esc(it.title)}</div>` : "";
  const linkLabel = it.type === "video" ? "Open on YouTube" : it.type === "audio" ? "Episode page" : "Read the full article";

  $("#sheet-body").innerHTML = `${media}
    <h2>${esc(title(it))}</h2>${origTitle}
    <div class="meta">${esc(it.source)} · ${new Date(it.published).toLocaleDateString()} · ${esc(it.category || "")}</div>
    <div>${leaders}</div>
    ${audio}
    <p class="summary">${esc(it.summary || "")}</p>
    ${takeaways}
    ${safeUrl(it.url) ? `<a class="btn" href="${esc(it.url)}" target="_blank" rel="noopener">${linkLabel} ↗</a>` : ""}`;
  $("#sheet-save").classList.toggle("saved", state.saved.has(id));
  $("#sheet").hidden = false;
  $("#sheet").scrollTop = 0;
  document.body.style.overflow = "hidden";
  if (push) history.pushState({ item: id }, "", `#item=${id}`);
}

function closeItem() {
  $("#sheet").hidden = true;
  $("#sheet-body").innerHTML = ""; // stops the video
  document.body.style.overflow = "";
  state.openId = null;
  render();
}

// ---------- events ----------
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-id],[data-tab],[data-cat],[data-type],[data-leader],[data-digest],[data-clear-leader]");
  if (!t) return;
  e.preventDefault();
  if (t.dataset.id) return openItem(t.dataset.id);
  if (t.dataset.tab) {
    state.tab = t.dataset.tab;
    if (state.tab !== "feed") state.query = "";
    window.scrollTo(0, 0);
  }
  if (t.dataset.cat) state.category = t.dataset.cat;
  if (t.dataset.type) state.type = t.dataset.type;
  if (t.dataset.leader) state.leader = state.leader === t.dataset.leader ? null : t.dataset.leader;
  if (t.dataset.digest) state.digestIndex = Number(t.dataset.digest);
  if ("clearLeader" in t.dataset) state.leader = null;
  render();
});

$("#sheet-close").addEventListener("click", () => history.back());
$("#sheet-save").addEventListener("click", () => {
  const id = state.openId;
  state.saved.has(id) ? state.saved.delete(id) : state.saved.add(id);
  store.set("saved", [...state.saved]);
  $("#sheet-save").classList.toggle("saved", state.saved.has(id));
});
window.addEventListener("popstate", () => {
  const m = location.hash.match(/^#item=(.+)$/);
  if (m) openItem(m[1], false);
  else if (state.openId) closeItem();
});

$("#search-btn").addEventListener("click", () => {
  const bar = $("#search-bar");
  bar.hidden = !bar.hidden;
  if (!bar.hidden) $("#search-input").focus();
  else { state.query = ""; $("#search-input").value = ""; render(); }
});
$("#search-input").addEventListener("input", (e) => {
  state.query = e.target.value;
  if (state.query) state.tab = "feed";
  render();
});

// ---------- boot ----------
async function load() {
  try {
    const res = await fetch("data/feed.json", { cache: "no-cache" });
    state.data = await res.json();
    state.byId = new Map(state.data.items.map((it) => [it.id, it]));
    render();
    const m = location.hash.match(/^#item=(.+)$/);
    if (m) openItem(m[1], false);
  } catch (err) {
    view.innerHTML = `<p class="empty">Couldn't load the feed. Run <code>npm run build</code> first.<br>${esc(err.message)}</p>`;
  }
}
load();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
