'use strict';
/**
 * NEXO · servidor
 * HTTP (estáticos, subida/descarga de archivos) + WebSocket (tiempo real).
 * Todo vive en memoria: sin base de datos, sin cuentas, sin registros en disco.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MB = 1024 * 1024;
const L = {
  name: 20, group: 40, text: 2000, history: 500, users: 50, graceUser: 6000, graceRoom: 30000,
  file: (+process.env.MAX_FILE_MB || 12) * MB,        // por archivo
  roomFiles: (+process.env.MAX_ROOM_MB || 80) * MB,   // por sala
  totalFiles: (+process.env.MAX_TOTAL_MB || 300) * MB, // global (memoria del servidor)
  groupImg: 1 * MB, pinned: 5, pollOpts: 8, pollQ: 200, optLen: 80, reactKinds: 12, reports: 50,
};
const THEMES = ['nexo', 'aurora', 'sunset', 'ocean', 'rose', 'mono'];
const DURATIONS = [0, 3600e3, 6 * 3600e3, 24 * 3600e3, 72 * 3600e3]; // 0 = hasta que se vacíe
const REASONS = ['spam', 'abuso', 'acoso', 'otro'];
const EMOJI_RE = /^\p{Extended_Pictographic}(\u200d\p{Extended_Pictographic}|\ufe0f|\p{Emoji_Modifier})*$/u;

/** @type {Map<string, Room>} */
const rooms = new Map();
const closedRooms = new Set();

/* ------------------------------------------------------------------ utilidades */
const uid = () => crypto.randomBytes(8).toString('hex');
const BAD = /[\u202a-\u202e\u2066-\u2069\u200b\ufeff]/g; // controles bidi / invisibles (suplantación)
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(BAD, '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(BAD, '').trim().slice(0, L.text);
const isEmoji = (s) => typeof s === 'string' && s.length <= 16 && EMOJI_RE.test(s);

// límites de ritmo en memoria (por IP / usuario). Las IP no se guardan más allá de la ventana.
const hits = new Map();
function bump(key, windowMs) {
  const n = Date.now(); let h = hits.get(key);
  if (!h || h.r < n) { h = { c: 0, r: n + windowMs }; hits.set(key, h); }
  return ++h.c;
}
const peek = (key) => { const h = hits.get(key); return h && h.r > Date.now() ? h.c : 0; };
setInterval(() => { const n = Date.now(); for (const [k, h] of hits) if (h.r < n) hits.delete(k); }, 60000).unref();

function ipOf(req) {
  const h = req.headers;
  return String(h['cf-connecting-ip'] || (h['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
}
const ipHash = (room, ip) => crypto.createHash('sha256').update(room.salt + ip).digest('hex').slice(0, 16);

const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), geolocation=(), microphone=(self)',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; manifest-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const kindOf = (m) =>
  /^image\/(png|jpeg|gif|webp|avif)$/.test(m) ? 'image' :
  /^video\/(mp4|webm|quicktime|ogg)$/.test(m) ? 'video' :
  /^audio\/(webm|ogg|mp4|mpeg|wav|aac|x-m4a|m4a|mp3)$/.test(m) ? 'audio' : 'file';

/* ------------------------------------------------------------------ archivos en memoria */
/** id -> { id, room, uid, buf, mime, kind, name, size, purpose, used, ts } */
const files = new Map();
let totalBytes = 0;
function dropFile(id) {
  const f = files.get(id); if (!f) return;
  files.delete(id); totalBytes -= f.size; f.room.bytes -= f.size; f.room.files.delete(id);
}
setInterval(() => { // subidas que nunca se adjuntaron
  const n = Date.now(); for (const f of [...files.values()]) if (!f.used && n - f.ts > 180000) dropFile(f.id);
}, 30000).unref();

function handleUpload(req, res, url) {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC }); res.end(JSON.stringify(obj)); };
  const room = rooms.get(String(req.headers['x-code'] || ''));
  const user = room && room.users.get(String(req.headers['x-token'] || ''));
  if (!user) { req.resume(); return json(403, { error: 'No autorizado.' }); }
  if (room.isMuted(user)) { req.resume(); return json(403, { error: 'Estás silenciado.' }); }
  if (bump('up:' + user.id, 60000) > 12) { req.resume(); return json(429, { error: 'Demasiadas subidas. Espera un momento.' }); }
  const purpose = req.headers['x-purpose'] === 'group' ? 'group' : 'msg';
  if (purpose === 'group' && !room.isAdmin(user)) { req.resume(); return json(403, { error: 'Solo administradores.' }); }
  const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const kind = kindOf(mime);
  const limit = purpose === 'group' ? L.groupImg : L.file;
  if (purpose === 'group' && kind !== 'image') { req.resume(); return json(400, { error: 'La imagen del grupo debe ser una imagen.' }); }
  const declared = +req.headers['content-length'] || 0;
  if (declared > limit) { req.resume(); return json(413, { error: `Archivo demasiado grande (máx. ${Math.round(limit / MB)} MB).` }); }
  if (totalBytes + declared > L.totalFiles || room.bytes + declared > L.roomFiles) { req.resume(); return json(507, { error: 'La sala ha alcanzado su límite de almacenamiento.' }); }

  const chunks = []; let size = 0, aborted = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > limit && !aborted) { aborted = true; json(413, { error: `Archivo demasiado grande (máx. ${Math.round(limit / MB)} MB).` }); req.destroy(); return; }
    if (!aborted) chunks.push(c);
  });
  req.on('end', () => {
    if (aborted) return;
    if (!size) return json(400, { error: 'Archivo vacío.' });
    if (!rooms.has(room.code) || totalBytes + size > L.totalFiles || room.bytes + size > L.roomFiles) return json(507, { error: 'Sin espacio disponible.' });
    let name = 'archivo';
    try { name = clean(decodeURIComponent(String(req.headers['x-filename'] || 'archivo')), 100) || 'archivo'; } catch {}
    const f = { id: crypto.randomBytes(16).toString('hex'), room, uid: user.id, buf: Buffer.concat(chunks), mime, kind, name, size, purpose, used: false, ts: Date.now() };
    files.set(f.id, f); totalBytes += size; room.bytes += size; room.files.add(f.id);
    json(200, { id: f.id, kind, name, size, mime });
  });
  req.on('error', () => {});
}

