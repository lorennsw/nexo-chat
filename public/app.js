'use strict';
/* JUNTILLO · cliente. Todo el contenido de usuario se inserta con textContent / nodos DOM (nunca innerHTML). */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BASE_TITLE = document.title;
const COARSE = matchMedia('(pointer:coarse)').matches;

/* ---------- estado ---------- */
const S = {
  ws: null, me: null, code: null, token: null, users: [], messages: [], room: null, limits: { file: 12 * 1048576 },
  unread: 0, away: 0, inChat: false, retry: 0, closing: false, rt: null,
  typingTimer: null, isTyping: false, reply: null, edit: null, pinIdx: 0, reports: [], hooks: new Set(),
  av: null, installEv: null, persist: false, more: false, loadingOlder: false, recKey: null,
};
// un dato corrupto en el navegador no debe dejar la página en blanco
const readJSON = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
const P = Object.assign({ sound: true, notif: 'all' }, readJSON('nexo.prefs', {}));
const savePrefs = () => localStorage.setItem('nexo.prefs', JSON.stringify(P));
const store = {
  get() { try { return JSON.parse(sessionStorage.getItem('nexo.s')); } catch { return null; } },
  set(v) { sessionStorage.setItem('nexo.s', JSON.stringify(v)); },
  clear() { sessionStorage.removeItem('nexo.s'); },
};

/* ---------- utilidades DOM ---------- */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props && (typeof props !== 'object' || props instanceof Node)) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [e, f] of Object.entries(v)) el.addEventListener(e, f);
    else if (k === 'data') Object.assign(el.dataset, v); else if (k === 'style') el.style.cssText = v;
    else if (v === true) el.setAttribute(k, ''); else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
}
// append tolerante: ignora false/null/undefined (permite `cond && nodo`)
const _append = Element.prototype.append;
Element.prototype.append = function (...k) { return _append.apply(this, k.filter((x) => x !== false && x != null)); };
const ic = (n) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.innerHTML = `<use href="#i-${n}"/>`; return s; };
const btn = (cls, iconName, label, on) => h('button', { class: cls, type: 'button', on: { click: on } }, iconName && ic(iconName), label);

const fmtCode = (c) => c.slice(0, 3) + ' ' + c.slice(3);
const hue = (s) => { let x = 0; for (const ch of s) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return x % 360; };
const grad = (hh) => `background:linear-gradient(135deg,hsl(${hh} 70% 52%),hsl(${(hh + 50) % 360} 75% 42%))`;
const nameColor = (key) => `hsl(${hue(key)} 85% 72%)`;
const initial = (n) => ([...String(n).trim()][0] || '?').toUpperCase();
const timeStr = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const inviteLink = () => `${location.origin}/?c=${S.code}`;
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bytes = (n) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const mmss = (s) => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const userById = (id) => S.users.find((u) => u.id === id);
const myUser = () => userById(S.me && S.me.id);
const isAdmin = () => { const u = myUser(); return !!u && (u.role === 'owner' || u.role === 'admin'); };
const isOwner = () => { const u = myUser(); return !!u && u.role === 'owner'; };
const isMuted = () => { const u = myUser(); return !!u && u.muted; };
const groupName = () => (S.room && S.room.name) || `Sala ${fmtCode(S.code || '000000')}`;

const AV_EMOJIS = Array.from('🦊🐼🐸🦉🐙🦄🐯🐧🦋🐳🐲🦁🐨🦖👾🤖🌵🍉🍕🚀🐱🐶🐰🐻🐵🦈🐝🦀🌈⚡🔥🌙⭐🎧🎮🎸🧠👻😎🤠');
const randomAv = () => ({ e: AV_EMOJIS[Math.floor(Math.random() * 20)], h: Math.floor(Math.random() * 360) });
function setAv(el, av, fallback = '?') {
  if (av && av.e) { el.style.cssText = grad(av.h); el.textContent = av.e; }
  else { el.style.cssText = grad(hue(fallback)); el.textContent = initial(fallback); }
}
function mkAv(av, name, cls = 'av') { const d = h('div', { class: cls }); setAv(d, av, name); return d; }
S.av = (() => { try { return JSON.parse(sessionStorage.getItem('nexo.av')); } catch { return null; } })() || randomAv();
const saveAv = () => sessionStorage.setItem('nexo.av', JSON.stringify(S.av));
saveAv();

