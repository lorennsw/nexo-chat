'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const BASE_TITLE = document.title;

const S = {
  ws: null, me: null, code: null, token: null, users: [], messages: [],
  unread: 0, away: 0, sound: localStorage.getItem('nexo.sound') !== '0',
  inChat: false, retry: 0, closing: false, typingTimer: null, isTyping: false,
};
const store = {
  get() { try { return JSON.parse(sessionStorage.getItem('nexo.s')); } catch { return null; } },
  set(v) { sessionStorage.setItem('nexo.s', JSON.stringify(v)); },
  clear() { sessionStorage.removeItem('nexo.s'); },
};

/* ---------- utilidades ---------- */
const fmtCode = (c) => c.slice(0, 3) + ' ' + c.slice(3);
const hue = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 360; };
const avStyle = (key) => { const h = hue(key); return `background:linear-gradient(135deg,hsl(${h} 70% 55%),hsl(${(h + 50) % 360} 75% 45%))`; };
const nameColor = (key) => `hsl(${hue(key)} 85% 72%)`;
const initial = (n) => ([...n.trim()][0] || '?').toUpperCase();
const timeStr = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const inviteLink = () => `${location.origin}/?c=${S.code}`;

function toast(text, opts = {}) {
  const el = document.createElement('div');
  el.className = 'toast' + (opts.onClick ? ' msgt' : '');
  el.textContent = text;
  if (opts.onClick) el.onclick = () => { opts.onClick(); el.remove(); };
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, opts.ms || 2600);
}

