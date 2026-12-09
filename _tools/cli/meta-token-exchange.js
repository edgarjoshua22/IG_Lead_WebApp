#!/usr/bin/env node
'use strict';
// Phase 8 trial (2026-12-04): swaps the one-time code from the Instagram (Unified Login) sign-in for an access token.
// Reads the redirected URL (or bare code) from D:/DevCache/secrets/meta-code.txt and the app secret from
// D:/DevCache/secrets/meta-app-secret.txt; writes the token to D:/DevCache/secrets/meta-ig-token.txt.
// Never prints the secret, the code or the token.
const fs = require('fs');
const DIR = process.env.CRM_SECRETS_DIR || 'D:/DevCache/secrets';
const APP_ID = '1849943732920367'; // CRM Leads Reader
const REDIRECT = 'https://crm-leads.your-subdomain.workers.dev/auth/instagram';

function codeFrom(raw) {
  const s = raw.trim();
  const m = /[?&]code=([^&#\s]+)/.exec(s);
  return decodeURIComponent(m ? m[1] : s).replace(/#_$/, '');
}

async function main() {
  const secret = fs.readFileSync(`${DIR}/meta-app-secret.txt`, 'utf8').trim();
  const code = codeFrom(fs.readFileSync(`${DIR}/meta-code.txt`, 'utf8'));
  if (!secret || !code) throw new Error('app secret or code file is empty');
  const q = new URLSearchParams({ client_id: APP_ID, client_secret: secret, redirect_uri: REDIRECT, code });
  const r = await fetch(`https://graph.facebook.com/oauth/access_token?${q}`);
  const j = await r.json();
  if (!r.ok || !j.access_token) throw new Error(`exchange failed (${r.status}): ${(j.error && j.error.message) || 'no token in reply'}`);
  fs.writeFileSync(`${DIR}/meta-ig-token.txt`, j.access_token + '\n');
  fs.writeFileSync(`${DIR}/meta-code.txt`, ''); // a code works once; clear it
  console.log(`token saved (${j.token_type || 'token'}, length ${j.access_token.length}${j.expires_in ? `, expires in ${Math.round(j.expires_in / 86400)} days` : ', no expiry'})`);
}

if (require.main === module) main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
module.exports = { codeFrom };