function serveFile(req, res, id, dl) {
  const f = files.get(id);
  if (!f) { res.writeHead(404, SEC); return res.end(); }
  const media = f.kind !== 'file' && !dl;
  const headers = {
    ...SEC,
    'Content-Type': f.kind === 'file' ? 'application/octet-stream' : f.mime,
    'Content-Disposition': `${media ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? +m[1] : Math.max(0, f.size - +m[2]);
    let end = m[1] && m[2] ? Math.min(+m[2], f.size - 1) : f.size - 1;
    if (start > end || start >= f.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${f.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${f.size}`, 'Content-Length': end - start + 1 });
    return res.end(f.buf.subarray(start, end + 1));
  }
  res.writeHead(200, { ...headers, 'Content-Length': f.size });
  res.end(f.buf);
}

/* ------------------------------------------------------------------ HTTP */
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (req.method === 'POST' && p === '/upload') return handleUpload(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SEC); return res.end(); }

  if (p.startsWith('/f/')) return serveFile(req, res, p.slice(3), url.searchParams.has('dl'));

  if (p.startsWith('/api/room/')) {
    const ip = ipOf(req);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC });
    if (peek('jf:' + ip) >= 8) return res.end(JSON.stringify({ status: 'rate' }));
    const code = p.split('/').pop();
    const room = rooms.get(code);
    if (!room) bump('jf:' + ip, 60000);
    return res.end(JSON.stringify({
      status: room ? (room.locked ? 'locked' : 'open') : closedRooms.has(code) ? 'closed' : 'missing',
      users: room ? room.onlineCount() : 0,
    }));
  }

  let file = p === '/' ? '/index.html' : decodeURIComponent(p);
  file = path.normalize(path.join(PUBLIC, file));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403, SEC); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain', ...SEC }); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC });
    res.end(data);
  });
});

