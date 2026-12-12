#!/usr/bin/env python3
"""Learning Tube - a local, curated YouTube dashboard.

Zero dependencies: Python standard library only.

Run:
    python app.py

Then open http://localhost:8000 on your PC, or http://<your-pc-ip>:8000
from your phone (same Wi-Fi).

No login, no Google account, no algorithm. The only videos that can ever
appear here come from channels you put in channels.json (or add in the UI).
"""

import json
import re
import socket
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from random import Random

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
CHANNELS_FILE = BASE_DIR / "channels.json"
STATE_FILE = DATA_DIR / "state.json"
CACHE_FILE = DATA_DIR / "feed-cache.json"

HOST = "0.0.0.0"
PORT = 8000
CACHE_TTL = 20 * 60  # seconds

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)

RSS_URL = "https://www.youtube.com/feeds/videos.xml?channel_id={}"
CHANNEL_ID_PATTERNS = [
    r'"channelId":"(UC[\w-]{22})"',
    r'"externalId":"(UC[\w-]{22})"',
    r'"browseId":"(UC[\w-]{22})"',
    r"channel_id=(UC[\w-]{22})",
]
OG_TITLE_RE = re.compile(r'<meta property="og:title" content="([^"]+)"')

DEFAULT_SETTINGS = {"hideShorts": True, "dailyCount": 10}

_lock = threading.Lock()
_feed_cache = {"fetchedAt": 0.0, "videos": [], "errors": []}


# --------------------------------------------------------------------------
# Small file helpers
# --------------------------------------------------------------------------

def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")


def load_channels():
    data = read_json(CHANNELS_FILE, [])
    return data if isinstance(data, list) else []


def save_channels(channels):
    clean = []
    for ch in channels:
        clean.append({
            "input": ch.get("input", ""),
            "id": ch.get("id", ""),
            "name": ch.get("name", ""),
            "category": ch.get("category", "tech"),
        })
    write_json(CHANNELS_FILE, clean)


def load_state():
    state = read_json(STATE_FILE, {})
    if not isinstance(state, dict):
        state = {}
    state.setdefault("watched", [])
    state.setdefault("saved", [])
    settings = state.setdefault("settings", {})
    for key, value in DEFAULT_SETTINGS.items():
        settings.setdefault(key, value)
    return state


def invalidate_cache():
    with _lock:
        _feed_cache["fetchedAt"] = 0.0


# --------------------------------------------------------------------------
# Network helpers
# --------------------------------------------------------------------------

def http_get(url, timeout=15):
    request = urllib.request.Request(url, headers={
        "User-Agent": USER_AGENT,
        "Accept-Language": "en-US,en;q=0.9",
        "Cookie": "CONSENT=YES+1",
    })
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def resolve_channel(raw):
    """Turn a handle, URL or channel id into (channel_id, channel_name)."""
    value = (raw or "").strip()
    if not value:
        raise ValueError("Enter a channel name, @handle or URL")

    if re.fullmatch(r"UC[\w-]{22}", value):
        return value, ""

    if "youtube.com" in value or "youtu.be" in value:
        match = re.search(r"/channel/(UC[\w-]{22})", value)
        if match:
            return match.group(1), ""
        page_url = value if "://" in value else "https://" + value
    else:
        handle = value if value.startswith("@") else "@" + value
        page_url = "https://www.youtube.com/" + urllib.parse.quote(handle)

    html = http_get(page_url).decode("utf-8", "replace")
    channel_id = None
    for pattern in CHANNEL_ID_PATTERNS:
        match = re.search(pattern, html)
        if match:
            channel_id = match.group(1)
            break
    if not channel_id:
        raise ValueError("Could not find a channel at that link")
    title = OG_TITLE_RE.search(html)
    return channel_id, (title.group(1) if title else "")


def ensure_channel_ids(channels):
    """Resolve missing channel ids in parallel and persist them."""
    missing = [ch for ch in channels if not ch.get("id")]
    if not missing:
        return channels

    def work(ch):
        try:
            channel_id, name = resolve_channel(ch.get("input", ""))
            return ch, channel_id, name, None
        except Exception as exc:  # network / parsing errors per channel
            return ch, None, None, str(exc)

    with ThreadPoolExecutor(max_workers=6) as pool:
        for ch, channel_id, name, error in pool.map(work, missing):
            if channel_id:
                ch["id"] = channel_id
                if name and not ch.get("name"):
                    ch["name"] = name
            else:
                ch["error"] = error

    if any(ch.get("id") for ch in missing):
        save_channels(channels)
    return channels


