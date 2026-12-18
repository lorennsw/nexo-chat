'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const LIMITS = { name: 20, text: 2000, history: 500, users: 50, graceUser: 6000, graceRoom: 30000 };

/** @type {Map<string, Room>} */
const rooms = new Map();
const closedRooms = new Set(); // códigos cerrados recientemente (para distinguir "cerrada" de "inexistente")

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/room/')) {
    const code = url.pathname.split('/').pop();
    const room = rooms.get(code);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      status: room ? 'open' : closedRooms.has(code) ? 'closed' : 'missing',
      users: room ? room.onlineCount() : 0,
    }));
  }
  let file = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  file = path.normalize(path.join(PUBLIC, file));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const uid = () => crypto.randomBytes(8).toString('hex');

class Room {
  constructor(code) {
    this.code = code;
    this.users = new Map(); // token -> { id, name, ws, timer, typing }
    this.messages = [];
    this.destroyTimer = null;
    this.created = Date.now();
  }
  onlineCount() { return [...this.users.values()].filter(u => u.ws).length; }
  publicUsers() {
    return [...this.users.values()].map(u => ({ id: u.id, name: u.name, online: !!u.ws }));
  }
  broadcast(obj, exceptToken) {
    const data = JSON.stringify(obj);
    for (const [t, u] of this.users) if (u.ws && t !== exceptToken && u.ws.readyState === 1) u.ws.send(data);
  }
  push(msg) {
    this.messages.push(msg);
    if (this.messages.length > LIMITS.history) this.messages.shift();
    this.broadcast({ type: 'message', message: msg });
  }
  system(text) {
    this.push({ id: uid(), system: true, text, ts: Date.now() });
  }
  sendUsers() { this.broadcast({ type: 'users', users: this.publicUsers() }); }
  sendTyping() {
    const names = [...this.users.values()].filter(u => u.typing && u.ws).map(u => ({ id: u.id, name: u.name }));
    this.broadcast({ type: 'typing', users: names });
  }
  scheduleDestroy() {
    clearTimeout(this.destroyTimer);
    if (this.onlineCount() === 0) {
      this.destroyTimer = setTimeout(() => {
        if (this.onlineCount() === 0) {
          rooms.delete(this.code); closedRooms.add(this.code);
          if (closedRooms.size > 5000) closedRooms.delete(closedRooms.values().next().value);
        }
      }, LIMITS.graceRoom);
    }
  }
}

function newCode() {
  for (let i = 0; i < 1000; i++) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    if (!rooms.has(code)) { closedRooms.delete(code); return code; }
  }
  throw new Error('no-code');
}

const send = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
const fail = (ws, code, message) => send(ws, { type: 'error', code, message });

function enter(ws, room, token, name) {
  let u = room.users.get(token);
  if (u) { // reconexión (recarga de página)
    clearTimeout(u.timer);
    if (u.ws && u.ws !== ws) { u.ws.ctx = null; u.ws.close(); }
    u.ws = ws; if (name) u.name = name;
  } else {
    if (room.users.size >= LIMITS.users) return fail(ws, 'full', 'La sala está llena.');
    u = { id: uid(), name, ws, timer: null, typing: false };
    room.users.set(token, u);
    room.system(`${name} se ha unido al chat`);
  }
  clearTimeout(room.destroyTimer);
  ws.ctx = { room, token };
  send(ws, { type: 'joined', code: room.code, token, me: { id: u.id, name: u.name }, users: room.publicUsers(), messages: room.messages });
  room.broadcast({ type: 'users', users: room.publicUsers() }, token);
}

function leave(ws, explicit) {
  const ctx = ws.ctx; if (!ctx) return;
  const { room, token } = ctx; ws.ctx = null;
  const u = room.users.get(token); if (!u || u.ws !== ws) return;
  u.ws = null; u.typing = false;
  const finish = () => {
    room.users.delete(token);
    room.system(`${u.name} ha salido del chat`);
    room.sendUsers(); room.sendTyping(); room.scheduleDestroy();
  };
  if (explicit) finish();
  else { room.sendUsers(); room.sendTyping(); u.timer = setTimeout(finish, LIMITS.graceUser); }
}

const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

wss.on('connection', (ws) => {
  ws.alive = true; ws.ctx = null; ws.bucket = { n: 10, t: Date.now() };
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (raw) => {
    // límite de ritmo: 10 ráfaga, 5 eventos/seg
    const now = Date.now();
    ws.bucket.n = Math.min(10, ws.bucket.n + (now - ws.bucket.t) / 200); ws.bucket.t = now;
    if (ws.bucket.n < 1) return; ws.bucket.n -= 1;

    let m; try { m = JSON.parse(raw); } catch { return; }
    const ctx = ws.ctx;
    switch (m.type) {
      case 'create': {
        if (ctx) return;
        const name = clean(m.name, LIMITS.name);
        if (!name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
        let code; try { code = newCode(); } catch { return fail(ws, 'server', 'No se pudo crear la sala.'); }
        const room = new Room(code); rooms.set(code, room);
        enter(ws, room, uid() + uid(), name);
        break;
      }
      case 'join': {
        if (ctx) return;
        const code = String(m.code || '').replace(/\D/g, '');
        const name = clean(m.name, LIMITS.name);
        if (code.length !== 6) return fail(ws, 'code', 'El código debe tener 6 dígitos.');
        const room = rooms.get(code);
        if (!room) return fail(ws, closedRooms.has(code) ? 'closed' : 'missing',
          closedRooms.has(code) ? 'Esta sala ya está cerrada.' : 'No existe ninguna sala con ese código.');
        const token = typeof m.token === 'string' && room.users.has(m.token) ? m.token : uid() + uid();
        if (!room.users.has(token) && !name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
        enter(ws, room, token, name);
        break;
      }
      case 'msg': {
        if (!ctx) return;
        const text = String(m.text ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, LIMITS.text);
        if (!text) return;
        const u = ctx.room.users.get(ctx.token);
        u.typing = false; ctx.room.sendTyping();
        ctx.room.push({ id: uid(), uid: u.id, name: u.name, text, ts: Date.now() });
        break;
      }
      case 'typing': {
        if (!ctx) return;
        const u = ctx.room.users.get(ctx.token);
        const on = !!m.on; if (u.typing === on) return;
        u.typing = on; ctx.room.sendTyping();
        break;
      }
      case 'rename': {
        if (!ctx) return;
        const name = clean(m.name, LIMITS.name); if (!name) return;
        const u = ctx.room.users.get(ctx.token); if (u.name === name) return;
        const old = u.name; u.name = name;
        send(ws, { type: 'renamed', me: { id: u.id, name } });
        ctx.room.system(`${old} ahora se llama ${name}`);
        ctx.room.sendUsers();
        break;
      }
      case 'leave': leave(ws, true); send(ws, { type: 'left' }); break;
    }
  });
  ws.on('close', () => leave(ws, false));
  ws.on('error', () => {});
});

const hb = setInterval(() => {
  wss.clients.forEach((ws) => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); });
}, 25000);
wss.on('close', () => clearInterval(hb));

server.listen(PORT, () => console.log(`Chat listo en http://localhost:${PORT}`));
