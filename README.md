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
| `mobile/` | Android app (WebView + native RSS bridge, no server) |
| `apk/LearningTube.apk` | Ready-to-install Android build |

`data/` is gitignored - it is yours, not the repo's.

## Mobile app (APK)

The `mobile/` folder contains an Android app that runs Learning Tube **fully on
your phone** - no PC server needed. It fetches the feeds itself and keeps your
channels, watched/saved lists, settings and caches on the device.

- **Hamburger menu** with Home, Categories (drill-down with counts) and settings
- **Strict Shorts filter** - every video is checked via its `/shorts/` URL, so
  Shorts are really hidden, not guessed from titles
- **Duration tab** - buckets at 1, 3, 5, 10, 15, 30 min, 1 hour and > 1 hour
  (durations are fetched in the background and cached)
- **Autoplay after 2s focus** - stop scrolling on a video for 2 seconds and it
  starts playing inline (toggle in the menu)
- **Plays only inside the app** - clicking a card never leaves for YouTube
- **Background playback** - a media foreground service keeps audio playing
  when you leave the app, like a browser tab
- **Hearts + a mix that learns** - loved videos and time watched per category
  re-weight tomorrow's mix automatically
- **Pull to refresh** - refreshes feeds and reshuffles the mix
- **Self-update** - checks `apk/version.json` on GitHub and can download + install
  the newer APK from the app itself (Android shows the install prompt)

**Download:** [`apk/LearningTube.apk`](apk/LearningTube.apk)

**Install:**
1. Open the APK on your phone (from the repo or send it to yourself).
2. Allow "Install unknown apps" for the app you downloaded it with
   (Chrome / Files), when your phone asks.
3. Install and open it.

The APK is a debug build signed with a debug key - fine for personal use.
Self-updates only work between APKs signed with the same key, so keep building
on this PC (or keep the debug keystore around) if you rely on in-app updates.

**Publishing an update:** bump `versionCode`/`versionName` in
`mobile/app/build.gradle.kts`, rebuild, replace `apk/LearningTube.apk` and update
`apk/version.json` - installed apps will offer the update.

**Build it yourself:**

```powershell
cd mobile
.\gradlew.bat assembleDebug
```

The APK appears at `mobile/app/build/outputs/apk/debug/app-debug.apk`.
Requires the Android SDK (platform 35) and JDK 17+.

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
