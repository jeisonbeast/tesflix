// Addresses a person gives TesFlix to fetch (a playlist, a guide, a stream, an add-on).
// The owner's may be on the home network, since it is theirs. A friend's must be on the
// internet: the server fetches them from inside the owner's home, and must not be made to
// reach the owner's router, cameras or other machines.
//
// Three checks, because each alone can be walked round:
//   the address as written          (webUrl: no home-network numbers or names)
//   the number its name stands for  (publicLookup, at the moment of connecting: a name
//                                    anyone can register may point at 192.168.1.1)
//   every address it sends us on to (guardedFetch follows each redirect itself)
// ffmpeg does its own fetching and can't be given these, so what it plays for a friend goes
// through lib/guardrelay.js, which uses guardedFetch.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';

// IPv4 ranges that are not the internet: this machine, home networks, link-local, carrier NAT, protocol and test
// ranges, multicast and the reserved top.
const PRIVATE = [/^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^192\.0\.0\./, /^198\.1[89]\./, /^(22[4-9]|2[3-5]\d)\./];
const localV4 = (a) => PRIVATE.some(r => r.test(a));
// An IPv6 address as its eight numbers, or null.
function groupsOf(h) {
  let s = h;
  const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s); // (a dotted tail: ::ffff:10.0.0.1)
  if (v4) s = `${v4[1]}${((+v4[2] << 8) | +v4[3]).toString(16)}:${((+v4[4] << 8) | +v4[5]).toString(16)}`;
  const [a, b] = s.split('::');
  const head = a ? a.split(':') : [], tail = b !== undefined && b ? b.split(':') : [];
  const fill = b !== undefined ? 8 - head.length - tail.length : 0;
  const g = [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail].map(x => parseInt(x, 16));
  return g.length === 8 && g.every(x => x >= 0 && x <= 0xffff) ? g : null;
}
const v4In = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
function localV6(h) {
  const g = groupsOf(h);
  if (!g) return true; // (not understood: not let through)
  if (g.slice(0, 5).every(x => x === 0) && (g[5] === 0 || g[5] === 0xffff)) return g[5] === 0 && g[6] === 0 && g[7] <= 1 ? true : localV4(v4In(g[6], g[7])); // ::, ::1, and an IPv4 address written as IPv6
  if (g[0] === 0x64 && g[1] === 0xff9b) return localV4(v4In(g[6], g[7])); // through a NAT64 gateway
  if (g[0] === 0x2002) return localV4(v4In(g[1], g[2]));                    // 6to4: the IPv4 address is inside it
  if (g[0] === 0x2001 && g[1] === 0) return true;                           // Teredo
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0 || (g[0] & 0xff00) === 0xff00; // unique local, link-local, the old site-local, multicast
}
/** The IPv4 number inside an IPv6 one (::ffff:1.2.3.4, NAT64's 64:ff9b::, 6to4's 2002:), or ''. */
export function v4Inside(h) {
  const g = groupsOf(String(h).toLowerCase());
  if (!g) return '';
  if (g.slice(0, 5).every(x => x === 0) && (g[5] === 0 || g[5] === 0xffff)) return v4In(g[6], g[7]);
  return g[0] === 0x64 && g[1] === 0xff9b ? v4In(g[6], g[7]) : g[0] === 0x2002 ? v4In(g[1], g[2]) : '';
}
export function isLocalHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, ''); // ("localhost." is localhost)
  if (!h || h === 'localhost' || /\.(local|lan|home|internal|localhost|localdomain|intranet|home\.arpa)$/.test(h) || !h.includes('.') && !net.isIP(h)) return true;
  if (net.isIPv4(h)) return localV4(h);
  if (net.isIPv6(h)) return localV6(h);
  return false;
}

