# Learning Tube

A local, curated YouTube dashboard. No algorithm, no feed, no Shorts, no login.

Learning Tube only shows videos from channels **you** put in `channels.json` (or add
in the UI). Every day it builds a small mixed digest across your categories
(tech, money, automation, AI) so you get variety without the brain-rot feed.

## Features

- **Only your channels** - nothing can appear unless you added it.
- **Daily Mix** - a deterministic, category-balanced pick of ~10 videos per day,
  rotated daily, newest videos first.
- **Latest** - everything new from your channels, sorted by date.
- **Saved** - keep videos for later (stored locally on your machine).
- **Mark watched** - watched videos stay out of future mixes.
- **Hide Shorts** - filters out Shorts by title/description heuristics.
- **Add/remove channels in the UI** - paste a `@handle`, channel URL or `UC…` id.
- **Click a card to open it on YouTube** (opens the YouTube app on your phone),
  or press "Play here" to play it inline inside Learning Tube.
- **Zero dependencies** - Python standard library only. No pip install.
- **No ads in the app, no account, no tracking.** The embedded YouTube player is
  YouTube itself, so its ads and policies still apply to videos.

## Quick start

Requires Python 3.10+.

```powershell
cd "C:\Users\MADHAN\Documents\PROJECTS\LEARNING TUBE"
python app.py
```

Open http://localhost:8000 on your PC.

## On your phone

1. Connect phone and PC to the same Wi-Fi.
2. Run `python app.py` on the PC - it prints `Phone: http://<ip>:8000`.
3. Open that URL in your phone's browser.
4. Keep the PC running while you use it.

If it does not connect, allow Python through the Windows Firewall prompt (or add
an inbound rule for port 8000).

## Adding channels

In the app: gear icon -> paste `@handle`, a channel URL, or a `UC...` id ->
pick a category -> **Add**.

Or edit `channels.json` directly:

```json
[
  { "input": "@Fireship", "id": "UCsBjURrPoezykLs9EqgamOA", "name": "Fireship", "category": "tech" }
]
```

`id` can be empty - it is resolved automatically on first run.

## The daily mix

Every day the app:

1. Takes videos from the last 21 days that you have not watched.
2. Shuffles deterministically by date (same mix all day, new mix tomorrow).
3. Picks round-robin across categories, avoiding the same channel twice.
4. Caps at "Daily mix size" (default 10, configurable in the UI).

## Files

| File | Purpose |
| --- | --- |
| `app.py` | The whole server (stdlib only) |
| `channels.json` | Your channel pool |
| `static/` | The dashboard (HTML/CSS/JS) |
| `data/state.json` | Watched/saved videos and settings (created at runtime) |
| `data/feed-cache.json` | Cached RSS data, refreshed every 20 minutes (created at runtime) |

`data/` is gitignored - it is yours, not the repo's.

## Deploying (optional)

If you want it on your phone without your PC running, deploy `app.py` to Render,
Railway or Fly.io, set the start command to `python app.py`, and open the URL.
If it is publicly reachable, add a password or a secret URL first - there is no
built-in auth.

## FAQ

**Do I need to log in with Google?** No. RSS feeds are public and embeds play
without an account. Staying logged out keeps your watch history from training
YouTube's algorithm.

**Will I see ads?** The app has none. Embedded videos are YouTube's player, so
YouTube's ads apply unless you have YouTube Premium.

**Is it safe?** It runs on your machine, stores no credentials, and only calls
YouTube's public RSS feeds. Nothing is sent anywhere else.

**Shorts still appear?** The filter is heuristic (title/description). Toggle
"Hide Shorts" in settings.

## Troubleshooting

- **Port 8000 in use** - change `PORT` at the top of `app.py`.
- **A channel shows an error** - the handle may be wrong; remove it and re-add
  with the channel URL.
- **Feed feels stale** - press the refresh button; RSS updates can lag a few
  minutes behind YouTube.
