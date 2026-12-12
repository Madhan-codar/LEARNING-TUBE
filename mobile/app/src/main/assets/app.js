/* Learning Tube - mobile edition.
   Runs fully on the phone: no PC server needed.
   - Feeds and Shorts checks go through the native bridge (LTBridge)
   - Channels, watched/saved, settings and caches live in localStorage */

const NATIVE = typeof window.LTBridge !== "undefined";
const STORAGE_KEY = "learning-tube-v2";
const FEED_TTL = 20 * 60 * 1000;
const UPDATE_CHECK_INTERVAL = 12 * 60 * 60 * 1000;
const VERSION_JSON_URL =
  "https://raw.githubusercontent.com/Madhan-codar/LEARNING-TUBE/main/apk/version.json";
const SEED_CHANNELS = window.SEED_CHANNELS || [];

const $ = (selector) => document.querySelector(selector);
const state = { tab: "mix", view: null, category: "all" };

const CATEGORY_LABEL = {
  tech: "Tech",
  money: "Money",
  automation: "Automation",
  ai: "AI",
  other: "Other",
};

let activePlayer = null;
let focusTimer = null;
let focusTarget = null;
let observer = null;
let pendingUpdate = null;

/* ---------- Store ---------- */

function loadStore() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && Array.isArray(saved.channels)) {
      saved.settings = Object.assign(
        { dailyCount: 10, hideShorts: true, autoplayOnFocus: true, lastUpdateCheck: 0 },
        saved.settings || {}
      );
      saved.watched = saved.watched || [];
      saved.saved = saved.saved || [];
      saved.shortsCheck = saved.shortsCheck || {};
      saved.channels = saved.channels.filter((channel) => channel && channel.id);
      return saved;
    }
  } catch (error) {
    /* corrupted storage - start fresh */
  }
  return {
    channels: SEED_CHANNELS.map((channel) => Object.assign({}, channel)),
    watched: [],
    saved: [],
    shortsCheck: {},
    settings: { dailyCount: 10, hideShorts: true, autoplayOnFocus: true, lastUpdateCheck: 0 },
    feedCache: null,
  };
}

const store = loadStore();

function saveStore() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (error) {
    /* storage full - ignore */
  }
}

function isShort(video) {
  return Boolean(store.shortsCheck[video.id]) || Boolean(video.isShort);
}

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function timeAgo(iso) {
  const then = new Date(iso).getTime();
  if (!iso || Number.isNaN(then)) return "";
  const secs = Math.max(1, (Date.now() - then) / 1000);
  if (secs < 3600) return `${Math.max(1, Math.floor(secs / 60))}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  if (secs < 604800) return `${Math.floor(secs / 86400)}d ago`;
  if (secs < 2592000) return `${Math.floor(secs / 604800)}w ago`;
  return `${Math.floor(secs / 31536000)}y ago`;
}

function formatUpdated(epochMs) {
  if (!epochMs) return "never";
  const secs = Math.max(1, (Date.now() - epochMs) / 1000);
  if (secs < 120) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

function openExternal(url) {
  if (NATIVE && window.LTBridge.openUrl) {
    window.LTBridge.openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener");
}

function setStatus(message, isError = false) {
  const element = $("#addStatus");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

/* ---------- Network ---------- */

async function fetchMany(urls) {
  if (!urls.length) return [];
  if (NATIVE) {
    try {
      return JSON.parse(window.LTBridge.fetchAll(JSON.stringify(urls)));
    } catch (error) {
      return urls.map((url) => ({ url, ok: false, error: String(error) }));
    }
  }
  return Promise.all(urls.map(async (url) => {
    try {
      const response = await fetch(url);
      if (!response.ok) return { url, ok: false, error: `HTTP ${response.status}` };
      return { url, ok: true, body: await response.text() };
    } catch (error) {
      return { url, ok: false, error: String(error) };
    }
  }));
}

function probeShorts(ids) {
  if (!NATIVE || !window.LTBridge.probeShorts || !ids.length) return {};
  try {
    const urls = ids.map((id) => `https://www.youtube.com/shorts/${id}`);
    const flags = JSON.parse(window.LTBridge.probeShorts(JSON.stringify(urls)));
    const map = {};
    ids.forEach((id, index) => { map[id] = Boolean(flags[index]); });
    return map;
  } catch (error) {
    return {};
  }
}