# --------------------------------------------------------------------------
# Feed fetching / parsing
# --------------------------------------------------------------------------

def looks_like_short(title, description):
    text = f"{title} {description}".lower()
    return "#short" in text


def parse_feed(channel, xml_bytes):
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "media": "http://search.yahoo.com/mrss/",
        "yt": "http://www.youtube.com/xml/schemas/2015",
    }
    root = ET.fromstring(xml_bytes)
    videos = []
    for entry in root.findall("atom:entry", ns):
        video_id = entry.findtext("yt:videoId", default="", namespaces=ns)
        if not video_id:
            continue
        title = entry.findtext("atom:title", default="", namespaces=ns)
        published = entry.findtext("atom:published", default="", namespaces=ns)
        author = entry.findtext(
            "atom:author/atom:name", default=channel.get("name", ""), namespaces=ns
        )
        link_el = entry.find("atom:link", ns)
        link = link_el.get("href") if link_el is not None else (
            f"https://www.youtube.com/watch?v={video_id}"
        )
        thumb_el = entry.find("media:group/media:thumbnail", ns)
        thumbnail = thumb_el.get("url") if thumb_el is not None else ""
        description = entry.findtext(
            "media:group/media:description", default="", namespaces=ns
        )
        videos.append({
            "id": video_id,
            "title": title,
            "channel": author or channel.get("name", "") or channel.get("input", ""),
            "channelInput": channel.get("input", ""),
            "category": channel.get("category", "tech"),
            "published": published,
            "link": link,
            "thumbnail": thumbnail,
            "isShort": looks_like_short(title, description),
        })
    return videos


def fetch_one(channel):
    channel_id = channel.get("id")
    if not channel_id:
        return [], f"{channel.get('input', '?')}: {channel.get('error') or 'could not resolve channel'}"
    try:
        videos = parse_feed(channel, http_get(RSS_URL.format(channel_id)))
        return videos, None
    except Exception as exc:
        return [], f"{channel.get('input', '?')}: {exc}"


def refresh_feeds(force=False):
    global _feed_cache
    with _lock:
        if not force and time.time() - _feed_cache["fetchedAt"] < CACHE_TTL:
            return _feed_cache

        if not force and not _feed_cache["videos"]:
            disk = read_json(CACHE_FILE, None)
            if disk and time.time() - disk.get("fetchedAt", 0) < CACHE_TTL:
                _feed_cache = disk
                return _feed_cache

        channels = ensure_channel_ids(load_channels())
        videos, errors = [], []
        with ThreadPoolExecutor(max_workers=8) as pool:
            for got, error in pool.map(fetch_one, channels):
                videos.extend(got)
                if error:
                    errors.append(error)

        deduped = {video["id"]: video for video in videos}
        videos = sorted(
            deduped.values(), key=lambda v: v.get("published", ""), reverse=True
        )
        _feed_cache = {"fetchedAt": time.time(), "videos": videos, "errors": errors}
        write_json(CACHE_FILE, _feed_cache)
        return _feed_cache


# --------------------------------------------------------------------------
# Daily mix
# --------------------------------------------------------------------------

