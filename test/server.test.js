'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

/** Arranca un servidor propio para la prueba y lo cierra al terminar. */
async function boot(t, env = {}) {
  const port = await freePort();
  const srv = spawn(process.execPath, ['-r', './test/fake-db.js', 'server.js'], { cwd: ROOT, env: { ...process.env, DATABASE_URL: '', RENDER: '', TRUST_PROXY: '', FAKE_DB: '', ...env, PORT: port }, stdio: ['ignore', 'pipe', 'inherit'] });
  const clients = [];
  t.after(() => { clients.forEach((c) => c.ws.terminate()); srv.kill(); });
  await new Promise((res) => srv.stdout.once('data', res));
  await sleep(100);
  const http = `http://127.0.0.1:${port}`;
  const client = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const c = { ws, got: [] };
    ws.on('message', (d) => c.got.push(JSON.parse(d)));
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
    /** envía y devuelve la primera respuesta de alguno de los tipos pedidos */
    c.ask = async (msg, ...types) => {
      const from = c.got.length;
      ws.send(JSON.stringify(msg));
      for (let i = 0; i < 100; i++) { const r = c.got.slice(from).find((m) => types.includes(m.type)); if (r) return r; await sleep(20); }
      throw new Error('sin respuesta a ' + msg.type);
    };
    clients.push(c); return c;
  };
  return { http, port, client };
}

test('la cola de mensajes se entrega entera, sin duplicados ni silencios', async (t) => {
  const { client } = await boot(t);
  const a = await client(); await a.ask({ type: 'create', name: 'ana' }, 'joined');
  for (let i = 1; i <= 6; i++) await a.ask({ type: 'msg', text: 'm' + i, cid: 'c' + i }, 'ack');
  const wait = await a.ask({ type: 'msg', text: 'm7', cid: 'c7' }, 'nack');
  assert.ok(wait.ms > 0 && wait.ms <= 8100);
  await sleep(wait.ms);
  await a.ask({ type: 'msg', text: 'm7', cid: 'c7' }, 'ack');
  await a.ask({ type: 'msg', text: 'm7', cid: 'c7' }, 'ack'); // repetido
  assert.equal(a.got.filter((m) => m.type === 'message' && !m.message.system).length, 7);
  assert.equal(a.got.filter((m) => m.type === 'notice').length, 0);
});

test('salir y volver a entrar no quita el silencio; el administrador sí', async (t) => {
  const { client } = await boot(t);
  const a = await client(); const { code } = await a.ask({ type: 'create', name: 'ana' }, 'joined');
  const b = await client(); let me = (await b.ask({ type: 'join', code, name: 'beto' }, 'joined')).me;
  await a.ask({ type: 'admin', act: 'mute', uid: me.id }, 'users');
  await b.ask({ type: 'leave' }, 'left');
  me = (await b.ask({ type: 'join', code, name: 'beto' }, 'joined')).me;
  await b.ask({ type: 'msg', text: 'hola' }, 'notice');
  await a.ask({ type: 'admin', act: 'unmute', uid: me.id }, 'users');
  await b.ask({ type: 'leave' }, 'left');
  await b.ask({ type: 'join', code, name: 'beto' }, 'joined');
  await b.ask({ type: 'msg', text: 'ya puedo' }, 'message');
});

test('entrar en bucle se frena', async (t) => {
  const { client } = await boot(t, { MAX_JOINS_MIN: '3' });
  const a = await client(); const { code } = await a.ask({ type: 'create', name: 'ana' }, 'joined');
  const b = await client();
  for (let i = 0; i < 3; i++) { await b.ask({ type: 'join', code, name: 'x' }, 'joined'); await b.ask({ type: 'leave' }, 'left'); }
  assert.equal((await b.ask({ type: 'join', code, name: 'x' }, 'error', 'joined')).code, 'rate');
});

test('peticiones mal formadas dan 400 y no se sale de public/', async (t) => {
  const { http } = await boot(t);
  for (const p of ['/%', '/%00']) assert.equal((await fetch(http + p)).status, 400, p);
  assert.equal((await fetch(http + '/..%2fpackage.json')).status, 403);
  assert.equal((await fetch(http + '/')).status, 200);
});

test('un nombre de archivo recortado por la mitad de un emoji se descarga', async (t) => {
  const { client, http } = await boot(t);
  const a = await client(); const { code, token } = await a.ask({ type: 'create', name: 'ana' }, 'joined');
  const r = await fetch(http + '/upload', { method: 'POST', headers: { 'x-code': code, 'x-token': token, 'x-filename': encodeURIComponent('a'.repeat(99) + '😀.txt') }, body: 'hola' });
  assert.equal((await fetch(`${http}/f/${(await r.json()).id}`)).status, 200);
});

test('las cabeceras de proxy falsas no saltan el límite de intentos', async (t) => {
  const { http } = await boot(t);
  let status;
  for (let i = 0; i < 12; i++) status = (await (await fetch(http + '/api/room/000001', { headers: { 'cf-connecting-ip': '10.0.0.' + i } })).json()).status;
  assert.equal(status, 'rate');
});

test('con la base de datos caída no se dice que la sala no existe', async (t) => {
  const { client, http } = await boot(t, { FAKE_DB: 'down' });
  const a = await client();
  assert.equal((await a.ask({ type: 'join', code: '111111', token: 'x'.repeat(32) }, 'error')).code, 'server');
  assert.equal((await (await fetch(http + '/api/room/111111')).json()).status, 'unavailable');
});

test('sala permanente: se puede actuar sobre mensajes antiguos y borrada no revive', async (t) => {
  const { client } = await boot(t, { FAKE_DB: 'up' });
  const a = await client(); await a.ask({ type: 'join', code: '111111', name: 'ana' }, 'joined');
  const id = '1'.padStart(16, '0');
  assert.deepEqual(Object.keys((await a.ask({ type: 'react', id, emoji: '👍' }, 'msgupdate')).message.reactions), ['👍']);
  assert.equal((await a.ask({ type: 'del', id }, 'msgupdate')).message.deleted, true);
  await a.ask({ type: 'close' }, 'closed');
  const b = await client();
  assert.equal((await b.ask({ type: 'join', code: '111111', name: 'beto' }, 'error', 'joined')).code, 'closed');
});

test('los archivos estáticos van comprimidos y se revalidan con ETag', async (t) => {
  const { http } = await boot(t);
  const r = await fetch(http + '/app.js');
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.match(await r.text(), /JUNTILLO/);
  const again = await fetch(http + '/app.js', { headers: { 'if-none-match': r.headers.get('etag') } });
  assert.equal(again.status, 304);
});