function toast(text, opts = {}) {
  const el = h('div', { class: 'toast' + (opts.onClick ? ' msgt' : '') }); el.textContent = text;
  if (opts.onClick) el.onclick = () => { opts.onClick(); el.remove(); };
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, opts.ms || 2800);
}
async function copy(text, okMsg) {
  try { await navigator.clipboard.writeText(text); }
  catch { const t = h('textarea', { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast(okMsg);
}
async function shareLink() {
  const url = inviteLink();
  if (navigator.share && COARSE) {
    try { await navigator.share({ title: `Únete a ${groupName()} en Juntillo`, text: `Entra con el código ${fmtCode(S.code)}`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copy(url, 'Enlace de invitación copiado');
}
function show(id) {
  const cur = $('.screen.active'), next = $('#' + id);
  if (cur === next) return;
  const go = () => { cur && cur.classList.remove('active', 'leaving'); next.classList.add('active'); window.scrollTo(0, 0); };
  if (cur) { cur.classList.add('leaving'); setTimeout(go, 220); } else go();
}

/* ---------- capa flotante: menús, selector de emojis, diálogos ---------- */
const layer = $('#layer');
function closeFloating() { $$('.menu,.epop', layer).forEach((e) => e.remove()); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu,.epop,[data-keepmenu]')) closeFloating(); });
document.addEventListener('scroll', (e) => { if (!(e.target instanceof Element && e.target.closest('.menu,.epop'))) closeFloating(); }, true); // el scroll dentro del selector no debe cerrarlo
function place(el, anchor, prefer = 'below') {
  const r = anchor.getBoundingClientRect(), w = el.offsetWidth, hh = el.offsetHeight;
  let x = Math.min(Math.max(8, r.left), innerWidth - w - 8);
  let y = prefer === 'above' ? r.top - hh - 8 : r.bottom + 6;
  if (y + hh > innerHeight - 8) y = Math.max(8, r.top - hh - 6);
  if (y < 8) y = 8;
  el.style.left = x + 'px'; el.style.top = y + 'px';
}
function menu(anchor, items, prefer) {
  closeFloating();
  const m = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (it === '-') { m.append(h('hr')); continue; }
    m.append(h('button', { class: it.danger ? 'dg' : '', on: { click: () => { closeFloating(); it.run(); } } }, it.icon && ic(it.icon), it.label));
  }
  layer.append(m); place(m, anchor, prefer);
}
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const EMOJIS = Array.from('😀😃😄😁😆😅🤣😂🙂😉😊😇🥰😍🤩😘😋😛😜🤪🤔🤨😐😑😶🙄😏😴🤤😷🤒🤕🤢🥵🥶😵🤯🤠🥳😎🤓😕😟🙁😮😲😳🥺😦😧😨😰😥😢😭😱😖😞😓😩😫🥱😤😡🤬😈💀💩🤡👻👽🤖🙈🙉🙊💋💌💘💝💖💗💓💞💕💔❤️🧡💛💚💙💜🖤🤍💯💢💥💫💦💨🕳️💬👍👎👌✌️🤞🤟🤘👈👉👆👇✋🤚👏🙌🤝🙏💪🔥✨🎉🎊🎁🏆⚽🎮🎧🍕🍔🍟🍺🍻☕🌈⭐🌙☀️🌹🐶🐱🦊🐼🚀');
function emojiPicker(anchor, onPick, withQuick) {
  closeFloating();
  const p = h('div', { class: 'epop' });
  if (withQuick) p.append(h('div', { class: 'q' }, QUICK.map((e) => h('button', { type: 'button', on: { click: () => { closeFloating(); onPick(e); } } }, e))));
  p.append(h('div', { class: 'g' }, EMOJIS.map((e) => h('button', { type: 'button', on: { click: () => { if (!withQuick) { onPick(e); } else { closeFloating(); onPick(e); } } } }, e))));
  layer.append(p); place(p, anchor, 'above');
}

function sheet({ icon, title, sub, wide = true }) {
  const body = h('div');
  const close = () => { ov.classList.remove('open'); setTimeout(() => ov.remove(), 300); S.hooks.delete(api.hook); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape' && layer.lastElementChild === ov) close(); };
  const ov = h('div', { class: 'modal', on: { mousedown: (e) => { if (e.target === ov) close(); } } },
    h('div', { class: `sheet${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
      h('button', { class: 'icon close', type: 'button', 'aria-label': 'Cerrar', on: { click: close } }, ic('x')),
      icon && h('div', { class: 'm-ico' }, ic(icon)), h('h2', { text: title }), sub && h('p', { text: sub }), body));
  const api = { body, close, hook: null, onRefresh(fn) { api.hook = fn; S.hooks.add(fn); } };
  layer.append(ov); requestAnimationFrame(() => ov.classList.add('open')); document.addEventListener('keydown', onKey);
  return api;
}
function confirmDlg({ title, sub, ok = 'Aceptar', danger = false, icon = 'out' }) {
  return new Promise((res) => {
    const d = sheet({ icon, title, sub, wide: false }); let done = false;
    const fin = (v) => { if (!done) { done = true; d.close(); res(v); } };
    d.body.append(h('div', { class: 'm-actions' },
      h('button', { class: 'btn ghost', type: 'button', on: { click: () => fin(false) } }, 'Cancelar'),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, type: 'button', on: { click: () => fin(true) } }, ok)));
  });
}

/* ---------- sonido y notificaciones ---------- */
let actx;
function tone(freqs, vol = 0.11, step = 0.09) {
  if (!P.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    const t = actx.currentTime, g = actx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12 + step * freqs.length);
    g.connect(actx.destination);
    freqs.forEach((f, i) => { const o = actx.createOscillator(); o.type = 'sine'; o.frequency.value = f; o.connect(g); o.start(t + i * step); o.stop(t + 0.2 + i * step); });
  } catch {}
}
const sndIn = () => tone([660, 990]), sndMention = () => tone([660, 880, 1320], 0.14), sndSend = () => tone([880], 0.05);
function setTitle() {
  document.title = S.away ? `(${S.away}) ${groupName()} · Juntillo` : (S.inChat ? `${groupName()} · Juntillo` : BASE_TITLE);
  if (navigator.setAppBadge) (S.away ? navigator.setAppBadge(S.away) : navigator.clearAppBadge()).catch(() => {});
}
function askNotifPermission() { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }
const resetAway = () => { if (S.away) { S.away = 0; setTitle(); } };
addEventListener('focus', resetAway);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { resetAway(); if (S.inChat) { if (!S.ws) scheduleReconnect(true); else pingNow(); } } });

/* ---------- WebSocket + reconexión ---------- */
function connect() {
  return new Promise((resolve, reject) => {
    if (S.ws && S.ws.readyState === 1) return resolve(S.ws);
    if (S.ws && S.ws.readyState === 0) { const w = S.ws; w.addEventListener('open', () => resolve(w), { once: true }); w.addEventListener('close', () => reject(new Error('No se pudo conectar con el servidor.')), { once: true }); return; }
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    S.ws = ws;
    ws.onopen = () => { startPing(); resolve(ws); };
    ws.onerror = () => {};
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } handle(m); };
    ws.onclose = () => { if (S.ws === ws) onClose(); reject(new Error('No se pudo conectar con el servidor.')); };
  });
}
/* Mensajes escritos sin conexión: se guardan y se envían solos al reconectar */
const outbox = [], sending = []; let outN = 0, flushing = false; // sending: adjuntos que se estan subiendo/enviando
const offline = () => !S.ws || S.ws.readyState !== 1;
function renderOutbox() {
  $$('.msg.pend', msgsEl).forEach((e) => e.remove());
  if ((!outbox.length && !sending.length) || !S.me) return;
  const empty = $('.empty', msgsEl); if (empty) empty.remove();
  let prev = S.messages[S.messages.length - 1];
  for (const sd of sending) {
    const it = sd.item, el = buildMsg({ id: sd.id, uid: S.me.id, name: S.me.name, av: S.me.av, text: sd.text, ts: sd.ts, replyTo: sd.replyTo, mentions: [], reactions: {} }, prev);
    el.classList.add('pend'); el.dataset.sid = sd.id; el.removeAttribute('data-id'); const tl = $('.tools', el); if (tl) tl.remove();
    const tm = $('time', el); if (tm) tm.prepend(ic('clock'));
    const isImg = it.file.type.startsWith('image/'), isVid = it.file.type.startsWith('video/');
    const media = it.url && (isImg || isVid)
      ? h('div', { class: 'md' }, isImg ? h('img', { src: it.url, alt: '' }) : h('video', { src: it.url, muted: true, playsinline: true }))
      : h('div', { class: 'fcard' }, h('div', { class: 'fi' }, ic('file')), h('div', null, h('b', { text: it.name }), h('small', { text: bytes(it.size || it.file.size) })));
    media.append(h('div', { class: 'upl' }, h('span', { class: 'ut' }, it.att ? 'Enviando…' : `Subiendo ${Math.round((it.progress || 0) * 100)}%`), h('i', { class: 'ub', style: `width:${(it.att ? 1 : it.progress || 0) * 100}%` })));
    $('.bub', el).insertBefore(media, $('.txt', el) || $('time', el));
    msgsEl.append(el); prev = { uid: S.me.id, ts: sd.ts };
  }
  for (const o of outbox) {
    const el = buildMsg({ id: o.id, uid: S.me.id, name: S.me.name, av: S.me.av, text: o.text, ts: o.ts, replyTo: o.replyTo, mentions: [], reactions: {} }, prev);
    el.classList.add('pend'); el.removeAttribute('data-id'); const t = $('.tools', el); if (t) t.remove();
    const tm = $('time', el); if (tm) tm.prepend(ic('clock'));
    msgsEl.append(el); prev = { uid: S.me.id, ts: o.ts };
  }
}
function paintSending(it) {
  const sd = sending.find((x) => x.item === it); if (!sd) return;
  const el = msgsEl.querySelector(`[data-sid="${sd.id}"]`); if (!el) return;
  const t = $('.ut', el), b = $('.ub', el); if (!t || !b) return;
  t.textContent = it.att ? 'Enviando…' : it.err ? 'Reintentando…' : `Subiendo ${Math.round((it.progress || 0) * 100)}%`; b.style.width = (it.att ? 1 : it.progress || 0) * 100 + '%';
}
const newCid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
let outWait = null; // { cid, done } del mensaje en cola que espera confirmación
function queueMsg(text, ref) {
  outbox.push({ id: 'p' + ++outN, cid: newCid(), text, ts: Date.now(), replyTo: ref || undefined, reply: ref ? ref.id : undefined });
  renderOutbox(); scrollBottom(); paintConn();
}
function flushOutbox() {
  if (flushing || !outbox.length || offline()) return;
  flushing = true;
  (async () => { // de uno en uno: no sale de la cola hasta que el servidor lo confirma
    while (outbox.length && !offline()) {
      const o = outbox[0];
      const res = await new Promise((resolve) => {
        const t = setTimeout(() => resolve(null), 5000);
        outWait = { cid: o.cid, done: (v) => { clearTimeout(t); resolve(v); } };
        send({ type: 'msg', text: o.text, replyTo: o.reply, cid: o.cid });
      });
      outWait = null;
      if (!res) continue; // sin respuesta: se repite (el servidor descarta duplicados por cid)
      if (res.type === 'ack') dequeue(o.cid);
      else if (res.ms > 0) await sleep(res.ms);
      else { // silenciado por un administrador: el texto vuelve al cuadro para que no se pierda
        input.value = [...outbox.map((x) => x.text), input.value].filter(Boolean).join('\n');
        outbox.length = 0; renderOutbox(); autosize();
        toast('Estás silenciado: los mensajes pendientes no se han enviado', { ms: 4500 });
      }
    }
    flushing = false;
  })();
}
function dequeue(cid) {
  const i = outbox.findIndex((x) => x.cid === cid);
  if (i >= 0) { outbox.splice(i, 1); renderOutbox(); paintConn(); }
}
function paintConn() { const sp = $('#conn span'); if (sp) sp.textContent = outbox.length ? `Sin conexión · ${outbox.length} por enviar` : 'Reconectando…'; }
/* Entrega fiable de adjuntos: espera el eco del servidor y, si no llega, reintenta (volviendo a subir si hace falta) */
const waiting = new Map(); // id de archivo -> resolver('ok' | 'gone')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function deliver(it, text, replyTo) {
  if (!it.att && it.ready) await it.ready; // aun se estaba subiendo: se envia en cuanto termine
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!it.att) { // el servidor ya no tiene el archivo (o fallo la subida): se vuelve a subir el original
      it.err = null; try { const blob = await shrink(it.file); it.att = await upload(blob, { name: blob.name || it.name, onprogress: (p) => { it.progress = p; paintSending(it); } }); } catch { await sleep(800); continue; }
    }
    for (let i = 0; i < 20 && offline() && S.inChat; i++) await sleep(750); // espera a reconectar
    if (offline()) return false;
    const id = it.att.id;
    const res = await new Promise((resolve) => {
      const t = setTimeout(() => { waiting.delete(id); resolve('timeout'); }, 9000);
      waiting.set(id, (v) => { clearTimeout(t); waiting.delete(id); resolve(v); });
      send({ type: 'msg', text, att: id, dur: it.dur, replyTo });
    });
    if (res === 'ok') return true;
    if (res === 'gone') { it.att = null; continue; }
    await sleep(1500); // sin eco: ¿llegó y se perdió la respuesta? se mira en el historial
    if (S.messages.some((m) => m.att && m.att.id === id)) return true;
  }
  return false;
}
const send = (o) => { if (S.ws && S.ws.readyState === 1) { S.ws.send(JSON.stringify(o)); return true; } return false; };

let pending = null;
function request(msg) {
  return new Promise(async (resolve, reject) => {
    try { await connect(); } catch (e) { return reject(e); }
    pending = { resolve, reject };
    send(msg);
    setTimeout(() => { if (pending && pending.reject === reject) { pending = null; reject(new Error('El servidor no responde.')); } }, 8000);
  });
}
let pingT = null, pongT = null;
function startPing() { stopPing(); pingT = setInterval(pingNow, 20000); }
function stopPing() { clearInterval(pingT); clearTimeout(pongT); }
function pingNow() {
  if (!send({ type: 'ping' })) return;
  clearTimeout(pongT); pongT = setTimeout(() => { try { S.ws && S.ws.close(); } catch {} }, 8000); // sin respuesta: conexión muerta
}
const showConn = (on) => $('#conn').classList.toggle('show', on);
function onClose() {
  S.ws = null; stopPing();
  if (S.closing || !S.inChat) return;
  paintConn(); showConn(true); scheduleReconnect();
}
function scheduleReconnect(now) {
  if (S.rt || !S.inChat) return;
  const delay = now ? 0 : Math.min(800 * 2 ** S.retry++, 8000) + Math.random() * 400;
  S.rt = setTimeout(async () => {
    S.rt = null;
    const sess = store.get(); if (!S.inChat || !sess) return;
    try { await request({ type: 'join', code: sess.code, token: sess.token }); S.retry = 0; }
    catch (e) {
      if (['missing', 'closed', 'banned', 'locked', 'full'].includes(e.code)) return leaveToHome('La sala ya no está disponible.', true, e.code !== 'locked' && e.code !== 'full');
      scheduleReconnect();
    }
  }, delay);
}
addEventListener('online', () => { if (S.inChat && !S.ws) scheduleReconnect(true); });
addEventListener('offline', () => { if (S.inChat) { paintConn(); showConn(true); } });

function handle(m) {
  if (m.type === 'pong') { clearTimeout(pongT); return; }
  if (!S.me && m.type !== 'joined' && m.type !== 'error') return;
  switch (m.type) {
    case 'joined': {
      const first = !S.inChat;
      Object.assign(S, { me: m.me, code: m.code, token: m.token, users: m.users, messages: m.messages.slice(), room: m.room, reports: m.reports || [] });
      if (m.limits) S.limits = m.limits;
      S.more = !!m.more; S.recKey = m.recoveryKey || null;
      if (m.room.persistent) { saved.put(m.code, m.room.name, m.token); renderSaved(); }
      store.set({ code: m.code, token: m.token });
      S.retry = 0; S.closing = false; showConn(false);
      if (pending) { pending.resolve(m); pending = null; }
      if (first) enterChat(); else { toast(outbox.length ? 'Reconectado · enviando mensajes…' : 'Reconectado'); paintAll(); renderAll(); flushOutbox(); }
      if (S.recKey) { const k = S.recKey; S.recKey = null; setTimeout(() => recoveryDlg(k), 700); }
      break;
    }
    case 'error':
      if (pending) { pending.reject(Object.assign(new Error(m.message), { code: m.code })); pending = null; }
      else toast(m.message);
      break;
    case 'notice': if (/archivo ya no est/i.test(m.text)) { [...waiting.values()].forEach((f) => f('gone')); break; } toast(m.text, { ms: 3600 }); break;
    case 'users': {
      S.users = m.users; const mu = myUser(); if (mu) S.me.name = mu.name;
      renderPeople(); paintMe(); renderMute(); refreshAvatars(); runHooks(); break;
    }
    case 'older': onOlder(m); break;
    case 'room': {
      const old = new Set(S.room ? S.room.pinned : []); S.room = m.room;
      if (m.room.persistent) { const sv = saved.get(S.code); if (sv && sv.name !== m.room.name) saved.put(S.code, m.room.name, sv.token); }
      renderRoom(); runHooks();
      for (const id of new Set([...old, ...m.room.pinned])) if (old.has(id) !== m.room.pinned.includes(id)) rerender(id);
      break;
    }
    case 'typing': renderTyping(m.users.filter((u) => u.id !== S.me.id)); break;
    case 'renamed': S.me = m.me; paintMe(); toast('Nombre actualizado'); break;
    case 'message': onMessage(m.message); break;
    case 'ack': case 'nack': if (outWait && outWait.cid === m.cid) outWait.done(m); break;
    case 'msgupdate': onUpdate(m.message); break;
    case 'report': S.reports.push(m.report); renderRoom(); runHooks(); toast(`🚩 Nueva denuncia: ${m.report.target.name}`); break;
    case 'kicked': leaveToHome('Has sido expulsado de la sala.', true, true); break;
    case 'closed': leaveToHome(({ owner: 'El propietario ha cerrado la sala.', expired: 'La sala ha caducado.', empty: 'La sala se ha cerrado.' })[m.reason] || 'La sala se ha cerrado.', true, m.reason === 'owner'); break;
    case 'left': break;
  }
}
const runHooks = () => S.hooks.forEach((f) => { try { f(); } catch {} });

function leaveToHome(msg, noSend, forget) {
  if (forget && S.code) saved.del(S.code);
  S.closing = true; stopPing(); clearTimeout(S.rt); S.rt = null; clearInterval(S.expT);
  if (!noSend) send({ type: 'leave' });
  const w = S.ws; S.ws = null; if (w) setTimeout(() => { try { w.close(); } catch {} }, 150);
  store.clear(); S.inChat = false; S.me = null; S.room = null; S.messages = []; S.users = [];
  S.reply = null; S.edit = null; tray.length = 0; outbox.length = 0; sending.length = 0; stopAudio();
  $$('.modal', layer).forEach((e) => e.remove()); closeFloating(); closeModal(); closeSide(); showConn(false);
  document.documentElement.dataset.theme = 'nexo'; S.away = 0; setTitle(); show('home');
  if (msg) setTimeout(() => toast(msg, { ms: 4200 }), 300);
}

/* ---------- pantalla de chat ---------- */
function enterChat() {
  S.inChat = true; history.replaceState(null, '', '/');
  $('#codeText').textContent = fmtCode(S.code);
  paintAll(); renderAll(); closeModal(); show('chat');
  clearInterval(S.expT); S.expT = setInterval(renderExpiry, 30000);
  setTimeout(() => { scrollBottom(true); if (!COARSE) $('#input').focus(); }, 300);
}
function paintAll() { renderRoom(); renderPeople(); paintMe(); renderMute(); renderPin(); setTitle(); }
function paintMe() {
  const u = myUser();
  $('#meName').textContent = S.me.name; setAv($('#meAv'), u && u.av, S.me.name);
  $('#meRole').textContent = !u ? 'Tú' : u.role === 'owner' ? 'Propietario' : u.role === 'admin' ? 'Administrador' : 'Tú';
}
function renderMute() {
  const m = isMuted(), i = $('#input');
  i.disabled = m; i.placeholder = m ? 'Estás silenciado' : 'Escribe un mensaje…';
  $('#attachBtn').disabled = m; $('#micBtn').disabled = m;
}
function renderRoom() {
  const r = S.room; if (!r) return;
  document.documentElement.dataset.theme = r.theme || 'nexo';
  $('#topName').textContent = groupName();
  $('#topCode').textContent = 'Sala ' + fmtCode(S.code);
  const g = $('#gAv'); g.textContent = '';
  if (r.image) g.append(h('img', { src: `/f/${r.image}`, alt: '' })); else g.textContent = r.name ? initial(r.name) : '#';
  $('#repBadge').hidden = !(isAdmin() && S.reports.length);
  renderExpiry(); renderPin(); setTitle();
}
function renderExpiry() {
  const el = $('#expPill'), r = S.room;
  if (r && r.persistent) { el.hidden = false; el.className = 'exp perm'; el.textContent = '♾️ Permanente'; return; }
  el.className = 'exp';
  if (!r || !r.expiresAt) { el.hidden = true; return; }
  const left = r.expiresAt - Date.now(); el.hidden = false;
  const mins = Math.max(0, Math.ceil(left / 60000));
  el.textContent = '⏳ ' + (mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`);
}
function renderPeople() {
  const list = [...S.users].sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
  const ul = $('#people'); ul.textContent = '';
  for (const u of list) {
    const self = u.id === S.me.id;
    const badge = u.role === 'owner' ? h('span', { class: 'rl', title: 'Propietario' }, ic('crown')) : u.role === 'admin' ? h('span', { class: 'rl', title: 'Administrador' }, ic('shield')) : null;
    const mu = u.muted ? h('span', { class: 'rl mu', title: 'Silenciado' }, ic('mute')) : null;
    const li = h('li', { class: u.online ? '' : 'off' },
      mkAv(u.av, u.name),
      h('div', { class: 'nm' }, h('b', null, u.name, badge, mu), h('small', { text: self ? 'Tú' : (u.online ? 'En línea' : 'Desconectado') })),
      !self && h('button', { class: 'mo', type: 'button', 'aria-label': `Opciones de ${u.name}`, 'data-keepmenu': true, on: { click: (e) => personMenu(e.currentTarget, u) } }, ic('more')),
      h('i', { class: 'st' }));
    ul.append(li);
  }
  const n = list.filter((u) => u.online).length;
  $('#onlineCount').textContent = n; $('#topOnline').textContent = `${n} en línea`;
}
function refreshAvatars() {
  $$('.msg .av[data-u]').forEach((a) => { const u = userById(a.dataset.u); if (u) setAv(a, u.av, u.name); });
}
function canTouch(t) { const me = myUser(); return isAdmin() && t.role !== 'owner' && (t.role === 'member' || me.role === 'owner'); }
function personMenu(anchor, u) {
  const items = [{ icon: 'users', label: 'Mencionar', run: () => { closeSide(); insertAtCaret(`@${u.name} `); } }];
  if (isAdmin()) {
    items.push('-');
    if (u.role === 'member') items.push({ icon: 'shield', label: 'Hacer administrador', run: () => send({ type: 'admin', act: 'promote', uid: u.id }) });
    if (u.role === 'admin' && isOwner()) items.push({ icon: 'shield', label: 'Quitar administrador', run: () => send({ type: 'admin', act: 'demote', uid: u.id }) });
    if (canTouch(u)) {
      items.push({ icon: 'mute', label: u.muted ? 'Quitar silencio' : 'Silenciar', run: () => send({ type: 'admin', act: u.muted ? 'unmute' : 'mute', uid: u.id }) });
      items.push({ icon: 'out', label: 'Expulsar de la sala', danger: true, run: async () => { if (await confirmDlg({ title: `¿Expulsar a ${u.name}?`, sub: 'No podrá volver a entrar a esta sala.', ok: 'Expulsar', danger: true })) send({ type: 'admin', act: 'kick', uid: u.id }); } });
    }
  }
  items.push('-', { icon: 'flag', label: 'Denunciar', danger: true, run: () => reportDlg(u) });
  menu(anchor, items);
}

/* ---------- mensajes: render ---------- */
const msgsEl = $('#msgs');
const nearBottom = () => msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 90;
function scrollBottom(instant) {
  msgsEl.style.scrollBehavior = instant ? 'auto' : '';
  msgsEl.scrollTop = msgsEl.scrollHeight; msgsEl.style.scrollBehavior = '';
  S.unread = 0; paintJump();
}
function paintJump() {
  $('#jump').classList.toggle('show', !nearBottom());
  $('#jumpN').textContent = S.unread ? `${S.unread} nuevo${S.unread > 1 ? 's' : ''}` : 'Ir al final';
}
msgsEl.addEventListener('scroll', () => {
  if (nearBottom()) S.unread = 0; paintJump();
  if (msgsEl.scrollTop < 80 && S.more && !S.loadingOlder && S.inChat) {
    const first = S.messages[0]; if (!first) return;
    S.loadingOlder = true; send({ type: 'older', before: first.ts });
    setTimeout(() => { S.loadingOlder = false; }, 4000);
  }
});
function onOlder(m) {
  S.loadingOlder = false; S.more = !!m.more;
  const have = new Set(S.messages.map((x) => x.id)), add = m.messages.filter((x) => !have.has(x.id));
  if (!add.length) return;
  const fromBottom = msgsEl.scrollHeight - msgsEl.scrollTop;
  S.messages = add.concat(S.messages);
  renderAll(true); msgsEl.style.scrollBehavior = 'auto'; msgsEl.scrollTop = msgsEl.scrollHeight - fromBottom; msgsEl.style.scrollBehavior = '';
  renderPin();
}
$('#jump').onclick = () => scrollBottom();

function snip(m) {
  if (m.deleted) return 'Mensaje eliminado';
  if (m.poll) return '📊 ' + m.poll.q;
  if (m.att) { const t = { image: '📷 Foto', video: '🎥 Vídeo', audio: '🎤 Nota de voz', file: '📎 ' + m.att.name }[m.att.kind]; return m.text ? `${t} · ${m.text}` : t; }
  return m.text;
}

function richText(text, parent, mentions) {
  const names = [...new Set((mentions || []).map((x) => x.name))].sort((a, b) => b.length - a.length).map(esc);
  const re = new RegExp(`(https?:\\/\\/[^\\s<]+[^\\s<.,;:!?)\\]'"])${names.length ? `|(@(?:${names.join('|')}))(?=[\\s.,;:!?)]|$)` : ''}`, 'gi');
  let last = 0, m;
  while ((m = re.exec(text))) {
    parent.append(text.slice(last, m.index));
    if (m[1]) parent.append(h('a', { href: m[1], target: '_blank', rel: 'noopener noreferrer nofollow', text: m[1] }));
    else parent.append(h('span', { class: 'mt', text: m[2] }));
    last = m.index + m[0].length;
  }
  parent.append(text.slice(last));
}

let curAudio = null;
function stopAudio() { if (curAudio) { curAudio.pause(); curAudio = null; } }
function audioPlayer(att) {
  const au = new Audio(); au.preload = 'none'; au.src = `/f/${att.id}`;
  const play = h('button', { type: 'button', 'aria-label': 'Reproducir' }, ic('play'));
  const bar = h('i'), trk = h('div', { class: 'trk' }, bar), dur = h('span', { class: 'dur', text: mmss(att.dur || 0) });
  const total = () => (isFinite(au.duration) && au.duration > 0 ? au.duration : att.dur || 0);
  const paint = (on) => { play.replaceChildren(ic(on ? 'pause' : 'play')); };
  play.onclick = () => {
    if (!au.paused) { au.pause(); return; }
    if (curAudio && curAudio !== au) curAudio.pause();
    curAudio = au; au.play().catch((e) => { if (e.name !== 'AbortError') toast('No se pudo reproducir el audio'); }); // AbortError: pausado mientras cargaba
  };
  au.onplay = () => paint(true); au.onpause = () => paint(false);
  au.ontimeupdate = () => { const t = total(); bar.style.width = t ? Math.min(100, au.currentTime / t * 100) + '%' : '0'; dur.textContent = mmss(au.currentTime); };
  au.onended = () => { bar.style.width = '0'; dur.textContent = mmss(att.dur || 0); paint(false); };
  trk.onclick = (e) => { const r = trk.getBoundingClientRect(), t = total(); if (t) { au.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * t; } };
  return h('div', { class: 'aud' }, play, trk, dur);
}

function pollView(m) {
  const p = m.poll, voters = new Set(p.opts.flatMap((o) => o.v)).size, mine = (o) => o.v.includes(S.me.id);
  const wrap = h('div', { class: 'poll' }, h('h4', { text: p.q }),
    h('div', { class: 'ps', text: `${p.multi ? 'Varias respuestas' : 'Una respuesta'} · ${voters} voto${voters === 1 ? '' : 's'}${p.closed ? ' · Cerrada' : ''}` }));
  p.opts.forEach((o, i) => {
    const pct = voters ? Math.round(o.v.length / voters * 100) : 0;
    const names = o.v.map((id) => (userById(id) || {}).name || '…').join(', ');
    const b = h('button', { class: 'po' + (mine(o) ? ' mine' : ''), type: 'button', disabled: p.closed, title: names || 'Sin votos', data: { a: 'vote', i } },
      h('i', { style: `width:${pct}%` }), h('span', null, h('em', { style: 'font-style:normal' }, mine(o) ? h('span', { class: 'ck' }, '✓') : null, o.t), h('b', { text: `${pct}% · ${o.v.length}` })));
    wrap.append(b);
  });
  if (!p.closed && (m.uid === S.me.id || isAdmin())) wrap.append(h('button', { class: 'pclose', type: 'button', data: { a: 'pclose' } }, 'Cerrar encuesta'));
  return wrap;
}

function attView(m) {
  const a = m.att;
  const gone = (e) => { const w = e.target.closest('.md'); if (w) w.replaceChildren(h('div', { class: 'txt', style: 'opacity:.7;font-style:italic;padding:6px', text: '📎 Archivo no disponible' })); };
  if (a.kind === 'image') return h('div', { class: 'md' }, h('img', { src: `/f/${a.id}`, alt: a.name, loading: 'lazy', data: { a: 'img' }, on: { error: gone } }));
  if (a.kind === 'video') return h('div', { class: 'md' }, h('video', { src: `/f/${a.id}#t=0.1`, controls: true, preload: 'metadata', playsinline: true, on: { error: gone } }));
  if (a.kind === 'audio') return audioPlayer(a);
  return h('a', { class: 'fcard', href: `/f/${a.id}?dl=1`, download: a.name }, h('div', { class: 'fi' }, ic('file')), h('div', null, h('b', { text: a.name }), h('small', { text: bytes(a.size) })), ic('down2'));
}

function buildMsg(m, prev) {
  if (m.system) return h('div', { class: 'sys', text: m.text });
  const mine = m.uid === S.me.id;
  const cont = prev && !prev.system && prev.uid === m.uid && m.ts - prev.ts < 300000;
  const u = userById(m.uid);
  const mention = !mine && !m.deleted && (m.mentions || []).some((x) => x.id === S.me.id);
  const el = h('div', { class: `msg ${mine ? 'me' : 'other'} ${cont ? 'cont' : 'first'}${m.deleted ? ' deleted' : ''}${mention ? ' mention' : ''}`, data: { id: m.id } });
  const bub = h('div', { class: 'bub' + (m.deleted ? ' del' : '') });
  if (m.deleted) {
    bub.append(m.delBy === 'admin' ? 'Un administrador eliminó este mensaje' : 'Mensaje eliminado');
  } else {
    if (!mine && !cont) {
      const role = u && u.role !== 'member' ? h('span', { class: 'rl' }, ic(u.role === 'owner' ? 'crown' : 'shield')) : null;
      bub.append(h('div', { class: 'who', style: `color:${nameColor(m.uid)}` }, u ? u.name : m.name, role));
    }
    if (m.replyTo) bub.append(h('button', { class: 'rq', type: 'button', data: { a: 'rq', t: m.replyTo.id } }, h('b', { text: m.replyTo.name }), h('span', { text: m.replyTo.snippet })));
    if (m.att) bub.append(attView(m));
    if (m.poll) bub.append(pollView(m));
    if (m.text) { const t = h('div', { class: 'txt' }); richText(m.text, t, m.mentions); bub.append(t); }
    const pinned = S.room && S.room.pinned.includes(m.id);
    bub.append(h('time', null, pinned ? ic('pin') : null, m.edited ? h('em', { text: 'editado' }) : null, timeStr(m.ts)));
  }
  const wrap = h('div', { class: 'bwrap' }, bub);
  if (!m.deleted) {
    const rc = Object.entries(m.reactions || {});
    if (rc.length) wrap.append(h('div', { class: 'reacts' }, rc.map(([e, ids]) => h('button', { class: 'rc' + (ids.includes(S.me.id) ? ' mine' : ''), type: 'button', data: { a: 'rc', e }, title: ids.map((id) => (userById(id) || {}).name || '…').join(', ') }, e, h('b', { text: ids.length })))));
    wrap.append(h('div', { class: 'tools' },
      h('button', { type: 'button', 'aria-label': 'Reaccionar', data: { a: 'react' }, 'data-keepmenu': true }, '😊'),
      h('button', { type: 'button', 'aria-label': 'Responder', data: { a: 'reply' } }, ic('reply')),
      h('button', { type: 'button', 'aria-label': 'Más opciones', data: { a: 'more' }, 'data-keepmenu': true }, ic('more'))));
  }
  const av = mkAv(u ? u.av : m.av, u ? u.name : m.name); av.dataset.u = m.uid;
  if (mine) el.append(wrap); else el.append(av, wrap);
  return el;
}
function renderAll(keep) {
  msgsEl.textContent = '';
  if (!S.messages.length) { msgsEl.append(h('div', { class: 'empty' }, h('b', '👋'), 'La sala está lista. Comparte el código y rompe el hielo.')); return; }
  S.messages.forEach((m, i) => msgsEl.append(buildMsg(m, S.messages[i - 1])));
  renderOutbox();
  if (!keep) scrollBottom(true);
}
function onMessage(m) {
  const wasBottom = nearBottom(), prev = S.messages[S.messages.length - 1];
  S.messages.push(m);
  const empty = $('.empty', msgsEl); if (empty) empty.remove();
  if (m.cid && m.uid === S.me.id) dequeue(m.cid);
  if (m.att) { const k = sending.findIndex((x) => x.item.att && x.item.att.id === m.att.id); if (k >= 0) sending.splice(k, 1); }
  msgsEl.append(buildMsg(m, prev)); if (outbox.length || sending.length) renderOutbox();
  if (m.att && waiting.has(m.att.id)) waiting.get(m.att.id)('ok');
  if (S.searchOpen) runSearch();
  const mine = m.uid === S.me.id;
  if (mine || wasBottom) scrollBottom(); else { if (!m.system) S.unread++; paintJump(); }
  if (mine) return sndSend();
  if (!m.system) notifyIncoming(m, wasBottom);
}
function onUpdate(m) {
  const i = S.messages.findIndex((x) => x.id === m.id); if (i < 0) return;
  S.messages[i] = m;
  const old = msgsEl.querySelector(`[data-id="${m.id}"]`);
  if (old) { const keep = nearBottom(); old.replaceWith(buildMsg(m, S.messages[i - 1])); if (keep) scrollBottom(); }
  renderPin(); if (S.searchOpen) runSearch();
}
function rerender(id) {
  const i = S.messages.findIndex((x) => x.id === id), el = msgsEl.querySelector(`[data-id="${id}"]`);
  if (i >= 0 && el && !S.messages[i].deleted) el.replaceWith(buildMsg(S.messages[i], S.messages[i - 1]));
}
function jumpTo(id) {
  const el = msgsEl.querySelector(`[data-id="${id}"]`); if (!el) return toast('El mensaje ya no está en el historial');
  el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.remove('hl'); void el.offsetWidth; el.classList.add('hl');
  setTimeout(() => el.classList.remove('hl'), 1700);
}

/* notificaciones entrantes */
function notifyIncoming(m, wasBottom) {
  const mention = (m.mentions || []).some((x) => x.id === S.me.id);
  if (P.notif === 'off' || (P.notif === 'mentions' && !mention)) return;
  const body = snip(m).slice(0, 120), away = document.hidden || !document.hasFocus();
  if (away) {
    S.away++; setTitle(); mention ? sndMention() : sndIn();
    if (mention && navigator.vibrate) navigator.vibrate([120, 60, 120]);
    if ('Notification' in window && Notification.permission === 'granted') {
      try { const n = new Notification(`${m.name} · ${groupName()}`, { body: (mention ? '🔔 Te ha mencionado: ' : '') + body, tag: 'nexo-' + S.code, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png' }); n.onclick = () => { window.focus(); n.close(); }; } catch {}
    }
  } else if (!wasBottom || $('#side').classList.contains('open') || mention) {
    mention ? sndMention() : sndIn();
    toast(`${mention ? '🔔 ' : ''}${m.name}: ${body.slice(0, 60)}`, { onClick: () => { closeSide(); jumpTo(m.id); } });
  }
}

/* delegación de eventos en la lista de mensajes */
msgsEl.addEventListener('click', (e) => {
  const t = e.target.closest('[data-a]'), msgEl = e.target.closest('.msg');
  if (!t) {
    if (COARSE && msgEl && e.target.closest('.bub') && !e.target.closest('a,video,.aud')) {
      const was = msgEl.classList.contains('sel'); $$('.msg.sel', msgsEl).forEach((x) => x.classList.remove('sel')); if (!was) msgEl.classList.add('sel');
    } else if (!msgEl) $$('.msg.sel', msgsEl).forEach((x) => x.classList.remove('sel'));
    return;
  }
  const id = msgEl && msgEl.dataset.id, m = id && S.messages.find((x) => x.id === id);
  switch (t.dataset.a) {
    case 'react': emojiPicker(t, (em) => send({ type: 'react', id, emoji: em }), true); break;
    case 'reply': if (m) setReply(m); break;
    case 'more': if (m) msgMenu(t, m); break;
    case 'rc': send({ type: 'react', id, emoji: t.dataset.e }); break;
    case 'rq': jumpTo(t.dataset.t); break;
    case 'img': lightbox(m.att); break;
    case 'vote': send({ type: 'vote', id, idx: +t.dataset.i }); break;
    case 'pclose': send({ type: 'pollclose', id }); break;
  }
});
function msgMenu(anchor, m) {
  const mine = m.uid === S.me.id, pinned = S.room.pinned.includes(m.id), items = [];
  items.push({ icon: 'reply', label: 'Responder', run: () => setReply(m) });
  if (m.text) items.push({ icon: 'copy2', label: 'Copiar texto', run: () => copy(m.text, 'Texto copiado') });
  if (m.att && m.att.kind !== 'audio') items.push({ icon: 'down2', label: 'Descargar', run: () => { const a = h('a', { href: `/f/${m.att.id}?dl=1`, download: m.att.name }); document.body.append(a); a.click(); a.remove(); } });
  if (mine && !m.poll && !isMuted()) items.push({ icon: 'edit', label: 'Editar', run: () => startEdit(m) });
  if (isAdmin()) items.push({ icon: 'pin', label: pinned ? 'Desfijar' : 'Fijar mensaje', run: () => send({ type: 'pin', id: m.id, on: !pinned }) });
  if (!mine) items.push('-', { icon: 'flag', label: 'Denunciar', danger: true, run: () => { const u = userById(m.uid); if (u) reportDlg(u, m); else toast('El usuario ya no está en la sala'); } });
  if (mine || isAdmin()) { if (mine) items.push('-'); items.push({ icon: 'trash', label: 'Eliminar', danger: true, run: async () => { if (await confirmDlg({ title: '¿Eliminar mensaje?', sub: 'Se eliminará para todos los participantes.', ok: 'Eliminar', danger: true, icon: 'trash' })) send({ type: 'del', id: m.id }); } }); }
  menu(anchor, items);
}
function lightbox(a) {
  const close = () => { lb.remove(); document.removeEventListener('keydown', k); };
  const k = (e) => { if (e.key === 'Escape') close(); };
  const lb = h('div', { class: 'lightbox', on: { click: (e) => { if (e.target === lb || e.target.closest('.x')) close(); } } },
    h('img', { src: `/f/${a.id}`, alt: a.name }), h('a', { class: 'dl', href: `/f/${a.id}?dl=1`, download: a.name, 'aria-label': 'Descargar' }, ic('down2')),
    h('button', { class: 'x', type: 'button', 'aria-label': 'Cerrar' }, ic('x')));
  document.body.append(lb); document.addEventListener('keydown', k);
}

/* fijados */
function pinnedMsgs() { return (S.room ? S.room.pinned : []).map((id) => S.messages.find((m) => m.id === id)).filter((m) => m && !m.deleted); }
function renderPin() {
  const list = pinnedMsgs(), bar = $('#pinbar');
  bar.hidden = !list.length; if (!list.length) return;
  S.pinIdx = Math.min(S.pinIdx, list.length - 1);
  const m = list[S.pinIdx];
  $('#pinCount').textContent = list.length > 1 ? `Mensaje fijado · ${S.pinIdx + 1} de ${list.length}` : 'Mensaje fijado';
  $('#pinText').textContent = `${m.name}: ${snip(m)}`;
}
$('#pinbar').onclick = () => { const l = pinnedMsgs(); if (!l.length) return; jumpTo(l[S.pinIdx].id); S.pinIdx = (S.pinIdx + 1) % l.length; setTimeout(renderPin, 400); };

/* typing */
function renderTyping(list) {
  const el = $('#typingLine');
  if (!list.length) { el.classList.remove('on'); return; }
  const n = list.map((u) => u.name);
  const txt = n.length === 1 ? `${n[0]} está escribiendo` : n.length === 2 ? `${n[0]} y ${n[1]} están escribiendo` : 'Varias personas están escribiendo';
  el.replaceChildren(h('span', { class: 'tdots' }, h('span'), h('span'), h('span')), h('span', { text: txt })); el.classList.add('on');
}

/* ---------- búsqueda ---------- */
S.searchOpen = false;
function openSearch(on) {
  S.searchOpen = on; $('#searchp').hidden = !on;
  if (on) { $('#searchIn').value = ''; $('#searchRes').textContent = ''; $('#searchIn').focus(); } 
}
function runSearch() {
  const q = norm($('#searchIn').value.trim()), box = $('#searchRes'); box.textContent = '';
  if (q.length < 2) return;
  const found = [];
  for (let i = S.messages.length - 1; i >= 0 && found.length < 60; i--) {
    const m = S.messages[i]; if (m.system || m.deleted) continue;
    const text = [m.text, m.att && m.att.name, m.poll && m.poll.q].filter(Boolean).join(' · ');
    if (norm(text).includes(q) || norm(m.name).includes(q)) found.push({ m, text });
  }
  if (!found.length) { box.append(h('div', { class: 'none', text: 'Sin resultados' })); return; }
  for (const { m, text } of found) {
    const sp = h('span'), nt = norm(text), idx = nt.indexOf(q);
    if (idx >= 0 && nt.length === text.length) sp.append(text.slice(Math.max(0, idx - 20), idx), h('mark', { text: text.slice(idx, idx + q.length) }), text.slice(idx + q.length, idx + q.length + 80));
    else sp.textContent = text.slice(0, 100);
    box.append(h('button', { type: 'button', on: { click: () => { jumpTo(m.id); if (COARSE) openSearch(false); } } }, h('time', { text: timeStr(m.ts) }), h('b', { text: m.name }), sp));
  }
}
$('#searchBtn').onclick = () => openSearch(!S.searchOpen);
$('#searchClose').onclick = () => openSearch(false);
$('#searchIn').addEventListener('input', runSearch);

/* ---------- compositor ---------- */
const input = $('#input');
const tray = []; // adjuntos pendientes
function syncSend() {
  const has = (input.value.trim() || tray.some((t) => t.att || !t.err)) && !isMuted();
  $('#sendBtn').hidden = !has && !S.edit; $('#micBtn').hidden = !!(has || S.edit);
}
function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 140) + 'px'; syncSend(); }
function stopTyping() { clearTimeout(S.typingTimer); if (S.isTyping) { S.isTyping = false; send({ type: 'typing', on: false }); } }
function insertAtCaret(txt) {
  const s = input.selectionStart ?? input.value.length, e = input.selectionEnd ?? s;
  input.value = input.value.slice(0, s) + txt + input.value.slice(e);
  input.selectionStart = input.selectionEnd = s + txt.length; input.focus(); autosize();
}
input.addEventListener('input', () => {
  autosize(); mentionCheck();
  if (S.edit) return;
  if (!input.value.trim()) return stopTyping();
  if (!S.isTyping) { S.isTyping = true; send({ type: 'typing', on: true }); }
  clearTimeout(S.typingTimer); S.typingTimer = setTimeout(stopTyping, 2500);
});
input.addEventListener('keydown', (e) => {
  const pop = $('#mentionPop');
  if (!pop.hidden) {
    const items = $$('button', pop), cur = items.findIndex((b) => b.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[cur]?.classList.remove('on'); items[(cur + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].classList.add('on'); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); (items[cur] || items[0]).click(); return; }
    if (e.key === 'Escape') { pop.hidden = true; return; }
  }
  if (e.key === 'Escape' && (S.reply || S.edit)) { cancelCompose(); return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !COARSE) { e.preventDefault(); $('#composer').requestSubmit(); }
});
document.addEventListener('keydown', (e) => { // con adjuntos en la bandeja, Enter envia aunque el foco no este en el cuadro de texto
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || !S.inChat || !tray.length) return;
  const a = document.activeElement, tag = a && a.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SELECT' || (a && a.isContentEditable)) return;
  if (document.querySelector('.modal.open, .cam, .lightbox')) return;
  e.preventDefault(); $('#composer').requestSubmit();
});
function mentionCheck() {
  const pop = $('#mentionPop'), before = input.value.slice(0, input.selectionStart);
  const m = /(?:^|\s)@([^\s@]{0,20})$/.exec(before);
  if (!m) { pop.hidden = true; return; }
  const q = norm(m[1]);
  const c = S.users.filter((u) => u.id !== S.me.id && norm(u.name).includes(q)).sort((a, b) => (norm(b.name).startsWith(q)) - (norm(a.name).startsWith(q))).slice(0, 6);
  if (!c.length) { pop.hidden = true; return; }
  pop.replaceChildren(...c.map((u, i) => h('button', { type: 'button', class: i ? '' : 'on', on: { mousedown: (e) => e.preventDefault(), click: () => {
    const s = input.selectionStart, start = s - m[1].length - 1;
    input.value = input.value.slice(0, start) + `@${u.name} ` + input.value.slice(s);
    input.selectionStart = input.selectionEnd = start + u.name.length + 2; pop.hidden = true; input.focus(); autosize();
  } } }, mkAv(u.av, u.name), u.name)));
  pop.hidden = false;
}
function setReply(m) {
  S.edit = null; S.reply = { id: m.id, name: m.name, snippet: snip(m).slice(0, 100) }; $('#rbName').textContent = `Respondiendo a ${m.name}`; $('#rbText').textContent = snip(m);
  $('#replybar').hidden = false; input.focus(); syncSend();
}
function startEdit(m) {
  S.reply = null; S.edit = { id: m.id }; $('#rbName').textContent = 'Editando mensaje'; $('#rbText').textContent = snip(m);
  $('#replybar').hidden = false; input.value = m.text; autosize(); input.focus(); syncSend();
}
function cancelCompose() { const was = S.edit; S.reply = null; S.edit = null; $('#replybar').hidden = true; if (was) { input.value = ''; autosize(); } syncSend(); }
$('#rbClose').onclick = cancelCompose;

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (isMuted()) return toast('Estás silenciado');
  if (offline() || outbox.length) { // sin conexion: el mensaje queda en cola y se envia al volver
    if (S.edit) return toast('Sin conexión: no se puede editar ahora');
    if (tray.length) return toast('Sin conexión: espera para enviar archivos');
    if (!text) return;
    const ref = S.reply && S.reply.id ? { id: S.reply.id, name: S.reply.name, snippet: S.reply.snippet || '' } : null;
    queueMsg(text, ref); S.reply = null; $('#replybar').hidden = true;
    input.value = ''; autosize(); input.focus(); stopTyping(); if (!S.ws) scheduleReconnect(true); return;
  }
  if (S.edit) {
    if (!text) return toast('El mensaje no puede quedar vacío');
    send({ type: 'edit', id: S.edit.id, text }); cancelCompose(); return;
  }
  const ready = tray.filter((t) => t.att || !t.err); // incluye los que aun se estan subiendo
  if (!text && !ready.length) return;
  stopTyping();
  const replyTo = S.reply && S.reply.id;
  if (ready.length) {
    const refQ = S.reply && S.reply.id ? { id: S.reply.id, name: S.reply.name, snippet: S.reply.snippet || '' } : undefined;
    sendFiles(ready, text, refQ);
  } else send({ type: 'msg', text, replyTo });
  tray.splice(0); renderTray();
  input.value = ''; S.reply = null; $('#replybar').hidden = true; $('#mentionPop').hidden = true; autosize(); input.focus();
});
function sendFiles(items, text, ref) {
  items.forEach((t, i) => { sending.push({ id: 's' + ++outN, item: t, text: i ? '' : text, ts: Date.now() + i, replyTo: i ? undefined : ref }); });
  renderOutbox(); scrollBottom();
  items.forEach((t, i) => deliver(t, i ? '' : text, i || !ref ? undefined : ref.id).then((okk) => {
    const k = sending.findIndex((x) => x.item === t); if (k >= 0) sending.splice(k, 1); renderOutbox();
    if (okk) return t.url && URL.revokeObjectURL(t.url);
    toast(`No se pudo enviar «${t.name}». Vuelve a intentarlo.`, { ms: 4500 });
    if (S.inChat) { t.err = null; t.att = null; t.progress = 0; tray.push(t); renderTray(); startUpload(t); }
  }));
}
$('#emojiBtn').onclick = (e) => emojiPicker(e.currentTarget, (em) => insertAtCaret(em), false);
$('#attachBtn').onclick = (e) => menu(e.currentTarget, [
  { icon: 'cam', label: 'Cámara', run: openCamera },
  { icon: 'image', label: 'Foto o vídeo', run: () => $('#fileMedia').click() },
  { icon: 'file', label: 'Archivo', run: () => $('#fileAny').click() },
  { icon: 'poll', label: 'Encuesta', run: pollDlg },
], 'above');
$('#attachBtn').dataset.keepmenu = '1'; $('#emojiBtn').dataset.keepmenu = '1';

/* ---------- subida de archivos ---------- */
function upload(blob, { name, purpose = 'msg', onprogress, ref }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest(); x.open('POST', '/upload');
    x.setRequestHeader('x-token', S.token); x.setRequestHeader('x-code', S.code);
    x.setRequestHeader('x-filename', encodeURIComponent(name)); x.setRequestHeader('x-purpose', purpose);
    x.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && onprogress && onprogress(e.loaded / e.total);
    x.onload = () => { let r = {}; try { r = JSON.parse(x.responseText); } catch {} x.status === 200 ? resolve(r) : reject(new Error(r.error || 'Error al subir el archivo')); };
    x.onerror = () => reject(new Error('Error de red al subir el archivo'));
    if (ref) ref.xhr = x; x.send(blob);
  });
}
async function shrink(file, max = 1920, q = 0.85) { // reduce fotos grandes antes de subirlas
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1048576) return file;
  try {
    const bmp = await createImageBitmap(file), k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = h('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}
function addFiles(list) {
  if (isMuted()) return toast('Estás silenciado');
  for (const f of list) {
    if (tray.length >= 6) { toast('Máximo 6 archivos por envío'); break; }
    if (f.size > S.limits.file) { toast(`“${f.name}” supera el máximo de ${Math.round(S.limits.file / 1048576)} MB`); continue; }
    const it = { file: f, name: f.name || 'archivo', size: f.size, progress: 0, att: null, err: null, url: /^(image|video)\//.test(f.type) ? URL.createObjectURL(f) : null };
    tray.push(it); renderTray(); startUpload(it);
  }
  if (!COARSE) setTimeout(() => input.focus(), 50);
}
function startUpload(it) {
  it.ready = (async () => {
    try {
      const blob = await shrink(it.file); it.size = blob.size;
      it.att = await upload(blob, { name: blob.name || it.name, ref: it, onprogress: (p) => { it.progress = p; const b = it.bar; if (b) b.style.width = p * 100 + '%'; paintSending(it); } });
    } catch (e) { it.err = e.message; }
    paintSending(it); renderTray(); syncSend();
  })();
  return it.ready;
}
function renderTray() {
  const el = $('#tray'); el.hidden = !tray.length; el.textContent = '';
  for (const it of tray) {
    const th = h('div', { class: 'th' }, it.url ? (it.file.type.startsWith('video') ? h('video', { src: it.url, muted: true }) : h('img', { src: it.url, alt: '' })) : ic('file'));
    const bar = h('i', { class: 'bar', style: `width:${(it.att ? 1 : it.progress) * 100}%` }); it.bar = bar;
    el.append(h('div', { class: 'chip' + (it.err ? ' err' : '') }, th, h('div', null, h('b', { text: it.name }), h('small', { text: it.err || (it.att ? bytes(it.size) : `Subiendo… ${Math.round(it.progress * 100)}%`) })),
      h('button', { class: 'x', type: 'button', 'aria-label': 'Quitar', on: { click: () => { if (it.xhr && !it.att) it.xhr.abort(); tray.splice(tray.indexOf(it), 1); it.url && URL.revokeObjectURL(it.url); renderTray(); syncSend(); } } }, ic('x')), bar));
  }
  syncSend();
}
$('#fileMedia').onchange = $('#fileAny').onchange = $('#fileCam').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
input.addEventListener('paste', (e) => { const fs = [...(e.clipboardData ? e.clipboardData.files : [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });
const mainPane = $('#mainPane'), dz = $('#dropzone'); let dragN = 0;
mainPane.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragN++; dz.classList.add('on'); } });
mainPane.addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; dz.classList.remove('on'); } });
mainPane.addEventListener('dragover', (e) => e.preventDefault());
mainPane.addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; dz.classList.remove('on'); addFiles([...e.dataTransfer.files]); });

/* ---------- cámara: hacer fotos y grabar vídeo ---------- */
async function openCamera() {
  if (isMuted()) return toast('Estás silenciado');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return $('#fileCam').click(); // sin acceso directo (p. ej. sin HTTPS): cámara del sistema
  let facing = 'user', stream = null, mode = 'photo', rec = null, chunks = [], t0 = 0, timer = null, shot = null, busy = false;
  const video = h('video', { class: 'cam-v', autoplay: true, playsinline: true, muted: true });
  const prev = h('div', { class: 'cam-prev', hidden: true });
  const time = h('b', { class: 'cam-time', hidden: true, text: '0:00' });
  const hint = h('div', { class: 'cam-hint' });
  const shutter = h('button', { class: 'cam-shutter', type: 'button', 'aria-label': 'Hacer foto' }, h('i'));
  const flip = h('button', { class: 'icon cam-btn', type: 'button', 'aria-label': 'Cambiar de cámara' }, ic('flip'));
  const closeB = h('button', { class: 'icon cam-btn', type: 'button', 'aria-label': 'Cerrar cámara' }, ic('x'));
  const mPhoto = h('button', { type: 'button', class: 'on', text: 'Foto' }), mVideo = h('button', { type: 'button', text: 'Vídeo' });
  const seg = h('div', { class: 'cam-seg' }, mPhoto, mVideo);
  const again = h('button', { class: 'btn ghost', type: 'button', text: 'Repetir' }), use = h('button', { class: 'btn primary', type: 'button', text: 'Usar' });
  const acts = h('div', { class: 'cam-acts', hidden: true }, again, use);
  const ov = h('div', { class: 'cam', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Cámara' },
    h('div', { class: 'cam-top' }, closeB, time, flip), h('div', { class: 'cam-stage' }, video, prev, hint),
    h('div', { class: 'cam-bar' }, seg, shutter), acts);
  document.body.append(ov); requestAnimationFrame(() => ov.classList.add('open'));
  const stop = () => { clearInterval(timer); if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop(); } if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; };
  const close = () => { stop(); if (shot && shot.url) URL.revokeObjectURL(shot.url); document.removeEventListener('keydown', onKey); ov.classList.remove('open'); setTimeout(() => ov.remove(), 250); };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter' && !e.repeat && !(e.target && e.target.tagName === 'BUTTON')) { e.preventDefault(); if (shot) use.click(); else shutter.click(); }
  };
  document.addEventListener('keydown', onKey);
  const setHint = (t) => { hint.textContent = t || ''; hint.hidden = !t; };
  async function start() {
    stop(); setHint('');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: mode === 'video' });
    } catch (e) {
      if (mode === 'video') { mode = 'photo'; mPhoto.classList.add('on'); mVideo.classList.remove('on'); toast('Sin micrófono: solo fotos'); return start(); }
      setHint(e && e.name === 'NotAllowedError' ? 'Permiso denegado. Actívalo en los ajustes del navegador para este sitio.' : 'No se pudo abrir la cámara.');
      return;
    }
    video.srcObject = stream; video.classList.toggle('mirror', facing === 'user'); video.play().catch(() => {});
    const cams = await navigator.mediaDevices.enumerateDevices().then((d) => d.filter((x) => x.kind === 'videoinput').length).catch(() => 1);
    flip.hidden = cams < 2 && !/Android|iPhone|iPad/i.test(navigator.userAgent);
  }
  const setMode = (m) => { if (busy || rec) return; mode = m; mPhoto.classList.toggle('on', m === 'photo'); mVideo.classList.toggle('on', m === 'video'); shutter.classList.toggle('video', m === 'video'); shutter.setAttribute('aria-label', m === 'photo' ? 'Hacer foto' : 'Grabar vídeo'); start(); };
  mPhoto.onclick = () => setMode('photo'); mVideo.onclick = () => setMode('video');
  flip.onclick = () => { if (rec) return; facing = facing === 'user' ? 'environment' : 'user'; start(); };
  closeB.onclick = close;
  function review(blob, name, isVideo) {
    shot = { blob, name, url: URL.createObjectURL(blob) };
    prev.textContent = ''; prev.append(isVideo ? h('video', { src: shot.url, controls: true, playsinline: true, autoplay: true, loop: true }) : h('img', { src: shot.url, alt: 'Foto' }));
    prev.hidden = false; video.hidden = true; acts.hidden = false; $('.cam-bar', ov).hidden = true; flip.hidden = true; time.hidden = true; stop();
  }
  again.onclick = () => { if (shot) URL.revokeObjectURL(shot.url); shot = null; prev.hidden = true; prev.textContent = ''; video.hidden = false; acts.hidden = true; $('.cam-bar', ov).hidden = false; start(); };
  use.onclick = () => { const f = new File([shot.blob], shot.name, { type: shot.blob.type }); close(); addFiles([f]); };
  function takePhoto() {
    if (!video.videoWidth) return;
    const c = h('canvas'); c.width = video.videoWidth; c.height = video.videoHeight; const g = c.getContext('2d');
    if (facing === 'user') { g.translate(c.width, 0); g.scale(-1, 1); } // la frontal se guarda tal como la ves, no al revés
    g.drawImage(video, 0, 0);
    ov.classList.add('flash'); setTimeout(() => ov.classList.remove('flash'), 180);
    busy = true; c.toBlob((b) => { busy = false; b && review(b, `foto-${Date.now()}.jpg`, false); }, 'image/jpeg', 0.88);
  }
  function startRec() {
    if (!window.MediaRecorder || !stream) return toast('Tu navegador no admite grabar vídeo');
    const type = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
    rec = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 1500000, audioBitsPerSecond: 64000 }); chunks = []; let bytes = 0, over = false;
    rec.ondataavailable = (e) => { if (!e.data.size) return; chunks.push(e.data); bytes += e.data.size; if (bytes >= S.limits.file * 0.93) { over = true; stopRec(); } };
    rec.onstop = () => {
      clearInterval(timer); shutter.classList.remove('rec'); time.hidden = true; seg.hidden = false; const el = (Date.now() - t0) / 1000; const t = rec.mimeType || type || 'video/webm'; rec = null;
      if (el < 0.7) return toast('Vídeo demasiado corto');
      const blob = new Blob(chunks, { type: t.split(';')[0] }); if (over) toast('Se alcanzó el tamaño máximo: vídeo recortado');
      review(blob, `video-${Date.now()}.${t.includes('mp4') ? 'mp4' : 'webm'}`, true);
    };
    rec.start(500); t0 = Date.now(); shutter.classList.add('rec'); seg.hidden = true; flip.hidden = true; time.hidden = false; time.textContent = '0:00';
    timer = setInterval(() => { const s = (Date.now() - t0) / 1000; time.textContent = mmss(s); if (s >= 120) stopRec(); }, 250);
  }
  const stopRec = () => { if (rec && rec.state !== 'inactive') rec.stop(); };
  shutter.onclick = () => { if (mode === 'photo') takePhoto(); else if (rec) stopRec(); else startRec(); };
  start();
}