def parse_published(value):
    try:
        return datetime.fromisoformat((value or "").replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(timezone.utc) - timedelta(days=365)


def build_mix(videos, settings, watched, day_str):
    """Deterministic, category-balanced picks for the day."""
    target = max(3, min(int(settings.get("dailyCount", 10)), 30))
    cutoff = datetime.now(timezone.utc) - timedelta(days=21)
    recent = [
        video for video in videos
        if video["id"] not in watched and parse_published(video.get("published")) >= cutoff
    ]
    pool = recent or [video for video in videos if video["id"] not in watched]
    if not pool:
        return []

    rng = Random(day_str)
    categories = ["tech", "money", "automation", "ai", "other"]
    rng.shuffle(categories)
    for video in pool:
        category = video.get("category") or "other"
        if category not in categories:
            categories.append(category)
    buckets = {category: [] for category in categories}
    for video in pool:
        buckets.setdefault(video.get("category") or "other", []).append(video)
    for bucket in buckets.values():
        rng.shuffle(bucket)

    picked, used_channels, used_ids = [], set(), set()
    while len(picked) < target:
        progressed = False
        for category in categories:
            bucket = buckets.get(category, [])
            item = next(
                (v for v in bucket
                 if v["channelInput"] not in used_channels and v["id"] not in used_ids),
                None,
            )
            if item is None:
                item = next((v for v in bucket if v["id"] not in used_ids), None)
            if item is None:
                continue
            bucket.remove(item)
            picked.append(item)
            used_ids.add(item["id"])
            used_channels.add(item["channelInput"])
            progressed = True
            if len(picked) >= target:
                break
        if not progressed:
            break
    return picked


# --------------------------------------------------------------------------
# Payload / API
# --------------------------------------------------------------------------

def build_payload(force=False):
    cache = refresh_feeds(force=force)
    state = load_state()
    settings = state["settings"]
    videos = [
        video for video in cache["videos"]
        if not (settings["hideShorts"] and video["isShort"])
    ]
    mix = build_mix(videos, settings, set(state["watched"]), date.today().isoformat())
    return {
        "channels": load_channels(),
        "videos": videos,
        "mix": mix,
        "settings": settings,
        "watched": state["watched"],
        "saved": state["saved"],
        "fetchedAt": cache["fetchedAt"],
        "errors": cache.get("errors", []),
    }


def update_list(state, key, item_id, value):
    if not item_id:
        raise ValueError("Missing video id")
    items = set(state.get(key, []))
    if value:
        items.add(item_id)
    else:
        items.discard(item_id)
    state[key] = sorted(items)


def handle_post(path, body):
    if path == "/api/channels":
        raw = (body.get("input") or "").strip()
        category = body.get("category") or "tech"
        channel_id, name = resolve_channel(raw)
        channels = load_channels()
        if any(ch.get("id") == channel_id for ch in channels):
            raise ValueError("That channel is already in your list")
        channel = {
            "input": raw, "id": channel_id, "name": name or raw, "category": category,
        }
        channels.append(channel)
        save_channels(channels)
        invalidate_cache()
        return {"ok": True, "channel": channel}

    if path == "/api/channels/remove":
        channel_id = body.get("id")
        save_channels([ch for ch in load_channels() if ch.get("id") != channel_id])
        invalidate_cache()
        return {"ok": True}

    if path == "/api/refresh":
        refresh_feeds(force=True)
        return {"ok": True}

    state = load_state()
    if path == "/api/watched":
        update_list(state, "watched", body.get("id"), bool(body.get("value")))
    elif path == "/api/saved":
        update_list(state, "saved", body.get("id"), bool(body.get("value")))
    elif path == "/api/settings":
        settings = state["settings"]
        if "hideShorts" in body:
            settings["hideShorts"] = bool(body["hideShorts"])
        if "dailyCount" in body:
            settings["dailyCount"] = max(3, min(int(body["dailyCount"]), 30))
    else:
        raise ValueError("Unknown endpoint")
    write_json(STATE_FILE, state)
    return {"ok": True}


# --------------------------------------------------------------------------
# HTTP server
# --------------------------------------------------------------------------

CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


class Handler(BaseHTTPRequestHandler):
    server_version = "LearningTube/1.0"

    def log_message(self, fmt, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args))

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8")) if raw else {}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/data":
            query = urllib.parse.parse_qs(parsed.query)
            force = query.get("force", ["0"])[0] == "1"
            try:
                self.send_json(build_payload(force=force))
            except Exception as exc:
                self.send_json({"error": str(exc)}, 500)
            return
        self.serve_static(parsed.path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        try:
            self.send_json(handle_post(parsed.path, self.read_body()))
        except ValueError as exc:
            self.send_json({"error": str(exc)}, 400)
        except Exception as exc:
            self.send_json({"error": str(exc)}, 500)

    def serve_static(self, path):
        relative = path.lstrip("/") or "index.html"
        target = (STATIC_DIR / relative).resolve()
        if not target.is_relative_to(STATIC_DIR.resolve()) or not target.is_file():
            self.send_error(404, "Not found")
            return
        body = target.read_bytes()
        self.send_response(200)
        self.send_header(
            "Content-Type",
            CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream"),
        )
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def local_ip():
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def main():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("Learning Tube is running:")
    print(f"  PC:    http://localhost:{PORT}")
    print(f"  Phone: http://{local_ip()}:{PORT}   (same Wi-Fi)")
    print("Press Ctrl+C to stop.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