/* ------------------------------------------------------------------ Salas */
class Room {
  constructor(code, name, duration) {
    this.code = code; this.name = name; this.image = ''; this.theme = 'nexo'; this.locked = false;
    this.users = new Map();       // token -> usuario
    this.messages = []; this.byId = new Map(); this.pinned = []; this.reports = [];
    this.ownerToken = null; this.banT = new Set(); this.banIp = new Set();
    this.salt = crypto.randomBytes(8).toString('hex');
    this.expiresAt = duration ? Date.now() + duration : 0; this.warned = false;
    this.destroyTimer = null; this.files = new Set(); this.bytes = 0;
  }
  isAdmin(u) { return u.role === 'owner' || u.role === 'admin'; }
  isMuted(u) { return !!u.muted || (u.mutedUntil || 0) > Date.now(); }
  owner() { return this.users.get(this.ownerToken); }
  onlineCount() { let n = 0; for (const u of this.users.values()) if (u.ws) n++; return n; }
  state() {
    const o = this.owner();
    return { name: this.name, image: this.image, theme: this.theme, locked: this.locked, expiresAt: this.expiresAt, pinned: this.pinned, ownerId: o ? o.id : null };
  }
  usersList() {
    return [...this.users.values()].map((u) => ({ id: u.id, name: u.name, online: !!u.ws, role: u.role, muted: this.isMuted(u), av: u.av }));
  }
  broadcast(obj, exceptToken, only) {
    const data = JSON.stringify(obj);
    for (const [t, u] of this.users) {
      if (!u.ws || t === exceptToken || u.ws.readyState !== 1) continue;
      if (only && !only(u)) continue;
      u.ws.send(data);
    }
  }
  toAdmins(obj) { this.broadcast(obj, null, (u) => this.isAdmin(u)); }
  sendUsers() { this.broadcast({ type: 'users', users: this.usersList() }); }
  sendRoom() { this.broadcast({ type: 'room', room: this.state() }); }
  sendTyping() {
    const names = [...this.users.values()].filter((u) => u.typing && u.ws).map((u) => ({ id: u.id, name: u.name }));
    this.broadcast({ type: 'typing', users: names });
  }
  push(msg) {
    this.messages.push(msg); this.byId.set(msg.id, msg);
    while (this.messages.length > L.history) {
      const old = this.messages.shift(); this.byId.delete(old.id);
      if (old.att) dropFile(old.att.id);
      const i = this.pinned.indexOf(old.id); if (i >= 0) { this.pinned.splice(i, 1); this.sendRoom(); }
    }
    this.broadcast({ type: 'message', message: msg });
  }
  update(msg) { this.broadcast({ type: 'msgupdate', message: msg }); }
  system(text) { this.push({ id: uid(), system: true, text, ts: Date.now() }); }
  scheduleDestroy() {
    clearTimeout(this.destroyTimer);
    if (this.onlineCount() === 0) {
      this.destroyTimer = setTimeout(() => { if (this.onlineCount() === 0) this.destroy('empty'); }, L.graceRoom);
    }
  }
  destroy(reason) {
    clearTimeout(this.destroyTimer);
    const data = JSON.stringify({ type: 'closed', reason });
    for (const u of this.users.values()) {
      clearTimeout(u.timer);
      if (u.ws) { try { u.ws.send(data); } catch {} u.ws.ctx = null; u.ws.close(); u.ws = null; }
    }
    for (const id of [...this.files]) dropFile(id);
    rooms.delete(this.code); closedRooms.add(this.code);
    if (closedRooms.size > 5000) closedRooms.delete(closedRooms.values().next().value);
  }
  transferOwner() {
    const list = [...this.users.entries()];
    const next = list.find(([, u]) => u.role === 'admin' && u.ws) || list.find(([, u]) => u.ws) || list[0];
    if (!next) return;
    this.ownerToken = next[0]; next[1].role = 'owner';
    this.system(`${next[1].name} es ahora el propietario de la sala`);
  }
}