async function resolveChannel(input) {
  const value = (input || "").trim();
  if (!value) throw new Error("Enter a channel name, @handle or URL");
  if (/^UC[\w-]{22}$/.test(value)) return { id: value, name: value };

  let pageUrl;
  if (value.includes("youtube.com") || value.includes("youtu.be")) {
    const match = value.match(/\/channel\/(UC[\w-]{22})/);
    if (match) return { id: match[1], name: match[1] };
    pageUrl = value.startsWith("http") ? value : `https://${value}`;
  } else {
    pageUrl = `https://www.youtube.com/@${value.replace(/^@/, "")}`;
  }

  const [result] = await fetchMany([pageUrl]);
  if (!result || !result.ok) throw new Error("Could not load that channel page");
  const html = result.body;
  const patterns = [
    /"channelId":"(UC[\w-]{22})"/,
    /"externalId":"(UC[\w-]{22})"/,
    /"browseId":"(UC[\w-]{22})"/,
    /channel_id=(UC[\w-]{22})/,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) {
      const title = html.match(/<meta property="og:title" content="([^"]+)"/);
      return { id: match[1], name: title ? title[1] : value };
    }
  }
  throw new Error("Could not find a channel at that link");
}

/* ---------- Feed loading ---------- */

function parseFeed(xmlText, channel) {
  const doc = new DOMParser().parseFromString(xmlText, "text/xml");
  const entries = Array.from(doc.querySelectorAll("entry"));
  return entries.map((entry) => {
    const videoId = entry.querySelector("videoId");
    if (!videoId || !videoId.textContent) return null;
    const title = entry.querySelector("title");
    const published = entry.querySelector("published");
    const author = entry.querySelector("author name") || entry.querySelector("name");
    const thumbnail = entry.querySelector("thumbnail");
    const description = entry.querySelector("description");
    const titleText = title ? title.textContent : "";
    const descriptionText = description ? description.textContent : "";
    return {
      id: videoId.textContent,
      title: titleText,
      channel: (author && author.textContent) || channel.name || channel.input,
      channelInput: channel.input,
      category: channel.category || "tech",
      published: published ? published.textContent : "",
      thumbnail: thumbnail ? thumbnail.getAttribute("url") || "" : "",
      isShort: `${titleText} ${descriptionText}`.toLowerCase().includes("#short"),
    };
  }).filter(Boolean);
}

async function loadData(force = false) {
  const cache = store.feedCache;
  if (!force && cache && Date.now() - cache.fetchedAt < FEED_TTL) return;
  const channels = store.channels.filter((channel) => channel.id);
  if (!channels.length) return;

  $("#subtitle").textContent = "Loading feeds…";
  const urls = channels.map(
    (channel) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channel.id}`
  );
  const results = await fetchMany(urls);
  const videos = [];
  const errors = [];
  results.forEach((result, index) => {
    const channel = channels[index];
    if (!result || !result.ok) {
      errors.push(`${channel.name || channel.input}: could not load feed`);
      return;
    }
    videos.push(...parseFeed(result.body, channel));
  });

  const deduped = new Map();
  videos.forEach((video) => deduped.set(video.id, video));
  store.feedCache = {
    fetchedAt: Date.now(),
    videos: Array.from(deduped.values())
      .sort((a, b) => String(b.published).localeCompare(String(a.published))),
    errors,
  };
  saveStore();
  probeShortsInBackground(Array.from(deduped.keys()));
}

async function probeShortsInBackground(ids) {
  if (!NATIVE) return;
  const current = new Set(ids);
  store.shortsCheck = Object.fromEntries(
    Object.entries(store.shortsCheck).filter(([id]) => current.has(id))
  );
  const unchecked = ids.filter((id) => !(id in store.shortsCheck)).slice(0, 400);
  const batchSize = 20;
  for (let index = 0; index < unchecked.length; index += batchSize) {
    const batch = unchecked.slice(index, index + batchSize);
    const flags = probeShorts(batch);
    if (!Object.keys(flags).length) break;
    Object.assign(store.shortsCheck, flags);
    saveStore();
    if (!activePlayer) render();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/* ---------- Daily mix ---------- */

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let a = seed;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(array, random) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function buildMix(videos, watched, dayString) {
  const target = Math.max(3, Math.min(Number(store.settings.dailyCount) || 10, 30));
  const cutoff = Date.now() - 21 * 86400000;
  const recent = videos.filter(
    (video) => !watched.has(video.id) && new Date(video.published).getTime() >= cutoff
  );
  const pool = recent.length ? recent : videos.filter((video) => !watched.has(video.id));
  if (!pool.length) return [];

  const random = mulberry32(hashString(dayString));
  const categories = shuffle(["tech", "money", "automation", "ai", "other"], random);
  pool.forEach((video) => {
    const category = video.category || "other";
    if (!categories.includes(category)) categories.push(category);
  });
  const buckets = {};
  categories.forEach((category) => { buckets[category] = []; });
  pool.forEach((video) => {
    const category = video.category || "other";
    (buckets[category] || buckets.other).push(video);
  });
  categories.forEach((category) => shuffle(buckets[category], random));

  const picked = [];
  const usedChannels = new Set();
  const usedIds = new Set();
  while (picked.length < target) {
    let progressed = false;
    for (const category of categories) {
      const bucket = buckets[category];
      let item = bucket.find(
        (video) => !usedChannels.has(video.channelInput) && !usedIds.has(video.id)
      );
      if (!item) item = bucket.find((video) => !usedIds.has(video.id));
      if (!item) continue;
      bucket.splice(bucket.indexOf(item), 1);
      picked.push(item);
      usedIds.add(item.id);
      usedChannels.add(item.channelInput);
      progressed = true;
      if (picked.length >= target) break;
    }
    if (!progressed) break;
  }
  return picked;
}

/* ---------- Inline player ---------- */

function stopActivePlayer() {
  if (!activePlayer) return;
  activePlayer.iframe.remove();
  activePlayer.cardElement.classList.remove("playing");
  activePlayer = null;
}

function playInline(cardElement) {
  if (!cardElement) return;
  if (activePlayer && activePlayer.cardElement === cardElement) return;
  stopActivePlayer();
  if (focusTimer) {
    clearTimeout(focusTimer);
    focusTimer = null;
  }
  const wrapper = cardElement.querySelector(".thumb-wrap");
  if (!wrapper) return;
  const iframe = document.createElement("iframe");
  iframe.src =
    `https://www.youtube.com/embed/${encodeURIComponent(cardElement.dataset.id)}` +
    "?autoplay=1&playsinline=1&rel=0";
  iframe.allow =
    "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
  iframe.allowFullscreen = true;
  iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  wrapper.appendChild(iframe);
  cardElement.classList.add("playing");
  activePlayer = { cardElement, iframe };
}