/* ---------- notas de voz ---------- */
const REC = { rec: null, chunks: [], t0: 0, timer: null, stream: null, send: false };
async function recStart() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) return toast('Tu navegador no admite grabar audio');
  try { REC.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('No se pudo acceder al micrófono. Revisa los permisos.'); }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
  REC.rec = new MediaRecorder(REC.stream, mime ? { mimeType: mime } : {}); REC.chunks = []; REC.send = false;
  REC.rec.ondataavailable = (e) => e.data.size && REC.chunks.push(e.data);
  REC.rec.onstop = recDone; REC.rec.start(250); REC.t0 = Date.now();
  $('#composer').hidden = true; $('#recbar').hidden = false; $('#recTime').textContent = '0:00';
  REC.timer = setInterval(() => { const s = (Date.now() - REC.t0) / 1000; $('#recTime').textContent = mmss(s); if (s >= 300) recStop(true); }, 200);
}
function recStop(sendIt) {
  REC.send = sendIt; clearInterval(REC.timer);
  if (REC.rec && REC.rec.state !== 'inactive') REC.rec.stop();
  if (REC.stream) REC.stream.getTracks().forEach((t) => t.stop());
  $('#recbar').hidden = true; $('#composer').hidden = false;
}
async function recDone() {
  if (!REC.send) return;
  const dur = (Date.now() - REC.t0) / 1000;
  if (dur < 0.8) return toast('Nota de voz demasiado corta');
  const type = REC.rec.mimeType || 'audio/webm', blob = new Blob(REC.chunks, { type });
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
  const name = `nota-de-voz.${ext}`;
  const it = { file: new File([blob], name, { type: blob.type }), name, size: blob.size, progress: 0, att: null, err: null, url: null, dur: Math.round(dur) };
  const ref = S.reply && S.reply.id ? { id: S.reply.id, name: S.reply.name, snippet: S.reply.snippet || '' } : undefined;
  S.reply = null; $('#replybar').hidden = true;
  startUpload(it); sendFiles([it], '', ref);
}
$('#micBtn').onclick = recStart;
$('#recCancel').onclick = () => recStop(false);
$('#recSend').onclick = () => recStop(true);

