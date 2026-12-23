'use strict';
/**
 * NEXO · archivos de salas permanentes en el disco de esta máquina (misma interfaz que r2.js y supa.js).
 *  FILES_DIR   carpeta donde guardarlos, p. ej. /var/lib/nexo/files
 */
const fs = require('fs/promises');
const path = require('path');

const DIR = process.env.FILES_DIR ? path.resolve(process.env.FILES_DIR) : '';
const enabled = !!DIR;
const where = (key) => {
  if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('disco: identificador no válido'); // nunca rutas
  return path.join(DIR, key);
};
async function init() {
  if (!enabled) return false;
  await fs.mkdir(DIR, { recursive: true, mode: 0o700 });
  await fs.access(DIR, fs.constants.W_OK);
  return true;
}
const put = (key, buf) => fs.writeFile(where(key), buf, { mode: 0o600 });
const get = async (key) => { try { return await fs.readFile(where(key)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const del = (key) => fs.rm(where(key), { force: true });

module.exports = { enabled, init, put, get, del, BUCKET: DIR };
