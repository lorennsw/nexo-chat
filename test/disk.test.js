'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('el almacén en disco guarda, lee y borra, y no admite rutas', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexo-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.FILES_DIR = path.join(dir, 'files');
  const disk = require('../disk');
  assert.equal(await disk.init(), true);
  const key = 'a'.repeat(32);
  await disk.put(key, Buffer.from('hola'));
  assert.equal(String(await disk.get(key)), 'hola');
  await disk.del(key);
  assert.equal(await disk.get(key), null);
  await assert.rejects(async () => disk.get('../../etc/passwd'));
});
