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
| `pipeline/build.mjs` | Pipeline modes: `collect` (fetch + hand off), `merge` (import summaries + rank), `full` (API route) |
| `pipeline/llm.mjs` | Claude prompts and schemas for summaries, scoring, leader detection and the weekly digest |
| `pipeline/feeds.mjs` | RSS / Atom / YouTube feed parsing (no API keys needed) |
| `pipeline/WEEKLY_TASK.md` | Instructions the weekly Claude task follows |
| `app/` | The phone app (installable web app, no build step) |
| `data/cache.json` | Already-summarized items, so each week only new items need summaries |
| `data/handoff/` | Temporary batch files between the pipeline and Claude (git-ignored) |
| `.github/workflows/weekly.yml` | Publishes `app/` to GitHub Pages whenever the feed is pushed |

## How the weekly update works (no API key needed)

Summaries are written by a Claude session in the Claude desktop app, using your Claude subscription:

1. `npm run collect` fetches all sources and writes the items that need summaries to `data/handoff/in/`.
2. Claude reads `data/handoff/INSTRUCTIONS.md` and writes one summary file per batch to `data/handoff/out/`.
3. `npm run merge` validates and imports them, re-ranks, then asks for the weekly digest the same way. A second `npm run merge` finishes.
4. The weekly scheduled task in the Claude app runs these steps every Monday (see `pipeline/WEEKLY_TASK.md`) and pushes the new feed to GitHub, which republishes the app. The PC needs to be on with the Claude app running; a missed run catches up next time.

Invalid or unknown entries are rejected at merge, so a bad summary can't break the feed.

**Alternative with an API key:** put `ANTHROPIC_API_KEY=...` in a `.env` file (git-ignored) and run `npm run build`, which does everything in one command. Without a key, `npm run build` tries the Claude Code CLI, then falls back to basic summaries.

## Run it locally

Requires Node 20+.

```powershell
npm install
```

```powershell
npm run serve
```

Open http://localhost:5173. Summaries are in English by default; set `SUMMARY_LANGUAGE` to `French` or `Chinese (Simplified)` before `npm run collect` to change them.

## Put it on your phone

1. Create a GitHub repository and push this folder.
2. In the repository: **Settings → Pages** → Source: **GitHub Actions**.
3. **Actions → Publish app → Run workflow** once. After that, every weekly push republishes automatically.
4. Open the Pages URL on your phone → browser menu → **Add to Home screen** (Android: "Install app").

Note: GitHub Pages on a *private* repository needs a paid plan. The published content is only public summaries and links, but if you'd rather keep it private, Cloudflare Pages or Netlify (free) can deploy the `app/` folder instead.

## Customizing sources

- **YouTube:** add `{ "handle": "@channel", "name": "...", "kind": "interview" }`. Kinds: `interview`, `news`, `practical`, `research`, `career`.
- **Blogs / podcasts:** add any RSS or Atom URL under `feeds`.
- **Leaders:** add `{ "name": "...", "org": "...", "aliases": [] }`. Aliases can include other spellings or Chinese names.

Sources that fail to load are skipped with a warning, so one broken feed never stops the weekly run.
"# aisurfing" 
