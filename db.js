'use strict';
/**
 * NEXO · persistencia opcional en PostgreSQL (Neon u otro Postgres).
 * Si DATABASE_URL no está definida, NEXO funciona 100 % en memoria y las salas permanentes se desactivan.
 *
 *  DATABASE_URL   cadena de conexión de Neon (conviene la versión "pooled", con sslmode=require)
 *  Solo existe en el servidor (variable de entorno): nunca se envía al navegador ni se guarda en el repo.
 */
const url = process.env.DATABASE_URL || '';
const r2 = require('./r2');
const supa = require('./supa');
const disk = require('./disk');
const store = disk.enabled ? disk : r2.enabled ? r2 : supa; // disco local, R2 o Supabase Storage
const storeName = disk.enabled ? 'disk' : r2.enabled ? 'r2' : 'supabase';
let useR2 = false; // true cuando Cloudflare R2 está configurado y responde
const MAX_STORED_MSGS = +process.env.MAX_STORED_MESSAGES || 20000; // por sala

let pool = null;
const enabled = !!url;

const SCHEMA = [
  `create table if not exists nexo_rooms (
     code text primary key,
     name text not null default '',
     image text not null default '',
     theme text not null default 'nexo',
     locked boolean not null default false,
     pass_hash text,
     recovery_hash text,
     pinned jsonb not null default '[]',
     members jsonb not null default '{}',
     bans jsonb not null default '[]',
     created_at timestamptz not null default now(),
     last_active timestamptz not null default now())`,
  `create table if not exists nexo_messages (
     id text primary key,
     room text not null references nexo_rooms(code) on delete cascade,
     ts bigint not null,
     data jsonb not null)`,
  `create index if not exists nexo_messages_room_ts on nexo_messages (room, ts desc)`,
  `create table if not exists nexo_files (
     id text primary key,
     room text not null references nexo_rooms(code) on delete cascade,
     mime text not null, kind text not null, name text not null, size integer not null,
     data bytea)`,
  `alter table nexo_files alter column data drop not null`, // con R2 los bytes no van en la base de datos
];

async function init() {
  if (!enabled) return false;
  const { Pool } = require('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  // Neon duerme las conexiones inactivas: pool pequeño, cierre de inactivas rápido y keep-alive.
  pool = new Pool({ connectionString: url, max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000, keepAlive: true, ssl: local ? false : true });
  pool.on('error', (e) => console.error('[db]', e.message));
  try { for (const sql of SCHEMA) await pool.query(sql); }
  catch (e) { pool.end().catch(() => {}); throw e; } // el servidor reintentará con un pool nuevo
  if (store.enabled) {
    try { useR2 = await store.init(); console.log(`[${storeName}] almacenamiento listo: archivos de salas permanentes en el bucket`, store.BUCKET); }
    catch (e) { useR2 = false; console.error(`[${storeName}] desactivado, los archivos se guardarán en PostgreSQL:`, e.message); }
  }
  return true;
}
const q = (sql, params) => pool.query(sql, params);
const j = (x) => JSON.stringify(x);

/* ---------- salas ---------- */
async function insertRoom(r) {
  await q(`insert into nexo_rooms (code,name,pass_hash,recovery_hash,members) values ($1,$2,$3,$4,$5)`, [r.code, r.name, r.passHash, r.recoveryHash, j(r.members)]);
}
async function saveRoom(r) {
  await q(`update nexo_rooms set name=$2,image=$3,theme=$4,locked=$5,pass_hash=$6,recovery_hash=$7,pinned=$8,members=$9,bans=$10,last_active=now() where code=$1`,
    [r.code, r.name, r.image, r.theme, r.locked, r.passHash, r.recoveryHash, j(r.pinned), j(r.members), j(r.bans)]);
}
async function deleteRoom(code) { // borrado definitivo: mensajes, metadatos y bytes (también en R2)
  const ids = useR2 ? (await q(`select id from nexo_files where room=$1`, [code])).rows.map((x) => x.id) : [];
  await q(`delete from nexo_rooms where code=$1`, [code]);
  for (const id of ids) store.del(id).catch((e) => console.error(`[${storeName}]`, e.message));
}
async function loadRoom(code, limit) {
  const r = await q(`select * from nexo_rooms where code=$1`, [code]);
  if (!r.rows.length) return null;
  const m = await q(`select data from nexo_messages where room=$1 order by ts desc limit $2`, [code, limit]);
  return { row: r.rows[0], messages: m.rows.map((x) => x.data).reverse() };
}
async function roomInfo(code) { const r = await q(`select (pass_hash is not null) as pass, locked from nexo_rooms where code=$1`, [code]); return r.rows[0] || null; }

/* ---------- mensajes ---------- */
async function upsertMessage(room, msg) {
  await q(`insert into nexo_messages (id,room,ts,data) values ($1,$2,$3,$4) on conflict (id) do update set data=excluded.data`, [msg.id, room, msg.ts, j(msg)]);
}
async function getMessage(room, id) { const r = await q(`select data from nexo_messages where room=$1 and id=$2`, [room, id]); return r.rows[0] && r.rows[0].data; }
async function olderMessages(room, before, limit) {
  const r = await q(`select data from nexo_messages where room=$1 and ts<$2 order by ts desc limit $3`, [room, before, limit + 1]);
  const more = r.rows.length > limit;
  return { messages: r.rows.slice(0, limit).map((x) => x.data).reverse(), more };
}
async function trimMessages(room) { // tope de historial por sala
  const r = await q(`select id, data->'att'->>'id' as fid from nexo_messages where room=$1 order by ts desc offset $2`, [room, MAX_STORED_MSGS]);
  if (!r.rows.length) return;
  await q(`delete from nexo_messages where id = any($1)`, [r.rows.map((x) => x.id)]);
  for (const x of r.rows) if (x.fid) delFile(x.fid).catch(() => {});
}

/* ---------- archivos de salas permanentes: bytes en Cloudflare R2 (o en Postgres si no hay R2) ---------- */
async function putFile(room, f) {
  if (useR2) await store.put(f.id, f.buf, f.mime);
  await q(`insert into nexo_files (id,room,mime,kind,name,size,data) values ($1,$2,$3,$4,$5,$6,$7) on conflict (id) do nothing`, [f.id, room, f.mime, f.kind, f.name, f.size, useR2 ? null : f.buf]);
}
async function getFile(id) {
  const r = await q(`select id,mime,kind,name,size,data from nexo_files where id=$1`, [id]);
  const row = r.rows[0]; if (!row) return null;
  if (!row.data) row.data = await store.get(id); // archivo guardado en R2
  return row.data ? row : null;
}
async function delFile(id) {
  await q(`delete from nexo_files where id=$1`, [id]);
  if (store.enabled) store.del(id).catch((e) => console.error(`[${storeName}]`, e.message));
}
async function roomStoredBytes(code) { return +(await q(`select coalesce(sum(size),0) as n from nexo_files where room=$1`, [code])).rows[0].n; }
async function totalStoredBytes() { return +(await q(`select coalesce(sum(size),0) as n from nexo_files`)).rows[0].n; }
const filesBackend = () => (useR2 ? storeName : 'postgres');

module.exports = { enabled, init, insertRoom, saveRoom, deleteRoom, loadRoom, roomInfo, upsertMessage, getMessage, olderMessages, trimMessages, putFile, getFile, delFile, roomStoredBytes, totalStoredBytes, filesBackend, MAX_STORED_MSGS };