/* ---------- Autoplay on focus ---------- */

function clearFocusTimer() {
  if (focusTimer) {
    clearTimeout(focusTimer);
    focusTimer = null;
  }
  focusTarget = null;
}

function setupObserver() {
  if (observer) observer.disconnect();
  observer = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      const cardElement = entry.target;
      if (entry.isIntersecting && entry.intersectionRatio >= 0.7) {
        if (focusTarget === cardElement) return;
        clearFocusTimer();
        focusTarget = cardElement;
        if (!store.settings.autoplayOnFocus) return;
        focusTimer = setTimeout(() => {
          focusTimer = null;
          if (focusTarget === cardElement && document.body.contains(cardElement)) {
            playInline(cardElement);
          }
        }, 2000);
      } else if (
        focusTarget === cardElement &&
        (!entry.isIntersecting || entry.intersectionRatio < 0.3)
      ) {
        clearFocusTimer();
        if (activePlayer && activePlayer.cardElement === cardElement) stopActivePlayer();
      }
    });
  }, { threshold: [0.3, 0.7] });
  document.querySelectorAll(".card").forEach((cardElement) => observer.observe(cardElement));
}

/* ---------- Rendering ---------- */

function visibleVideos() {
  const cache = store.feedCache;
  if (!cache) return [];
  return cache.videos.filter((video) => {
    if (store.settings.hideShorts && isShort(video)) return false;
    if (state.category !== "all" && (video.category || "other") !== state.category) return false;
    return true;
  });
}

function currentVideos() {
  const view = state.view;
  if (!view) return [];
  if (state.tab === "mix") return view.mix;
  if (state.tab === "saved") return view.videos.filter((video) => view.saved.includes(video.id));
  return view.videos;
}

function card(video) {
  const watched = state.view.watched.includes(video.id);
  const saved = state.view.saved.includes(video.id);
  const category = CATEGORY_LABEL[video.category] || video.category || "Other";
  return `
    <article class="card ${watched ? "watched" : ""}" data-id="${escapeHtml(video.id)}">
      <div class="thumb-wrap" data-action="play">
        ${video.thumbnail ? `<img loading="lazy" src="${escapeHtml(video.thumbnail)}" alt="">` : ""}
        <span class="play-hint">&#9654;</span>
        <span class="cat-badge">${escapeHtml(category)}</span>
      </div>
      <div class="card-body">
        <h2 class="title" data-action="play">${escapeHtml(video.title)}</h2>
        <p class="meta">${escapeHtml(video.channel)} &middot; ${timeAgo(video.published)}</p>
        <div class="card-actions">
          <button data-action="save" class="${saved ? "on" : ""}">${saved ? "&#9733; Saved" : "&#9734; Save"}</button>
          <button data-action="watched" class="${watched ? "on" : ""}">${watched ? "&#10003; Watched" : "Mark watched"}</button>
        </div>
      </div>
    </article>`;
}

