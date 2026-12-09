'use strict';
const { save } = require('../../_tools/cli/transcript-tool.js');

// Writes messages verbatim (dedupe:false), in the given order, so tests can build duplicate and out-of-order rows.
function writeTranscript(root, handle, msgs, { display_name = '' } = {}) {
  return save(handle, {
    display_name,
    new_messages: msgs.map((m) => ({ sender: m.sender, text: m.text, ts: m.ts, post: m.post })),
  }, { root, dedupe: false });
}

module.exports = { writeTranscript };