/** A body read whole, but only up to `max` bytes: more than that and it is refused (a friend's provider can send anything). */
export async function readCapped(r, max) {
  const parts = [];
  let n = 0;
  if (r.body) for await (const chunk of r.body) {
    n += chunk.length;
    if (n > max) { try { await r.body.cancel(); } catch {} throw Object.assign(new Error('That was too large to read.'), { status: 502, code: 'TOO_LARGE' }); }
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

// For the tests only, which have no internet to stand a provider on: addresses (host:port) on this machine
// that count as being on the internet. Never set it on a real server: it opens exactly what this file closes.
const TEST_ALLOW = new Set(String(process.env.NETGUARD_TEST_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean));
if (TEST_ALLOW.size) console.warn('NETGUARD_TEST_ALLOW is set: friends can reach ' + [...TEST_ALLOW].join(', ') + '. This is for tests only.');
const allowed = (u) => TEST_ALLOW.size > 0 && TEST_ALLOW.has(u.host);
/** Is host:port one of the tests' own stand-ins for the internet (NETGUARD_TEST_ALLOW)? Never on a real server. */
export const testAllowed = (host, port) => TEST_ALLOW.size > 0 && TEST_ALLOW.has(`${String(host).includes(':') ? `[${host}]` : host}:${port}`);

/** The address if it may be used (http or https, no name and password in it, and on the internet unless `lan`), else null. */
export function webUrl(raw, { lan = false, login = false } = {}) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!login && (u.username || u.password)) return null;
    if (!lan && isLocalHost(u.hostname) && !allowed(u)) return null;
    return u.href;
  } catch { return null; }
}

export const LOCAL = 'LOCAL_ADDRESS';
const local = () => Object.assign(new Error('That address is on a home network. It has to be one on the internet.'), { status: 400, code: LOCAL });

// Used in place of the system's lookup when connecting: refuses a name that stands for a home-network number.
// Exported for the test.
export function publicLookup(hostname, options, cb, lookup = dns.lookup) {
  if (typeof options === 'function') { cb = options; options = {}; }
  lookup(hostname, { ...options, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some(a => isLocalHost(a.address))) return cb(local());
    if (options.all) cb(null, list); else cb(null, list[0].address, list[0].family);
  });
}

function once(url, headers, signal, method = 'GET') {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.request(url, { method, headers: { 'Accept-Encoding': 'gzip, identity', ...headers }, lookup: allowed(new URL(url)) ? undefined : publicLookup, signal }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) { try { h.set(k, Array.isArray(v) ? v.join(', ') : String(v)); } catch {} }
      let body = res;
      if (/\bgzip\b/i.test(res.headers['content-encoding'] || '')) { body = res.pipe(zlib.createGunzip({ maxOutputLength: 256 * 1024 * 1024 })); body.on('error', () => {}); h.delete('content-encoding'); h.delete('content-length'); }
      const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
      const empty = status === 204 || status === 205 || status === 304;
      if (empty) res.resume();
      const r = new Response(empty ? null : Readable.toWeb(body), { status, headers: h });
      Object.defineProperty(r, 'url', { value: url });
      resolve(r);
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * fetch(), for an address a person gave. With `lan` it is the ordinary fetch (the owner's own addresses).
 * Without, every address on the way is checked as written and as its name resolves, and the answer's
 * `url` is where it ended. Throws an error with code LOCAL_ADDRESS when one is on a home network.
 */
export async function guardedFetch(url, { headers = {}, signal, lan = false, method = 'GET' } = {}) {
  if (lan) return fetch(url, { method, headers, signal, redirect: 'follow' });
  let at = String(url);
  for (let hop = 0; hop < 6; hop++) {
    const ok = webUrl(at, { login: true });
    if (!ok) throw local();
    const r = await once(ok, headers, signal, method);
    const to = r.status >= 301 && r.status <= 308 && r.status !== 304 && r.headers.get('location');
    if (!to) return r;
    if (r.body) r.body.cancel().catch(() => {});
    try { at = new URL(to, ok).href; } catch { throw Object.assign(new Error('The address sent us somewhere that isn’t an address.'), { status: 502 }); }
  }
  throw Object.assign(new Error('The address kept sending us somewhere else.'), { status: 502 });
}