function render() {
  const videos = visibleVideos();
  const mix = buildMix(videos, new Set(store.watched), new Date().toISOString().slice(0, 10));
  state.view = { videos, mix, watched: store.watched, saved: store.saved };

  const cache = store.feedCache;
  $("#subtitle").textContent =
    `${store.channels.length} channel${store.channels.length === 1 ? "" : "s"} · ` +
    `updated ${cache ? formatUpdated(cache.fetchedAt) : "never"}`;

  const errors = (cache && cache.errors) || [];
  const errorBox = $("#errorBox");
  if (errors.length) {
    errorBox.textContent = errors.join("\n");
    errorBox.classList.remove("hidden");
  } else {
    errorBox.classList.add("hidden");
  }

  $("#channelList").innerHTML = store.channels.length
    ? store.channels.map((channel) => `
        <li>
          <span class="ch-name">${escapeHtml(channel.name || channel.input)}</span>
          <span class="chip">${escapeHtml(channel.category || "tech")}</span>
          <button class="remove-btn" data-remove="${escapeHtml(channel.id || "")}" data-input="${escapeHtml(channel.input || "")}" title="Remove channel">&#10005;</button>
        </li>`).join("")
    : "<li>No channels yet. Add one above.</li>";

  const all = cache ? cache.videos : [];
  const counts = { all: all.length };
  all.forEach((video) => {
    const category = video.category || "other";
    counts[category] = (counts[category] || 0) + 1;
  });
  document.querySelectorAll("[data-count]").forEach((element) => {
    element.textContent = counts[element.dataset.count] || 0;
  });
  document.querySelectorAll(".category-item").forEach((element) => {
    element.classList.toggle("active", element.dataset.category === state.category);
  });

  $("#autoplayToggle").checked = Boolean(store.settings.autoplayOnFocus);
  $("#hideShortsToggle").checked = Boolean(store.settings.hideShorts);
  $("#dailyCount").value = store.settings.dailyCount;

  const list = currentVideos();
  $("#grid").innerHTML = list.map(card).join("");
  $("#emptyState").classList.toggle("hidden", list.length > 0);
  $("#emptyState").textContent = state.tab === "saved" ? "No saved videos yet." : "Nothing here yet.";

  document.querySelectorAll(".thumb-wrap img").forEach((img) => {
    img.addEventListener("error", () => img.remove());
  });
  setupObserver();
}

/* ---------- App update ---------- */

function currentVersionName() {
  try {
    return NATIVE && window.LTBridge.getVersionName
      ? String(window.LTBridge.getVersionName())
      : "web";
  } catch (error) {
    return "web";
  }
}

function currentVersionCode() {
  try {
    return NATIVE && window.LTBridge.getVersionCode
      ? Number(window.LTBridge.getVersionCode())
      : 0;
  } catch (error) {
    return 0;
  }
}

function setUpdateStatus(message, isError = false) {
  const element = $("#updateStatus");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

async function checkForUpdates(manual = false) {
  store.settings.lastUpdateCheck = Date.now();
  saveStore();
  setUpdateStatus("Checking GitHub…");
  try {
    const [result] = await fetchMany([`${VERSION_JSON_URL}?t=${Date.now()}`]);
    if (!result || !result.ok) throw new Error("Could not reach GitHub");
    const info = JSON.parse(result.body);
    if (Number(info.versionCode) > currentVersionCode()) {
      pendingUpdate = info;
      setUpdateStatus(`Update available: v${info.versionName}`);
      $("#installUpdateBtn").classList.remove("hidden");
    } else {
      pendingUpdate = null;
      setUpdateStatus(`You are up to date (v${currentVersionName()}).`);
      $("#installUpdateBtn").classList.add("hidden");
    }
  } catch (error) {
    setUpdateStatus(manual ? error.message : "Update check failed (offline?).", true);
  }
}

/* ---------- Drawer ---------- */

function openDrawer() {
  $("#drawer").classList.add("open");
  $("#drawerOverlay").classList.remove("hidden");
}

function closeDrawer() {
  $("#drawer").classList.remove("open");
  $("#drawerOverlay").classList.add("hidden");
}

function selectTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".tab").forEach((element) => {
    element.classList.toggle("active", element.dataset.tab === tab);
  });
}

$("#menuBtn").addEventListener("click", openDrawer);
$("#drawerOverlay").addEventListener("click", closeDrawer);

