// Mail the server sends for its owner: invites (lib/access.js) and the test message from the admin page.
// A small SMTP client on Node's own sockets, so the image carries no mail library: one message a connection,
// to the server the owner names (their provider's submission port, or a relay of their own).
//
//   secure 'tls'       the connection is TLS from its first byte (port 465)
//          'starttls'  plain, then upgraded before anything is said about who we are (port 587): refused if the
//                      server doesn't offer it, so a password is never sent in the clear
//          'none'      plain all the way (a relay on the same machine or network): a password is not sent over it
//
// Every header value has its line breaks taken out and every address is checked before it is used, so nothing a
// person types into the invite form can add a header or a recipient.
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import crypto from 'node:crypto';

const TIMEOUT = 20000;
// (400: the mail server is the owner's to put right, on the page that asked. Not a fault of this server's to be kept as a problem.)
const fail = (message, code = 'SMTP') => Object.assign(new Error(message), { status: 400, code });

/** One address, as a mail server takes it. Stricter than the RFC: what people really have. */
export const isAddress = (s) => typeof s === 'string' && s.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(s);
const oneLine = (s) => String(s == null ? '' : s).replace(/[\r\n\0]+/g, ' ').trim();
// A header's words: as they are when plain, otherwise RFC 2047 (UTF-8, base64), in pieces short enough for a line.
export function word(s) {
  s = oneLine(s);
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const out = [];
  let part = '';
  for (const ch of s) { // (by character, so a piece never ends inside one)
    if (Buffer.byteLength(part + ch) > 39) { out.push(part); part = ''; }
    part += ch;
  }
  if (part) out.push(part);
  return out.map(p => `=?UTF-8?B?${Buffer.from(p).toString('base64')}?=`).join('\r\n ');
}
const named = (name, address) => { name = oneLine(name); return name ? `${/^[A-Za-z0-9 ]*$/.test(name) ? name : /^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : word(name)} <${address}>` : `<${address}>`; };
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** The message as it goes down the wire: headers, then the text and (when given) the HTML as alternatives. */
export function compose({ from, fromName, to, subject, text, html, replyTo, host = 'localhost', now = new Date(), id = crypto.randomBytes(12).toString('hex') }) {
  const domain = String(from).split('@')[1] || host;
  const head = [
    `From: ${named(fromName, from)}`,
    `To: <${to}>`,
    ...(replyTo && isAddress(replyTo) ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${word(subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@${domain}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
  ];
  const part = (type, body) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(body)}\r\n`;
  if (!html) return `${head.join('\r\n')}\r\n${part('text/plain', text)}`;
  const mark = `=_${crypto.randomBytes(12).toString('hex')}`;
  return `${head.join('\r\n')}\r\nContent-Type: multipart/alternative; boundary="${mark}"\r\n\r\n--${mark}\r\n${part('text/plain', text)}--${mark}\r\n${part('text/html', html)}--${mark}--\r\n`;
}

// The conversation: lines in, whole replies out ("250-…" goes on, "250 …" ends one).
function talker(socket) {
  let buf = '', lines = [], waiting = null, broken = null;
  const settle = () => {
    if (!waiting) return;
    if (broken) { const w = waiting; waiting = null; return w.reject(broken); }
    const end = lines.findIndex(l => /^\d{3}(?: |$)/.test(l));
    if (end < 0) return;
    const got = lines.splice(0, end + 1), w = waiting;
    waiting = null;
    w.resolve({ code: Number(got[end].slice(0, 3)), lines: got.map(l => l.slice(4)) });
  };
  const onData = (d) => { buf += d.toString('utf8'); const parts = buf.split(/\r?\n/); buf = parts.pop(); lines.push(...parts); settle(); };
  const onEnd = (err) => { broken = broken || fail(err && err.message ? `The mail server ended the connection: ${err.message}` : 'The mail server ended the connection.'); settle(); };
  socket.on('data', onData); socket.on('error', onEnd); socket.on('close', () => onEnd()); socket.on('timeout', () => { onEnd(new Error('it stopped answering')); socket.destroy(); });
  return {
    read: () => new Promise((resolve, reject) => { waiting = { resolve, reject }; settle(); }),
    say(line) { socket.write(`${line}\r\n`); return this.read(); },
    off() { socket.off('data', onData); socket.removeAllListeners('error'); socket.removeAllListeners('close'); socket.removeAllListeners('timeout'); socket.on('error', () => {}); },
  };
}
const open = (make) => new Promise((resolve, reject) => {
  const s = make();
  s.setTimeout(TIMEOUT);
  const bad = (err) => { s.destroy(); reject(fail(reach(err))); };
  s.once('error', bad);
  s.once('timeout', () => bad(new Error('ETIMEDOUT')));
  s.once(s.encrypted ? 'secureConnect' : 'connect', () => { s.off('error', bad); s.removeAllListeners('timeout'); resolve(s); });
});
// Why a mail server couldn't be reached, in words the owner can act on.
function reach(err) {
  const c = `${(err && err.code) || ''} ${(err && err.message) || ''}`;
  if (/ENOTFOUND|EAI_AGAIN/.test(c)) return 'That mail server’s name wasn’t found. Check the host.';
  if (/ECONNREFUSED/.test(c)) return 'The mail server refused the connection. Check the host and port.';
  if (/ETIMEDOUT|timeout/i.test(c)) return 'The mail server didn’t answer. Check the host and port, and that this server may reach it.';
  if (/CERT|certificate|self.signed|altnames/i.test(c)) return `The mail server’s certificate wasn’t accepted (${err.message}).`;
  if (/wrong version number|SSL routines|EPROTO/i.test(c)) return 'That port didn’t speak the security chosen. 465 is usually TLS, 587 STARTTLS.';
  return `The mail server couldn’t be reached (${err && err.message ? String(err.message).split('\n')[0].slice(0, 160) : 'no reason given'}).`;
}

/**
 * Send one message. settings: {host, port, secure, user, pass, from, fromName}. message: {to, subject, text, html, replyTo}.
 * Resolves with what the server said as it took the message; rejects with a sentence for the owner.
 */
export async function send(settings, message) {
  const host = oneLine(settings.host), port = Number(settings.port) || 587, secure = ['tls', 'starttls', 'none'].includes(settings.secure) ? settings.secure : 'starttls';
  if (!host) throw fail('No mail server is set yet.', 'SMTP_UNSET');
  if (!isAddress(settings.from)) throw fail('The “from” address isn’t a full email address.', 'SMTP_FROM');
  if (!isAddress(message.to)) throw Object.assign(new Error('That isn’t a full email address.'), { status: 400, code: 'SMTP_TO' });
  const tlsOpts = { host, servername: net.isIP(host) ? undefined : host, minVersion: 'TLSv1.2' };
  let socket = await open(() => secure === 'tls' ? tls.connect({ ...tlsOpts, port }) : net.connect({ host, port }));
  let t = talker(socket);
  const done = () => { try { socket.destroy(); } catch {} };
  const need = (r, ok, what) => { if (!ok.includes(r.code)) throw fail(`${what}: ${r.code} ${oneLine(r.lines.join(' ')).slice(0, 200)}`, `SMTP_${r.code}`); return r; };
  try {
    need(await t.read(), [220], 'The mail server didn’t greet');
    const me = /^[A-Za-z0-9.-]+$/.test(os.hostname()) ? os.hostname() : 'localhost';
    const hello = async () => { const r = await t.say(`EHLO ${me}`); if (r.code !== 250) throw fail(`The mail server refused the greeting: ${r.code} ${oneLine(r.lines.join(' ')).slice(0, 200)}`); return r.lines.map(l => l.toUpperCase()); };
    let can = await hello();
    if (secure === 'starttls') {
      if (!can.some(l => l.startsWith('STARTTLS'))) throw fail('The mail server doesn’t offer STARTTLS on that port. Try TLS on 465.', 'SMTP_NO_STARTTLS');
      need(await t.say('STARTTLS'), [220], 'The mail server refused STARTTLS');
      t.off();
      socket = await open(() => tls.connect({ ...tlsOpts, socket }));
      socket.setTimeout(TIMEOUT);
      t = talker(socket);
      can = await hello();
    }
    if (settings.user) {
      if (secure === 'none') throw fail('A password isn’t sent without TLS. Choose TLS or STARTTLS, or leave the user name empty for a relay that needs none.', 'SMTP_PLAIN');
      const auth = (can.find(l => l.startsWith('AUTH')) || '').split(/[ =]+/);
      if (auth.includes('PLAIN')) {
        need(await t.say(`AUTH PLAIN ${Buffer.from(`\0${settings.user}\0${settings.pass || ''}`).toString('base64')}`), [235], 'The mail server refused the sign-in');
      } else if (auth.includes('LOGIN')) {
        need(await t.say('AUTH LOGIN'), [334], 'The mail server refused the sign-in');
        need(await t.say(Buffer.from(String(settings.user)).toString('base64')), [334], 'The mail server refused the sign-in');
        need(await t.say(Buffer.from(String(settings.pass || '')).toString('base64')), [235], 'The mail server refused the sign-in');
      } else throw fail('The mail server offers no sign-in this server knows (PLAIN or LOGIN).', 'SMTP_AUTH');
    }
    need(await t.say(`MAIL FROM:<${settings.from}>`), [250], 'The mail server refused the “from” address');
    need(await t.say(`RCPT TO:<${message.to}>`), [250, 251], 'The mail server refused that recipient');
    need(await t.say('DATA'), [354], 'The mail server refused the message');
    const body = compose({ from: settings.from, fromName: settings.fromName, host: me, ...message }).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    const took = need(await t.say(`${body}${body.endsWith('\r\n') ? '' : '\r\n'}.`), [250], 'The mail server refused the message');
    t.say('QUIT').catch(() => {});
    return { ok: true, said: oneLine(took.lines.join(' ')).slice(0, 200) };
  } catch (err) {
    if (err.code === 'SMTP_535' || /refused the sign-in/.test(err.message)) throw fail('The mail server refused the user name or password.', 'SMTP_LOGIN');
    throw err.status ? err : fail(reach(err));
  } finally { setTimeout(done, 500).unref(); }
}