/* ---------- diálogos: encuesta, denuncia, ajustes, grupo ---------- */
function pollDlg() {
  const d = sheet({ icon: 'poll', title: 'Crear encuesta', sub: 'Todos los participantes podrán votar en tiempo real.' });
  const q = h('input', { class: 'inp', maxlength: 200, placeholder: 'Pregunta', 'aria-label': 'Pregunta' });
  const opts = h('div', { class: 'polopts' }); let multi = false;
  const addOpt = () => { if (opts.children.length < 8) { const i = h('input', { class: 'inp', maxlength: 80, placeholder: `Opción ${opts.children.length + 1}` }); opts.append(i); return i; } };
  addOpt(); addOpt();
  const tg = h('button', { class: 'tg', type: 'button', role: 'switch', 'aria-checked': 'false', on: { click: () => { multi = !multi; tg.classList.toggle('on', multi); tg.setAttribute('aria-checked', multi); } } });
  d.body.append(h('div', { class: 'field' }, q), opts,
    h('button', { class: 'btn soft sm', type: 'button', on: { click: () => { const i = addOpt(); i && i.focus(); } } }, ic('plus'), 'Añadir opción'),
    h('div', { class: 'set' }, h('div', null, h('b', 'Permitir varias respuestas')), tg),
    h('div', { class: 'err', id: 'pErr' }),
    h('div', { class: 'm-actions' }, h('button', { class: 'btn ghost', type: 'button', on: { click: d.close } }, 'Cancelar'),
      h('button', { class: 'btn primary', type: 'button', on: { click: () => {
        const o = $$('input', opts).map((i) => i.value.trim()).filter(Boolean);
        if (!q.value.trim() || o.length < 2) { const e = d.body.querySelector('.err'); e.textContent = 'Escribe una pregunta y al menos 2 opciones.'; e.classList.remove('show'); void e.offsetWidth; e.classList.add('show'); return; }
        send({ type: 'poll', q: q.value.trim(), opts: o, multi }); d.close();
      } } }, 'Publicar')));
  setTimeout(() => q.focus(), 150);
}
function reportDlg(u, msg) {
  const d = sheet({ icon: 'flag', title: `Denunciar a ${u.name}`, sub: 'Los administradores recibirán tu denuncia. Es anónima para el resto.', wide: false });
  let reason = 'spam'; const seg = h('div', { class: 'seg' });
  [['spam', 'Spam'], ['abuso', 'Abuso'], ['acoso', 'Acoso'], ['otro', 'Otro']].forEach(([k, l]) => seg.append(h('button', { type: 'button', class: k === reason ? 'on' : '', on: { click: (e) => { reason = k; $$('button', seg).forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); } } }, l)));
  const note = h('textarea', { class: 'inp', rows: 3, maxlength: 200, placeholder: 'Detalles (opcional)', style: 'margin-top:14px;resize:none' });
  d.body.append(seg, note, h('div', { class: 'm-actions', style: 'margin-top:16px' }, h('button', { class: 'btn ghost', type: 'button', on: { click: d.close } }, 'Cancelar'),
    h('button', { class: 'btn danger', type: 'button', on: { click: () => { send({ type: 'report', uid: u.id, mid: msg && msg.id, reason, note: note.value }); d.close(); } } }, 'Enviar denuncia')));
}
function toggleRow(title, sub, on, fn) {
  const tg = h('button', { class: 'tg' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': String(!!on) });
  tg.onclick = () => { const v = !tg.classList.contains('on'); tg.classList.toggle('on', v); tg.setAttribute('aria-checked', String(v)); fn(v); };
  return h('div', { class: 'set' }, h('div', null, h('b', { text: title }), sub && h('small', { text: sub })), tg);
}
function recoveryDlg(key) {
  const d = sheet({ icon: 'lock', title: 'Guarda tu clave de recuperación', sub: 'Es la única forma de recuperar la propiedad de esta sala si pierdes este navegador. Solo se muestra ahora y no se puede volver a ver.', wide: false });
  d.body.append(h('div', { class: 'keybox', text: key }),
    h('div', { class: 'm-actions', style: 'margin-top:16px' },
      h('button', { class: 'btn soft', type: 'button', on: { click: () => copy(key, 'Clave copiada') } }, ic('copy'), 'Copiar'),
      h('button', { class: 'btn primary', type: 'button', on: { click: d.close } }, 'La he guardado')));
}
function settingsDlg() {
  const d = sheet({ icon: 'gear', title: 'Ajustes', sub: 'Tu perfil y preferencias. Solo existen mientras dura la sesión.' });
  const body = d.body, u = myUser();
  let pend = null; const pushAv = () => { saveAv(); clearTimeout(pend); pend = setTimeout(() => send({ type: 'avatar', av: S.av }), 250); };
  const prev = mkAv(S.av, S.me.name, 'av big'), grid = h('div', { class: 'avg' }), hues = h('div', { class: 'hues' });
  const paint = () => { setAv(prev, S.av); $$('button', grid).forEach((b) => b.classList.toggle('on', b.textContent === S.av.e)); $$('button', hues).forEach((b) => b.classList.toggle('on', +b.dataset.h === S.av.h)); };
  AV_EMOJIS.forEach((e) => grid.append(h('button', { type: 'button', text: e, on: { click: () => { S.av.e = e; paint(); pushAv(); } } })));
  for (let k = 0; k < 360; k += 30) hues.append(h('button', { type: 'button', style: grad(k), data: { h: k }, 'aria-label': `Color ${k}`, on: { click: () => { S.av.h = k; paint(); pushAv(); } } }));
  const nm = h('input', { class: 'inp', maxlength: 20, value: S.me.name, 'aria-label': 'Nombre' });
  const save = () => { const v = nm.value.trim(); if (v && v !== S.me.name) { send({ type: 'rename', name: v }); localStorage.setItem('nexo.name', v); } };
  nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }); nm.addEventListener('blur', save);
  body.append(h('h3', 'Perfil'), h('div', { class: 'hd' }, prev, h('div', { style: 'flex:1' }, nm, h('p', { class: 'hint', text: 'Avatar temporal: desaparece al salir de la sala.' }))), h('div', { style: 'margin-top:12px' }), grid, hues);
  paint();
  const segN = h('div', { class: 'seg' });
  [['all', 'Todos'], ['mentions', 'Menciones'], ['off', 'Ninguno']].forEach(([k, l]) => segN.append(h('button', { type: 'button', class: P.notif === k ? 'on' : '', on: { click: (e) => { P.notif = k; savePrefs(); $$('button', segN).forEach((b) => b.classList.remove('on')); e.currentTarget.classList.add('on'); if (k !== 'off') askNotifPermission(); } } }, l)));
  body.append(h('h3', 'Notificaciones'),
    toggleRow('Sonidos', 'Avisos al recibir y enviar mensajes', P.sound, (v) => { P.sound = v; savePrefs(); if (v) sndIn(); }),
    h('div', { class: 'set' }, h('div', null, h('b', 'Avisarme de…'), h('small', 'Mensajes que activan notificación')), segN));
  if ('Notification' in window && Notification.permission !== 'granted') {
    body.append(h('div', { class: 'set' }, h('div', null, h('b', 'Avisos del navegador'), h('small', Notification.permission === 'denied' ? 'Bloqueados: actívalos en los ajustes del sitio' : 'Recibe avisos con la pestaña en segundo plano')),
      Notification.permission === 'denied' ? null : h('button', { class: 'btn soft sm', type: 'button', on: { click: () => Notification.requestPermission().then(() => { d.close(); settingsDlg(); }) } }, 'Activar')));
  }
  if (S.installEv) body.append(h('h3', 'Aplicación'), h('div', { class: 'set' }, h('div', null, h('b', 'Instalar Juntillo'), h('small', 'Añádela a tu pantalla de inicio')), h('button', { class: 'btn soft sm', type: 'button', on: { click: installApp } }, 'Instalar')));
}
const THEME_NAMES = { nexo: 'Juntillo', aurora: 'Aurora', sunset: 'Atardecer', ocean: 'Océano', rose: 'Rosa', mono: 'Grafito' };
const THEME_GRAD = { nexo: 'linear-gradient(135deg,#5aa7ff,#3f66e0)', aurora: 'linear-gradient(135deg,#10b981,#06b6d4)', sunset: 'linear-gradient(135deg,#f97316,#ec4899)', ocean: 'linear-gradient(135deg,#0ea5e9,#2563eb)', rose: 'linear-gradient(135deg,#ec4899,#a855f7)', mono: 'linear-gradient(135deg,#5b6478,#3d4559)' };
function groupDlg() {
  const d = sheet({ icon: 'users', title: 'Información del grupo', sub: ' ' });
  const render = () => {
    const r = S.room, adm = isAdmin(); const b = d.body; b.textContent = '';
    d.body.parentElement.querySelector('h2').textContent = groupName();
    d.body.parentElement.querySelector('p').textContent = `Código ${fmtCode(S.code)} · ${S.users.filter((u) => u.online).length} en línea`;
    // nombre e imagen
    const g = h('div', { class: 'gav' }); if (r.image) g.append(h('img', { src: `/f/${r.image}`, alt: '' })); else g.textContent = r.name ? initial(r.name) : '#';
    const nm = h('input', { class: 'inp', maxlength: 40, value: r.name, placeholder: 'Nombre del grupo', disabled: !adm, 'aria-label': 'Nombre del grupo' });
    const saveName = () => { if (adm && nm.value.trim() !== r.name) send({ type: 'room', name: nm.value.trim() }); };
    nm.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveName(); } }); nm.addEventListener('blur', saveName);
    const pick = h('input', { type: 'file', accept: 'image/*', hidden: true, on: { change: async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try { const blob = await shrink(await square(f), 512, 0.85); const att = await upload(blob, { name: 'grupo.jpg', purpose: 'group' }); send({ type: 'room', image: att.id }); } catch (er) { toast(er.message); }
    } } });
    b.append(h('h3', 'Grupo'), h('div', { class: 'gimg' }, g, h('div', { style: 'flex:1' }, nm,
      adm && h('div', { style: 'margin-top:8px;display:flex;gap:12px' }, h('button', { class: 'lnk', type: 'button', on: { click: () => pick.click() } }, 'Cambiar imagen'), r.image && h('button', { class: 'lnk', type: 'button', on: { click: () => send({ type: 'room', image: '' }) } }, 'Quitar'))), pick));
    // tema
    const sw = h('div', { class: 'sw' });
    for (const t of Object.keys(THEME_NAMES)) sw.append(h('button', { type: 'button', class: r.theme === t ? 'on' : '', style: `background:${THEME_GRAD[t]}`, title: THEME_NAMES[t], 'aria-label': THEME_NAMES[t], disabled: !adm, on: { click: () => send({ type: 'room', theme: t }) } }, ic('check')));
    b.append(h('h3', 'Tema de color'), sw, !adm && h('p', { class: 'hint', text: 'Solo los administradores pueden cambiarlo.' }));
    // duración y acceso
    const left = r.expiresAt ? r.expiresAt - Date.now() : 0, mins = Math.max(0, Math.ceil(left / 60000));
    const status = r.expiresAt ? `La sala se cierra en ${mins >= 60 ? Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min' : mins + ' min'}` : 'Sin límite: se cierra cuando todos salen';
    b.append(h('h3', 'Duración y acceso'), !r.persistent && h('div', { class: 'set' }, h('div', null, h('b', 'Duración de la sala'), h('small', status)),
      adm && h('select', { class: 'inp', style: 'width:auto', 'aria-label': 'Cambiar duración', on: { change: (e) => { if (e.target.value !== '') send({ type: 'room', duration: +e.target.value }); } } },
        h('option', { value: '', text: 'Cambiar…' }), ...[['0', 'Sin límite'], ['3600000', '1 hora'], ['21600000', '6 horas'], ['86400000', '24 horas'], ['259200000', '3 días']].map(([v, l]) => h('option', { value: v, text: l })))));
    if (adm) b.append(toggleRow('Bloquear sala', 'Nadie nuevo podrá entrar con el código', r.locked, (v) => send({ type: 'room', locked: v })));
    else if (r.locked) b.append(h('p', { class: 'hint', text: '🔒 La sala está bloqueada para nuevos participantes.' }));
    // contraseña
    const pw = h('input', { class: 'inp', type: 'password', maxlength: 64, placeholder: r.hasPass ? 'Nueva contraseña' : 'Contraseña (mín. 4)', autocomplete: 'new-password', 'aria-label': 'Contraseña de la sala' });
    if (adm) {
      b.append(h('h3', 'Contraseña'), h('p', { class: 'hint', text: r.hasPass ? '🔑 La sala tiene contraseña: quien entre con el código deberá escribirla.' : 'Sin contraseña: cualquiera con el código puede entrar.' }),
        h('div', { class: 'pwrow' }, pw, h('button', { class: 'btn soft sm', type: 'button', on: { click: () => { if (pw.value.length < (r.persistent ? 6 : 4)) return toast(`Mínimo ${r.persistent ? 6 : 4} caracteres`); send({ type: 'room', pass: pw.value }); pw.value = ''; toast('Contraseña guardada'); } } }, r.hasPass ? 'Cambiar' : 'Poner'),
          r.hasPass && !r.persistent && h('button', { class: 'btn ghost sm', type: 'button', on: { click: () => send({ type: 'room', pass: '' }) } }, 'Quitar')));
    } else if (r.hasPass) b.append(h('p', { class: 'hint', text: '🔑 Esta sala está protegida con contraseña.' }));
    if (r.persistent) b.append(h('p', { class: 'hint', text: '♾️ Sala permanente: el historial se guarda en la base de datos y no caduca.' }));
    // fijados
    const pins = pinnedMsgs();
    if (pins.length) { b.append(h('h3', 'Mensajes fijados')); pins.forEach((m) => b.append(h('button', { class: 'rep', type: 'button', style: 'display:block;width:100%;text-align:left;background:rgba(255,255,255,.04);border-color:var(--line)', on: { click: () => { d.close(); jumpTo(m.id); } } }, h('b', { style: 'color:var(--violet)', text: m.name }), h('q', { text: snip(m).slice(0, 120) })))); }
    // denuncias
    if (adm) {
      b.append(h('h3', `Denuncias${S.reports.length ? ` (${S.reports.length})` : ''}`));
      if (!S.reports.length) b.append(h('p', { class: 'hint', text: 'No hay denuncias.' }));
      for (const rp of [...S.reports].reverse()) {
        const t = userById(rp.target.id), acts = h('div', { class: 'ra' });
        if (t && canTouch(t)) { acts.append(h('button', { class: 'btn soft sm', type: 'button', on: { click: () => send({ type: 'admin', act: t.muted ? 'unmute' : 'mute', uid: t.id }) } }, t.muted ? 'Quitar silencio' : 'Silenciar'), h('button', { class: 'btn danger sm', type: 'button', on: { click: () => send({ type: 'admin', act: 'kick', uid: t.id }) } }, 'Expulsar')); }
        acts.append(h('button', { class: 'btn ghost sm', type: 'button', on: { click: () => { S.reports = S.reports.filter((x) => x.id !== rp.id); renderRoom(); render(); } } }, 'Descartar'));
        b.append(h('div', { class: 'rep' }, h('b', { text: rp.target.name }), ` · ${({ spam: 'Spam', abuso: 'Abuso', acoso: 'Acoso', otro: 'Otro' })[rp.reason]}`, h('small', { text: `Denunciado por ${rp.by.name} · ${timeStr(rp.ts)}` }),
          rp.snippet && h('q', { text: rp.snippet }), rp.note && h('q', { text: rp.note }), acts));
      }
    }
    if (isOwner()) b.append(h('h3', 'Zona de peligro'), h('button', { class: 'btn danger full', type: 'button', on: { click: async () => { if (await confirmDlg({ title: r.persistent ? '¿Borrar la sala para siempre?' : '¿Cerrar la sala para todos?', sub: r.persistent ? 'Se eliminarán de la base de datos la sala, todo su historial y sus archivos. No se puede deshacer.' : 'Todos serán expulsados y el historial y los archivos se eliminarán.', ok: r.persistent ? 'Borrar para siempre' : 'Cerrar sala', danger: true, icon: 'lock' })) { d.close(); send({ type: 'close' }); } } } }, ic('lock'), r.persistent ? 'Borrar sala para siempre' : 'Cerrar sala para todos'));
  };
  render(); d.onRefresh(() => { const a = document.activeElement; if (a && d.body.contains(a) && /INPUT|SELECT/.test(a.tagName)) return; render(); });
}
async function square(file) { // recorta la imagen del grupo a cuadrado
  try {
    const bmp = await createImageBitmap(file), s = Math.min(bmp.width, bmp.height), c = h('canvas'); c.width = c.height = Math.min(512, s);
    c.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85)); return new File([blob], 'grupo.jpg', { type: 'image/jpeg' });
  } catch { return file; }
}
$('#gAv').onclick = $('#gInfo').onclick = $('#groupBtn').onclick = groupDlg;
$('#settingsBtn').onclick = () => { closeSide(); settingsDlg(); };

