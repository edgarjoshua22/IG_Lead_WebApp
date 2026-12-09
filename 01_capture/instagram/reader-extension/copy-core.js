'use strict';
// Copies ../reader/core.js into this folder. Chrome's "Load unpacked" cannot reach files outside
// the extension folder, so sw.js imports this copy. Run after any change to reader/core.js:
//   node 01_capture/instagram/reader-extension/copy-core.js
// tests/reader-extension.test.js fails if the two copies differ.
const fs = require('node:fs');
const path = require('node:path');

const from = path.join(__dirname, '..', 'reader', 'core.js');
const to = path.join(__dirname, 'core.js');
fs.copyFileSync(from, to);
console.log('copied reader/core.js -> reader-extension/core.js');
