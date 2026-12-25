// End-to-end check of the admin page's Access: the sign-in modes, letting people in at once, invites and the mail that
// carries them, and Live TV shared with everyone. Against the Plex stand-in; started by test/run-access.mjs.
// In the stand-in, friend1 (Jamie) and friend5 have the owner's Plex server shared; any other name has no share at all.
import http from 'node:http';
import net from 'node:net';
import { compose, isAddress, word, send } from '../lib/smtp.js';
import { inviteMail } from '../lib/invites.js';
import fs from 'node:fs';
import path from 'node:path';
import * as backup from '../lib/backup.js';
import * as unitConfig from '../lib/config.js';

const BASE = process.env.BASE || 'http://127.0.0.1:18197';
const MOCK = process.env.MOCK || 'http://127.0.0.1:32699';
const MAIL_PORT = Number(process.env.MAIL_PORT || 32701), TV_PORT = Number(process.env.TV_PORT || 32702);
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// Each browser comes from its own address (the server takes a proxy on this machine at its word), as real ones do: an
// address may hold ten sign-in codes at a time.
let browsers = 0;
function jar() {
  const c = new Map(), ip = `10.77.${Math.floor(++browsers / 250)}.${browsers % 250 + 1}`;
  return {
    async req(method, path, body) {
      const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip, Cookie: [...c].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body && method !== 'GET' ? JSON.stringify(body) : undefined });
      for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); c.set(kv.slice(0, i), kv.slice(i + 1)); }
      const text = await r.text();
      let j = null; try { j = JSON.parse(text); } catch {}
      return { status: r.status, body: j, text };
    },
  };
}
// A vehicle signs in: its code, a phone that signs in with Plex as `user`, and the vehicle collecting its session.
async function plexSignIn(car, user) {
  const d = (await car.req('POST', '/api/auth/device')).body;
  await fetch(`${MOCK}/_nextUser?u=${user}`, { method: 'POST' });
  const phone = jar();
  await phone.req('POST', `/api/auth/device/${d.code}/plex/start`);
  await wait(3300);
  const check = await phone.req('POST', `/api/auth/device/${d.code}/plex/check`);
  const got = await car.req('GET', `/api/auth/device/${d.code}?s=${d.secret}`);
  return { check, got };
}
// Accept an invite as `user`, the way its page does.
async function accept(token, user) {
  const page = jar();
  await fetch(`${MOCK}/_nextUser?u=${user}`, { method: 'POST' });
  const start = await page.req('POST', '/api/invite/plex/start', { token });
  await wait(3300);
  return { start, check: await page.req('POST', '/api/invite/plex/check', { token }) };
}

