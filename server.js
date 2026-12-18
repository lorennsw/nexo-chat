'use strict';
/**
 * NEXO · servidor
 * HTTP (estáticos, subida/descarga de archivos) + WebSocket (tiempo real).
 * Por defecto todo vive en memoria. Con DATABASE_URL (Neon/Postgres) las salas "permanentes"
 * se guardan en la base de datos y sobreviven a reinicios.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MB = 1024 * 1024;
const L = {
  name: 20, group: 40, text: 2000, history: 500, users: 50, graceUser: 6000, graceRoom: 30000,
  file: (+process.env.MAX_FILE_MB || 12) * MB,                 // por archivo (salas temporales)
  roomFiles: (+process.env.MAX_ROOM_MB || 80) * MB,            // por sala, en memoria
  totalFiles: (+process.env.MAX_TOTAL_MB || 300) * MB,         // global, en memoria
  persistFile: (+process.env.PERSIST_FILE_MB || 0) * MB,       // por archivo en salas permanentes (0 = automático: 25 MB con R2, 5 MB en Postgres)
  persistRoom: (+process.env.PERSIST_ROOM_MB || 0) * MB,       // archivos guardados por sala permanente (0 = automático: 1 GB con R2, 40 MB en Postgres)
  groupImg: 1 * MB, pinned: 5, pollOpts: 8, pollQ: 200, optLen: 80, reactKinds: 12, reports: 50, olderPage: 50,
};
const THEMES = ['nexo', 'aurora', 'sunset', 'ocean', 'rose', 'mono'];
const DURATIONS = [0, 3600e3, 6 * 3600e3, 24 * 3600e3, 72 * 3600e3]; // 0 = hasta que se vacíe
const REASONS = ['spam', 'abuso', 'acoso', 'otro'];
const EMOJI_RE = /^\p{Extended_Pictographic}(\u200d\p{Extended_Pictographic}|\ufe0f|\p{Emoji_Modifier})*$/u;

let DB_READY = false;
/** @type {Map<string, Room>} */
const rooms = new Map();
const closedRooms = new Set();
const logErr = (what) => (e) => console.error(`[${what}]`, e && e.message);

/* ------------------------------------------------------------------ utilidades */
const uid = () => crypto.randomBytes(8).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const tk = (token) => sha(String(token)).slice(0, 32); // el servidor nunca guarda tokens en claro
const BAD = /[\u202a-\u202e\u2066-\u2069\u200b\ufeff]/g;
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(BAD, '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (s) => String(s ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(BAD, '').trim().slice(0, L.text);
const isEmoji = (s) => typeof s === 'string' && s.length <= 16 && EMOJI_RE.test(s);

// contraseñas de sala (scrypt con sal) y claves de recuperación
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 32, (e, k) => (e ? rej(e) : res(k))));
async function hashPass(pw) { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + (await scrypt(pw, salt)).toString('hex'); }
async function checkPass(pw, stored) {
  const [s, k] = String(stored).split(':'); if (!s || !k) return false;
  const d = await scrypt(String(pw), Buffer.from(s, 'hex')), e = Buffer.from(k, 'hex');
  return d.length === e.length && crypto.timingSafeEqual(d, e);
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function newRecoveryKey() {
  const raw = Array.from(crypto.randomBytes(20), (b) => B32[b % 32]).join('');
  return raw.match(/.{4}/g).join('-');
}
const keyHash = (k) => sha('nexo-recovery:' + String(k).toUpperCase().replace(/[^A-Z2-7]/g, ''));
const keyOk = (k, h) => { if (!h || typeof k !== 'string') return false; const a = Buffer.from(keyHash(k)), b = Buffer.from(h); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const passValid = (p, persistent) => typeof p === 'string' && p.length >= (persistent ? 6 : 4) && p.length <= 64;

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
  'Permissions-Policy': 'camera=(self), geolocation=(), microphone=(self)',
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

/* ------------------------------------------------------------------ archivos */
/** id -> { id, room, uid, buf|null, inMem, stored, mime, kind, name, size, purpose, used, ts } */
const files = new Map();
let totalBytes = 0;
function release(f) { if (f.inMem) { f.inMem = false; totalBytes -= f.size; f.room.bytes -= f.size; } f.buf = null; }
function dropFile(id, room) {
  const f = files.get(id); room = room || (f && f.room);
  if (f) { release(f); files.delete(id); f.room.files.delete(id); }
  if (room && room.persistent && DB_READY) db.delFile(id).catch(logErr('db'));
}
setInterval(() => { const n = Date.now(); for (const f of [...files.values()]) if (!f.used && n - f.ts > 180000) dropFile(f.id); }, 30000).unref();

const jsonRes = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC }); res.end(JSON.stringify(obj)); };
const persistFile = () => L.persistFile || (db.filesBackend() !== 'postgres' ? 25 : 5) * MB;
const persistRoom = () => L.persistRoom || (db.filesBackend() !== 'postgres' ? 1024 : 40) * MB;
const fileLimit = (room, purpose) => (purpose === 'group' ? L.groupImg : room.persistent ? persistFile() : L.file);

