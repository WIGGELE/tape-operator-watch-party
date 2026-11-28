const $ = id => document.getElementById(id);
const statusBox = $("status");

function makeInviteLink() {
  const serverText = $("server").value.trim();
  const room = $("room").value.trim().toUpperCase();
  if (!serverText || !room) return "";
  try {
    const ws = new URL(serverText);
    if (!["ws:", "wss:"].includes(ws.protocol)) return "";
    const pageProtocol = ws.protocol === "wss:" ? "https:" : "http:";
    const page = new URL("/join", `${pageProtocol}//${ws.host}`);
    page.searchParams.set("room", room);
    page.searchParams.set("server", ws.href);
    return page.href;
  } catch {
    return "";
  }
}

function updateInvite() {
  $("invite").value = makeInviteLink();
}

chrome.storage.local.get(["watchPartyConfig"]).then(({watchPartyConfig:c}) => {
  if (!c) return;
  $("server").value = c.server || "ws://localhost:3000";
  $("room").value = c.room || "";
  $("name").value = c.name || "";
  updateInvite();
});

$("server").addEventListener("input", updateInvite);
$("room").addEventListener("input", updateInvite);

$("generate").addEventListener("click", () => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i=0;i<6;i++) code += alphabet[Math.floor(Math.random()*alphabet.length)];
  $("room").value = code;
  updateInvite();
  statusBox.textContent = "Комната создана. Подключись к ней и отправь другу ссылку-приглашение.";
});

$("connect").addEventListener("click", async () => {
  const config = {
    server: $("server").value.trim(),
    room: $("room").value.trim().toUpperCase(),
    name: $("name").value.trim() || "Гость"
  };
  if (!/^wss?:\/\//i.test(config.server) || !/^[A-Z0-9]{4,10}$/.test(config.room)) {
    statusBox.textContent = "Укажи корректный адрес WebSocket-сервера и код комнаты.";
    return;
  }
  await chrome.runtime.sendMessage({type:"CONNECT", config});
  updateInvite();
  statusBox.textContent = "Подключаемся…";
});

$("copy").addEventListener("click", async () => {
  const link = $("invite").value || makeInviteLink();
  if (!link) {
    statusBox.textContent = "Сначала укажи сервер и создай код комнаты.";
    return;
  }
  try {
    await navigator.clipboard.writeText(link);
    statusBox.textContent = "Ссылка-приглашение скопирована. Отправь её другу.";
  } catch {
    $("invite").focus();
    $("invite").select();
    statusBox.textContent = "Выделил ссылку — скопируй её сочетанием Ctrl+C.";
  }
});

$("disconnect").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({type:"DISCONNECT"});
  statusBox.textContent = "Отключено.";
});

function refresh() {
  chrome.runtime.sendMessage({type:"GET_STATUS"}, response => {
    if (chrome.runtime.lastError || !response) return;
    statusBox.textContent = response.status === "connected"
      ? `Подключено · ${response.role === "host" ? "ведущий" : "гость"} · комната ${response.room}`
      : "Не подключено";
  });
}

chrome.runtime.onMessage.addListener(message => {
  if (message?.type === "STATUS") {
    statusBox.textContent = message.status === "connected"
      ? `Подключено · ${message.role === "host" ? "ведущий" : "гость"} · комната ${message.room}`
      : "Не подключено";
    if (message.notice) statusBox.textContent += `\n${message.notice}`;
    if (message.error) statusBox.textContent += `\n${message.error}`;
  }
});

refresh();
setInterval(refresh, 1200);