document.querySelectorAll(".drawer-item[data-category]").forEach((button) => {
  button.addEventListener("click", () => {
    state.category = button.dataset.category;
    selectTab("latest");
    render();
    closeDrawer();
  });
});

document.querySelector(".drawer-item[data-nav='home']").addEventListener("click", () => {
  state.category = "all";
  selectTab("mix");
  render();
  closeDrawer();
});

/* ---------- Events ---------- */

$("#tabs").addEventListener("click", (event) => {
  const tab = event.target.closest(".tab");
  if (!tab) return;
  selectTab(tab.dataset.tab);
  render();
});

$("#grid").addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const cardElement = event.target.closest(".card");
  if (!cardElement || !state.view) return;
  const id = cardElement.dataset.id;
  const action = target.dataset.action;

  if (action === "play") {
    playInline(cardElement);
    return;
  }
  if (action === "save" || action === "watched") {
    const key = action === "save" ? "saved" : "watched";
    const list = store[key];
    const index = list.indexOf(id);
    if (index >= 0) list.splice(index, 1);
    else list.push(id);
    saveStore();
    const watched = store.watched.includes(id);
    const saved = store.saved.includes(id);
    const saveBtn = cardElement.querySelector("[data-action='save']");
    const watchedBtn = cardElement.querySelector("[data-action='watched']");
    saveBtn.textContent = saved ? "★ Saved" : "☆ Save";
    saveBtn.classList.toggle("on", saved);
    watchedBtn.textContent = watched ? "✓ Watched" : "Mark watched";
    watchedBtn.classList.toggle("on", watched);
    cardElement.classList.toggle("watched", watched);
  }
});

$("#channelsBtn").addEventListener("click", () => {
  $("#channelsPanel").classList.toggle("hidden");
});

async function addChannel() {
  const input = $("#channelInput").value.trim();
  if (!input) return;
  setStatus("Resolving channel…");
  $("#addChannelBtn").disabled = true;
  try {
    const resolved = await resolveChannel(input);
    if (store.channels.some((channel) => channel.id === resolved.id)) {
      throw new Error("That channel is already in your list");
    }
    store.channels.push({
      input,
      id: resolved.id,
      name: resolved.name || input,
      category: $("#categorySelect").value,
    });
    saveStore();
    $("#channelInput").value = "";
    setStatus(`Added ${resolved.name || input}. Loading videos…`);
    await loadData(true);
    render();
    setStatus(`Added ${resolved.name || input}.`);
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    $("#addChannelBtn").disabled = false;
  }
}

$("#addChannelBtn").addEventListener("click", addChannel);
$("#channelInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") addChannel();
});

$("#channelList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button || !button.dataset.remove) return;
  const channelId = button.dataset.remove;
  const channelInput = button.dataset.input;
  store.channels = store.channels.filter((channel) => channel.id !== channelId);
  if (store.feedCache) {
    store.feedCache.videos = store.feedCache.videos.filter(
      (video) => video.channelInput !== channelInput
    );
  }
  saveStore();
  render();
});

$("#autoplayToggle").addEventListener("change", (event) => {
  store.settings.autoplayOnFocus = event.target.checked;
  saveStore();
  if (!event.target.checked) stopActivePlayer();
});

$("#hideShortsToggle").addEventListener("change", (event) => {
  store.settings.hideShorts = event.target.checked;
  saveStore();
  render();
});

$("#dailyCount").addEventListener("change", (event) => {
  store.settings.dailyCount = Math.max(3, Math.min(30, Number(event.target.value) || 10));
  saveStore();
  render();
});

$("#refreshBtn").addEventListener("click", async () => {
  const button = $("#refreshBtn");
  button.disabled = true;
  try {
    stopActivePlayer();
    await loadData(true);
    render();
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#checkUpdateBtn").addEventListener("click", () => checkForUpdates(true));

$("#installUpdateBtn").addEventListener("click", () => {
  if (!pendingUpdate) return;
  if (NATIVE && window.LTBridge.downloadAndInstall) {
    setUpdateStatus("Downloading update… the install prompt will appear.");
    window.LTBridge.downloadAndInstall(pendingUpdate.apkUrl);
  } else {
    setUpdateStatus("Updates only work in the Android app.", true);
  }
});

/* ---------- Boot ---------- */

$("#versionLabel").textContent = currentVersionName();
render();
loadData().then(render).catch((error) => setStatus(error.message, true));
if (Date.now() - (store.settings.lastUpdateCheck || 0) > UPDATE_CHECK_INTERVAL) {
  checkForUpdates(false);
}