async function copy(text, okMsg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  toast(okMsg);
}
async function shareLink() {
  const url = inviteLink();
  if (navigator.share && matchMedia('(pointer:coarse)').matches) {
    try { await navigator.share({ title: 'Únete a mi chat en Nexo', text: `Entra con el código ${fmtCode(S.code)}`, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copy(url, 'Enlace de invitación copiado');
}

function show(id) {
  const cur = $('.screen.active'), next = $('#' + id);
  if (cur === next) return;
  const go = () => { cur && cur.classList.remove('active', 'leaving'); next.classList.add('active'); window.scrollTo(0, 0); };
  if (cur) { cur.classList.add('leaving'); setTimeout(go, 220); } else go();
}

/* ---------- sonido y notificaciones ---------- */
let actx;
function beep() {
  if (!S.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t = actx.currentTime, g = actx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    g.connect(actx.destination);
    [660, 990].forEach((f, i) => { const o = actx.createOscillator(); o.type = 'sine'; o.frequency.value = f; o.connect(g); o.start(t + i * 0.09); o.stop(t + 0.3 + i * 0.09); });
  } catch {}
}
function paintSound() { $('#soundBtn use').setAttribute('href', S.sound ? '#i-bell' : '#i-bell-off'); }
function setTitle() { document.title = S.away ? `(${S.away}) Nuevo mensaje · Nexo` : (S.inChat ? `Sala ${fmtCode(S.code)} · Nexo` : BASE_TITLE); }
function askNotifPermission() { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); }

/* ---------- WebSocket ---------- */
function connect() {
  return new Promise((resolve, reject) => {
    if (S.ws && S.ws.readyState === 1) return resolve(S.ws);
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    S.ws = ws;
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new Error('No se pudo conectar con el servidor.'));
    ws.onmessage = (e) => handle(JSON.parse(e.data));
    ws.onclose = () => { if (S.ws === ws) onClose(); };
  });
}
const send = (o) => S.ws && S.ws.readyState === 1 && S.ws.send(JSON.stringify(o));

let pending = null; // {resolve, reject} de create/join
function request(msg) {
  return new Promise(async (resolve, reject) => {
    try { await connect(); } catch (e) { return reject(e); }
    pending = { resolve, reject };
    send(msg);
    setTimeout(() => { if (pending && pending.reject === reject) { pending = null; reject(new Error('El servidor no responde.')); } }, 8000);
  });
}

function onClose() {
  S.ws = null;
  if (S.closing || !S.inChat) return;
  const sess = store.get(); if (!sess) return;
  const delay = Math.min(1000 * 2 ** S.retry++, 8000);
  toast('Conexión perdida. Reconectando…');
  setTimeout(async () => {
    if (!S.inChat) return;
    try { await request({ type: 'join', code: sess.code, token: sess.token, name: S.me.name }); S.retry = 0; toast('Reconectado'); }
    catch (e) { if (S.inChat) onClose(); }
  }, delay);
}

function handle(m) {
  if (!S.me && m.type !== 'joined' && m.type !== 'error') return;
  switch (m.type) {
    case 'joined': {
      const first = !S.inChat;
      Object.assign(S, { me: m.me, code: m.code, token: m.token, users: m.users, messages: m.messages.slice() });
      store.set({ code: m.code, token: m.token });
      S.retry = 0; S.closing = false;
      if (pending) { pending.resolve(m); pending = null; }
      if (first) enterChat(); else { renderPeople(); renderAll(); }
      break;
    }
    case 'error':
      if (pending) { pending.reject(Object.assign(new Error(m.message), { code: m.code })); pending = null; }
      else toast(m.message);
      break;
    case 'users': S.users = m.users; renderPeople(); break;
    case 'typing': renderTyping(m.users.filter(u => u.id !== S.me.id)); break;
    case 'renamed': S.me = m.me; $('#meName').textContent = m.me.name; paintMe(); toast('Nombre actualizado'); break;
    case 'message': onMessage(m.message); break;
    case 'left': break;
  }
}

/* ---------- pantalla de chat ---------- */
function enterChat() {
  S.inChat = true;
  history.replaceState(null, '', '/');
  $('#codeText').textContent = $('#topCode').textContent = fmtCode(S.code);
  paintSound(); paintMe(); renderPeople(); renderAll(); setTitle();
  closeModal(); show('chat');
  setTimeout(() => { scrollBottom(true); if (!matchMedia('(pointer:coarse)').matches) $('#input').focus(); }, 300);
}
function paintMe() {
  $('#meName').textContent = S.me.name;
  const av = $('#meAv'); av.textContent = initial(S.me.name); av.style.cssText = avStyle(S.me.id);
}
function renderPeople() {
  const list = [...S.users].sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
  const ul = $('#people'); ul.textContent = '';
  for (const u of list) {
    const li = document.createElement('li'); if (!u.online) li.className = 'off';
    const av = document.createElement('div'); av.className = 'av'; av.style.cssText = avStyle(u.id); av.textContent = initial(u.name);
    const box = document.createElement('div'); const b = document.createElement('b'); b.textContent = u.name;
    const sm = document.createElement('small'); sm.textContent = u.id === S.me.id ? 'Tú' : (u.online ? 'En línea' : 'Desconectado');
    box.append(b, sm);
    const st = document.createElement('i'); st.className = 'st';
    li.append(av, box, st); ul.append(li);
  }
  const n = list.filter(u => u.online).length;
  $('#onlineCount').textContent = n;
  $('#topOnline').textContent = `${n} en línea`;
}

const msgsEl = $('#msgs');
const nearBottom = () => msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 90;
function scrollBottom(instant) {
  msgsEl.style.scrollBehavior = instant ? 'auto' : '';
  msgsEl.scrollTop = msgsEl.scrollHeight;
  msgsEl.style.scrollBehavior = '';
  S.unread = 0; paintJump();
}
function paintJump() {
  const show = !nearBottom();
  $('#jump').classList.toggle('show', show);
  $('#jumpN').textContent = S.unread ? `${S.unread} nuevo${S.unread > 1 ? 's' : ''}` : 'Ir al final';
}
msgsEl.addEventListener('scroll', () => { if (nearBottom()) S.unread = 0; paintJump(); });
$('#jump').onclick = () => scrollBottom();

function linkify(text, parent) {
  const re = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/gi; let last = 0, m;
  while ((m = re.exec(text))) {
    parent.append(text.slice(last, m.index));
    const a = document.createElement('a'); a.href = m[0]; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; a.textContent = m[0];
    parent.append(a); last = m.index + m[0].length;
  }
  parent.append(text.slice(last));
}

function buildMsg(m, prev) {
  if (m.system) { const d = document.createElement('div'); d.className = 'sys'; d.textContent = m.text; return d; }
  const mine = m.uid === S.me.id;
  const cont = prev && !prev.system && prev.uid === m.uid && m.ts - prev.ts < 5 * 60 * 1000;
  const el = document.createElement('div');
  el.className = `msg ${mine ? 'me' : 'other'} ${cont ? 'cont' : 'first'}`;
  const av = document.createElement('div'); av.className = 'av'; av.style.cssText = avStyle(m.uid); av.textContent = initial(m.name);
  const bub = document.createElement('div'); bub.className = 'bub';
  if (!mine && !cont) { const w = document.createElement('div'); w.className = 'who'; w.style.color = nameColor(m.uid); w.textContent = m.name; bub.append(w); }
  const t = document.createElement('div'); t.className = 'txt'; linkify(m.text, t);
  const tm = document.createElement('time'); tm.textContent = timeStr(m.ts);
  bub.append(t, tm);
  if (mine) el.append(bub); else el.append(av, bub);
  return el;
}
function renderAll() {
  msgsEl.textContent = '';
  if (!S.messages.length) { msgsEl.innerHTML = '<div class="empty"><b>👋</b>La sala está lista. Comparte el código y rompe el hielo.</div>'; return; }
  S.messages.forEach((m, i) => msgsEl.append(buildMsg(m, S.messages[i - 1])));
  scrollBottom(true);
}
function onMessage(m) {
  const wasBottom = nearBottom();
  const prev = S.messages[S.messages.length - 1];
  S.messages.push(m);
  const empty = $('.empty', msgsEl); if (empty) empty.remove();
  msgsEl.append(buildMsg(m, prev));
  const mine = m.uid === S.me.id;
  if (mine || wasBottom) scrollBottom(); else { if (!m.system) S.unread++; paintJump(); }
  if (m.system || mine) return;

  // notificaciones
  if (document.hidden || !document.hasFocus()) {
    S.away++; setTitle(); beep();
    if ('Notification' in window && Notification.permission === 'granted' && S.sound) {
      try { const n = new Notification(m.name, { body: m.text.slice(0, 120), tag: 'nexo-' + S.code }); n.onclick = () => { window.focus(); n.close(); }; } catch {}
    }
  } else if (!wasBottom || $('#side').classList.contains('open')) {
    beep(); toast(`${m.name}: ${m.text.slice(0, 60)}`, { onClick: () => { closeSide(); scrollBottom(); } });
  }
}
const resetAway = () => { if (S.away) { S.away = 0; setTitle(); } };
addEventListener('focus', resetAway);
document.addEventListener('visibilitychange', () => { if (!document.hidden) resetAway(); });

function renderTyping(list) {
  const el = $('#typingLine');
  if (!list.length) { el.classList.remove('on'); return; }
  const names = list.map(u => u.name);
  const txt = names.length === 1 ? `${names[0]} está escribiendo` : names.length === 2 ? `${names[0]} y ${names[1]} están escribiendo` : 'Varias personas están escribiendo';
  el.innerHTML = '<span class="tdots"><span></span><span></span><span></span></span><span></span>';
  el.lastChild.textContent = txt; el.classList.add('on');
}

/* ---------- composer ---------- */
const input = $('#input');
function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 140) + 'px'; $('#sendBtn').disabled = !input.value.trim(); }
function stopTyping() { clearTimeout(S.typingTimer); if (S.isTyping) { S.isTyping = false; send({ type: 'typing', on: false }); } }
input.addEventListener('input', () => {
  autosize();
  if (!input.value.trim()) return stopTyping();
  if (!S.isTyping) { S.isTyping = true; send({ type: 'typing', on: true }); }
  clearTimeout(S.typingTimer); S.typingTimer = setTimeout(stopTyping, 2500);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim(); if (!text) return;
  if (!S.ws || S.ws.readyState !== 1) return toast('Sin conexión. Reintentando…');
  stopTyping(); send({ type: 'msg', text });
  input.value = ''; autosize(); input.focus();
});