/* ---------- barra lateral ---------- */
const openSide = () => { $('#side').classList.add('open'); $('#scrim').classList.add('show'); };
const closeSide = () => { $('#side').classList.remove('open'); $('#scrim').classList.remove('show'); };
$('#openSide').onclick = openSide; $('#closeSide').onclick = closeSide; $('#scrim').onclick = closeSide;
$('#codeBtn').onclick = $('#copyCode').onclick = () => copy(S.code, 'Código copiado: ' + fmtCode(S.code));
$('#copyLink').onclick = $('#shareTop').onclick = shareLink;

/* ---------- modal: crear / unirse / renombrar / salir ---------- */
const modal = $('#modal'), form = $('#mForm'), inCode = $('#inCode'), inName = $('#inName'), mErr = $('#mErr');
let mode = null;
const MODES = {
  create: { ico: '#i-plus', title: 'Crear un chat', sub: 'Elige cómo quieres que te vean. Generaremos un código único.', ok: 'Crear sala', code: false, name: true, create: true, pass: true },
  join: { ico: '#i-key', title: 'Unirme a un chat', sub: 'Introduce el código de 6 dígitos que te han pasado.', ok: 'Entrar', code: true, name: true },
  leave: { ico: '#i-out', title: '¿Abandonar el grupo?', sub: 'Saldrás de la sala. Si quedas solo, la sala se cerrará y el historial desaparecerá.', ok: 'Abandonar', code: false, name: false },
};
function paintAvPick() { setAv($('#avPick'), S.av); }
$('#avPick').onclick = () => { S.av = randomAv(); saveAv(); paintAvPick(); };
function openModal(m, prefill = {}) {
  mode = m; const c = MODES[m];
  $('#mIco use').setAttribute('href', c.ico);
  $('#mTitle').textContent = c.title; $('#mSub').textContent = c.sub; $('#mOk').textContent = c.ok;
  $('#fCode').hidden = !c.code; $('#fName').hidden = !c.name; $('#fGroup').hidden = !c.create;
  setPerm(false); $('#fPerm').hidden = !(c.create && S.persist);
  $('#fPass').hidden = !(c.pass || prefill.pass); $('#fKey').hidden = true; $('#inPass').value = ''; $('#inKey').value = '';
  $('#passHint').textContent = c.create ? '(opcional)' : '(esta sala la requiere)'; $('#keyLink').hidden = m !== 'join';
  inCode.value = prefill.code ? fmtCode(prefill.code) : ''; inName.value = localStorage.getItem('nexo.name') || '';
  $('#mOk').classList.toggle('primary', m !== 'leave'); $('#mOk').classList.toggle('danger', m === 'leave');
  paintAvPick(); clearErr(); modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false');
  setTimeout(() => (c.code && !prefill.code ? inCode : c.name ? inName : $('#mOk')).focus(), 120);
  if (m === 'create' || m === 'join') askNotifPermission();
}
let perm = false;
function setPerm(on) {
  perm = on; $('#permTg').classList.toggle('on', on); $('#permTg').setAttribute('aria-checked', String(on));
  $('#fDur').hidden = on || mode !== 'create';
  $('#passHint').textContent = mode === 'create' ? (on ? '(obligatoria, mín. 6)' : '(opcional)') : '(esta sala la requiere)';
  $('#inPass').placeholder = on ? 'Mínimo 6 caracteres' : 'Sin contraseña';
}
$('#permTg').onclick = () => setPerm(!perm);
$('#keyLink').onclick = () => { $('#fKey').hidden = false; $('#fPass').hidden = true; $('#keyLink').hidden = true; $('#inKey').focus(); };
function closeModal() { modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); $('#mOk').disabled = false; }
function showErr(t) { mErr.textContent = t; mErr.classList.remove('show'); void mErr.offsetWidth; mErr.classList.add('show'); }
function clearErr() { mErr.classList.remove('show'); }
$$('[data-open]').forEach((b) => b.onclick = () => openModal(b.dataset.open));
$('#modalClose').onclick = $('#mCancel').onclick = closeModal;
modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeModal(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeSide(); closeFloating(); if (S.searchOpen) openSearch(false); } });
let lookupN = 0;
/** Al completar los 6 dígitos al unirse, consulta la sala para mostrar ya el campo de contraseña. */
async function lookupRoom(code) {
  const n = ++lookupN;
  try {
    const r = await (await fetch('/api/room/' + code)).json();
    if (n !== lookupN || mode !== 'join' || inCode.value.replace(/\D/g, '') !== code) return;
    if (r.pass) { $('#fPass').hidden = false; $('#fKey').hidden = true; $('#keyLink').hidden = false; $('#passHint').textContent = '(esta sala la requiere)'; }
    else if ($('#fKey').hidden) $('#fPass').hidden = true;
    if (r.status === 'closed') showErr('Esta sala ya está cerrada.');
    else if (r.status === 'missing') showErr('No existe ninguna sala con ese código.');
    else if (r.status === 'locked') showErr('Esta sala está bloqueada: no admite nuevos participantes.');
  } catch {}
}
inCode.addEventListener('input', () => {
  const d = inCode.value.replace(/\D/g, '').slice(0, 6); inCode.value = d.length > 3 ? fmtCode(d) : d; clearErr();
  if (mode === 'join') { if (d.length === 6) lookupRoom(d); else { lookupN++; if ($('#fKey').hidden) $('#fPass').hidden = true; } }
});
inName.addEventListener('input', clearErr);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = inName.value.trim(), code = inCode.value.replace(/\D/g, '');
  if (mode === 'leave') { stopTyping(); leaveToHome('Has salido del grupo', false, true); return; }
  if (!name) { showErr('Escribe un nombre o apodo.'); inName.focus(); return; }
  if (mode === 'join' && code.length !== 6) { showErr('El código debe tener 6 dígitos.'); inCode.focus(); return; }
  const pass = $('#inPass').value, key = $('#inKey').value.trim();
  if (mode === 'create' && perm && pass.length < 6) { showErr('Una sala permanente necesita una contraseña de al menos 6 caracteres.'); $('#inPass').focus(); return; }
  if (mode === 'create' && pass && pass.length < 4) { showErr('La contraseña debe tener al menos 4 caracteres.'); $('#inPass').focus(); return; }
  localStorage.setItem('nexo.name', name);
  $('#mOk').disabled = true;
  try {
    const sv = mode === 'join' && saved.get(code);
    await request(mode === 'create'
      ? { type: 'create', name, group: $('#inGroup').value.trim(), duration: +$('#inDur').value, av: S.av, pass, persistent: perm }
      : { type: 'join', code, name, av: S.av, pass, key, token: sv ? sv.token : undefined });
  } catch (err) {
    $('#mOk').disabled = false; showErr(err.message);
    if (err.code === 'pass' || err.code === 'badpass') { $('#fPass').hidden = false; $('#fKey').hidden = true; $('#inPass').focus(); }
    else if (err.code === 'badkey') $('#inKey').focus();
    else if (err.code === 'name') inName.focus(); else if (mode === 'join') inCode.focus();
  }
});
$('#leaveBtn').onclick = () => { closeSide(); openModal('leave'); };
$('#brandLink').onclick = (e) => { e.preventDefault(); $('#leaveBtn').click(); };

