# AI Surfing

A personal, phone-first app for keeping up with AI. Every week it collects new content, summarizes it with Claude, and ranks it so recent items and AI-leader interviews come first.

- **Week tab:** a "This Week in AI" digest, the latest leader interviews and the top items of the week. Past digests (12 weeks) are one tap away.
- **Leaders tab:** every appearance of ~30 tracked AI leaders (CEOs, founders, chief scientists), filterable by person.
- **Feed tab:** everything from the last 6 months, filterable by category (interviews, news, practical, research, career) and format (video, article, podcast), plus search.
- **Saved tab:** your bookmarks. Read/saved state stays on your phone.
- **Videos play inside the app** (YouTube's official embedded player); podcasts play with the built-in audio player; articles show the summary and key takeaways, with a link to the full text.

## How ranking works

```
score = (relevance 1–10  + 3 if an AI leader appears  + 1 for video/audio interviews) × 0.5^(age_days / 30)
```

Claude rates relevance for a software engineer. The `0.5^(age/30)` factor halves an item's weight every 30 days, so a 3-month-old item needs to be ~8× as relevant as today's to rank equally. Items older than 6 months drop out. Change the half-life with `HALF_LIFE_DAYS`.

## Project layout

| Path | What it is |
|---|---|
| `pipeline/sources.json` | **Edit this:** leaders, YouTube channels (by @handle), blog/podcast RSS feeds |
| `pipeline/build.mjs` | Weekly pipeline: collect → summarize → rank → write `app/data/feed.json` |
| `pipeline/llm.mjs` | Claude prompts for summaries, scoring, leader detection and the weekly digest |
| `pipeline/feeds.mjs` | RSS / Atom / YouTube feed parsing (no API keys needed) |
| `app/` | The phone app (installable web app, no build step) |
| `data/cache.json` | Already-summarized items, so each week only new items cost API calls |
| `.github/workflows/weekly.yml` | Runs the pipeline every Monday and publishes the app |

## Run it locally

Requires Node 20+.

```powershell
npm install
```

Sign in for the Claude API (browser sign-in), or set an API key instead:

```powershell
ant auth login
```

```powershell
$env:ANTHROPIC_API_KEY = "<your key>"
```

Build the feed and start the app:

```powershell
npm run build
```

```powershell
npm run serve
```

Open http://localhost:5173. Without Claude credentials the pipeline still works, using the feed descriptions instead of AI summaries (`npm run build:nollm`).

Cost: the model is `claude-opus-5-5` at low effort (override with `AI_MODEL`). A first run processes ~6 months of content; later weekly runs only process new items, typically a few dollars a month. Summaries are in English by default; set `SUMMARY_LANGUAGE` to `French` or `Chinese (Simplified)` to change.

## Put it on your phone (weekly updates, free)

1. Create a GitHub repository and push this folder (`npm install` first so `package-lock.json` exists).
2. In the repository: **Settings → Secrets and variables → Actions** → add `ANTHROPIC_API_KEY`.
3. **Settings → Pages** → Source: **GitHub Actions**.
4. **Actions → Weekly AI digest → Run workflow** once. After that it runs every Monday.
5. Open the Pages URL on your phone → browser menu → **Add to Home screen** (Android: "Install app").

Note: GitHub Pages on a *private* repository needs a paid plan. The published content is only public summaries and links, but if you'd rather keep it private, Cloudflare Pages or Netlify (free) can deploy the `app/` folder instead.

## Customizing sources

- **YouTube:** add `{ "handle": "@channel", "name": "...", "kind": "interview" }`. Kinds: `interview`, `news`, `practical`, `research`, `career`.
- **Blogs / podcasts:** add any RSS or Atom URL under `feeds`.
- **Leaders:** add `{ "name": "...", "org": "...", "aliases": [] }`. Aliases can include other spellings or Chinese names.

Sources that fail to load are skipped with a warning, so one broken feed never stops the weekly run.
"# aisurfing" 