/* ---------- barra lateral ---------- */
const openSide = () => { $('#side').classList.add('open'); $('#scrim').classList.add('show'); };
const closeSide = () => { $('#side').classList.remove('open'); $('#scrim').classList.remove('show'); };
$('#openSide').onclick = openSide; $('#closeSide').onclick = closeSide; $('#scrim').onclick = closeSide;
$('#codeBtn').onclick = $('#copyCode').onclick = () => copy(S.code, 'Código copiado: ' + fmtCode(S.code));
$('#copyLink').onclick = $('#shareTop').onclick = shareLink;
$('#soundBtn').onclick = () => {
  S.sound = !S.sound; localStorage.setItem('nexo.sound', S.sound ? '1' : '0'); paintSound();
  if (S.sound) askNotifPermission();
  toast(S.sound ? 'Notificaciones activadas' : 'Notificaciones silenciadas');
};

/* ---------- modal ---------- */
const modal = $('#modal'), form = $('#mForm'), inCode = $('#inCode'), inName = $('#inName'), mErr = $('#mErr');
let mode = null;
const MODES = {
  create: { ico: '#i-plus', title: 'Crear un chat', sub: 'Elige cómo quieres que te vean. Generaremos un código único.', ok: 'Crear sala', code: false, name: true },
  join: { ico: '#i-key', title: 'Unirme a un chat', sub: 'Introduce el código de 6 dígitos que te han pasado.', ok: 'Entrar', code: true, name: true },
  rename: { ico: '#i-edit', title: 'Cambiar nombre', sub: 'Todos verán tu nuevo nombre al instante.', ok: 'Guardar', code: false, name: true },
  leave: { ico: '#i-out', title: '¿Abandonar el grupo?', sub: 'Saldrás de la sala. Si quedas solo, la sala se cerrará y el historial desaparecerá.', ok: 'Abandonar', code: false, name: false },
};
function openModal(m, prefill = {}) {
  mode = m; const c = MODES[m];
  $('#mIco use').setAttribute('href', c.ico);
  $('#mTitle').textContent = c.title; $('#mSub').textContent = c.sub; $('#mOk').textContent = c.ok;
  $('#fCode').hidden = !c.code; $('#fName').hidden = !c.name;
  inCode.value = prefill.code ? fmtCode(prefill.code) : '';
  inName.value = m === 'rename' ? S.me.name : (localStorage.getItem('nexo.name') || '');
  $('#mOk').classList.toggle('primary', m !== 'leave'); $('#mOk').classList.toggle('danger', m === 'leave');
  clearErr(); modal.classList.add('open'); modal.setAttribute('aria-hidden', 'false');
  setTimeout(() => (c.code && !prefill.code ? inCode : c.name ? inName : $('#mOk')).focus(), 120);
  if (m === 'create' || m === 'join') askNotifPermission();
}
function closeModal() { modal.classList.remove('open'); modal.setAttribute('aria-hidden', 'true'); $('#mOk').disabled = false; }
function showErr(t) { mErr.textContent = t; mErr.classList.remove('show'); void mErr.offsetWidth; mErr.classList.add('show'); }
function clearErr() { mErr.classList.remove('show'); }

