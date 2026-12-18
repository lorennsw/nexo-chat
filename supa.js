'use strict';
/**
 * NEXO · almacenamiento de archivos en Supabase Storage (API REST, sin dependencias).
 *  SUPABASE_URL          https://<proyecto>.supabase.co
 *  SUPABASE_SECRET_KEY   clave secreta (sb_secret_...) o service_role. SOLO variable de entorno del servidor.
 *  SUPABASE_BUCKET       bucket privado (por defecto "nexo-files"; se crea si no existe)
 */
const URL_ = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.SUPABASE_SECRET_KEY || '';
const BUCKET = process.env.SUPABASE_BUCKET || 'nexo-files';
const enabled = !!(URL_ && KEY);
const H = (extra = {}) => ({ apikey: KEY, Authorization: `Bearer ${KEY}`, ...extra });
const obj = (key) => `${URL_}/storage/v1/object/${BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`;

async function init() {
  if (!enabled) return false;
  const r = await fetch(`${URL_}/storage/v1/bucket/${BUCKET}`, { headers: H() });
  if (r.status === 200) return true;
  if (r.status === 401 || r.status === 403) throw new Error('Supabase: clave sin permiso');
  const c = await fetch(`${URL_}/storage/v1/bucket`, { method: 'POST', headers: H({ 'Content-Type': 'application/json' }), body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) });
  if (!c.ok && c.status !== 409) throw new Error(`Supabase: no se pudo crear el bucket (${c.status}) ${(await c.text()).slice(0, 120)}`);
  return true;
}
const put = async (key, buf, mime) => {
  const r = await fetch(obj(key), { method: 'POST', headers: H({ 'Content-Type': mime || 'application/octet-stream', 'x-upsert': 'true' }), body: buf });
  if (!r.ok) throw new Error(`Supabase put ${r.status} ${(await r.text()).slice(0, 120)}`);
};
const get = async (key) => {
  const r = await fetch(obj(key), { headers: H() });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`Supabase get ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
};
const del = async (key) => {
  const r = await fetch(obj(key), { method: 'DELETE', headers: H() });
  if (!r.ok && r.status !== 404 && r.status !== 400) throw new Error(`Supabase delete ${r.status}`);
};
module.exports = { enabled, init, put, get, del, BUCKET };
