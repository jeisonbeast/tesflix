// The only way out for Browser's Chrome (lib/devbrowse.js). That Chrome is started with --proxy-server pointing here
// (and --proxy-bypass-list=<-loopback>, so even this machine's own addresses come here), so every page, every redirect,
// every WebSocket and every request Chrome makes for itself is asked of this proxy, which decides where it may go.
//
// The internet only, for everyone, the owner too: a page open in it can ask for any address, so one that could reach the
// home network would be a way in for every site visited. Refused: home-network numbers and names, this machine
// (127.0.0.1, ::1, localhost: every person's hidden Chromes listen there, and so does the server's own relay), and this
// home's own address on the internet, which comes back in at the router (lib/homeaddr.js). The address as written is
// checked before anything is looked up, and a name is looked up at the moment of connecting; the connection is then made
// to the very number that was checked, so a name that answers differently a second time gains nothing. Redirects need
// nothing more: Chrome asks this proxy again for each address it is sent on to.
// Only the web's own ports (PORTS): never mail, or another machine's service, from this home's address.
// Chrome's other ways out are closed where it starts (lib/devbrowse.js): QUIC is off, so nothing goes past here as
// UDP, and WebRTC may not use UDP at all (it would go straight to an address, round this proxy).
//
// Nothing about where Chrome went is kept or logged: only how many times it was refused.
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import { isLocalHost, testAllowed, LOCAL } from './netguard.js';
import * as homeaddr from './homeaddr.js';

const local = () => Object.assign(new Error('That address is on a home network.'), { code: LOCAL });
export const PORTS = new Set([80, 443, 8080, 8443]);

/**
 * Where Browser's Chrome may go. `lookup`: the system's lookup, and `home(number)`: is it this home's own; or stand-ins
 * for the tests. Answers {hostOk(host, port), lookup(host, port)}.
 */
export function rules({ lookup = dns.lookup, home = homeaddr.isHome } = {}) {
  const away = (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    lookup(hostname, { ...options, all: true }, (err, list) => {
      if (err) return cb(err);
      if (!list.length || list.some(a => isLocalHost(a.address) || home(a.address))) return cb(local());
      if (options.all) cb(null, list); else cb(null, list[0].address, list[0].family);
    });
  };
  return {
    hostOk: (host, port) => testAllowed(host, port) || (PORTS.has(Number(port)) && !isLocalHost(host) && !home(host)),
    lookup: (host, port) => (testAllowed(host, port) ? lookup : away),
  };
}

// Headers that describe the hop to this proxy, not the request: never passed on.
const HOP = new Set(['proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade', 'transfer-encoding']);
const REFUSED_PAGE = '<!doctype html><meta charset="utf-8"><title>Not allowed</title><p style="font:18px sans-serif;margin:40px">Browser opens websites on the internet, not addresses on a home network.</p>';
const hostPort = (s, dflt) => { try { const u = new URL(`http://${s}`); return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || dflt }; } catch { return null; } };

/**
 * A proxy for one person's Browser, on this machine only, on a port of its own. Answers {port, refused(), close()}.
 * opts: as rules() takes them.
 */
export async function start(opts = {}) {
  await homeaddr.ready();
  const r = rules(opts);
  let refused = 0;
  const conns = new Set();
  const server = http.createServer((req, res) => {
    // A plain http:// address comes whole ("GET http://host/path"); https and WebSockets come as CONNECT, below.
    let u = null; try { u = new URL(req.url); } catch {}
    if (!u || u.protocol !== 'http:') { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('A proxy for web addresses only.'); }
    const host = u.hostname.replace(/^\[|\]$/g, ''), port = Number(u.port) || 80;
    if (!r.hostOk(host, port)) { refused++; res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(REFUSED_PAGE); }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase())) headers[k] = v;
    const up = http.request({ host, port, method: req.method, path: `${u.pathname}${u.search}`, headers, lookup: r.lookup(host, port), setHost: false }, (ures) => {
      const out = {};
      for (const [k, v] of Object.entries(ures.headers)) if (!HOP.has(k.toLowerCase())) out[k] = v;
      res.writeHead(ures.statusCode || 502, out);
      ures.pipe(res);
    });
    up.on('error', (err) => {
      if (err.code === LOCAL) refused++;
      if (!res.headersSent) { res.writeHead(err.code === LOCAL ? 403 : 502, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(err.code === LOCAL ? REFUSED_PAGE : ''); } else res.destroy();
    });
    req.pipe(up);
  });
  server.on('connect', (req, socket, head) => {
    conns.add(socket); socket.on('close', () => conns.delete(socket));
    socket.on('error', () => {});
    const t = hostPort(req.url, 443);
    if (!t || !r.hostOk(t.host, t.port)) { refused++; socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = net.connect({ host: t.host, port: t.port, lookup: r.lookup(t.host, t.port) });
    conns.add(up); up.on('close', () => conns.delete(up));
    let joined = false;
    up.once('connect', () => {
      joined = true;
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', (err) => {
      if (err.code === LOCAL) refused++;
      if (joined) socket.destroy();
      else socket.end(`HTTP/1.1 ${err.code === LOCAL ? '403 Forbidden' : '502 Bad Gateway'}\r\n\r\n`);
    });
    socket.on('close', () => up.destroy());
  });
  server.on('connection', (s) => { conns.add(s); s.on('close', () => conns.delete(s)); });
  server.on('clientError', (err, s) => { try { s.destroy(); } catch {} });
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return {
    port: server.address().port,
    refused: () => refused,
    close: () => { server.close(); for (const c of conns) { try { c.destroy(); } catch {} } conns.clear(); },
  };
}
