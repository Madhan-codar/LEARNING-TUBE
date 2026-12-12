const state = { data: null, tab: "mix" };

const $ = (selector) => document.querySelector(selector);

const CATEGORY_LABEL = {
  tech: "Tech",
  money: "Money",
  automation: "Automation",
  ai: "AI",
  other: "Other",
};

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

function formatUpdated(epochSeconds) {
  if (!epochSeconds) return "never";
  const secs = Math.max(1, Date.now() / 1000 - epochSeconds);
  if (secs < 120) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

function card(video) {
  const watched = state.data.watched.includes(video.id);
  const saved = state.data.saved.includes(video.id);
  const category = CATEGORY_LABEL[video.category] || video.category || "Other";
  return `
    <article class="card ${watched ? "watched" : ""}" data-id="${escapeHtml(video.id)}">
      <div class="thumb-wrap" data-action="open">
        ${video.thumbnail ? `<img loading="lazy" src="${escapeHtml(video.thumbnail)}" alt="">` : ""}
        <span class="cat-badge">${escapeHtml(category)}</span>
      </div>
      <div class="card-body">
        <h2 class="title" data-action="open">${escapeHtml(video.title)}</h2>
        <p class="meta">${escapeHtml(video.channel)} &middot; ${timeAgo(video.published)}</p>
        <div class="card-actions">
          <button data-action="play" title="Play inside Learning Tube">&#9654; Play here</button>
          <button data-action="save" class="${saved ? "on" : ""}">${saved ? "&#9733; Saved" : "&#9734; Save"}</button>
          <button data-action="watched" class="${watched ? "on" : ""}">${watched ? "&#10003; Watched" : "Mark watched"}</button>
        </div>
      </div>
    </article>`;
}

function currentVideos() {
  const data = state.data;
  if (!data) return [];
  if (state.tab === "mix") return data.mix;
  if (state.tab === "saved") return data.videos.filter((video) => data.saved.includes(video.id));
  return data.videos;
}

function render() {
  const data = state.data;
  if (!data) return;

  $("#subtitle").textContent =
    `${data.channels.length} channel${data.channels.length === 1 ? "" : "s"} · updated ${formatUpdated(data.fetchedAt)}`;

  const errorBox = $("#errorBox");
  if (data.errors && data.errors.length) {
    errorBox.textContent = data.errors.join("\n");
    errorBox.classList.remove("hidden");
  } else {
    errorBox.classList.add("hidden");
  }

  $("#channelList").innerHTML = data.channels.length
    ? data.channels.map((channel) => `
        <li>
          <span class="ch-name">${escapeHtml(channel.name || channel.input)}</span>
          <span class="chip">${escapeHtml(channel.category || "tech")}</span>
          <button class="remove-btn" data-remove="${escapeHtml(channel.id || "")}" title="Remove channel">&#10005;</button>
        </li>`).join("")
    : "<li>No channels yet. Add one above.</li>";

  $("#hideShorts").checked = Boolean(data.settings.hideShorts);
  $("#dailyCount").value = data.settings.dailyCount;

  const videos = currentVideos();
  $("#grid").innerHTML = videos.map(card).join("");
  $("#emptyState").classList.toggle("hidden", videos.length > 0);
  $("#emptyState").textContent =
    state.tab === "saved" ? "No saved videos yet." : "Nothing here yet.";

  document.querySelectorAll(".thumb-wrap img").forEach((img) => {
    img.addEventListener("error", () => img.remove());
  });
}

async function load(force = false) {
  const response = await fetch(`/api/data${force ? "?force=1" : ""}`);
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  state.data = data;
  render();
}

async function post(url, body = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

function setStatus(message, isError = false) {
  const element = $("#addStatus");
  element.textContent = message;
  element.classList.toggle("error", isError);
}

/* ---------- Tabs ---------- */

$("#tabs").addEventListener("click", (event) => {
  const tab = event.target.closest(".tab");
  if (!tab) return;
  state.tab = tab.dataset.tab;
  document.querySelectorAll(".tab").forEach((element) => {
    element.classList.toggle("active", element === tab);
  });
  render();
});

/* ---------- Video cards ---------- */

$("#grid").addEventListener("click", async (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const cardElement = event.target.closest(".card");
  if (!cardElement) return;
  const id = cardElement.dataset.id;
  const action = target.dataset.action;

  if (action === "open") {
    window.open(`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, "_blank", "noopener");
    return;
  }

  if (action === "play") {
    const wrapper = cardElement.querySelector(".thumb-wrap");
    wrapper.innerHTML = `
      <iframe
        src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0"
        title="Video player"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen></iframe>`;
    return;
  }

  if (action === "save" || action === "watched") {
    const key = action === "save" ? "saved" : "watched";
    const active = state.data[key].includes(id);
    await post(`/api/${key}`, { id, value: !active });
    await load();
  }
});

/* ---------- Channels & settings ---------- */

$("#channelsBtn").addEventListener("click", () => {
  $("#channelsPanel").classList.toggle("hidden");
});

async function addChannel() {
  const input = $("#channelInput").value.trim();
  if (!input) return;
  setStatus("Resolving channel…");
  $("#addChannelBtn").disabled = true;
  try {
    const result = await post("/api/channels", {
      input,
      category: $("#categorySelect").value,
    });
    $("#channelInput").value = "";
    setStatus(`Added ${result.channel.name || result.channel.input}. Fetching videos…`);
    await load(true);
    setStatus(`Added ${result.channel.name || result.channel.input}.`);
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

$("#channelList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button || !button.dataset.remove) return;
  button.disabled = true;
  try {
    await post("/api/channels/remove", { id: button.dataset.remove });
    await load(true);
  } finally {
    button.disabled = false;
  }
});

$("#hideShorts").addEventListener("change", async (event) => {
  await post("/api/settings", { hideShorts: event.target.checked });
  await load();
});

$("#dailyCount").addEventListener("change", async (event) => {
  await post("/api/settings", { dailyCount: Number(event.target.value) });
  await load();
});

$("#refreshBtn").addEventListener("click", async () => {
  const button = $("#refreshBtn");
  button.disabled = true;
  try {
    await load(true);
  } catch (error) {
    console.error(error);
  } finally {
    button.disabled = false;
  }
});

/* ---------- Boot ---------- */

load().catch((error) => setStatus(error.message, true));
