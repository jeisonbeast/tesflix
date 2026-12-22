// The whole server in one file, for moving to another machine or coming back from a mistake: its settings
// (tesflix.json: every source, sign-in, invite, limit and the rest), its logo, and each guest's own Plex watch
// history. Made and restored on the admin page (Access → Backup).
//
// A backup holds every sign-in this server keeps, so it is as secret as /config itself. With a passphrase it is
// sealed (AES-256-GCM, the key from scrypt): without the passphrase it opens for nobody, this server included.
//
//   {tesflix_backup: 1, at, version, sealed: false, data: {config, files: {<name>: base64}}}
//   {tesflix_backup: 1, at, version, sealed: true, salt, iv, tag, data: base64 of the sealed JSON of {config, files}}
// Files: brand/logo.(png|jpg|webp) and watch/<person>.json, by those names alone: a restore writes nothing else.
// Not in it: what is fetched again by itself (Live TV lineups, pictures), the hidden browsers' profiles and Chrome.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as config from './config.js';
import { settings } from './config.js';

const FILE_OK = /^(?:brand\/logo\.(?:png|jpg|webp)|watch\/[A-Za-z0-9_.-]{1,120}\.json)$/;
const MAX_FILE = 5 * 1024 * 1024, MAX_FILES = 3000;
const bad = (message, code) => Object.assign(new Error(message), { status: 400, code });
const keyOf = (pass, salt) => crypto.scryptSync(String(pass), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

function filesNow() {
  const out = {};
  for (const dir of ['brand', 'watch']) {
    let names = [];
    try { names = fs.readdirSync(path.join(settings.configDir, dir)); } catch {}
    for (const n of names) { const name = `${dir}/${n}`; if (!FILE_OK.test(name)) continue; try { const b = fs.readFileSync(path.join(settings.configDir, dir, n)); if (b.length <= MAX_FILE) out[name] = b.toString('base64'); } catch {} }
  }
  return out;
}
/** The backup as an object to hand the owner's browser. `pass`: seal it. */
export function make(version, pass = '') {
  const data = { config: config.get(), files: filesNow() }, head = { tesflix_backup: 1, at: Date.now(), version: String(version || '') };
  if (!pass) return { ...head, sealed: false, data };
  if (String(pass).length < 8) throw bad('A passphrase is at least 8 characters.');
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyOf(pass, salt), iv);
  const sealed = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return { ...head, sealed: true, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: sealed.toString('base64') };
}
/** Read a backup: {config, files, at, version}. Throws a sentence for the owner when it isn't one, or the passphrase is wrong. */
export function open(b, pass = '') {
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { throw bad('That file isn’t a TesFlix backup.'); } }
  if (!b || b.tesflix_backup !== 1) throw bad('That file isn’t a TesFlix backup.');
  let data = b.data;
  if (b.sealed) {
    if (!pass) throw bad('This backup is sealed. Give its passphrase.', 'NEEDS_PASS');
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', keyOf(pass, Buffer.from(String(b.salt), 'base64')), Buffer.from(String(b.iv), 'base64'));
      d.setAuthTag(Buffer.from(String(b.tag), 'base64'));
      data = JSON.parse(Buffer.concat([d.update(Buffer.from(String(b.data), 'base64')), d.final()]).toString('utf8'));
    } catch { throw bad('That passphrase doesn’t open this backup.', 'BAD_PASS'); }
  }
  if (!data || typeof data.config !== 'object' || !data.config || Array.isArray(data.config) || typeof data.config.secret !== 'string') throw bad('That backup has no settings in it.');
  const files = {};
  for (const [name, v] of Object.entries(data.files && typeof data.files === 'object' ? data.files : {}).slice(0, MAX_FILES)) {
    if (!FILE_OK.test(name) || typeof v !== 'string') continue; // (a name that isn't one of ours is never written)
    const buf = Buffer.from(v, 'base64');
    if (buf.length <= MAX_FILE) files[name] = buf;
  }
  return { config: data.config, files, at: Number(b.at) || 0, version: String(b.version || '') };
}
/** What a backup holds, for the owner to see before it is put back: counts, never a secret. */
export const summary = (o) => ({ at: o.at, version: o.version, owner: (o.config.owner || {}).label || '', sources: (o.config.sources || []).length + (o.config.plex && o.config.plex.token ? 1 : 0),
  people: Object.keys(o.config.friends || {}).length, invites: (o.config.invites || []).length, histories: Object.keys(o.files).filter(n => n.startsWith('watch/')).length, logo: Object.keys(o.files).some(n => n.startsWith('brand/')) });
/**
 * Put a backup in this server's place. What was here is kept beside it first (tesflix.before-restore-<time>.json).
 * The server must be started again afterwards: everything it holds in memory is from before.
 */
export function restore(o) {
  const dir = settings.configDir;
  try { fs.copyFileSync(path.join(dir, 'tesflix.json'), path.join(dir, `tesflix.before-restore-${Date.now()}.json`)); } catch {}
  for (const d of ['brand', 'watch']) { try { for (const n of fs.readdirSync(path.join(dir, d))) if (FILE_OK.test(`${d}/${n}`)) fs.unlinkSync(path.join(dir, d, n)); } catch {} }
  for (const [name, buf] of Object.entries(o.files)) { fs.mkdirSync(path.join(dir, path.dirname(name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), buf); }
  const state = config.get();
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, o.config);
  config.save();
}
