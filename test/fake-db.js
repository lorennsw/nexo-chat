'use strict';
// Sustituye a db.js en las pruebas (node -r): misma interfaz, todo en memoria.
const path = require('path');
const state = process.env.FAKE_DB || '';
if (state) {
  const hex = (i) => i.toString(16).padStart(16, '0');
  const messages = new Map(); // id -> mensaje
  for (let i = 1; i <= 600; i++) messages.set(hex(i), { id: hex(i), uid: 'otro', name: 'Otro', text: 'antiguo ' + i, ts: i, reactions: {}, mentions: [] });
  let room = { code: '111111', name: 'Guardada', image: '', theme: 'nexo', locked: false, pass_hash: null, recovery_hash: null, pinned: [], members: {}, bans: [] };
  const fake = {
    enabled: true,
    init: async () => { if (state === 'down') throw new Error('sin conexión'); return true; },
    insertRoom: async () => {}, saveRoom: async () => {}, trimMessages: async () => {}, delFile: async () => {}, putFile: async () => {},
    deleteRoom: async () => { await new Promise((r) => setTimeout(r, 500)); room = null; },
    roomInfo: async (c) => (room && c === room.code ? { pass: false, locked: false } : null),
    loadRoom: async (c, limit) => (room && c === room.code ? { row: room, messages: [...messages.values()].slice(-limit) } : null),
    upsertMessage: async (c, m) => { messages.set(m.id, JSON.parse(JSON.stringify(m))); },
    getMessage: async (c, id) => messages.get(id) && JSON.parse(JSON.stringify(messages.get(id))),
    olderMessages: async () => ({ messages: [], more: false }),
    getFile: async () => null, roomStoredBytes: async () => 0, totalStoredBytes: async () => 0, filesBackend: () => 'postgres',
  };
  const file = path.join(__dirname, '..', 'db.js');
  require.cache[file] = { id: file, filename: file, loaded: true, exports: fake };
}
