#!/usr/bin/env node
/*
 * Encrypts / decrypts database backups with AES-256-GCM, so a lost pen drive or a leaked cloud folder
 * does not expose customer names, mobiles, PAN, seller photos or ID details.
 *
 *   node backup-crypt.js encrypt [in] [out] [--env path/to/.env]
 *   node backup-crypt.js decrypt [in] [out] [--env path/to/.env]
 *
 * In / out default to stdin / stdout. The password comes from BACKUP_PASSWORD (environment, or the
 * .env file given with --env). Without the password a backup cannot be opened – keep it safe, away
 * from the backups themselves.
 *
 * File format: "KJBK0001" | salt(16) | nonce prefix(8) | chunks.
 * Each chunk: length(4) | ciphertext | tag(16). The nonce is prefix + chunk number, and the last chunk is
 * marked in the authenticated data, so changed, re-ordered or cut-off files are all detected.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');

const MAGIC = Buffer.from('KJBK0001');
const CHUNK = 1024 * 1024;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

let partFile = null;
function fail(msg) {
  if (partFile) { try { fs.unlinkSync(partFile); } catch { /* ignore */ } }
  process.stderr.write(`backup-crypt: ${msg}\n`);
  process.exit(1);
}

function readEnvFile(path) {
  if (!fs.existsSync(path)) fail(`env file not found: ${path}`);
  for (const line of fs.readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*BACKUP_PASSWORD\s*=\s*(.*?)\s*$/.exec(line);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  return undefined;
}

function password(args) {
  const i = args.indexOf('--env');
  let p = process.env.BACKUP_PASSWORD;
  if (i >= 0) { p = readEnvFile(args[i + 1]) || p; args.splice(i, 2); }
  if (!p || p.startsWith('CHANGE_ME') || p.length < 12) fail('BACKUP_PASSWORD is missing or shorter than 12 characters (set it in .env).');
  return p;
}

function nonce(prefix, n) { const b = Buffer.alloc(12); prefix.copy(b, 0); b.writeUInt32BE(n, 8); return b; }

async function* chunks(stream, size) {
  let buf = Buffer.alloc(0);
  for await (const part of stream) {
    buf = Buffer.concat([buf, part]);
    while (buf.length >= size) { yield buf.subarray(0, size); buf = buf.subarray(size); }
  }
  yield buf;
}

function write(out, data) {
  return new Promise((resolve, reject) => { out.write(data, (e) => (e ? reject(e) : resolve())); });
}

async function encrypt(input, out, pass) {
  const salt = crypto.randomBytes(16), prefix = crypto.randomBytes(8);
  const key = crypto.scryptSync(pass, salt, 32, SCRYPT);
  await write(out, Buffer.concat([MAGIC, salt, prefix]));
  // Hold one chunk back so the last one can be marked as final.
  let n = 0, pending = null;
  const seal = async (data, final) => {
    if (n === 0xffffffff) fail('file too large');
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce(prefix, n++));
    c.setAAD(Buffer.from([final ? 1 : 0]));
    const ct = Buffer.concat([c.update(data), c.final()]);
    const len = Buffer.alloc(4); len.writeUInt32BE(ct.length);
    await write(out, Buffer.concat([len, ct, c.getAuthTag()]));
  };
  for await (const part of chunks(input, CHUNK)) {
    if (pending) await seal(pending, false);
    pending = Buffer.from(part);
  }
  await seal(pending || Buffer.alloc(0), true);
}

async function decrypt(input, out, pass) {
  let buf = Buffer.alloc(0), key = null, prefix = null, n = 0, done = false;
  const take = (k) => { const b = buf.subarray(0, k); buf = buf.subarray(k); return b; };
  const step = async (eof) => {
    if (!key) {
      if (buf.length < 32) { if (eof) fail('not a Kanaga backup file (too short)'); return false; }
      const head = take(32);
      if (!head.subarray(0, 8).equals(MAGIC)) fail('not an encrypted Kanaga backup file');
      key = crypto.scryptSync(pass, head.subarray(8, 24), 32, SCRYPT);
      prefix = head.subarray(24, 32);
      return true;
    }
    if (buf.length < 4) return false;
    const len = buf.readUInt32BE(0);
    if (len > CHUNK + 16) fail('backup file is damaged');
    if (buf.length < 4 + len + 16) return false;
    take(4);
    const ct = take(len), tag = take(16);
    // A chunk is final only if nothing follows it; try the matching flag.
    const final = eof && buf.length === 0;
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(prefix, n++));
    d.setAAD(Buffer.from([final ? 1 : 0]));
    d.setAuthTag(tag);
    let pt;
    try { pt = Buffer.concat([d.update(ct), d.final()]); } catch {
      if (final) {
        // Does it open as a middle chunk? Then the password is right and the file was cut off here.
        const m = crypto.createDecipheriv('aes-256-gcm', key, nonce(prefix, n - 1));
        m.setAAD(Buffer.from([0])); m.setAuthTag(tag);
        try { m.update(ct); m.final(); fail('backup file is incomplete (cut off)'); } catch { /* fall through */ }
      }
      fail(n === 1 ? 'wrong BACKUP_PASSWORD, or the file was changed' : 'backup file was changed or is damaged');
    }
    await write(out, pt);
    if (final) done = true;
    return true;
  };
  for await (const part of input) {
    buf = Buffer.concat([buf, part]);
    // Keep the last complete chunk until we know whether more data follows (it may be the final one).
    while (key === null ? buf.length >= 32 : buf.length >= 4 && buf.length > 4 + buf.readUInt32BE(0) + 16) {
      if (!(await step(false))) break;
    }
  }
  while (buf.length && (await step(true))) { /* drain */ }
  if (!done) fail('backup file is incomplete (cut off)');
}

(async () => {
  const args = process.argv.slice(2);
  const pass = password(args);
  const [mode, inPath, outPath] = args;
  if (mode !== 'encrypt' && mode !== 'decrypt') fail('usage: node backup-crypt.js encrypt|decrypt [in] [out] [--env file]');
  const input = inPath && inPath !== '-' ? fs.createReadStream(inPath) : process.stdin;
  const tmp = outPath && outPath !== '-' ? `${outPath}.part` : null;
  partFile = tmp;
  const out = tmp ? fs.createWriteStream(tmp, { mode: 0o600 }) : process.stdout;
  await (mode === 'encrypt' ? encrypt : decrypt)(input, out, pass);
  if (tmp) { await new Promise((r) => out.end(r)); fs.renameSync(tmp, outPath); partFile = null; }
})().catch((e) => fail(e.message || String(e)));
