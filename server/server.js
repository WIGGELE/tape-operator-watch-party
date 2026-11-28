const http = require("http");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const rooms = new Map();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/join") {
    const roomCode = (url.searchParams.get("room") || "").toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(roomCode)) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Некорректная ссылка-приглашение.\n");
      return;
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    });
    res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Watch Party · Приглашение</title><style>body{margin:0;background:#151922;color:#eef2f8;font:16px system-ui;display:grid;min-height:100vh;place-items:center}.card{width:min(520px,calc(100% - 40px));padding:28px;box-sizing:border-box;background:#202938;border-radius:16px;text-align:center}h1{font-size:24px}code{font-size:28px;letter-spacing:5px;color:#9bbcff}p{color:#c2ccda;line-height:1.5}a{color:#9bbcff}</style></head><body><main class="card"><h1>🎬 Приглашение в Watch Party</h1><p>Код комнаты:</p><code>${roomCode}</code><p>Если расширение установлено, оно подключится автоматически. Если нет — установи его в Chrome и открой эту ссылку повторно.</p><p>Открой тот же фильм через Tape Operator.</p></main></body></html>`);
    return;
  }
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end("Tape Operator Watch Party relay is running.\n");
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
let globalSequence = 0;

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(room, data, except) {
  let recipients = 0;
  for (const client of room.clients) {
    if (client !== except && client.readyState === WebSocket.OPEN) {
      send(client, data);
      recipients += 1;
    }
  }
  return recipients;
}
function roomFor(code) {
  let room = rooms.get(code);
  if (!room) {
    room = { clients: new Set(), host: null, state: null, sequence: 0 };
    rooms.set(code, room);
  }
  return room;
}
function promote(room) {
  const next = room.clients.values().next().value || null;
  room.host = next;
  if (next) send(next, { type: "role", role: "host" });
  broadcast(room, { type: "notice", text: "Ведущий отключился; управление передано следующему участнику." }, next);
}

wss.on("connection", ws => {
  ws.isAlive = true;
  ws.on("pong", () => { ws.isAlive = true; });

  ws.on("message", raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === "heartbeat") {
      send(ws, { type: "heartbeat_ack", at: Date.now() });
      return;
    }

    if (msg.type === "join") {
      const code = String(msg.room || "").toUpperCase();
      if (!/^[A-Z0-9]{4,10}$/.test(code)) {
        send(ws, { type: "error", message: "Некорректный код комнаты." });
        return;
      }
      if (ws.room) return;
      const room = roomFor(code);
      if (room.clients.size >= 8) {
        send(ws, { type: "error", message: "В комнате максимум 8 участников." });
        return;
      }
      ws.room = code;
      ws.name = String(msg.name || "Гость").slice(0, 24);
      room.clients.add(ws);
      const isHost = !room.host;
      if (isHost) room.host = ws;
      send(ws, { type: "welcome", role: isHost ? "host" : "guest", members: room.clients.size });
      broadcast(room, { type: "notice", text: `${ws.name} присоединился.` }, ws);
      if (room.state) send(ws, { type: "sync", state: room.state, seq: room.sequence });
      return;
    }

    const room = ws.room && rooms.get(ws.room);
    if (!room) {
      send(ws, { type: "error", message: "Сначала войдите в комнату." });
      return;
    }
    if (msg.type !== "command") return;
    if (ws !== room.host) {
      send(ws, { type: "error", message: "Только ведущий может управлять воспроизведением." });
      return;
    }

    const state = msg.state || {};
    if (!Number.isFinite(state.time) || state.time < 0) {
      send(ws, { type: "error", message: "Получена некорректная позиция видео." });
      return;
    }

    room.sequence = ++globalSequence;
    room.state = {
      time: Math.min(state.time, 24 * 60 * 60),
      paused: Boolean(state.paused),
      rate: Number.isFinite(state.rate) ? Math.min(2, Math.max(0.25, state.rate)) : 1,
      serverTime: Date.now()
    };
    const recipients = broadcast(room, { type: "sync", state: room.state, seq: room.sequence }, ws);
    send(ws, { type: "command_ack", seq: room.sequence, recipients });
  });

  ws.on("close", () => {
    const room = ws.room && rooms.get(ws.room);
    if (!room) return;
    room.clients.delete(ws);
    if (room.host === ws) promote(room);
    if (room.clients.size === 0) rooms.delete(ws.room);
    else broadcast(room, { type: "notice", text: "Участник вышел." });
  });

  ws.on("error", error => console.error("WebSocket client error:", error.message));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
wss.on("close", () => clearInterval(heartbeat));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Watch Party relay listening on port ${PORT}`);
});