$$('[data-open]').forEach(b => b.onclick = () => openModal(b.dataset.open));
$('#modalClose').onclick = $('#mCancel').onclick = closeModal;
modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeModal(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeSide(); } });
inCode.addEventListener('input', () => { const d = inCode.value.replace(/\D/g, '').slice(0, 6); inCode.value = d.length > 3 ? fmtCode(d) : d; clearErr(); });
inName.addEventListener('input', clearErr);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = inName.value.trim(), code = inCode.value.replace(/\D/g, '');
  if (mode === 'leave') {
    S.closing = true; stopTyping(); send({ type: 'leave' });
    setTimeout(() => { try { S.ws && S.ws.close(); } catch {} S.ws = null; }, 100);
    store.clear(); S.inChat = false; S.me = null; closeModal(); closeSide(); setTitle(); show('home'); toast('Has salido del grupo');
    return;
  }
  if (MODES[mode].name && !name) { showErr('Escribe un nombre o apodo.'); inName.focus(); return; }
  if (mode === 'join' && code.length !== 6) { showErr('El código debe tener 6 dígitos.'); inCode.focus(); return; }
  if (mode === 'rename') { send({ type: 'rename', name }); closeModal(); localStorage.setItem('nexo.name', name); return; }
  localStorage.setItem('nexo.name', name);
  $('#mOk').disabled = true;
  try { await request(mode === 'create' ? { type: 'create', name } : { type: 'join', code, name }); }
  catch (err) { $('#mOk').disabled = false; showErr(err.message); if (err.code === 'name') inName.focus(); else if (mode === 'join') inCode.focus(); }
});

$('#renameBtn').onclick = () => { closeSide(); openModal('rename'); };
$('#leaveBtn').onclick = () => { closeSide(); openModal('leave'); };
$('#brandLink').onclick = (e) => { e.preventDefault(); $('#leaveBtn').click(); };

/* ---------- arranque ---------- */
(async function init() {
  const sess = store.get();
  const urlCode = (new URLSearchParams(location.search).get('c') || '').replace(/\D/g, '').slice(0, 6);
  if (sess && (!urlCode || urlCode === sess.code)) {
    try { await request({ type: 'join', code: sess.code, token: sess.token }); return; }
    catch { store.clear(); S.closing = false; }
  }
  if (urlCode.length === 6) {
    openModal('join', { code: urlCode });
    try {
      const r = await (await fetch('/api/room/' + urlCode)).json();
      if (r.status === 'closed') showErr('Esta sala ya está cerrada.');
      else if (r.status === 'missing') showErr('No existe ninguna sala con ese código.');
    } catch {}
  }
})();