// ---- a mail server that keeps what it is sent, and the owner's Live TV list --------------------------------------
const mails = [];
let refuseNext = '';
const mailServer = net.createServer((sock) => {
  let buf = '', data = null, m = { from: '', to: [], body: '' };
  sock.write('220 test.mail ESMTP\r\n');
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    for (;;) {
      if (data !== null) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        m.body = buf.slice(0, end).replace(/^\.\./gm, '.'); buf = buf.slice(end + 5); data = null;
        mails.push(m); m = { from: '', to: [], body: '' };
        sock.write('250 2.0.0 queued as TEST1\r\n');
        continue;
      }
      const nl = buf.indexOf('\r\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
      if (/^EHLO/i.test(line)) sock.write('250-test.mail\r\n250-SIZE 1000000\r\n250 8BITMIME\r\n');
      else if (/^MAIL FROM:/i.test(line)) { m.from = line.slice(10).replace(/[<>]/g, ''); sock.write('250 ok\r\n'); }
      else if (/^RCPT TO:/i.test(line)) { if (refuseNext) { sock.write(`${refuseNext}\r\n`); refuseNext = ''; } else { m.to.push(line.slice(8).replace(/[<>]/g, '')); sock.write('250 ok\r\n'); } }
      else if (/^DATA/i.test(line)) { data = ''; sock.write('354 go on\r\n'); }
      else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('502 not here\r\n');
    }
  });
  sock.on('error', () => {});
});
await new Promise(r => mailServer.listen(MAIL_PORT, '127.0.0.1', r));
const tvServer = http.createServer((req, res) => {
  if (req.url.startsWith('/list.m3u')) return res.end('#EXTM3U\n#EXTINF:-1 tvg-id="one" group-title="News",Channel One\nhttp://127.0.0.1:' + TV_PORT + '/one.ts\n#EXTINF:-1 tvg-id="two" group-title="News",Channel Two\nhttp://127.0.0.1:' + TV_PORT + '/two.ts\n#EXTINF:-1 tvg-id="three" group-title="Sports",Channel Three\nhttp://127.0.0.1:' + TV_PORT + '/three.ts\n');
  res.statusCode = 404; res.end();
});
await new Promise(r => tvServer.listen(TV_PORT, '127.0.0.1', r));
const part = (body, type) => { const m = new RegExp(`Content-Type: ${type}[^]*?\\r\\n\\r\\n([A-Za-z0-9+/=\\r\\n]+)`).exec(body); return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8') : ''; };
const linkIn = (body) => (/invite\.html#i=([A-Za-z0-9_-]+)/.exec(part(body, 'text/plain')) || [])[1] || '';

// ---- the mail itself --------------------------------------------------------------------------------------------
ok(isAddress('alex@example.com') && !isAddress('alex@example') && !isAddress('a b@example.com') && !isAddress('alex@example.com\r\nBcc: x@y.zz') && !isAddress('<alex@example.com>'), 'an address is a whole one, and nothing with a space or a line break in it');
const made = compose({ from: 'tesflix@example.com', fromName: 'TesFlix\r\nBcc: evil@example.com', to: 'alex@example.com', subject: 'Hi\r\nBcc: evil@example.com', text: 'one\n.two', html: '<p>one</p>' });
ok(!/^Bcc:/m.test(made) && /^Subject: Hi Bcc: evil@example.com\r$/m.test(made) && /^To: <alex@example.com>\r$/m.test(made), 'a line break typed into a name or a subject adds no header');
ok(/multipart\/alternative/.test(made) && part(made, 'text/plain') === 'one\n.two' && part(made, 'text/html') === '<p>one</p>', 'a message carries its text and its HTML as alternatives');
ok(word('Zoë invited you') !== 'Zoë invited you' && /^=\?UTF-8\?B\?/.test(word('Zoë invited you')) && word('plain') === 'plain', 'words outside ASCII in a header are encoded; plain ones are left');
const im = inviteMail({ link: 'https://tes.example/invite.html#i=abc', name: '<b>Al</b>', owner: 'Sam & co', host: 'tes.example' });
ok(im.html.includes('&lt;b&gt;Al&lt;/b&gt;') && !im.html.includes('<b>Al</b>') && im.html.includes('Sam &amp; co') && im.text.includes('https://tes.example/invite.html#i=abc') && im.subject === 'Sam & co invited you to TesFlix', 'an invite’s names are text in its HTML, never markup');
const plainPass = await send({ host: '127.0.0.1', port: MAIL_PORT, secure: 'none', user: 'me', pass: 'mailpass-1', from: 'a@example.com' }, { to: 'b@example.com', subject: 's', text: 't' }).then(() => null, e => e);
ok(plainPass && plainPass.code === 'SMTP_PLAIN' && mails.length === 0, 'a password is never sent over a connection with no TLS');
const noTls = await send({ host: '127.0.0.1', port: MAIL_PORT, secure: 'starttls', from: 'a@example.com' }, { to: 'b@example.com', subject: 's', text: 't' }).then(() => null, e => e);
ok(noTls && noTls.code === 'SMTP_NO_STARTTLS' && mails.length === 0, 'STARTTLS asked of a server that doesn’t offer it is refused, not sent in the clear');
const closed = await send({ host: '127.0.0.1', port: 9, secure: 'none', from: 'a@example.com' }, { to: 'b@example.com', subject: 's', text: 't' }).then(() => null, e => e);
ok(closed && /refused the connection|didn’t answer|couldn’t be reached/.test(closed.message), `a mail server that isn’t there is said in words (${closed && closed.message})`);

// ---- the server as it comes: the people the Plex server is shared with ------------------------------------------
const signedOut = jar();
ok((await signedOut.req('GET', '/api/admin/access')).status === 401, 'signed out, the Access settings answer nothing');
const owner = jar();
const ownerIn = await plexSignIn(owner, 'mockowner');
ok(ownerIn.got.body.state === 'approved', 'the owner signs in with Plex');
let a = (await owner.req('GET', '/api/admin/access')).body;
ok(a.mode === 'plex' && a.autoApprove === false && a.invites.length === 0 && a.smtp.ready === false && a.smtp.hasPass === false && !('pass' in a.smtp), 'Access as it comes: Plex sharing, people wait, no invites, no mail server');
ok(a.tv.length === 1 && a.tv[0].id === 'tvmine01' && a.tv[0].everyone === false && a.tv[0].channels === 3 && !JSON.stringify(a.tv).includes('secret'), 'the owner’s Live TV is listed to share, by its name and channels alone');

const strangerCar = jar();
const refused = await plexSignIn(strangerCar, 'guest1');
ok(refused.check.status === 403 && refused.check.body.code === 'NOT_ALLOWED' && /shares their Plex server/.test(refused.check.body.error), 'someone the Plex server isn’t shared with is turned away');
const jamieCar = jar();
const jamie = await plexSignIn(jamieCar, 'friend1');
ok(jamie.check.body.friend === true && jamie.check.body.waiting === true, 'someone it is shared with signs in and waits to be let in');
ok((await jamieCar.req('GET', '/api/admin/access')).status === 403 && (await jamieCar.req('POST', '/api/admin/access', { mode: 'open' })).status === 403, 'a friend gets nothing of the Access settings');
ok((await owner.req('POST', '/api/admin/access', { mode: 'everyone' })).status === 400, 'a mode that isn’t one is refused');

// ---- let people in at once -------------------------------------------------------------------------------------
a = (await owner.req('POST', '/api/admin/access', { autoApprove: true })).body;
ok(a.autoApprove === true && a.mode === 'plex', 'letting people in at once is switched on');
const five = jar();
const fiveIn = await plexSignIn(five, 'friend5');
ok(fiveIn.check.body.friend === true && fiveIn.check.body.waiting === false && (await five.req('GET', '/api/src/plex/home')).status === 200, '…and the next person the server is shared with is in at once');
ok((await plexSignIn(jar(), 'guest1')).check.status === 403, '…while someone it isn’t shared with is still turned away');
await owner.req('POST', '/api/admin/access', { autoApprove: false });

// ---- the mail server ---------------------------------------------------------------------------------------------
ok((await owner.req('POST', '/api/admin/invites', { email: 'guest1@example.test', name: 'Gus' })).status === 400, 'an invite can’t be emailed before the mail server is set');
ok((await owner.req('POST', '/api/admin/smtp', { host: 'smtp.example.com', port: 70000, secure: 'none', from: 'tesflix@example.com' })).status === 400
  && (await owner.req('POST', '/api/admin/smtp', { host: 'smtp.example.com/x y', port: 25, secure: 'none', from: 'nope' })).status === 400, 'a port or a “from” address that can’t be one is refused');
a = (await owner.req('POST', '/api/admin/smtp', { host: '127.0.0.1', port: MAIL_PORT, secure: 'none', user: '', pass: '', from: 'TesFlix@Example.com', fromName: 'Sam’s TesFlix', replyTo: 'sam@example.com' })).body;
ok(a.smtp.ready === true && a.smtp.from === 'tesflix@example.com' && a.smtp.fromName === 'Sam’s TesFlix' && a.smtp.hasPass === false, 'the mail server is saved');
const sentTest = await owner.req('POST', '/api/admin/smtp/test', { to: 'owner@example.com' });
ok(sentTest.status === 200 && mails.length === 1 && mails[0].to.join() === 'owner@example.com' && mails[0].from === 'tesflix@example.com' && /^Subject: TesFlix can send mail\r$/m.test(mails[0].body) && part(mails[0].body, 'text/html').includes('Mail is set up'), 'a test message arrives, from the address set');
ok((await owner.req('POST', '/api/admin/smtp/test', { to: 'not an address' })).status === 400 && mails.length === 1, '…and one to something that isn’t an address is never tried');

// ---- an invite ---------------------------------------------------------------------------------------------------
let r = await owner.req('POST', '/api/admin/invites', { email: 'Guest1@Example.test', name: 'Gus' });
const gus = r.body.invites.find(i => i.email === 'guest1@example.test');
ok(r.status === 200 && !r.body.error && gus && gus.state === 'sent' && gus.name === 'Gus' && !('hash' in gus) && !r.body.link, 'an invite is made and emailed; what the page is given holds no link and no hash');
const gusMail = mails[1] || { to: [], body: '' }, token = linkIn(gusMail.body);
ok(gusMail.to.join() === 'guest1@example.test' && /^Reply-To: <sam@example.com>\r$/m.test(gusMail.body) && /^Subject: mockowner invited you to TesFlix\r$/m.test(gusMail.body) && token.length >= 30 && part(gusMail.body, 'text/html').includes(`invite.html#i=${token}`), 'the mail goes to that person with the invite’s link, in its text and its HTML');
ok((await owner.req('POST', '/api/admin/invites', { email: 'guest1@example.test' })).status === 409, 'the same address isn’t invited twice');
ok((await owner.req('POST', '/api/admin/invites', { email: 'nope' })).status === 400, 'an invite needs a whole address');
const page = jar();
const info = await page.req('POST', '/api/invite', { token });
ok(info.status === 200 && info.body.accepted === false && info.body.owner === 'mockowner' && info.body.name === 'Gus' && !JSON.stringify(info.body).includes('example.test'), 'the invite’s page is told who invited whom, never the address it was sent to');
ok((await page.req('POST', '/api/invite', { token: `${token.slice(0, -2)}xx` })).status === 404 && (await page.req('POST', '/api/invite', { token: '' })).status === 404 && (await page.req('POST', '/api/invite', {})).status === 404, 'a link that isn’t an invite’s opens nothing');
ok((await page.req('POST', '/api/invite/plex/check', { token })).status === 400, 'an invite can’t be accepted without a Plex sign-in begun from it');
// The owner opening it by mistake doesn't use it up.
const byOwner = await accept(token, 'mockowner');
ok(byOwner.check.body.done === true && byOwner.check.body.ownerAccount === true && (await page.req('POST', '/api/invite', { token })).body.accepted === false, 'the owner’s own account accepting it changes nothing: the invite stays for its person');
const acc = await accept(token, 'guest9'); // (a Plex account under another address than the one invited: the link is what counts)
ok(/^https:\/\/app\.plex\.tv\/auth#/.test(acc.start.body.authUrl) && acc.start.body.authUrl.includes(encodeURIComponent(`invite.html#i=${token}`)) && acc.check.body.done === true && acc.check.body.accepted === true && acc.check.body.label === 'guest9', 'the person accepts it with their Plex account, whatever its address');
const other = await accept(token, 'guest2');
ok(other.check.status === 409 && other.check.body.code === 'INVITE_USED', '…and it then belongs to that account: nobody else can take it');
a = (await owner.req('GET', '/api/admin/access')).body;
ok(a.invites[0].state === 'accepted' && a.invites[0].account === 'guest9', 'the owner sees it accepted, and by which account');
const gusCar = jar();
const gusIn = await plexSignIn(gusCar, 'guest9');
ok(gusIn.check.body.friend === true && gusIn.check.body.waiting === false && gusIn.got.body.state === 'approved', 'the invited person’s vehicle signs in and doesn’t wait, with no share of the Plex server');
let gs = (await gusCar.req('GET', '/api/session')).body;
ok(gs.authed === true && gs.role === 'friend' && gs.friend.state === 'on' && !gs.sources.some(x => x.id === 'plex') && !gs.sources.some(x => x.id === 'tvmine01'), '…they are in as themselves, with nothing of the owner’s: not the Plex server, not the Live TV');
ok((await gusCar.req('GET', '/api/src/plex/home')).status === 404 && (await gusCar.req('GET', '/api/admin/access')).status === 403, '…the owner’s Plex isn’t there to open, nor the admin page');
const people = (await owner.req('GET', '/api/friends')).body.friends, gusRow = people.find(f => f.username === 'guest9') || {};
ok(gusRow.on === true && gusRow.invited === true && gusRow.notShared === false, 'Settings → People lists them as on and invited, not as someone the server stopped being shared with');
// The address an invite went to opens nothing by itself: a Plex account made under it is still a stranger until the link is used.
r = await owner.req('POST', '/api/admin/invites', { email: 'guest3@example.test', send: false });
const copied = r.body.link || '', viaLink = (/#i=([A-Za-z0-9_-]+)/.exec(copied) || [])[1];
ok(r.status === 200 && viaLink && copied.startsWith(`${BASE}/invite.html#i=`) && r.body.invites.find(i => i.email === 'guest3@example.test').state === 'ready' && mails.length === 2, 'an invite can be made as a link to copy, with nothing mailed');
const three = jar();
ok((await plexSignIn(jar(), 'guest3')).check.status === 403 && (await owner.req('GET', '/api/admin/access')).body.invites.find(i => i.email === 'guest3@example.test').state === 'ready', 'a Plex account under the invited address gets nothing by that alone: the link is what counts');
await accept(viaLink, 'guest3');
const threeIn = await plexSignIn(three, 'guest3');
ok(threeIn.check.body.friend === true && threeIn.check.body.waiting === false && (await owner.req('GET', '/api/admin/access')).body.invites.find(i => i.email === 'guest3@example.test').state === 'accepted', '…the link accepted, they are in');
// A mail the server refuses: the invite stays, marked, and can be sent again.
refuseNext = '550 5.1.1 no such mailbox';
r = await owner.req('POST', '/api/admin/invites', { email: 'gone@example.test' });
const gone = r.body.invites.find(i => i.email === 'gone@example.test') || {};
ok(r.status === 200 && /refused that recipient: 550/.test(r.body.error) && gone.state === 'failed' && /550/.test(gone.sendError), 'a mail that is refused is said, and the invite is marked as not sent');
r = await owner.req('POST', `/api/admin/invites/${gone.id}/send`);
const again = linkIn((mails[mails.length - 1] || {}).body || '');
ok(r.status === 200 && !r.body.error && r.body.invites.find(i => i.id === gone.id).state === 'sent' && again.length >= 30, '…sent again, it goes');
r = await owner.req('POST', `/api/admin/invites/${gone.id}/link`);
const newer = (/#i=([A-Za-z0-9_-]+)/.exec(r.body.link) || [])[1];
ok(newer && newer !== again && (await page.req('POST', '/api/invite', { token: again })).status === 404 && (await page.req('POST', '/api/invite', { token: newer })).status === 200, 'a new link takes the old one’s place');

// ---- Live TV for everyone ----------------------------------------------------------------------------------------
a = (await owner.req('POST', '/api/admin/tv/tvmine01', { everyone: true })).body;
ok(a.tv[0].everyone === true, 'the owner shares their Live TV with everyone');
gs = (await gusCar.req('GET', '/api/session')).body;
const lent = gs.sources.find(x => x.id === 'tvmine01') || {};
ok(lent.lent === true && lent.live === true && lent.name === 'Home TV' && lent.detail === 'Shared by this server’s owner' && !JSON.stringify(gs).includes('secret') && !JSON.stringify(gs).includes(String(TV_PORT)), 'everyone now has it, by its name: nothing of its address or its login');
const chans = await gusCar.req('GET', '/api/src/tvmine01/live/channels?group=News');
ok(chans.status === 200 && chans.body.channels.length === 2 && !JSON.stringify(chans.body).includes('secret'), '…its channels are theirs to watch');
const chId = chans.body.channels[0].id;
ok((await gusCar.req('POST', '/api/src/tvmine01/live/fav', { id: chId, on: true })).status === 200, '…and to mark as favourites');
const favOf = async (car) => ((await car.req('GET', '/api/src/tvmine01/live/channels?group=:fav')).body.channels || []).map(c => c.id).join();
const favs = [await favOf(gusCar), await favOf(owner), await favOf(three)];
ok(favs[0] === String(chId) && favs[1] === '' && favs[2] === '', `…each person’s favourites are their own: not the owner’s, not anyone else’s (${JSON.stringify(favs)}, ${chId})`);
ok((await gusCar.req('POST', '/api/sources/tvmine01/remove')).status === 403 && (await gusCar.req('POST', '/api/sources/tvmine01/refresh')).status === 403 && (await gusCar.req('POST', '/api/sources/tvmine01', { name: 'Mine now' })).status === 403
  && (await owner.req('GET', '/api/admin/access')).body.tv[0].name === 'Home TV', '…and nobody but the owner can remove, refresh or rename it');
ok((await gusCar.req('POST', '/api/admin/tv/tvmine01', { everyone: false })).status === 403 && (await owner.req('POST', '/api/admin/tv/nothere', { everyone: true })).status === 404, 'only the owner shares it, and only a Live TV source of their own');
await owner.req('POST', '/api/admin/tv/tvmine01', { everyone: false });
gs = (await gusCar.req('GET', '/api/session')).body;
ok(!gs.sources.some(x => x.id === 'tvmine01') && (await gusCar.req('GET', '/api/src/tvmine01/live/channels?group=News')).status === 404, 'shared no more, it is gone from everyone else at once');

// ---- private: the invited, and the people already here ----------------------------------------------------------
a = (await owner.req('POST', '/api/admin/access', { mode: 'invite' })).body;
ok(a.mode === 'invite', 'the server is made private');
ok((await plexSignIn(jar(), 'friend1')).check.status === 403, 'someone the Plex server is shared with, never let in, is now turned away: sharing alone isn’t enough');
ok((await five.req('GET', '/api/src/plex/home')).status === 200 && (await plexSignIn(jar(), 'friend5')).check.body.waiting === false, 'someone already let in keeps their place, and signs another vehicle in');
ok((await gusCar.req('GET', '/api/session')).body.friend.state === 'on' && (await plexSignIn(jar(), 'guest4')).check.status === 403, 'the invited stay; a stranger is told the server is private');
const told = (await plexSignIn(jar(), 'guest4')).check.body.error;
ok(/private/.test(told) && /invites/.test(told), `…in those words (${told})`);

// ---- taking an invite back ---------------------------------------------------------------------------------------
const gusInvite = (await owner.req('GET', '/api/admin/access')).body.invites.find(i => i.account === 'guest9');
ok((await owner.req('POST', `/api/admin/invites/${gusInvite.id}/remove`)).status === 409, 'an invite someone is using can’t be taken off the list: it is revoked first');
a = (await owner.req('POST', `/api/admin/invites/${gusInvite.id}/revoke`)).body;
ok(a.invites.find(i => i.id === gusInvite.id).state === 'revoked', 'the owner takes the invite back');
ok((await gusCar.req('GET', '/api/session')).body.authed === false, '…and that person’s vehicle is signed out at once');
ok((await plexSignIn(jar(), 'guest9')).check.status === 403 && (await page.req('POST', '/api/invite', { token })).status === 404, '…they can’t sign in again, and the old link opens nothing');
a = (await owner.req('POST', `/api/admin/invites/${gusInvite.id}/remove`)).body;
ok(!a.invites.some(i => i.id === gusInvite.id), 'revoked, it can be taken off the list');

// ---- open: anyone with a Plex account ---------------------------------------------------------------------------
await owner.req('POST', '/api/admin/access', { mode: 'open' });
const anyone = jar();
const anyIn = await plexSignIn(anyone, 'guest5');
ok(anyIn.check.body.friend === true && anyIn.check.body.waiting === true, 'open: anyone with a Plex account may sign in, and waits to be let in');
ok((await owner.req('GET', '/api/admin/access')).body.waiting >= 1, '…the owner is shown someone is waiting');
await owner.req('POST', '/api/admin/access', { autoApprove: true });
const anyone2 = jar();
const any2 = await plexSignIn(anyone2, 'guest6');
ok(any2.check.body.waiting === false && (await anyone2.req('GET', '/api/session')).body.friend.state === 'on', 'open and let in at once: the next one is in');
// Back to Plex sharing: a person who came in while it was open, with no share and no invite, loses their place.
await owner.req('POST', '/api/admin/access', { mode: 'plex', autoApprove: false });
const after = (await anyone2.req('GET', '/api/session')).body;
ok(after.friend.state === 'ended' && (await five.req('GET', '/api/session')).body.friend.state === 'on' && (await three.req('GET', '/api/session')).body.friend.state === 'on', 'back on Plex sharing, someone here with no share and no invite is out; the shared-with and the invited stay');

// ---- Live TV for the people chosen, and for some channel groups -------------------------------------------------
// (Here now: friend5, who the Plex server is shared with, on `five`; guest3, invited, on `three`.)
const uidOf = (name) => (a.people.find(p => p.username === name) || {}).uid;
a = (await owner.req('GET', '/api/admin/access')).body;
ok(a.people.some(p => p.username === 'friend5' && p.on) && a.people.some(p => p.username === 'guest3' && p.on) && a.tv[0].share === 'none', 'the owner is shown the people who have a place here, to set things for');
a = (await owner.req('POST', '/api/admin/tv/tvmine01', { share: 'people', people: [uidOf('guest3'), 'uuid-nobody'] })).body;
ok(a.tv[0].share === 'people' && a.tv[0].people.join() === uidOf('guest3') && a.tv[0].everyone === false, 'Live TV is shared with one person chosen; someone who isn’t here can’t be named');
const has = async (car) => ((await car.req('GET', '/api/session')).body.sources || []).some(x => x.id === 'tvmine01');
ok((await has(three)) === true && (await has(five)) === false && (await five.req('GET', '/api/src/tvmine01/live/channels?group=News')).status === 404, '…that person has it, and nobody else does');
const groupsOf = (await owner.req('GET', '/api/admin/tv/tvmine01/groups')).body.groups;
ok(groupsOf.map(g => `${g.name}:${g.count}`).join() === 'News:2,Sports:1' && (await three.req('GET', '/api/admin/tv/tvmine01/groups')).status === 403, 'the owner is given its channel groups to choose from; nobody else is');
a = (await owner.req('POST', '/api/admin/tv/tvmine01', { groups: ['Sports'] })).body;
ok(a.tv[0].groups.join() === 'Sports' && a.tv[0].share === 'people', 'only one of its groups is shared');
const seen = (await three.req('GET', '/api/src/tvmine01/live/groups')).body, sports = (await three.req('GET', '/api/src/tvmine01/live/channels?group=Sports')).body.channels, news = (await three.req('GET', '/api/src/tvmine01/live/channels?group=News')).body.channels;
ok(seen.groups.map(g => g.name).join() === 'Sports' && seen.all === 1 && sports.length === 1 && sports[0].name === 'Channel Three' && news.length === 0, '…the person sees that group and its channels, and nothing of the others');
const newsId = (await owner.req('GET', '/api/src/tvmine01/live/channels?group=News')).body.channels[0].id;
const hidden = [await three.req('GET', `/api/src/tvmine01/item/${newsId}`), await three.req('GET', `/api/stream/tvmine01/${newsId}`), await three.req('POST', '/api/src/tvmine01/live/fav', { id: newsId, on: true })];
ok(hidden[0].status === 404 && hidden[1].status === 404 && (await three.req('GET', '/api/src/tvmine01/live/channels?group=:fav')).body.channels.length === 0, `…a channel outside it isn’t there for them, asked for by its id (${hidden.map(x => x.status).join()})`);
const found = (await three.req('GET', '/api/src/tvmine01/search?q=Channel')).body;
ok((found.channels || []).map(c => c.name).join() === 'Channel Three', '…nor found by a search');
ok((await owner.req('GET', '/api/src/tvmine01/live/channels?group=News')).body.channels.length === 2, '…while the owner still has all of it');
a = (await owner.req('POST', '/api/admin/tv/tvmine01', { groups: [] })).body;
ok(a.tv[0].groups.length === 0 && (await three.req('GET', '/api/src/tvmine01/live/channels?group=News')).body.channels.length === 2, 'all of it shared again, the other groups are back');
ok((await owner.req('POST', '/api/admin/tv/tvmine01', { share: 'some' })).status === 400, 'a way of sharing that isn’t one is refused');
await owner.req('POST', '/api/admin/tv/tvmine01', { share: 'all' });

// ---- limits ------------------------------------------------------------------------------------------------------
a = (await owner.req('GET', '/api/admin/access')).body;
const g3 = a.people.find(p => p.username === 'guest3');
ok(a.limits.total === null && Object.keys(a.limits.everyone).length === 0 && g3.streams === 2 && g3.height === 0 && g3.bytes === 0, 'limits as they come: the server’s own (two videos a person, no limit on the picture or on data)');
a = (await owner.req('POST', '/api/admin/limits', { total: 6, streams: 3, height: 720, gb: 100 })).body;
ok(a.limits.total === 6 && a.people.find(p => p.username === 'guest3').streams === 3 && a.people.find(p => p.username === 'guest3').height === 720 && a.people.find(p => p.username === 'guest3').bytes === 100e9, 'a line for everyone holds for each person');
a = (await owner.req('POST', `/api/admin/limits/${g3.uid}`, { streams: 1, height: 480 })).body;
const mine = a.people.find(p => p.username === 'guest3'), theirs = a.people.find(p => p.username === 'friend5');
ok(mine.streams === 1 && mine.height === 480 && mine.bytes === 100e9 && mine.set.streams === 1 && theirs.streams === 3 && theirs.height === 720, 'one person’s own line holds for them alone; what it leaves out is as everyone’s');
a = (await owner.req('POST', `/api/admin/limits/${g3.uid}`, { streams: 0, height: null })).body;
ok(a.people.find(p => p.username === 'guest3').streams === 0 && a.people.find(p => p.username === 'guest3').height === 720 && !('height' in a.people.find(p => p.username === 'guest3').set), '0 is no limit; a field taken away goes back to everyone’s');
ok((await owner.req('POST', '/api/admin/limits', { height: 900 })).status === 400 && (await owner.req('POST', '/api/admin/limits', { streams: -1 })).status === 400 && (await owner.req('POST', '/api/admin/limits/uuid-nobody', { streams: 1 })).status === 404
  && (await three.req('POST', '/api/admin/limits', { streams: 9 })).status === 403, 'a limit that can’t be one is refused, as is one for nobody, and one set by anyone but the owner');
// Data: someone who has used 60 GB this month (a record kept from before, test/run-access.mjs) under a 50 GB limit.
const inv = await owner.req('POST', '/api/admin/invites', { email: 'heavy@example.test', send: false });
await accept((/#i=([A-Za-z0-9_-]+)/.exec(inv.body.link) || [])[1], 'heavy');
const heavy = jar();
await plexSignIn(heavy, 'heavy');
a = (await owner.req('POST', '/api/admin/limits/uuid-heavy', { gb: 50 })).body;
const hv = a.people.find(p => p.username === 'heavy') || {};
ok(hv.used >= 60e9 && hv.bytes === 50e9, 'the owner sees what a person has used this month beside their limit');
const anyId = (await heavy.req('GET', '/api/src/tvmine01/live/channels?group=News')).body.channels[0].id;
const capped = await heavy.req('GET', `/api/stream/tvmine01/${anyId}`);
ok(capped.status === 403 && capped.body.code === 'DATA_CAP' && /this month’s data/.test(capped.body.error) && (await heavy.req('GET', '/api/src/tvmine01/live/channels?group=News')).status === 200, 'over their month’s data, nothing new plays for them; browsing goes on');
await owner.req('POST', '/api/admin/limits/uuid-heavy', { gb: 500 });
const freed = await heavy.req('GET', `/api/stream/tvmine01/${anyId}`);
ok(freed.status !== 403, `the limit raised, it plays again (answered ${freed.status}: the test’s channel has no picture to send)`);
await owner.req('POST', '/api/admin/limits', { total: null, streams: null, height: null, gb: null });

// ---- this server's own name, colour and logo ---------------------------------------------------------------------
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let br = (await signedOut.req('GET', '/api/brand')).body;
ok(br.name === 'TesFlix' && br.custom === false && br.accent === null && br.logo === null && (await signedOut.req('GET', '/brand/logo')).status === 404, 'as it comes the server is TesFlix, with no colour or logo of its own; anyone may ask');
a = (await owner.req('POST', '/api/admin/brand', { name: '  Beast  <b>TV</b> ', accent: '#FF5A36' })).body;
br = (await signedOut.req('GET', '/api/brand')).body;
ok(a.brand.name === 'Beast b TV /b' && br.custom === true && br.accent === '#ff5a36', `the owner names it and gives it a colour; a name keeps no markup (${a.brand.name})`);
await owner.req('POST', '/api/admin/brand', { name: 'Beast TV' });
ok((await owner.req('POST', '/api/admin/brand', { accent: 'red' })).status === 400 && (await owner.req('POST', '/api/admin/brand', { name: 'x'.repeat(33) })).status === 400 && (await three.req('POST', '/api/admin/brand', { name: 'Mine' })).status === 403, 'a colour that isn’t #rrggbb, a name too long, and anyone but the owner are refused');
const up = await owner.req('POST', '/api/admin/brand/logo', { data: `data:image/png;base64,${PNG}` });
br = (await signedOut.req('GET', '/api/brand')).body;
const logo = await fetch(BASE + br.logo);
ok(up.status === 200 && /^\/brand\/logo\?v=[0-9a-f]+$/.test(br.logo) && logo.status === 200 && logo.headers.get('content-type') === 'image/png' && logo.headers.get('x-content-type-options') === 'nosniff' && Buffer.from(await logo.arrayBuffer()).toString('base64') === PNG, 'a logo is kept and served to anyone, as the picture it is');
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
ok((await owner.req('POST', '/api/admin/brand/logo', { data: `data:image/svg+xml;base64,${svg}` })).status === 400 && (await owner.req('POST', '/api/admin/brand/logo', { data: `data:image/png;base64,${svg}` })).status === 400
  && (await three.req('POST', '/api/admin/brand/logo', { data: `data:image/png;base64,${PNG}` })).status === 403 && (await signedOut.req('GET', '/api/brand')).body.logo === br.logo, 'an SVG, a file that only says it is a PNG, and anyone but the owner are refused; the logo stays');
r = await owner.req('POST', '/api/admin/invites', { email: 'branded@example.test', name: 'Bea' });
const bm = (mails[mails.length - 1] || {}).body || '';
ok(r.status === 200 && /^Subject: mockowner invited you to Beast TV\r$/m.test(bm) && /^From: Sam=?/m.test(bm) === false && part(bm, 'text/html').includes('>Beast TV<') && part(bm, 'text/html').includes('background:#ff5a36') && !part(bm, 'text/html').includes('<img'), 'an invite’s mail carries the server’s name and colour (and no picture from an address mail programs couldn’t reach)');
ok((await owner.req('POST', '/api/admin/brand/logo', { remove: true })).status === 200 && (await signedOut.req('GET', '/api/brand')).body.logo === null && (await signedOut.req('GET', '/brand/logo')).status === 404, 'the logo is taken away');
await owner.req('POST', '/api/admin/brand', { name: '', accent: '' });
ok((await signedOut.req('GET', '/api/brand')).body.custom === false, 'the name and colour cleared, it is TesFlix again');
const about = (await owner.req('GET', '/api/session')).body;
{ // (The image is built without docs/: there the number alone is checked, here in the source the notes too.)
  const file = new URL('../docs/releases.md', import.meta.url), notes = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const top = notes.match(/^## Release (\d+) · v[\d.]+-jeison\.(\d+)$/m) || [];
  ok(Number.isInteger(about.release) && about.release > 0 && (!notes || (Number(top[1]) === about.release && Number(top[2]) === about.release)), `About says which release of this copy runs${notes ? `, and the newest notes are for it (release ${about.release}, notes ${top[1]})` : ` (release ${about.release})`}`); }
ok(about.custom === 'Custom Version By Jeison' && about.repo === 'https://github.com/jeisonbeast/tesflix' && about.upstream === 'https://github.com/TesFlix/tesflix', 'About says whose version this is and where its code is');

// ---- Plex for guests: one account for everyone with no share, each with their own watch history ------------------
// (three: guest3, invited, no share of the Plex server. heavy: the same. five: friend5, who the server is shared with.)
const mockSeen = async () => (await (await fetch(`${MOCK}/_seen`, { headers: { 'X-Plex-Token': 'mock-token' } })).json());
const srcOf = async (car) => ((await car.req('GET', '/api/session')).body.sources || []).find(x => x.id === 'plex');
const itemOf = async (car, id) => (await car.req('GET', `/api/src/plex/item/${id}`)).body;
const homeOf = async (car) => (await car.req('GET', '/api/src/plex/home')).body;
const dbg1 = [!(await srcOf(three)), (await three.req('GET', '/api/src/plex/home')).status, JSON.stringify(await srcOf(five))];
ok(dbg1[0] && dbg1[1] === 404 && !!(await srcOf(five)), `with no account for guests, someone with no share has no Plex here; someone it is shared with has their own (${dbg1.join(' ')})`);
const fiveBefore = { home: (await homeOf(five)).continue.map(i => `${i.id}@${i.viewOffset}`).join(), item: (await itemOf(five, 101)).viewOffset };
ok((await three.req('POST', '/api/admin/guest-plex', { own: true })).status === 403, 'only the owner sets the account for guests');
a = (await owner.req('POST', '/api/admin/guest-plex', { own: true })).body;
ok(a.guest.on === true && a.guest.own === true && a.guest.reaches === true && a.guest.libs === null && a.guest.libraries.some(l => l.key === '1') && !JSON.stringify(a.guest).includes('mock-token'), 'the owner’s own account is set for guests: its libraries are listed, its token never is');
const gsrc = await srcOf(three);
ok(gsrc && gsrc.guest === true && /your own watch history/.test(gsrc.detail), 'someone with no share now has the owner’s Plex, marked as shared with them');
let gh = await homeOf(three), gi = await itemOf(three, 101);
ok(gh.sections.length > 0 && gh.continue.length === 0 && gi.viewOffset === 0 && gi.watched === false && gi.title === 'Mock Movie (H.264)', 'they start with a history of their own: nothing in Continue Watching, and the account’s own place in a film isn’t theirs');
const seen0 = await mockSeen();
// They watch five minutes of the film.
ok((await three.req('POST', '/api/src/plex/progress', { id: '101', state: 'playing', time: 61, duration: 120 })).status === 204 && (await three.req('POST', '/api/src/plex/progress', { id: '101', state: 'stopped', time: 64, duration: 120 })).status === 204, 'where they are in a film is taken');
gi = await itemOf(three, 101); gh = await homeOf(three);
ok(gi.viewOffset === 64 && gh.continue.map(i => i.id).join() === '101' && gh.continue[0].viewOffset === 64, 'it is theirs to come back to: on the film, and in their Continue Watching');
const otherItem = await itemOf(heavy, 101), otherHome = await homeOf(heavy);
ok(otherItem.viewOffset === 0 && otherHome.continue.length === 0, 'another guest, through the same account, sees none of it');
ok((await homeOf(five)).continue.map(i => `${i.id}@${i.viewOffset}`).join() === fiveBefore.home && (await itemOf(five, 101)).viewOffset === fiveBefore.item && (await srcOf(five)).guest !== true, 'someone the server is shared with still has their own Plex view, as before');
// An episode finished: it is watched, and the next one is offered.
await three.req('POST', '/api/src/plex/progress', { id: '102', state: 'playing', time: 40, duration: 60 });
await three.req('POST', '/api/src/plex/progress', { id: '102', state: 'stopped', time: 59, duration: 60 });
const ep = await itemOf(three, 102); gh = await homeOf(three);
ok(ep.watched === true && ep.viewOffset === 0 && gh.continue.map(i => i.id).join() === '103,101' && gh.continue[0].title === 'The Next One', 'an episode watched to its end is finished for them, and the next one comes into Continue Watching');
ok((await three.req('POST', '/api/src/plex/watched', { id: '101', watched: true })).status === 204 && (await itemOf(three, 101)).watched === true && (await homeOf(three)).continue.map(i => i.id).join() === '103', 'marking a film watched is theirs too');
ok((await three.req('POST', '/api/src/plex/watched', { id: '101', watched: false })).status === 204 && (await itemOf(three, 101)).watched === false, '…and unwatched');
const seen1 = await mockSeen();
ok(seen1.timeline.length === seen0.timeline.length && (seen1.watched || []).length === (seen0.watched || []).length, 'Plex was told none of it: the account’s own history is as it was');
ok((await itemOf(heavy, 102)).watched === false && (await homeOf(heavy)).continue.length === 0 && (await itemOf(owner, 101)).viewOffset === 45, '…and neither another guest’s nor the owner’s shows any of it');
// The libraries guests see.
a = (await owner.req('POST', '/api/admin/guest-plex', { libs: ['7'] })).body;
gh = await homeOf(three);
ok(a.guest.libs.join() === '7' && gh.sections.map(x => x.key).join() === '7' && (await three.req('GET', '/api/src/plex/section/1')).status === 404 && (await three.req('GET', '/api/sources/plex/libraries')).body.libraries.map(l => l.key).join() === '7'
  && (await homeOf(owner)).sections.some(x => x.key === '1'), 'the owner chooses which libraries guests see; the owner’s own are as they were');
a = (await owner.req('POST', '/api/admin/guest-plex', { libs: null })).body;
const dbg2 = (await homeOf(three)).sections.map(x => x.key).join();
ok(a.guest.libs === null && dbg2.split(',').includes('1'), `all of them again (${JSON.stringify(a.guest.libs)} ${dbg2})`);
// A second Plex account, signed in on the admin page.
ok((await three.req('POST', '/api/admin/guest-plex/start')).status === 403 && (await owner.req('POST', '/api/admin/guest-plex/check')).status === 400, 'a second account is signed in by the owner alone, and only once begun');
await fetch(`${MOCK}/_nextUser?u=friend5`, { method: 'POST' });
const gstart = await owner.req('POST', '/api/admin/guest-plex/start');
await wait(3300);
const gcheck = await owner.req('POST', '/api/admin/guest-plex/check');
ok(/^https:\/\/app\.plex\.tv\/auth#/.test(gstart.body.authUrl) && gcheck.body.done === true && gcheck.body.guest.own === false && gcheck.body.guest.user === 'friend5' && gcheck.body.guest.reaches === true && !gcheck.text.includes('tok-friend5'), 'a second Plex account is signed in for guests: named, its token never sent');
gi = await itemOf(three, 102);
ok(!!(await srcOf(three)) && gi.watched === true && (await homeOf(three)).continue.map(i => i.id).join() === '103', 'guests watch through it, each with the history they already had');
// An account that can't see the owner's server lets nobody in through it.
await fetch(`${MOCK}/_nextUser?u=nolibs`, { method: 'POST' });
await owner.req('POST', '/api/admin/guest-plex/start');
await wait(3300);
const none = await owner.req('POST', '/api/admin/guest-plex/check');
ok(none.body.done === true && none.body.guest.on === true && none.body.guest.reaches === false && !(await srcOf(three)), 'an account the server isn’t shared with reaches nothing: the owner is told, and guests have no Plex through it');
a = (await owner.req('POST', '/api/admin/guest-plex', { off: true })).body;
const dbg3 = [a.guest.on, !(await srcOf(three)), (await three.req('GET', '/api/src/plex/home')).status, !!(await srcOf(five))];
ok(dbg3[0] === false && dbg3[1] && dbg3[2] === 404 && dbg3[3], `turned off, guests have no Plex here again; the people it is shared with are untouched (${dbg3.join(' ')})`);
await owner.req('POST', '/api/admin/guest-plex', { own: true });
ok((await itemOf(three, 102)).watched === true, 'on again, a guest’s history is still theirs');
await owner.req('POST', '/api/admin/guest-plex', { off: true });

// ---- titles people ask for, and Overseerr ------------------------------------------------------------------------
const SEERR_PORT = Number(process.env.SEERR_PORT || 32703), SEERR = `http://127.0.0.1:${SEERR_PORT}`, asked = [];
const seerr = http.createServer((req, res) => {
  const u = new URL(req.url, SEERR), send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (u.pathname === '/api/v1/status') return send(200, { version: '1.33.2' });
  if (req.headers['x-api-key'] !== 'seerr-key-1') return send(403, { message: 'You do not have permission to access this endpoint' });
  if (u.pathname === '/api/v1/settings/about') return send(200, { version: '1.33.2' });
  if (u.pathname === '/api/v1/search') return send(200, { page: 1, totalPages: 1, totalResults: 4, results: [
    { id: 11, mediaType: 'movie', title: 'Star Wars', releaseDate: '1977-05-25', posterPath: '/abc_DEF-1.jpg', overview: 'A long time ago' },
    { id: 22, mediaType: 'tv', name: 'Star Trek', firstAirDate: '1966-09-08', posterPath: '/../etc/passwd' },
    { id: 33, mediaType: 'movie', title: 'Stardust', releaseDate: '2007-08-10', mediaInfo: { status: 5 } },
    { id: 44, mediaType: 'person', name: 'A Star' }] });
  if (u.pathname === '/api/v1/request' && req.method === 'POST') { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { asked.push(JSON.parse(b)); send(201, { id: asked.length, status: 2 }); }); return; }
  if (/^\/api\/v1\/request\/\d+$/.test(u.pathname)) return send(200, { id: 1, status: 2, media: { status: 5 } });
  send(404, { message: 'not found' });
});
await new Promise(r => seerr.listen(SEERR_PORT, '127.0.0.1', r));
ok((await three.req('GET', '/api/requests')).status === 404 && (await three.req('POST', '/api/requests', { title: 'Dune' })).status === 404 && (await three.req('GET', '/api/session')).body.requests === false, 'requests are off as the server comes: nothing to ask at');
ok((await three.req('POST', '/api/admin/requests', { on: true })).status === 403, 'only the owner switches them on');
a = (await owner.req('POST', '/api/admin/requests', { on: true })).body;
ok(a.requests.on === true && a.requests.overseerr.ready === false && (await three.req('GET', '/api/session')).body.requests === true && (await three.req('GET', '/api/requests')).body.search === false, 'switched on with no Overseerr: people ask in their own words');
let rq = await three.req('POST', '/api/requests', { title: '  Dune\nPart Two ', note: 'the 2024 one' });
ok(rq.status === 200 && rq.body.made.title === 'Dune Part Two' && rq.body.made.state === 'waiting' && rq.body.mine.length === 1, 'a person asks for a title');
a = (await owner.req('GET', '/api/admin/access')).body;
const dune = a.requests.list.find(r => r.title === 'Dune Part Two') || {};
ok(dune.who === 'guest3' && dune.note === 'the 2024 one' && dune.state === 'waiting' && (await heavy.req('GET', '/api/requests')).body.mine.length === 0 && (await heavy.req('POST', `/api/requests/${dune.id}/cancel`)).status === 404, 'the owner sees it and who asked; nobody else sees it or can take it back');
ok((await three.req('POST', '/api/requests', { title: 'x' })).status === 400 && (await three.req('POST', `/api/admin/requests/${dune.id}`, { action: 'approve' })).status === 403, 'a request needs a title, and only the owner answers one');
a = (await owner.req('POST', `/api/admin/requests/${dune.id}`, { action: 'approve' })).body;
ok(!a.error && a.requests.list.find(r => r.id === dune.id).state === 'sent' && (await three.req('GET', '/api/requests')).body.mine[0].state === 'sent', 'approved, the person sees it is on its way');
a = (await owner.req('POST', `/api/admin/requests/${dune.id}`, { action: 'available' })).body;
ok(a.requests.list.find(r => r.id === dune.id).state === 'available' && (await three.req('POST', `/api/requests/${dune.id}/cancel`)).status === 409, '…and then that it is in the library; it can’t be taken back any more');
// Overseerr.
ok((await owner.req('POST', '/api/admin/requests', { url: 'ftp://x', key: 'k' })).status === 400, 'an address that isn’t one is refused');
a = (await owner.req('POST', '/api/admin/requests', { url: `${SEERR}/`, key: 'wrong-key' })).body;
const badKey = await owner.req('POST', '/api/admin/requests/test');
ok(a.requests.overseerr.url === SEERR && a.requests.overseerr.hasKey === true && !JSON.stringify(a).includes('wrong-key') && badKey.status === 400 && /refused the API key/.test(badKey.body.error), 'Overseerr’s address and key are saved, the key never sent back; a wrong key is said');
await owner.req('POST', '/api/admin/requests', { url: SEERR, key: 'seerr-key-1' });
const goodKey = await owner.req('POST', '/api/admin/requests/test');
ok(goodKey.status === 200 && goodKey.body.version === '1.33.2' && (await owner.req('POST', '/api/admin/requests', { url: SEERR })).body.requests.overseerr.ready === true, 'the right key is taken; saved again with no key typed, it stays');
const hits = (await three.req('GET', '/api/requests/search?q=star')).body.results;
ok(hits.map(x => `${x.mediaType}:${x.tmdb}:${x.title}:${x.year}`).join() === 'movie:11:Star Wars:1977,tv:22:Star Trek:1966,movie:33:Stardust:2007' && hits[0].poster === '/abc_DEF-1.jpg' && hits[1].poster === '' && hits[2].standing === 'available' && (await three.req('GET', '/api/requests')).body.search === true,
  'a person searches Overseerr’s catalogue: films and shows, what is already here marked, and a poster’s address only when it is one');
rq = await three.req('POST', '/api/requests', { mediaType: 'movie', tmdb: 11, title: 'Something Else' });
ok(rq.status === 200 && rq.body.made.title === 'Star Wars' && rq.body.made.state === 'waiting' && asked.length === 0, 'a title asked for is the one Overseerr named, whatever the page says; it waits for the owner');
ok((await three.req('POST', '/api/requests', { mediaType: 'movie', tmdb: 33 })).status === 409 && (await three.req('POST', '/api/requests', { mediaType: 'movie', tmdb: 777 })).status === 400 && (await heavy.req('POST', '/api/requests', { mediaType: 'movie', tmdb: 11 })).status === 400,
  'what is already in the library can’t be asked for, nor a title the person never searched for');
await heavy.req('GET', '/api/requests/search?q=star');
ok((await heavy.req('POST', '/api/requests', { mediaType: 'movie', tmdb: 11 })).status === 409, '…nor one somebody already asked for');
const wars = (await owner.req('GET', '/api/admin/access')).body.requests.list.find(r => r.title === 'Star Wars');
a = (await owner.req('POST', `/api/admin/requests/${wars.id}`, { action: 'approve' })).body;
ok(!a.error && asked.length === 1 && asked[0].mediaType === 'movie' && asked[0].mediaId === 11 && !('seasons' in asked[0]) && a.requests.list.find(r => r.id === wars.id).state === 'sent', 'approved, it is handed to Overseerr');
await owner.req('POST', '/api/admin/requests', { auto: true });
rq = await heavy.req('POST', '/api/requests', { mediaType: 'tv', tmdb: 22 });
ok(rq.status === 200 && rq.body.made.state === 'sent' && asked.length === 2 && asked[1].mediaType === 'tv' && asked[1].mediaId === 22 && asked[1].seasons === 'all', 'set to go at once, a show asked for is handed to Overseerr as it is asked, every season');
await owner.req('POST', '/api/admin/requests', { url: 'http://127.0.0.1:9', auto: false });
await three.req('GET', '/api/requests/search?q=star').catch(() => {});
const down = await owner.req('POST', '/api/admin/requests/test');
ok(down.status === 400 && /didn’t answer/.test(down.body.error), `an Overseerr that isn’t there is said in words (${down.body.error})`);
a = (await owner.req('POST', `/api/admin/requests/${dune.id}`, { action: 'remove' })).body;
ok(!a.requests.list.some(r => r.id === dune.id), 'a request is taken off the list');
await owner.req('POST', '/api/admin/requests', { on: false });
ok((await three.req('GET', '/api/requests')).status === 404, 'switched off, there is nothing to ask at again');
seerr.close();

// ---- backup --------------------------------------------------------------------------------------------------------
ok((await three.req('POST', '/api/admin/backup', {})).status === 403 && (await signedOut.req('POST', '/api/admin/backup', {})).status === 401, 'only the owner makes a backup');
const plain = await owner.req('POST', '/api/admin/backup', {});
ok(plain.body.tesflix_backup === 1 && plain.body.sealed === false && plain.body.data.config.owner.label === 'mockowner' && (plain.body.data.config.invites || []).length > 0 && Object.keys(plain.body.data.files).some(n => /^watch\/f_uuid-guest3\.json$/.test(n)),
  'a backup holds the settings, the invites and each guest’s watch history');
ok((await owner.req('POST', '/api/admin/backup', { passphrase: 'short' })).status === 400, 'a passphrase is at least 8 characters');
const sealed = await owner.req('POST', '/api/admin/backup', { passphrase: 'correct horse battery' });
ok(sealed.body.sealed === true && typeof sealed.body.data === 'string' && !sealed.text.includes('mock-token') && !sealed.text.includes('mockowner'), 'sealed with a passphrase, nothing in it can be read');
const noPass = await owner.req('POST', '/api/admin/restore/check', { backup: sealed.text }), wrongPass = await owner.req('POST', '/api/admin/restore/check', { backup: sealed.text, passphrase: 'not the one' });
const opened = await owner.req('POST', '/api/admin/restore/check', { backup: sealed.text, passphrase: 'correct horse battery' });
ok(noPass.status === 400 && /sealed/.test(noPass.body.error) && wrongPass.status === 400 && /doesn’t open/.test(wrongPass.body.error) && opened.status === 200 && opened.body.owner === 'mockowner' && opened.body.histories >= 1 && opened.body.invites >= 1 && !opened.text.includes('mock-token'),
  'a sealed backup opens with its passphrase alone; the owner is shown what it holds, never a secret');
ok((await owner.req('POST', '/api/admin/restore/check', { backup: '{"hello":1}' })).status === 400 && (await owner.req('POST', '/api/admin/restore', { backup: plain.text })).status === 400 && (await three.req('POST', '/api/admin/restore', { backup: plain.text, sure: true })).status === 403,
  'a file that isn’t a backup, a restore not said to be meant, and anyone but the owner are refused');
// Putting one back, in this process (its own empty config folder): what it holds replaces what is there; no other file is written.
unitConfig.load();
const cdir = unitConfig.settings.configDir;
unitConfig.update({ marker: 'before', owner: { label: 'someone-else' } });
fs.mkdirSync(path.join(cdir, 'watch'), { recursive: true }); fs.writeFileSync(path.join(cdir, 'watch', 'old.json'), '{}');
const evil = JSON.parse(plain.text); evil.data.files['../outside.json'] = Buffer.from('x').toString('base64'); evil.data.files['watch/../../up.json'] = Buffer.from('x').toString('base64');
backup.restore(backup.open(evil));
ok(unitConfig.get().owner.label === 'mockowner' && unitConfig.get().marker === undefined && !fs.existsSync(path.join(cdir, 'watch', 'old.json')) && fs.existsSync(path.join(cdir, 'watch', 'f_uuid-guest3.json'))
  && !fs.existsSync(path.join(cdir, '..', 'outside.json')) && !fs.existsSync(path.join(cdir, '..', 'up.json')) && fs.readdirSync(cdir).some(n => /^tesflix\.before-restore-\d+\.json$/.test(n)),
  'restored, the backup is what the server has: its settings and histories in place of what was there, the old kept beside, and no file outside its own folders written');
// …and for real, last: the server takes it and stops, for its container to start it again.
const done = await owner.req('POST', '/api/admin/restore', { backup: sealed.text, passphrase: 'correct horse battery', sure: true });
ok(done.status === 200 && done.body.restarting === true, 'the owner puts a backup back: the server says it is starting again');

mailServer.close(); tvServer.close();
console.log(failed ? `\n${failed} failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