// caducidad de salas
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (!room.expiresAt) continue;
    const left = room.expiresAt - now;
    if (left <= 0) room.destroy('expired');
    else if (left <= 5 * 60000 && !room.warned) { room.warned = true; room.system('⏳ La sala se cerrará en menos de 5 minutos'); }
  }
}, 15000).unref();

function newCode() {
  for (let i = 0; i < 1000; i++) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    if (!rooms.has(code)) { closedRooms.delete(code); return code; }
  }
  throw new Error('no-code');
}

const send = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
const fail = (ws, code, message) => send(ws, { type: 'error', code, message });
const notice = (ws, text) => send(ws, { type: 'notice', text });
const validAv = (a) => a && isEmoji(a.e) && Number.isInteger(a.h) && a.h >= 0 && a.h < 360 ? { e: a.e, h: a.h } : null;
const POOL = ['🦊', '🐼', '🐸', '🦉', '🐙', '🦄', '🐯', '🐧', '🦋', '🐳', '🐲', '🦁', '🐨', '🦖', '👾', '🤖', '🌵', '🍉', '🍕', '🚀'];
const randomAv = () => ({ e: POOL[crypto.randomInt(POOL.length)], h: crypto.randomInt(360) });

function uniqueName(room, name, selfId) {
  const taken = (n) => [...room.users.values()].some((u) => u.id !== selfId && u.name.toLowerCase() === n.toLowerCase());
  if (!taken(name)) return name;
  for (let i = 2; i < 100; i++) { const n = `${name.slice(0, L.name - 3)} ${i}`; if (!taken(n)) return n; }
  return name.slice(0, L.name - 4) + ' ' + uid().slice(0, 3);
}

function enter(ws, room, token, name, av) {
  let u = room.users.get(token);
  if (u) { // reconexión (recarga o corte de red)
    clearTimeout(u.timer);
    if (u.ws && u.ws !== ws) { u.ws.ctx = null; u.ws.close(); }
    u.ws = ws; u.ip = ws.ip;
  } else {
    if (room.banT.has(token) || room.banIp.has(ipHash(room, ws.ip))) return fail(ws, 'banned', 'Has sido expulsado de esta sala.');
    if (room.locked) return fail(ws, 'locked', 'La sala está bloqueada: no admite nuevos participantes.');
    if (room.users.size >= L.users) return fail(ws, 'full', 'La sala está llena.');
    name = uniqueName(room, name);
    u = { id: uid(), name, ws, ip: ws.ip, timer: null, typing: false, role: 'member', muted: false, mutedUntil: 0, av: validAv(av) || randomAv(), win: [], strikes: 0 };
    room.users.set(token, u);
    if (!room.ownerToken) { room.ownerToken = token; u.role = 'owner'; }
    room.system(`${name} se ha unido al chat`);
  }
  clearTimeout(room.destroyTimer);
  ws.ctx = { room, token };
  send(ws, { type: 'joined', code: room.code, token, me: { id: u.id, name: u.name }, users: room.usersList(), messages: room.messages, room: room.state(), reports: room.isAdmin(u) ? room.reports : [], limits: { file: L.file } });
  room.broadcast({ type: 'users', users: room.usersList() }, token);
}

function leave(ws, explicit) {
  const ctx = ws.ctx; if (!ctx) return;
  const { room, token } = ctx; ws.ctx = null;
  const u = room.users.get(token); if (!u || u.ws !== ws) return;
  u.ws = null; u.typing = false;
  const finish = () => {
    if (room.users.get(token) !== u) return;
    removeUser(room, token, `${u.name} ha salido del chat`);
  };
  if (explicit) finish();
  else { room.sendUsers(); room.sendTyping(); u.timer = setTimeout(finish, L.graceUser); }
}

