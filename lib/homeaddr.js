// This home's own address on the internet. A page opened here that asks for it comes back in at the router, from inside:
// what the router forwards, and on some its own sign-in page, would answer it. So Browser (lib/devproxy.js) refuses it as it
// refuses a home-network number.
//
// Known from what the server was told (BROWSER_PUBLIC_IP), its own network cards (a public number on one, and the whole
// IPv6 range of the home), and a STUN server, which says the number we are seen at. Without that answer, from the name
// people reach TesFlix by. Looked at again every ten minutes: a home's number changes.
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import * as config from './config.js';
import { isLocalHost, v4Inside } from './netguard.js';

const AGAIN = 10 * 60e3, STUN = ['stun.l.google.com', 19302];
let list = new net.BlockList(), at = 0, asking = null;

/** The address in a STUN answer to `id` (RFC 5389: XOR-MAPPED-ADDRESS, IPv4), or ''. */
export function stunSays(msg, id) {
  if (msg.length < 20 || msg.readUInt16BE(0) !== 0x0101 || !msg.subarray(8, 20).equals(id)) return '';
  for (let i = 20; i + 4 <= msg.length;) {
    const type = msg.readUInt16BE(i), len = msg.readUInt16BE(i + 2), v = msg.subarray(i + 4, i + 4 + len);
    if (type === 0x0020 && v.length >= 8 && v[1] === 1) return [0x21, 0x12, 0xa4, 0x42].map((k, n) => v[4 + n] ^ k).join('.');
    i += 4 + len + ((4 - (len % 4)) % 4);
  }
  return '';
}
const seenAt = () => new Promise((done) => {
  const id = crypto.randomBytes(12), s = dgram.createSocket('udp4');
  const end = (a) => { clearTimeout(t); try { s.close(); } catch {} done(a); };
  const t = setTimeout(() => end(''), 2500);
  s.on('error', () => end(''));
  s.on('message', (m) => { const a = stunSays(m, id); if (a) end(a); });
  s.send(Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), id]), STUN[1], STUN[0], (err) => { if (err) end(''); });
});
const named = async (name) => (net.isIP(name) ? [name] : (await dns.promises.lookup(name, { all: true }).catch(() => [])).map(a => a.address));
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };

/** The list of these addresses: an IPv4 number itself, an IPv6 one's whole home range (/56). Home-network numbers are left out (refused already). */
export function listOf(addresses) {
  const out = new net.BlockList();
  for (const a of addresses) {
    if (isLocalHost(a)) continue;
    if (net.isIPv4(a)) out.addAddress(a); else if (net.isIPv6(a)) out.addSubnet(a, 56, 'ipv6');
  }
  return out;
}
/** Known afresh, when it is time. Waited for by a Browser that starts. */
export function ready() {
  if (Date.now() - at < AGAIN) return Promise.resolve();
  if (!asking) {
    asking = (async () => {
      const cards = Object.values(os.networkInterfaces()).flat().filter(i => i && !i.internal).map(i => i.address.split('%')[0]);
      const told = (await Promise.all(String(process.env.BROWSER_PUBLIC_IP || process.env.DEVBROWSE_PUBLIC_IP || '').split(',').map(s => s.trim()).filter(Boolean).map(named))).flat();
      const seen = await seenAt();
      const names = seen ? [] : (await Promise.all([hostOf(config.settings.publicUrl), config.get().reachedAt ? hostOf(`https://${config.get().reachedAt}`) : ''].filter(Boolean).map(named))).flat();
      list = listOf([...cards, ...told, ...names, ...(seen ? [seen] : [])]);
      at = Date.now();
    })().catch(() => {}).finally(() => { asking = null; });
  }
  return asking;
}
/** Is this number this home's own on the internet (written as IPv4, as IPv6, or as IPv4 inside IPv6)? */
export function isHome(a, known = list) {
  const h = String(a || '').replace(/^\[|\]$/g, ''), v4 = net.isIPv6(h) ? v4Inside(h) : '';
  return net.isIPv4(h) ? known.check(h) : net.isIPv6(h) ? known.check(h, 'ipv6') || (!!v4 && known.check(v4)) : false;
}
/** Does the host of this address stand for this home (its number, or a name that stands for it)? */
export async function leadsHome(url) { await ready(); return (await named(hostOf(url))).some(a => isHome(a)); }
