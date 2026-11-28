let socket = null;
let config = null;
let role = "offline";
let reconnectTimer = null;
let keepAliveTimer = null;
let hostTabId = null;
let playerTabId = null;
let lastRemoteState = null;

async function loadConfig() {
  const data = await chrome.storage.local.get(["watchPartyConfig"]);
  config = data.watchPartyConfig || null;
}

function status(extra = {}) {
  chrome.runtime.sendMessage({
    type: "STATUS",
    status: socket?.readyState === WebSocket.OPEN ? "connected" : "disconnected",
    role,
    room: config?.room || "",
    ...extra
  }).catch(() => {});
}

function send(data) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

function sendToPlayerTab(tabId, message) {
  if (typeof tabId !== "number") return;
  // Omitting frameId sends to the content scripts in every frame of the selected movie tab.
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function disconnect(manual = true) {
  clearTimeout(reconnectTimer);
  clearInterval(keepAliveTimer);
  keepAliveTimer = null;
  reconnectTimer = null;
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  role = "offline";
  if (manual) config = null;
  status();
}

async function connect() {
  await loadConfig();
  clearTimeout(reconnectTimer);
  if (!config?.server || !config?.room) return;

  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  role = "offline";

  try {
    socket = new WebSocket(config.server);
  } catch {
    status({ error: "Не удалось создать WebSocket-соединение" });
    return;
  }

  socket.onopen = () => {
    send({ type: "join", room: config.room, name: config.name || "Гость" });
  };
  socket.onmessage = event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.type === "welcome") {
      clearInterval(keepAliveTimer);
      // Render Free keeps an instance awake while it receives WebSocket messages.
      keepAliveTimer = setInterval(() => send({ type: "heartbeat", at: Date.now() }), 25000);
      role = msg.role;
      hostTabId = null;
      playerTabId = null;
      lastRemoteState = null;
      status({ members: msg.members });
    } else if (msg.type === "role") {
      role = msg.role;
      hostTabId = null;
      playerTabId = null;
      lastRemoteState = null;
      status();
    } else if (msg.type === "sync") {
      lastRemoteState = msg.state;
      sendToPlayerTab(playerTabId, { type: "WATCH_PARTY_APPLY", state: msg.state });
    } else if (msg.type === "notice") {
      status({ notice: msg.text });
    } else if (msg.type === "error") {
      status({ error: msg.message });
    }
  };
  socket.onclose = () => {
    clearInterval(keepAliveTimer);
    keepAliveTimer = null;
    socket = null;
    role = "offline";
    status({ notice: "Соединение потеряно. Повторная попытка через 3 секунды…" });
    reconnectTimer = setTimeout(connect, 3000);
  };
  socket.onerror = () => status({ error: "Ошибка соединения с сервером" });
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg?.type === "CONNECT") {
    chrome.storage.local.set({ watchPartyConfig: msg.config }).then(() => connect());
    respond({ ok: true });
    return true;
  }

  if (msg?.type === "JOIN_INVITE") {
    const inviteConfig = msg.config;
    if (!inviteConfig?.server || !inviteConfig?.room) {
      respond({ ok: false, error: "В ссылке нет адреса сервера или кода комнаты." });
      return true;
    }
    config = inviteConfig;
    chrome.storage.local.set({ watchPartyConfig: inviteConfig }).then(() => connect());
    respond({ ok: true });
    return true;
  }

  if (msg?.type === "DISCONNECT") {
    disconnect(true);
    chrome.storage.local.remove("watchPartyConfig");
    respond({ ok: true });
    return true;
  }

  if (msg?.type === "GET_STATUS") {
    respond({
      status: socket?.readyState === WebSocket.OPEN ? "connected" : "disconnected",
      role,
      room: config?.room || ""
    });
    return true;
  }

  if (msg?.type === "PLAYER_READY" && typeof sender.tab?.id === "number") {
    if (role === "host") {
      hostTabId = sender.tab.id;
    } else if (role === "guest") {
      playerTabId = sender.tab.id;
      if (lastRemoteState) {
        sendToPlayerTab(playerTabId, { type: "WATCH_PARTY_APPLY", state: lastRemoteState });
      }
    }
  }

  if (msg?.type === "PLAYER_EVENT" && role === "host") {
    if (typeof sender.tab?.id === "number") hostTabId = sender.tab.id;
    send({ type: "command", state: msg.state });
  }
});

chrome.runtime.onStartup.addListener(() => connect());
chrome.runtime.onInstalled.addListener(() => connect());
loadConfig().then(() => { if (config) connect(); });