function removeUser(room, token, text) {
  const u = room.users.get(token); if (!u) return;
  clearTimeout(u.timer); room.users.delete(token);
  if (token === room.ownerToken) { room.ownerToken = null; room.transferOwner(); }
  if (text) room.system(text);
  room.sendUsers(); room.sendTyping(); room.sendRoom(); room.scheduleDestroy();
}

function snippet(m) {
  if (m.poll) return '📊 ' + m.poll.q.slice(0, 80);
  if (m.att) {
    const tag = { image: '📷 Foto', video: '🎥 Vídeo', audio: '🎤 Nota de voz', file: '📎 ' + m.att.name }[m.att.kind];
    return m.text ? `${tag} · ${m.text.slice(0, 60)}` : tag;
  }
  return m.text.slice(0, 90);
}

function findMentions(room, text, selfId) {
  if (!text.includes('@')) return [];
  const low = text.toLowerCase(), out = [];
  for (const u of room.users.values()) {
    if (u.id === selfId) continue;
    const tag = '@' + u.name.toLowerCase();
    let i = low.indexOf(tag);
    while (i !== -1) {
      const before = i === 0 || /[\s(¿¡]/.test(low[i - 1]), after = low[i + tag.length];
      if (before && (after === undefined || /[\s.,;:!?)]/.test(after))) { out.push({ id: u.id, name: u.name }); break; }
      i = low.indexOf(tag, i + 1);
    }
  }
  return out;
}

// antispam por usuario: 6 mensajes / 8 s; 3 avisos => silencio automático de 60 s
function spamOk(room, u, ws) {
  const now = Date.now();
  u.win = u.win.filter((t) => now - t < 8000);
  if (u.win.length >= 6) {
    u.strikes++;
    if (u.strikes >= 3) {
      u.strikes = 0; u.mutedUntil = now + 60000; notice(ws, 'Has sido silenciado 60 s por enviar demasiado rápido.');
      room.sendUsers(); setTimeout(() => room.sendUsers(), 60500).unref();
    } else notice(ws, 'Vas demasiado rápido. Espera un momento.');
    return false;
  }
  u.win.push(now); return true;
}

function consumeFile(room, u, id, purpose) {
  const f = files.get(id);
  if (!f || f.room !== room || f.uid !== u.id || f.used || f.purpose !== purpose) return null;
  f.used = true; return f;
}

/* ------------------------------------------------------------------ WebSocket */
const wss = new WebSocketServer({
  server, maxPayload: 16 * 1024,
  verifyClient: ({ origin, req }) => { // evita el secuestro de WebSocket desde otros sitios
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  },
});
const ipConns = new Map();

wss.on('connection', (ws, req) => {
  ws.ip = ipOf(req);
  const n = (ipConns.get(ws.ip) || 0) + 1; ipConns.set(ws.ip, n);
  if (n > 30) { ws.close(1013, 'Demasiadas conexiones'); }
  ws.alive = true; ws.ctx = null; ws.bucket = { n: 12, t: Date.now() };
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (raw) => {
    const now = Date.now();
    ws.bucket.n = Math.min(12, ws.bucket.n + (now - ws.bucket.t) / 150); ws.bucket.t = now;
    if (ws.bucket.n < 1) return; ws.bucket.n -= 1;
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    try { onMessage(ws, m); } catch (e) { console.error('handler', e.message); }
  });
  ws.on('close', () => { const c = (ipConns.get(ws.ip) || 1) - 1; c ? ipConns.set(ws.ip, c) : ipConns.delete(ws.ip); leave(ws, false); });
  ws.on('error', () => {});
});

