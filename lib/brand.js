// The server's own name, colour and logo, as the owner sets them on the admin page (Access → Branding): shown where
// people meet this server before they are in (the sign-in screen, the phone's sign-in page, an invite and its mail)
// and in the bar at the top of the app. Nothing of how TesFlix works changes with it.
//
// config.brand = {name, accent, logo: {file, type, v}}
//   name    up to 32 characters; not set: TesFlix
//   accent  a colour as #rrggbb; not set: none (the pages keep their own)
//   logo    a picture kept in <config>/brand/: PNG, JPEG or WebP, checked by its first bytes, never SVG (a picture
//           that can carry script has no place on a page everyone opens). `v` changes with each upload, so a new
//           one is a new address and no cache shows the old.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as config from './config.js';
import { settings } from './config.js';

export const NAME = 'TesFlix';
const MAX_LOGO = 400 * 1024;
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const dir = () => path.join(settings.configDir, 'brand');
const kept = () => (config.get() || {}).brand || {}; // (nothing read yet, as in a test of one function: nothing set)

const TYPES = [
  ['image/png', 'png', (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a],
  ['image/jpeg', 'jpg', (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/webp', 'webp', (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
];

/** What every page may know: {name, custom, accent, logo} (logo: its address, or null). */
export function shown() {
  const b = kept(), name = String(b.name || '').trim();
  return { name: name || NAME, custom: !!name && name !== NAME, accent: /^#[0-9a-f]{6}$/.test(b.accent || '') ? b.accent : null, logo: b.logo && b.logo.file ? `/brand/logo?v=${b.logo.v}` : null };
}
export function set(patch = {}) {
  const b = { ...kept() };
  if (patch.name !== undefined) {
    const name = String(patch.name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
    if (name.length > 32) throw bad('A name is up to 32 characters.');
    if (name) b.name = name; else delete b.name;
  }
  if (patch.accent !== undefined) {
    const c = String(patch.accent || '').trim().toLowerCase();
    if (!c) delete b.accent;
    else if (/^#[0-9a-f]{6}$/.test(c)) b.accent = c;
    else throw bad('A colour is written #rrggbb, such as #4c9dff.');
  }
  config.update({ brand: b });
  return shown();
}
/** Keep a logo from a data: address (what the admin page reads a chosen file as). */
export function setLogo(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('A logo is a PNG, JPEG or WebP picture.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_LOGO) throw bad('That picture is over 400 KB. A logo of 512 pixels across is plenty.');
  const type = TYPES.find(([, , is]) => is(buf));
  if (!type) throw bad('That file isn’t a PNG, JPEG or WebP picture.');
  fs.mkdirSync(dir(), { recursive: true });
  const was = kept().logo, file = `logo.${type[1]}`;
  if (was && was.file && was.file !== file) { try { fs.unlinkSync(path.join(dir(), was.file)); } catch {} }
  fs.writeFileSync(path.join(dir(), file), buf);
  config.update({ brand: { ...kept(), logo: { file, type: type[0], v: crypto.randomBytes(4).toString('hex') } } });
  return shown();
}
export function clearLogo() {
  const was = kept().logo;
  if (was && was.file) { try { fs.unlinkSync(path.join(dir(), was.file)); } catch {} }
  const b = { ...kept() }; delete b.logo;
  config.update({ brand: b });
  return shown();
}
/** The logo's file: {path, type}, or null. Only a name this module wrote is ever opened. */
export function logoFile() {
  const l = kept().logo;
  if (!l || !/^logo\.(png|jpg|webp)$/.test(l.file || '')) return null;
  const p = path.join(dir(), l.file);
  return fs.existsSync(p) ? { path: p, type: l.type } : null;
}
/** Black or white, whichever reads on this colour (for the words on a button of it). */
export function inkOn(hex) {
  const n = parseInt(String(hex || '#ffffff').slice(1), 16), lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return L > 0.4 ? '#050506' : '#ffffff';
}