function handleUpload(req, res) {
  const room = rooms.get(String(req.headers['x-code'] || ''));
  const user = room && room.users.get(tk(req.headers['x-token'] || ''));
  const bail = (code, obj) => { req.resume(); return jsonRes(res, code, obj); };
  if (!user) return bail(403, { error: 'No autorizado.' });
  if (room.isMuted(user)) return bail(403, { error: 'Estás silenciado.' });
  if (bump('up:' + user.id, 60000) > 12) return bail(429, { error: 'Demasiadas subidas. Espera un momento.' });
  const purpose = req.headers['x-purpose'] === 'group' ? 'group' : 'msg';
  if (purpose === 'group' && !room.isAdmin(user)) return bail(403, { error: 'Solo administradores.' });
  const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const kind = kindOf(mime);
  const limit = fileLimit(room, purpose);
  if (purpose === 'group' && kind !== 'image') return bail(400, { error: 'La imagen del grupo debe ser una imagen.' });
  const declared = +req.headers['content-length'] || 0;
  if (declared > limit) return bail(413, { error: `Archivo demasiado grande (máx. ${Math.round(limit / MB)} MB).` });
  if (totalBytes + declared > L.totalFiles || room.bytes + declared > L.roomFiles) return bail(507, { error: 'La sala ha alcanzado su límite de almacenamiento.' });

  const chunks = []; let size = 0, aborted = false;
  req.on('data', (c) => {
    size += c.length;
    if (size > limit && !aborted) { aborted = true; jsonRes(res, 413, { error: `Archivo demasiado grande (máx. ${Math.round(limit / MB)} MB).` }); req.destroy(); return; }
    if (!aborted) chunks.push(c);
  });
  req.on('end', async () => {
    if (aborted) return;
    if (!size) return jsonRes(res, 400, { error: 'Archivo vacío.' });
    if (!rooms.has(room.code) || totalBytes + size > L.totalFiles || room.bytes + size > L.roomFiles) return jsonRes(res, 507, { error: 'Sin espacio disponible.' });
    let name = 'archivo';
    try { name = clean(decodeURIComponent(String(req.headers['x-filename'] || 'archivo')), 100) || 'archivo'; } catch {}
    const f = { id: crypto.randomBytes(16).toString('hex'), room, uid: user.id, buf: Buffer.concat(chunks), inMem: true, stored: false, mime, kind, name, size, purpose, used: false, ts: Date.now() };
    try {
      if (room.persistent && DB_READY) { // sala permanente: los bytes van a la base de datos
        if ((await db.roomStoredBytes(room.code)) + size > persistRoom()) return jsonRes(res, 507, { error: 'La sala permanente ha alcanzado su límite de archivos guardados.' });
        await db.putFile(room.code, f); f.stored = true;
      }
    } catch (e) { logErr('db')(e); return jsonRes(res, 500, { error: 'No se pudo guardar el archivo.' }); }
    files.set(f.id, f); room.files.add(f.id);
    if (f.stored) f.buf = null; else { totalBytes += size; room.bytes += size; }
    f.inMem = !f.stored;
    jsonRes(res, 200, { id: f.id, kind, name, size, mime });
  });
  req.on('error', () => {});
}