function onMessage(ws, m) {
  if (m.type === 'ping') return send(ws, { type: 'pong' });
  const ctx = ws.ctx;

  if (m.type === 'create') {
    if (ctx) return;
    if (bump('mk:' + ws.ip, 600000) > 8) return fail(ws, 'rate', 'Has creado demasiadas salas. Inténtalo más tarde.');
    const name = clean(m.name, L.name);
    if (!name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
    const duration = DURATIONS.includes(m.duration) ? m.duration : 0;
    let code; try { code = newCode(); } catch { return fail(ws, 'server', 'No se pudo crear la sala.'); }
    const room = new Room(code, clean(m.group, L.group), duration); rooms.set(code, room);
    return enter(ws, room, uid() + uid(), name, m.av);
  }
  if (m.type === 'join') {
    if (ctx) return;
    if (peek('jf:' + ws.ip) >= 8) return fail(ws, 'rate', 'Demasiados intentos. Espera un minuto.');
    const code = String(m.code || '').replace(/\D/g, '');
    const name = clean(m.name, L.name);
    if (code.length !== 6) return fail(ws, 'code', 'El código debe tener 6 dígitos.');
    const room = rooms.get(code);
    if (!room) {
      bump('jf:' + ws.ip, 60000);
      const closed = closedRooms.has(code);
      return fail(ws, closed ? 'closed' : 'missing', closed ? 'Esta sala ya está cerrada.' : 'No existe ninguna sala con ese código.');
    }
    const token = typeof m.token === 'string' && room.users.has(m.token) ? m.token : uid() + uid();
    if (!room.users.has(token) && !name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
    return enter(ws, room, token, name, m.av);
  }
  if (!ctx) return;
  const { room, token } = ctx;
  const u = room.users.get(token); if (!u) return;
  const admin = room.isAdmin(u);

  switch (m.type) {
    case 'msg': {
      if (room.isMuted(u)) return notice(ws, 'Estás silenciado: no puedes enviar mensajes.');
      const text = cleanText(m.text);
      let att = null;
      if (m.att) {
        const f = consumeFile(room, u, String(m.att), 'msg');
        if (!f) return notice(ws, 'El archivo ya no está disponible. Vuelve a subirlo.');
        att = { id: f.id, kind: f.kind, name: f.name, size: f.size, mime: f.mime };
        if (f.kind === 'audio') att.dur = Math.max(0, Math.min(600, +m.dur || 0));
      }
      if (!text && !att) return;
      if (!spamOk(room, u, ws)) { if (att) dropFile(att.id); return; }
      if (!att && u.last === text && Date.now() - u.lastT < 4000) return; // duplicado
      u.last = text; u.lastT = Date.now();
      u.typing = false; room.sendTyping();
      let replyTo = null;
      const ref = m.replyTo && room.byId.get(String(m.replyTo));
      if (ref && !ref.system && !ref.deleted) replyTo = { id: ref.id, uid: ref.uid, name: ref.name, snippet: snippet(ref) };
      room.push({ id: uid(), uid: u.id, name: u.name, av: u.av, text, ts: Date.now(), att, replyTo, mentions: findMentions(room, text, u.id), reactions: {} });
      break;
    }
    case 'edit': {
      const msg = room.byId.get(String(m.id));
      if (!msg || msg.uid !== u.id || msg.deleted || msg.poll || room.isMuted(u)) return;
      const text = cleanText(m.text);
      if (!text && !msg.att) return;
      if (text === msg.text) return;
      msg.text = text; msg.edited = true; msg.mentions = findMentions(room, text, u.id);
      room.update(msg);
      break;
    }
    case 'del': {
      const msg = room.byId.get(String(m.id));
      if (!msg || msg.system || msg.deleted) return;
      if (msg.uid !== u.id && !admin) return;
      if (msg.att) dropFile(msg.att.id);
      Object.assign(msg, { deleted: true, delBy: msg.uid === u.id ? 'self' : 'admin', text: '', att: null, poll: null, reactions: {}, mentions: [], replyTo: null });
      const pi = room.pinned.indexOf(msg.id); if (pi >= 0) { room.pinned.splice(pi, 1); room.sendRoom(); }
      room.update(msg);
      for (const r of room.messages) if (r.replyTo && r.replyTo.id === msg.id) { r.replyTo.snippet = 'Mensaje eliminado'; room.update(r); }
      break;
    }
    case 'react': {
      const msg = room.byId.get(String(m.id));
      if (!msg || msg.deleted || msg.system || !isEmoji(m.emoji)) return;
      const arr = msg.reactions[m.emoji] || [];
      const i = arr.indexOf(u.id);
      if (i >= 0) arr.splice(i, 1);
      else { if (!msg.reactions[m.emoji] && Object.keys(msg.reactions).length >= L.reactKinds) return; arr.push(u.id); }
      if (arr.length) msg.reactions[m.emoji] = arr; else delete msg.reactions[m.emoji];
      room.update(msg);
      break;
    }
    case 'pin': {
      if (!admin) return;
      const msg = room.byId.get(String(m.id));
      if (!msg || msg.deleted || msg.system) return;
      const i = room.pinned.indexOf(msg.id);
      if (m.on && i < 0) { room.pinned.push(msg.id); if (room.pinned.length > L.pinned) room.pinned.shift(); }
      else if (!m.on && i >= 0) room.pinned.splice(i, 1);
      else return;
      room.sendRoom();
      break;
    }
    case 'poll': {
      if (room.isMuted(u)) return notice(ws, 'Estás silenciado.');
      const q = clean(m.q, L.pollQ);
      const opts = [...new Set((Array.isArray(m.opts) ? m.opts : []).map((o) => clean(o, L.optLen)).filter(Boolean))].slice(0, L.pollOpts);
      if (!q || opts.length < 2) return notice(ws, 'La encuesta necesita una pregunta y al menos 2 opciones.');
      if (!spamOk(room, u, ws)) return;
      room.push({ id: uid(), uid: u.id, name: u.name, av: u.av, text: '', ts: Date.now(), reactions: {}, mentions: [],
        poll: { q, multi: !!m.multi, closed: false, opts: opts.map((t) => ({ t, v: [] })) } });
      break;
    }
    case 'vote': {
      const msg = room.byId.get(String(m.id)); const p = msg && msg.poll;
      const idx = +m.idx;
      if (!p || p.closed || !Number.isInteger(idx) || !p.opts[idx]) return;
      const has = p.opts[idx].v.includes(u.id);
      if (!p.multi) for (const o of p.opts) o.v = o.v.filter((x) => x !== u.id);
      else if (has) p.opts[idx].v = p.opts[idx].v.filter((x) => x !== u.id);
      if (!has) p.opts[idx].v.push(u.id);
      room.update(msg);
      break;
    }
    case 'pollclose': {
      const msg = room.byId.get(String(m.id));
      if (!msg || !msg.poll || msg.poll.closed || (msg.uid !== u.id && !admin)) return;
      msg.poll.closed = true; room.update(msg);
      break;
    }
    case 'typing': {
      if (room.isMuted(u)) return;
      const on = !!m.on; if (u.typing === on) return;
      u.typing = on; room.sendTyping();
      break;
    }
    case 'rename': {
      const name = clean(m.name, L.name); if (!name || name === u.name) return;
      const un = uniqueName(room, name, u.id);
      if (un !== name) return notice(ws, 'Ese nombre ya está en uso en la sala.');
      if (bump('rn:' + u.id, 60000) > 4) return notice(ws, 'Cambias de nombre demasiado a menudo.');
      const old = u.name; u.name = name;
      send(ws, { type: 'renamed', me: { id: u.id, name } });
      room.system(`${old} ahora se llama ${name}`); room.sendUsers();
      break;
    }
    case 'avatar': {
      const av = validAv(m.av); if (!av) return;
      u.av = av; room.sendUsers();
      break;
    }
    case 'room': {
      if (!admin) return notice(ws, 'Solo los administradores pueden cambiar esto.');
      if (typeof m.name === 'string') {
        const name = clean(m.name, L.group);
        if (name !== room.name) { room.name = name; room.system(name ? `${u.name} ha renombrado el grupo a “${name}”` : `${u.name} ha quitado el nombre del grupo`); }
      }
      if (typeof m.image === 'string') {
        if (m.image === '') { if (room.image) dropFile(room.image); room.image = ''; }
        else {
          const f = consumeFile(room, u, m.image, 'group');
          if (f) { if (room.image) dropFile(room.image); room.image = f.id; }
        }
      }
      if (THEMES.includes(m.theme)) room.theme = m.theme;
      if (DURATIONS.includes(m.duration) && 'duration' in m) {
        room.expiresAt = m.duration ? Date.now() + m.duration : 0; room.warned = false;
        room.system(m.duration ? `${u.name} ha programado el cierre de la sala` : `${u.name} ha quitado el límite de duración`);
      }
      if (typeof m.locked === 'boolean' && m.locked !== room.locked) {
        room.locked = m.locked; room.system(m.locked ? '🔒 La sala está bloqueada: nadie nuevo puede entrar' : '🔓 La sala vuelve a admitir participantes');
      }
      room.sendRoom();
      break;
    }
    case 'admin': {
      const tu = [...room.users.entries()].find(([, x]) => x.id === m.uid);
      if (!tu || !admin) return;
      const [tt, t] = tu;
      if (t === u) return;
      const owner = u.role === 'owner';
      const canTouch = t.role !== 'owner' && (t.role === 'member' || owner); // un admin solo modera a miembros
      switch (m.act) {
        case 'promote': if (t.role === 'member') { t.role = 'admin'; room.system(`${t.name} ahora es administrador`); room.sendUsers(); } break;
        case 'demote': if (owner && t.role === 'admin') { t.role = 'member'; room.system(`${t.name} ya no es administrador`); room.sendUsers(); } break;
        case 'mute': if (canTouch) { t.muted = true; room.system(`${t.name} ha sido silenciado`); room.sendUsers(); } break;
        case 'unmute': if (canTouch) { t.muted = false; t.mutedUntil = 0; room.system(`${t.name} ya puede escribir`); room.sendUsers(); } break;
        case 'kick':
          if (!canTouch) break;
          room.banT.add(tt); room.banIp.add(ipHash(room, t.ip || ''));
          if (t.ws) { send(t.ws, { type: 'kicked' }); t.ws.ctx = null; t.ws.close(); t.ws = null; }
          removeUser(room, tt, `${t.name} ha sido expulsado`);
          break;
      }
      break;
    }
    case 'close': {
      if (u.role !== 'owner') return notice(ws, 'Solo el propietario puede cerrar la sala.');
      room.destroy('owner');
      break;
    }
    case 'report': {
      const t = [...room.users.values()].find((x) => x.id === m.uid);
      if (!t || t === u || !REASONS.includes(m.reason)) return;
      if (bump('rp:' + u.id, 60000) > 5) return notice(ws, 'Demasiadas denuncias seguidas.');
      const msg = m.mid && room.byId.get(String(m.mid));
      const r = { id: uid(), ts: Date.now(), by: { id: u.id, name: u.name }, target: { id: t.id, name: t.name }, reason: m.reason,
        note: clean(m.note, 200), snippet: msg && msg.uid === t.id ? snippet(msg) : '' };
      room.reports.push(r); if (room.reports.length > L.reports) room.reports.shift();
      room.toAdmins({ type: 'report', report: r });
      notice(ws, 'Denuncia enviada a los administradores.');
      break;
    }
    case 'leave': leave(ws, true); send(ws, { type: 'left' }); break;
  }
}

const hb = setInterval(() => {
  wss.clients.forEach((ws) => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); });
}, 25000);
wss.on('close', () => clearInterval(hb));

server.listen(PORT, () => console.log(`NEXO listo en http://localhost:${PORT}`));