/* ---------- móvil: teclado virtual ---------- */
if (window.visualViewport && COARSE) {
  const fit = () => { if (S.inChat) { $('#chat').style.height = visualViewport.height + 'px'; window.scrollTo(0, 0); } };
  visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit);
}

/* ---------- PWA ---------- */
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEv = e; $('#installBtn').hidden = false; });
addEventListener('appinstalled', () => { S.installEv = null; $('#installBtn').hidden = true; toast('App instalada 🎉'); });
async function installApp() { const ev = S.installEv; if (!ev) return; ev.prompt(); await ev.userChoice.catch(() => {}); S.installEv = null; $('#installBtn').hidden = true; }
$('#installBtn').onclick = installApp;

/* ---------- salas permanentes guardadas en este navegador ---------- */
const saved = {
  all() { const l = readJSON('nexo.saved', []); return Array.isArray(l) ? l.filter((x) => x && typeof x.code === 'string') : []; },
  put(code, name, token) { const l = saved.all().filter((x) => x.code !== code); l.unshift({ code, name, token }); localStorage.setItem('nexo.saved', JSON.stringify(l.slice(0, 12))); },
  del(code) { localStorage.setItem('nexo.saved', JSON.stringify(saved.all().filter((x) => x.code !== code))); },
  get(code) { return saved.all().find((x) => x.code === code); },
};
function renderSaved() {
  const box = $('#saved'), l = saved.all(); box.hidden = !l.length; box.textContent = '';
  if (!l.length) return;
  box.append(h('h4', 'Tus salas permanentes'), h('div', { class: 'list' }, l.map((r) => h('button', { type: 'button', on: { click: () => openSaved(r) } },
    h('div', { class: 'si', text: r.name ? initial(r.name) : '#' }), h('div', null, h('b', { text: r.name || 'Sala ' + fmtCode(r.code) }), h('small', { text: fmtCode(r.code) }))))));
}
async function openSaved(r) {
  try { await request({ type: 'join', code: r.code, token: r.token }); }
  catch (e) {
    if (['missing', 'closed', 'banned'].includes(e.code)) { saved.del(r.code); renderSaved(); toast(e.code === 'banned' ? 'Has sido expulsado de esa sala.' : 'Esa sala ya no existe.'); }
    else toast(e.message);
  }
}

/* ---------- arranque ---------- */
(async function init() {
  syncSend(); renderSaved();
  try { S.persist = !!(await (await fetch('/api/config')).json()).persist; } catch {}
  const sess = store.get();
  const urlCode = (new URLSearchParams(location.search).get('c') || '').replace(/\D/g, '').slice(0, 6);
  if (sess && (!urlCode || urlCode === sess.code)) {
    try { await request({ type: 'join', code: sess.code, token: sess.token }); return; }
    catch (e) { if (!e.code) { /* sin red: reintenta como reconexión */ S.inChat = false; } if (e.code !== 'server') store.clear(); S.closing = false; }
  }
  if (urlCode.length === 6) {
    openModal('join', { code: urlCode });
    try {
      const r = await (await fetch('/api/room/' + urlCode)).json();
      if (r.status === 'closed') showErr('Esta sala ya está cerrada.');
      else if (r.status === 'missing') showErr('No existe ninguna sala con ese código.');
      else if (r.status === 'locked') showErr('Esta sala está bloqueada: no admite nuevos participantes.');
      else if (r.pass) { $('#fPass').hidden = false; $('#passHint').textContent = '(esta sala la requiere)'; }
    } catch {}
  }
})();
