'use strict';
// Fixed id of the unpacked reader extension (P4). manifest.json carries a public `key`, so Chrome
// derives the same id on every machine: sha256 of the DER public key, first 32 hex chars, each
// mapped 0-f -> a-p. The service only accepts requests with Origin chrome-extension://<that id>.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const paths = require('../../../_shared/lib/paths.js');

const MANIFEST = path.join(paths.READER_EXTENSION, 'manifest.json');

function extensionIdFromKey(b64) {
  const hex = crypto.createHash('sha256').update(Buffer.from(String(b64 == null ? '' : b64), 'base64')).digest('hex').slice(0, 32);
  return hex.replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

const EXTENSION_ID = extensionIdFromKey(JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).key);
const EXTENSION_ORIGIN = 'chrome-extension://' + EXTENSION_ID;

module.exports = { extensionIdFromKey, EXTENSION_ID, EXTENSION_ORIGIN, MANIFEST };
