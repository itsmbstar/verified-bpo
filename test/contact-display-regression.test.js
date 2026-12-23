const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('job detail route decrypts stored HR phone and WhatsApp contacts before rendering', () => {
  const server = read('server.js');
  assert.match(server, /job\.hrNumber\s*=\s*job\.hrNumberEncrypted\s*\?\s*decryptData\(job\.hrNumberEncrypted\)\s*:\s*null/);
  assert.match(server, /job\.hrWhatsapp\s*=\s*job\.hrWhatsappEncrypted\s*\?\s*decryptData\(job\.hrWhatsappEncrypted\)\s*:\s*null/);
  assert.match(server, /job\.hrEmail\s*=\s*job\.hrEmailEncrypted\s*\?\s*decryptData\(job\.hrEmailEncrypted\)\s*:\s*null/);
});

test('job detail template provides conditional Call, WhatsApp and Email HR actions', () => {
  const view = read('views/job-detail.ejs');
  assert.match(view, /if \(job\.hrNumber\)/);
  assert.match(view, /callHR\('<%= job\.hrNumber %>'\)/);
  assert.match(view, /if \(job\.hrWhatsapp\)/);
  assert.match(view, /https:\/\/wa\.me\//);
  assert.match(view, /if \(job\.hrEmail\)/);
  assert.match(view, /emailHR\('<%= job\.hrEmail %>'/);
});

test('walk-in detail template provides conditional WhatsApp, Call and Email HR actions', () => {
  const view = read('views/walkin/detail.ejs');
  assert.match(view, /if \(walkIn\.whatsappNumber\)/);
  assert.match(view, /https:\/\/wa\.me\//);
  assert.match(view, /if \(walkIn\.contactPhone\)/);
  assert.match(view, /href="tel:<%= walkIn\.contactPhone %>"/);
  assert.match(view, /if \(walkIn\.contactEmail\)/);
  assert.match(view, /href="mailto:<%= walkIn\.contactEmail %>/);
});

test('walk-in listing card retains conditional WhatsApp, Call and Email actions', () => {
  const view = read('views/partials/walkin-card.ejs');
  assert.match(view, /if \(walkin\.whatsappNumber\)/);
  assert.match(view, /if \(walkin\.contactPhone\)/);
  assert.match(view, /tel:<%= walkin\.contactPhone %>/);
  assert.match(view, /if \(walkin\.contactEmail\)/);
});

test('job admin create and edit routes encrypt HR contact fields before saving', () => {
  const server = read('server.js');
  assert.ok((server.match(/data\.hrNumberEncrypted\s*=\s*encryptData\(data\.hrNumber\)/g) || []).length >= 2);
  assert.ok((server.match(/data\.hrWhatsappEncrypted\s*=\s*encryptData\(data\.hrWhatsapp\)/g) || []).length >= 2);
  assert.ok((server.match(/data\.hrEmailEncrypted\s*=\s*encryptData\(data\.hrEmail\)/g) || []).length >= 2);
});