async function serveFile(req, res, id, dl) {
  let f = files.get(id);
  if (!f || !f.buf) {
    let row = null;
    if (DB_READY) { try { row = await db.getFile(id); } catch (e) { logErr('db')(e); } }
    if (!row && !(f && f.buf)) { res.writeHead(404, SEC); return res.end(); }
    if (row) f = { mime: row.mime, kind: row.kind, name: row.name, size: row.size, buf: row.data };
  }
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
    const start = m[1] ? +m[1] : Math.max(0, f.size - +m[2]);
    const end = m[1] && m[2] ? Math.min(+m[2], f.size - 1) : f.size - 1;
    if (start > end || start >= f.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${f.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${f.size}`, 'Content-Length': end - start + 1 });
    return res.end(f.buf.subarray(start, end + 1));
  }
  res.writeHead(200, { ...headers, 'Content-Length': f.size });
  res.end(f.buf);
}

/* ------------------------------------------------------------------ HTTP */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (req.method === 'POST' && p === '/upload') return handleUpload(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, SEC); return res.end(); }

    if (p.startsWith('/f/')) return await serveFile(req, res, p.slice(3), url.searchParams.has('dl'));
    if (p === '/api/config') return jsonRes(res, 200, { persist: DB_READY, persistFileMb: Math.round(persistFile() / MB), files: db.filesBackend() });

    if (p.startsWith('/api/room/')) {
      const ip = ipOf(req);
      if (peek('jf:' + ip) >= 8) return jsonRes(res, 200, { status: 'rate' });
      const code = p.split('/').pop();
      const room = rooms.get(code);
      let info = room ? { pass: !!room.passHash, locked: room.locked, users: room.onlineCount() } : null;
      if (!info && DB_READY && /^\d{6}$/.test(code)) { const r = await db.roomInfo(code); if (r) info = { pass: r.pass, locked: r.locked, users: 0 }; }
      if (!info) bump('jf:' + ip, 60000);
      return jsonRes(res, 200, info
        ? { status: info.locked ? 'locked' : 'open', pass: info.pass, users: info.users }
        : { status: closedRooms.has(code) ? 'closed' : 'missing' });
    }

    let file = p === '/' ? '/index.html' : decodeURIComponent(p);
    file = path.normalize(path.join(PUBLIC, file));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403, SEC); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain', ...SEC }); return res.end('404'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC });
      res.end(data);
    });
  } catch (e) { logErr('http')(e); if (!res.headersSent) { res.writeHead(500, SEC); } res.end(); }
});

/* ------------------------------------------------------------------ Salas */
class Room {
  constructor(code, name, duration) {
    this.code = code; this.name = name; this.image = ''; this.theme = 'nexo'; this.locked = false;
    this.persistent = false; this.passHash = null; this.recoveryHash = null;
    this.users = new Map();       // clave (hash del token) -> usuario
    this.messages = []; this.byId = new Map(); this.pinned = []; this.reports = [];
    this.ownerKey = null; this.banT = new Set(); this.banIp = new Set();
    this.salt = crypto.randomBytes(8).toString('hex');
    this.expiresAt = duration ? Date.now() + duration : 0; this.warned = false;
    this.destroyTimer = null; this.files = new Set(); this.bytes = 0; this.saveT = null; this.pushes = 0;
  }
  isAdmin(u) { return u.role === 'owner' || u.role === 'admin'; }
  isMuted(u) { return !!u.muted || (u.mutedUntil || 0) > Date.now(); }
  owner() { return this.users.get(this.ownerKey); }
  onlineCount() { let n = 0; for (const u of this.users.values()) if (u.ws) n++; return n; }
  state() {
    const o = this.owner();
    return { name: this.name, image: this.image, theme: this.theme, locked: this.locked, expiresAt: this.expiresAt, pinned: this.pinned, ownerId: o ? o.id : null, persistent: this.persistent, hasPass: !!this.passHash };
  }
  usersList() { return [...this.users.values()].map((u) => ({ id: u.id, name: u.name, online: !!u.ws, role: u.role, muted: this.isMuted(u), av: u.av })); }

  /* persistencia (solo salas permanentes); las escrituras van en segundo plano y agrupadas */
  dbRow() {
    const members = {};
    for (const [k, u] of this.users) members[k] = { id: u.id, name: u.name, role: u.role, muted: !!u.muted, av: u.av };
    return { code: this.code, name: this.name, image: this.image, theme: this.theme, locked: this.locked, passHash: this.passHash, recoveryHash: this.recoveryHash, pinned: this.pinned, members, bans: [...this.banT] };
  }
  save() {
    if (!this.persistent || !DB_READY || this.saveT) return;
    this.saveT = setTimeout(() => { this.saveT = null; db.saveRoom(this.dbRow()).catch(logErr('db')); }, 400);
  }
  flush() { if (this.saveT) { clearTimeout(this.saveT); this.saveT = null; if (DB_READY) return db.saveRoom(this.dbRow()).catch(logErr('db')); } }
  persistMsg(msg) {
    if (!this.persistent || !DB_READY) return;
    db.upsertMessage(this.code, msg).catch(logErr('db'));
  }

  broadcast(obj, exceptKey, only) {
    const data = JSON.stringify(obj);
    for (const [t, u] of this.users) {
      if (!u.ws || t === exceptKey || u.ws.readyState !== 1) continue;
      if (only && !only(u)) continue;
      u.ws.send(data);
    }
  }
  toAdmins(obj) { this.broadcast(obj, null, (u) => this.isAdmin(u)); }
  sendUsers() { this.broadcast({ type: 'users', users: this.usersList() }); this.save(); }
  sendRoom() { this.broadcast({ type: 'room', room: this.state() }); this.save(); }
  sendTyping() {
    const names = [...this.users.values()].filter((u) => u.typing && u.ws).map((u) => ({ id: u.id, name: u.name }));
    this.broadcast({ type: 'typing', users: names });
  }
  push(msg) {
    this.messages.push(msg); this.byId.set(msg.id, msg);
    this.persistMsg(msg);
    if (this.persistent && DB_READY && ++this.pushes % 100 === 0) db.trimMessages(this.code).catch(logErr('db'));
    while (this.messages.length > L.history) { // en memoria; en salas permanentes el historial sigue en la base de datos
      const old = this.messages.shift(); this.byId.delete(old.id);
      if (this.persistent) continue;
      if (old.att) dropFile(old.att.id);
      const i = this.pinned.indexOf(old.id); if (i >= 0) { this.pinned.splice(i, 1); this.sendRoom(); }
    }
    this.broadcast({ type: 'message', message: msg });
  }
  update(msg) { this.persistMsg(msg); this.broadcast({ type: 'msgupdate', message: msg }); }
  system(text) { this.push({ id: uid(), system: true, text, ts: Date.now() }); }
  scheduleDestroy() {
    clearTimeout(this.destroyTimer);
    if (this.onlineCount() === 0) {
      this.destroyTimer = setTimeout(() => { if (this.onlineCount() === 0) (this.persistent ? this.unload() : this.destroy('empty')); }, L.graceRoom);
    }
  }
  // sala permanente vacía: se libera la memoria; sigue guardada en la base de datos
  unload() {
    clearTimeout(this.destroyTimer); this.flush();
    for (const id of [...this.files]) { const f = files.get(id); if (f) { release(f); files.delete(id); } }
    this.files.clear();
    for (const u of this.users.values()) clearTimeout(u.timer);
    rooms.delete(this.code);
  }
  destroy(reason) {
    clearTimeout(this.destroyTimer); clearTimeout(this.saveT); this.saveT = null;
    const data = JSON.stringify({ type: 'closed', reason });
    for (const u of this.users.values()) {
      clearTimeout(u.timer);
      if (u.ws) { try { u.ws.send(data); } catch {} u.ws.ctx = null; u.ws.close(); u.ws = null; }
    }
    if (this.persistent && DB_READY && reason === 'owner') db.deleteRoom(this.code).catch(logErr('db')); // borrado definitivo
    for (const id of [...this.files]) { const f = files.get(id); if (f) { release(f); files.delete(id); } }
    rooms.delete(this.code); closedRooms.add(this.code);
    if (closedRooms.size > 5000) closedRooms.delete(closedRooms.values().next().value);
  }
  transferOwner() {
    const list = [...this.users.entries()];
    const next = list.find(([, u]) => u.role === 'admin' && u.ws) || list.find(([, u]) => u.ws) || list.find(([, u]) => u.role === 'admin') || list[0];
    if (!next) return;
    this.ownerKey = next[0]; next[1].role = 'owner';
    this.system(`${next[1].name} es ahora el propietario de la sala`);
  }
}

// caducidad de salas temporales
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (!room.expiresAt || room.persistent) continue;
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

// carga una sala: de memoria o, si es permanente, de la base de datos
const loading = new Map();
async function getRoom(code) {
  const r = rooms.get(code); if (r) return r;
  if (!DB_READY) return null;
  if (loading.has(code)) return loading.get(code);
  const p = (async () => {
    const d = await db.loadRoom(code, L.history); if (!d) return null;
    const cur = rooms.get(code); if (cur) return cur;
    const row = d.row, room = new Room(code, row.name, 0);
    Object.assign(room, { persistent: true, image: row.image, theme: row.theme, locked: row.locked, passHash: row.pass_hash, recoveryHash: row.recovery_hash, pinned: row.pinned || [] });
    room.banT = new Set(row.bans || []);
    for (const [k, m] of Object.entries(row.members || {})) {
      room.users.set(k, { id: m.id, name: m.name, ws: null, ip: '', timer: null, typing: false, role: m.role, muted: !!m.muted, mutedUntil: 0, av: m.av, win: [], strikes: 0 });
      if (m.role === 'owner') room.ownerKey = k;
    }
    for (const m of d.messages) { room.messages.push(m); room.byId.set(m.id, m); }
    rooms.set(code, room); return room;
  })().finally(() => loading.delete(code));
  loading.set(code, p); return p;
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

/** opts: { claim: reclama la propiedad con clave de recuperación, recoveryKey: se envía una sola vez al crear } */
function enter(ws, room, token, name, av, opts = {}) {
  const key = tk(token);
  let u = room.users.get(key);
  if (u) { // reconexión (recarga, corte de red o regreso a una sala permanente)
    if (room.banT.has(key)) return fail(ws, 'banned', 'Has sido expulsado de esta sala.');
    clearTimeout(u.timer);
    if (u.ws && u.ws !== ws) { u.ws.ctx = null; u.ws.close(); }
    u.ws = ws; u.ip = ws.ip;
  } else {
    if (room.banT.has(key) || room.banIp.has(ipHash(room, ws.ip))) return fail(ws, 'banned', 'Has sido expulsado de esta sala.');
    if (room.locked && !opts.claim) return fail(ws, 'locked', 'La sala está bloqueada: no admite nuevos participantes.');
    if (room.users.size >= L.users) return fail(ws, 'full', 'La sala está llena.');
    name = uniqueName(room, name);
    u = { id: uid(), name, ws, ip: ws.ip, timer: null, typing: false, role: 'member', muted: false, mutedUntil: 0, av: validAv(av) || randomAv(), win: [], strikes: 0 };
    room.users.set(key, u);
    if (!room.ownerKey) { room.ownerKey = key; u.role = 'owner'; }
    room.system(`${name} se ha unido al chat`);
  }
  if (opts.claim && room.ownerKey !== key) { // la clave de recuperación devuelve la propiedad
    const prev = room.owner(); if (prev) prev.role = 'admin';
    room.ownerKey = key; u.role = 'owner'; u.muted = false; u.mutedUntil = 0;
    room.system(`${u.name} ha recuperado la propiedad de la sala`);
  }
  clearTimeout(room.destroyTimer);
  ws.ctx = { room, token: key };
  send(ws, {
    type: 'joined', code: room.code, token, me: { id: u.id, name: u.name }, users: room.usersList(), messages: room.messages, room: room.state(),
    reports: room.isAdmin(u) ? room.reports : [], limits: { file: fileLimit(room, 'msg') }, more: room.persistent && room.messages.length >= L.history, recoveryKey: opts.recoveryKey,
  });
  room.broadcast({ type: 'users', users: room.usersList() }, key);
  room.save();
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
  else if (room.persistent) { room.sendUsers(); room.sendTyping(); room.scheduleDestroy(); } // en salas permanentes los miembros se conservan
  else { room.sendUsers(); room.sendTyping(); u.timer = setTimeout(finish, L.graceUser); }
}

function removeUser(room, key, text) {
  const u = room.users.get(key); if (!u) return;
  clearTimeout(u.timer); room.users.delete(key);
  if (key === room.ownerKey) { room.ownerKey = null; room.transferOwner(); }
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
    onMessage(ws, m).catch((e) => { logErr('handler')(e); fail(ws, 'server', 'Error del servidor. Inténtalo de nuevo.'); });
  });
  ws.on('close', () => { const c = (ipConns.get(ws.ip) || 1) - 1; c ? ipConns.set(ws.ip, c) : ipConns.delete(ws.ip); leave(ws, false); });
  ws.on('error', () => {});
});

async function onMessage(ws, m) {
  if (m.type === 'ping') return send(ws, { type: 'pong' });
  const ctx = ws.ctx;

  if (m.type === 'create') {
    if (ctx) return;
    if (bump('mk:' + ws.ip, 600000) > 8) return fail(ws, 'rate', 'Has creado demasiadas salas. Inténtalo más tarde.');
    const name = clean(m.name, L.name);
    if (!name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
    const persistent = !!m.persistent;
    if (persistent && !DB_READY) return fail(ws, 'persist', 'Las salas permanentes no están disponibles en este servidor.');
    const pass = typeof m.pass === 'string' && m.pass !== '' ? m.pass : null;
    if (pass !== null && !passValid(pass, persistent)) return fail(ws, 'pass', `La contraseña debe tener entre ${persistent ? 6 : 4} y 64 caracteres.`);
    if (persistent && !pass) return fail(ws, 'pass', 'Las salas permanentes necesitan una contraseña (mínimo 6 caracteres).');
    const duration = persistent ? 0 : (DURATIONS.includes(m.duration) ? m.duration : 0);
    let code; try { code = newCode(); } catch { return fail(ws, 'server', 'No se pudo crear la sala.'); }
    if (persistent) { // evita choques con salas guardadas
      for (let i = 0; i < 20 && (await db.roomInfo(code)); i++) code = newCode();
    }
    const room = new Room(code, clean(m.group, L.group), duration);
    if (pass) room.passHash = await hashPass(pass);
    const token = uid() + uid();
    let recoveryKey;
    if (persistent) {
      recoveryKey = newRecoveryKey(); room.persistent = true; room.recoveryHash = keyHash(recoveryKey);
      await db.insertRoom({ code, name: room.name, passHash: room.passHash, recoveryHash: room.recoveryHash, members: {} });
    }
    if (ws.ctx || ws.readyState !== 1) { if (persistent) db.deleteRoom(code).catch(logErr('db')); return; }
    rooms.set(code, room);
    return enter(ws, room, token, name, m.av, { recoveryKey });
  }

  if (m.type === 'join') {
    if (ctx) return;
    if (peek('jf:' + ws.ip) >= 8) return fail(ws, 'rate', 'Demasiados intentos. Espera un minuto.');
    const code = String(m.code || '').replace(/\D/g, '');
    const name = clean(m.name, L.name);
    if (code.length !== 6) return fail(ws, 'code', 'El código debe tener 6 dígitos.');
    let room;
    try { room = await getRoom(code); } catch (e) { logErr('db')(e); return fail(ws, 'server', 'Servicio no disponible. Inténtalo de nuevo en unos segundos.'); }
    if (ws.ctx || ws.readyState !== 1) return;
    if (!room) {
      bump('jf:' + ws.ip, 60000);
      const closed = closedRooms.has(code);
      return fail(ws, closed ? 'closed' : 'missing', closed ? 'Esta sala ya está cerrada.' : 'No existe ninguna sala con ese código.');
    }
    const known = typeof m.token === 'string' && m.token.length >= 16 && room.users.has(tk(m.token));
    const token = known ? m.token : uid() + uid();
    let claim = false;
    if (!known) {
      if (!name) return fail(ws, 'name', 'Escribe un nombre o apodo.');
      if (typeof m.key === 'string' && m.key) { // clave de recuperación del propietario
        if (peek('pr:' + code) >= 15) return fail(ws, 'rate', 'Demasiados intentos en esta sala. Espera unos minutos.');
        if (keyOk(m.key, room.recoveryHash)) claim = true;
        else { bump('jf:' + ws.ip, 60000); bump('pr:' + code, 600000); return fail(ws, 'badkey', 'La clave de recuperación no es correcta.'); }
      } else if (room.passHash) {
        if (typeof m.pass !== 'string' || !m.pass) return fail(ws, 'pass', 'Esta sala tiene contraseña.');
        if (peek('pr:' + code) >= 15) return fail(ws, 'rate', 'Demasiados intentos en esta sala. Espera unos minutos.');
        if (!(await checkPass(m.pass.slice(0, 64), room.passHash))) { bump('jf:' + ws.ip, 60000); bump('pr:' + code, 600000); return fail(ws, 'badpass', 'Contraseña incorrecta.'); }
        if (ws.ctx || ws.readyState !== 1) return;
      }
    }
    return enter(ws, room, token, name, m.av, { claim });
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
      if (!spamOk(room, u, ws)) { if (att) dropFile(att.id, room); return; }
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
      if (msg.att) dropFile(msg.att.id, room);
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
    case 'older': { // historial antiguo de salas permanentes
      if (!room.persistent || !DB_READY) return send(ws, { type: 'older', messages: [], more: false });
      if (bump('ol:' + u.id, 10000) > 6) return;
      const before = +m.before; if (!Number.isFinite(before)) return;
      const r = await db.olderMessages(room.code, before, L.olderPage);
      send(ws, { type: 'older', messages: r.messages, more: r.more });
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
      if (typeof m.pass === 'string') { // contraseña de la sala: '' la quita (salvo en salas permanentes)
        if (m.pass === '') {
          if (room.persistent) return notice(ws, 'Las salas permanentes deben tener contraseña.');
          if (room.passHash) { room.passHash = null; room.system(`${u.name} ha quitado la contraseña de la sala`); }
        } else if (!passValid(m.pass, room.persistent)) return notice(ws, `La contraseña debe tener entre ${room.persistent ? 6 : 4} y 64 caracteres.`);
        else {
          if (bump('pw:' + u.id, 60000) > 4) return notice(ws, 'Demasiados cambios de contraseña.');
          room.passHash = await hashPass(m.pass); room.system(`${u.name} ha cambiado la contraseña de la sala`);
        }
      }
      if (typeof m.name === 'string') {
        const name = clean(m.name, L.group);
        if (name !== room.name) { room.name = name; room.system(name ? `${u.name} ha renombrado el grupo a “${name}”` : `${u.name} ha quitado el nombre del grupo`); }
      }
      if (typeof m.image === 'string') {
        if (m.image === '') { if (room.image) dropFile(room.image, room); room.image = ''; }
        else {
          const f = consumeFile(room, u, m.image, 'group');
          if (f) { if (room.image) dropFile(room.image, room); room.image = f.id; }
        }
      }
      if (THEMES.includes(m.theme)) room.theme = m.theme;
      if (!room.persistent && DURATIONS.includes(m.duration) && 'duration' in m) {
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

// al apagar (despliegues de Render), guarda lo pendiente de las salas permanentes
async function shutdown() {
  for (const r of rooms.values()) if (r.persistent) await r.flush();
  process.exit(0);
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);

server.listen(PORT, () => console.log(`NEXO listo en http://localhost:${PORT}`));
db.init().then((ok) => { DB_READY = ok; console.log(ok ? '[db] PostgreSQL conectado: salas permanentes activadas' : '[db] sin DATABASE_URL: solo salas temporales (memoria)'); })
  .catch((e) => { DB_READY = false; console.error('[db] no se pudo conectar; salas permanentes desactivadas:', e.message); });
