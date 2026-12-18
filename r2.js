'use strict';
/**
 * NEXO · almacenamiento de archivos en Cloudflare R2 (API compatible con S3, firma AWS SigV4, sin dependencias).
 *
 *  R2_ACCOUNT_ID         ID de la cuenta de Cloudflare (no es secreto; está en el panel de R2)
 *  R2_BUCKET             nombre del bucket (por defecto "nexo-files"; se intenta crear si no existe)
 *  Credenciales, una de las dos formas:
 *   a) R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY      (claves S3 de R2)
 *   b) R2_API_TOKEN                                  (token de API con permiso de R2; el id se consulta a Cloudflare
 *                                                     y el secreto es el SHA-256 del token, como documenta Cloudflare)
 * Todo esto solo vive como variables de entorno del servidor; nunca va al navegador ni al repositorio.
 */
const crypto = require('crypto');

const ACCOUNT = process.env.R2_ACCOUNT_ID || '';
const BUCKET = process.env.R2_BUCKET || 'nexo-files';
let ACCESS = process.env.R2_ACCESS_KEY_ID || '';
let SECRET = process.env.R2_SECRET_ACCESS_KEY || '';
const API_TOKEN = process.env.R2_API_TOKEN || '';
const ENDPOINT = process.env.R2_ENDPOINT || (ACCOUNT ? `https://${ACCOUNT}.r2.cloudflarestorage.com` : '');
const enabled = !!(ACCOUNT && ((ACCESS && SECRET) || API_TOKEN));

const sha256hex = (d) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Firma AWS SigV4. Devuelve el valor de la cabecera Authorization. (Exportada para poder probarla con vectores oficiales.) */
function sign({ method, host, path, query = '', headers, payloadHash, amzDate, region, service, access, secret }) {
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [method, path, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const day = amzDate.slice(0, 8), scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const kDate = hmac('AWS4' + secret, day), kRegion = hmac(kDate, region), kService = hmac(kRegion, service), kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

async function credentials() {
  if (ACCESS && SECRET) return;
  // Cloudflare: Access Key ID = id del token; Secret Access Key = SHA-256 del valor del token
  const r = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { Authorization: `Bearer ${API_TOKEN}` } });
  const j = await r.json().catch(() => ({}));
  if (!j.success || !j.result || !j.result.id) throw new Error('R2_API_TOKEN no válido');
  ACCESS = j.result.id; SECRET = sha256hex(API_TOKEN);
}

async function req(method, key, body, extra = {}) {
  const host = new URL(ENDPOINT).host;
  const path = `/${BUCKET}` + (key ? '/' + key.split('/').map(enc).join('/') : '');
  const payload = body || Buffer.alloc(0);
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const headers = { host, 'x-amz-content-sha256': sha256hex(payload), 'x-amz-date': amzDate };
  const auth = sign({ method, host, path, headers, payloadHash: headers['x-amz-content-sha256'], amzDate, region: 'auto', service: 's3', access: ACCESS, secret: SECRET });
  return fetch(ENDPOINT + path, { method, headers: { ...headers, Authorization: auth, ...extra }, body: method === 'PUT' && payload.length ? payload : undefined });
}

let ready = null;
async function init() {
  if (!enabled) return false;
  await credentials();
  let r = await req('HEAD', '');
  if (r.status === 404) { // el bucket no existe: se intenta crear
    r = await req('PUT', '');
    if (!r.ok && r.status !== 409) throw new Error(`R2: no se pudo crear el bucket "${BUCKET}" (${r.status}). Créalo en el panel de Cloudflare o da permiso de edición al token.`);
  } else if (r.status === 403 || r.status === 401) throw new Error('R2: credenciales sin permiso sobre el bucket');
  else if (!r.ok) throw new Error(`R2: error ${r.status} al comprobar el bucket`);
  return true;
}
const put = async (key, buf, mime) => { const r = await req('PUT', key, buf, { 'Content-Type': mime || 'application/octet-stream' }); if (!r.ok) throw new Error(`R2 put ${r.status}`); };
const get = async (key) => { const r = await req('GET', key); if (r.status === 404) return null; if (!r.ok) throw new Error(`R2 get ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
const del = async (key) => { const r = await req('DELETE', key); if (!r.ok && r.status !== 404) throw new Error(`R2 delete ${r.status}`); };

module.exports = { enabled, init, put, get, del, sign, sha256hex, BUCKET };
