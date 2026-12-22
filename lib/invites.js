// The owner's Access page (/admin → Access) and the invite a person opens: the routes for both, and the mail.
//
//   the owner's (adminOnly)                 what it does
//   GET  /api/admin/access                  the sign-in mode, the invites, the mail server (never its password), Live TV
//   POST /api/admin/access                  {mode, autoApprove}
//   POST /api/admin/smtp                    the mail server's settings; a password left empty keeps the one saved
//   POST /api/admin/smtp/test               {to}: sends a test message
//   POST /api/admin/invites                 {email, name, send}: makes an invite, and emails it when asked to
//   POST /api/admin/invites/:id/send        emails it again, with a new link
//   POST /api/admin/invites/:id/link        a new link to copy and pass on by hand
//   POST /api/admin/invites/:id/revoke      takes it back: that person's screens are signed out
//   POST /api/admin/invites/:id/remove      takes a revoked or expired one off the list
//   POST /api/admin/tv/:id                  {share: 'none'|'all'|'people', people, groups}: share one of the owner's Live TV providers
//   GET  /api/admin/tv/:id/groups           its channel groups, to choose which are shared
//   POST /api/admin/limits                  {total, streams, height, gb}: what holds for everyone (lib/limits.js)
//   POST /api/admin/limits/:uid             {streams, height, gb}: one person's own line
//   POST /api/admin/brand                   {name, accent}: this server's own name and colour (lib/brand.js)
//   POST /api/admin/brand/logo              {data}: its logo, as a data: address; {remove: true} takes it away
//   POST /api/admin/guest-plex              {own: true} | {off: true} | {libs: [keys]|null}: the Plex account guests watch through (lib/plex.js)
//   POST /api/admin/guest-plex/start        begins a Plex sign-in for a second account; /check: has Plex answered
//   POST /api/admin/requests                {on, auto, url, key}: titles people ask for, and Overseerr (lib/requests.js); /test: is Overseerr there
//   POST /api/admin/requests/:id            {action: 'approve'|'decline'|'available'|'remove'}
//   POST /api/admin/backup                  {passphrase}: the whole server as one file (lib/backup.js)
//   POST /api/admin/restore/check           {backup, passphrase}: what a backup holds; /api/admin/restore: put it back, and start again
//
//   anyone holding an invite's link (no sign-in; the link's token is the permission)
//   POST /api/invite                        {token}: is it good, and who it is for
//   POST /api/invite/plex/start             {token}: begins a Plex sign-in to accept it
//   POST /api/invite/plex/check             {token}: has Plex answered; if so the invite is tied to that account
//
// The token is in the link's fragment (invite.html#i=…) and travels in request bodies, so no address a proxy or a
// browser's history keeps holds it.
import * as config from './config.js';
import * as access from './access.js';
import * as smtp from './smtp.js';
import * as plex from './plex.js';
import * as friends from './friends.js';
import * as sources from './sources.js';
import * as iptv from './iptv.js';
import * as identity from './identity.js';
import * as pairing from './pairing.js';
import * as limits from './limits.js';
import * as brand from './brand.js';
import * as requests from './requests.js';
import * as backup from './backup.js';
import * as watchstate from './watchstate.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const str = (v, max = 200) => String(v ?? '').replace(/[\r\n\0]+/g, ' ').trim().slice(0, max);
const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, code });

// ---- the mail server ---------------------------------------------------------------------------------------------

const SECURE = ['starttls', 'tls', 'none'];
export const mailSettings = () => { const m = config.get().smtp || {}; return { host: m.host || '', port: Number(m.port) || 587, secure: SECURE.includes(m.secure) ? m.secure : 'starttls', user: m.user || '', pass: m.pass || '', from: m.from || '', fromName: m.fromName || brand.shown().name, replyTo: m.replyTo || '' }; };
export const mailReady = () => { const m = mailSettings(); return !!m.host && smtp.isAddress(m.from); };
/** What the admin page is shown: everything but the password. */
const mailPublic = () => { const { pass, ...m } = mailSettings(); return { ...m, hasPass: !!pass, ready: mailReady() }; };
function setMail(b = {}) {
  const was = mailSettings();
  const host = str(b.host, 253).replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''), port = Number(b.port);
  if (host && !/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/.test(host)) throw bad('That isn’t a mail server’s name. Give the host alone, such as smtp.example.com.');
  if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw bad('The port is a number from 1 to 65535. 587 and 465 are the usual ones.');
  if (!SECURE.includes(b.secure)) throw bad('Choose STARTTLS, TLS or none.');
  const from = str(b.from, 254).toLowerCase(), replyTo = str(b.replyTo, 254).toLowerCase();
  if (from && !smtp.isAddress(from)) throw bad('The “from” address isn’t a full email address.');
  if (replyTo && !smtp.isAddress(replyTo)) throw bad('The “reply to” address isn’t a full email address.');
  const user = str(b.user, 200);
  // A password typed replaces the one saved; left empty it stays, unless the user name was taken away too.
  const pass = typeof b.pass === 'string' && b.pass !== '' ? b.pass.slice(0, 500) : user ? was.pass : '';
  config.update({ smtp: { host, port, secure: b.secure, user, pass, from, fromName: str(b.fromName, 60), replyTo } });
  return mailPublic();
}

// ---- the messages ------------------------------------------------------------------------------------------------

const ownerName = () => str((config.get().owner || {}).label || config.get().plex?.user || '', 60);
// One layout for every message: a dark card on a dark page, wide enough for a phone, with no pictures to be blocked.
// (Mail has no style sheets worth trusting: everything is set on the element itself.)
function layout({ title, lines, button, link, foot, logo }) {
  const b = brand.shown(), accent = b.accent || '#f5f5f7', ink = brand.inkOn(accent);
  const p = (t) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:#c9c9d1">${t}</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#050506;-webkit-text-size-adjust:100%">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#050506"><tr><td align="center" style="padding:36px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
<tr><td style="padding:0 6px 22px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif;font-size:17px;font-weight:700;letter-spacing:-.01em;color:#f5f5f7">
${logo ? `<img src="${esc(logo)}" width="28" height="28" alt="" style="width:28px;height:28px;border-radius:8px;vertical-align:middle;margin-right:9px;border:0">` : `<span style="display:inline-block;width:26px;height:26px;line-height:26px;border-radius:8px;background:${accent};color:${ink};text-align:center;font-size:13px;vertical-align:middle;margin-right:9px">&#9654;</span>`}<span style="vertical-align:middle">${esc(b.name)}</span></td></tr>
<tr><td style="background:#131315;border:1px solid #26262a;border-radius:20px;padding:34px 30px 30px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif">
<h1 style="margin:0 0 14px;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:-.02em;color:#f5f5f7">${esc(title)}</h1>
${lines.map(p).join('\n')}
${button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 6px"><tr><td style="border-radius:14px;background:${accent}"><a href="${esc(link)}" style="display:inline-block;padding:15px 30px;font-size:16px;font-weight:650;color:${ink};text-decoration:none;border-radius:14px">${esc(button)}</a></td></tr></table>
<p style="margin:18px 0 0;font-size:13px;line-height:1.5;color:#6f6f76">Or open this address:<br><a href="${esc(link)}" style="color:#a3a3aa;word-break:break-all">${esc(link)}</a></p>` : ''}
</td></tr>
<tr><td style="padding:20px 8px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#6f6f76">${foot}</td></tr>
</table></td></tr></table></body></html>`;
}
/** The invite as it is mailed: {subject, text, html}. Exported for the test. */
export function inviteMail({ link, name, owner, host, days = 14, logo }) {
  const called = brand.shown().name, theirs = called === brand.NAME ? 'their TesFlix' : called;
  const by = owner ? `${owner} invited you` : 'You’re invited';
  const subject = owner ? `${owner} invited you to ${called}` : `You’re invited to ${called}`;
  const hello = name ? `Hi ${name},` : 'Hi,';
  const what = `${by} to ${theirs}: films, shows, live TV and music on your vehicle’s screen, from the Tesla browser.`;
  const how = 'Accept with your Plex account (a free one works). Then open the address below in your vehicle’s browser, scan the code it shows and sign in with the same Plex account.';
  const text = [hello, '', what, '', how, '', `Accept your invite: ${link}`, '', `In the vehicle: ${host}`, '', `The link works for ${days} days and for one Plex account. If you weren’t expecting this, ignore it: nothing happens until the invite is accepted.`].join('\n');
  const html = layout({
    title: owner ? `${owner} invited you` : 'You’re invited', button: 'Accept your invite', link, logo,
    lines: [esc(hello), esc(what), esc(how), `In the vehicle: <b style="color:#f5f5f7">${esc(host)}</b>`],
    foot: `The link works for ${days} days and for one Plex account. If you weren’t expecting this, ignore it: nothing happens until the invite is accepted.`,
  });
  return { subject, text, html };
}
function testMail(host, logo) {
  const text = `This is a test from your TesFlix at ${host}.\n\nMail is set up: invites you send from the admin page will arrive like this one.`;
  return { subject: `${brand.shown().name} can send mail`, text, html: layout({ logo, title: 'Mail is set up', lines: [`This is a test from your TesFlix at <b style="color:#f5f5f7">${esc(host)}</b>.`, 'Invites you send from the admin page will arrive like this one.'], foot: 'Sent because someone pressed “Send a test” on the admin page.' }) };
}

// ---- the routes --------------------------------------------------------------------------------------------------

const hostIn = (origin, req) => { try { return new URL(origin(req)).host; } catch { return ''; } };

/** The owner's routes. signOut(uid): that person's screens' phones go too. changed(): tell the screens their settings changed. */
export function mountAdmin(app, { adminOnly, origin, signOut = () => {}, changed = () => {}, bigJson = (req, res, next) => next(), hugeJson = (req, res, next) => next(), version = '', restart = () => {} }) {
  const linkOf = (req, token) => `${origin(req)}/invite.html#i=${token}`;
  const hostOf = (req) => hostIn(origin, req);
  const tv = async () => Promise.all(sources.tvProviders().map(async (p) => {
    // How many channels it has, from the lineup kept on disk. A provider that has to be asked and is slow isn't waited for.
    let channels = null;
    try { channels = (await Promise.race([iptv.summary((config.get().sources || []).find(s => s.id === p.id)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 2500).unref())])).channels; } catch {}
    return { ...p, channels };
  }));
  // The logo in a mail is fetched by the reader's mail program from this server: only an address the world can reach over https will do.
  const logoFor = (req) => { const b = brand.shown(), at = origin(req); return b.logo && /^https:\/\//.test(at) ? `${at}${b.logo}` : ''; };
  // The people the owner sets things for: everyone who has a place here (switched on), and anyone with a line of their own.
  const people = () => { const set = limits.shown().people; return friends.everyone().filter(f => f.on || set[f.uid]).map(f => ({ uid: String(f.uid), name: f.title || f.username || 'Plex user', username: f.username || '', on: !!f.on, used: (friends.usage(f.uid) || {}).month || 0, ...limits.of(f.uid), set: set[f.uid] || {} }))
    .map(x => ({ ...x, streams: Number.isFinite(x.streams) ? x.streams : 0, bytes: Number.isFinite(x.bytes) ? x.bytes : 0 })).sort((a, b) => b.on - a.on || a.name.localeCompare(b.name)); };
  const out = async (req) => ({ ...access.settings(), invites: access.list(), smtp: mailPublic(), tv: await tv(), address: origin(req), addressSet: !!config.settings.publicUrl, plex: plex.linked(), waiting: friends.requestCount(),
    limits: limits.shown(), people: people(), heights: limits.HEIGHTS, brand: brand.shown(), requests: requests.adminList(),
    // (The guests' account is looked up at plex.tv and the server: a slow answer isn't waited for, and the page asks again.)
    guest: await Promise.race([plex.guestInfo(), new Promise(r => setTimeout(() => r({ on: plex.guestOn(), slow: true, libraries: [], libs: null }), 4000).unref())]).catch(() => ({ on: plex.guestOn(), libraries: [], libs: null })) });
  // Email an invite. What went wrong is kept on the invite (the list shows it) and said to the owner.
  async function mail(req, invite, token) {
    try {
      await smtp.send(mailSettings(), { to: invite.email, replyTo: mailSettings().replyTo, ...inviteMail({ link: linkOf(req, token), name: invite.name, owner: ownerName(), host: hostOf(req), logo: logoFor(req) }) });
      access.sent(invite.id);
      return '';
    } catch (err) { access.sent(invite.id, err.message); return err.message; }
  }

  app.get('/api/admin/access', adminOnly(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(await out(req)); }));
  app.post('/api/admin/access', adminOnly(async (req, res) => { const b = req.body || {}; access.setSettings({ ...(b.mode !== undefined ? { mode: b.mode } : {}), ...(b.autoApprove !== undefined ? { autoApprove: b.autoApprove } : {}) }); changed(); res.json(await out(req)); }));
  app.post('/api/admin/smtp', adminOnly(async (req, res) => { setMail(req.body || {}); res.json(await out(req)); }));
  app.post('/api/admin/smtp/test', adminOnly(async (req, res) => {
    const to = str((req.body || {}).to, 254).toLowerCase();
    if (!smtp.isAddress(to)) throw bad('That isn’t a full email address.');
    if (!mailReady()) throw bad('Save the mail server and a “from” address first.', 400, 'SMTP_UNSET');
    const r = await smtp.send(mailSettings(), { to, ...testMail(hostOf(req), logoFor(req)) });
    res.json({ ok: true, said: r.said });
  }));
  app.post('/api/admin/invites', adminOnly(async (req, res) => {
    const b = req.body || {}, send = b.send !== false;
    if (send && !mailReady()) throw bad('Set up the mail server first, or make the invite as a link to copy.', 400, 'SMTP_UNSET');
    const { invite, token } = access.create({ email: b.email, name: b.name });
    const error = send ? await mail(req, invite, token) : '';
    res.json({ ...(await out(req)), made: invite.id, link: send ? undefined : linkOf(req, token), error });
  }));
  app.post('/api/admin/invites/:id/send', adminOnly(async (req, res) => {
    if (!mailReady()) throw bad('Set up the mail server first.', 400, 'SMTP_UNSET');
    const { invite, token } = access.renew(req.params.id);
    const error = await mail(req, invite, token);
    res.json({ ...(await out(req)), error });
  }));
  app.post('/api/admin/invites/:id/link', adminOnly(async (req, res) => { const { token } = access.renew(req.params.id); res.json({ ...(await out(req)), link: linkOf(req, token) }); }));
  app.post('/api/admin/invites/:id/revoke', adminOnly(async (req, res) => {
    const uid = access.revoke(req.params.id);
    // The account that accepted it is switched off: its screens are signed out and its sign-ins deleted, as for anyone
    // switched off in Settings → People. (Someone the Plex server is also shared with can sign in again on that ground.)
    if (uid && friends.get(uid)) { try { friends.setOn(uid, false); signOut(uid); } catch {} }
    changed();
    res.json(await out(req));
  }));
  app.post('/api/admin/invites/:id/remove', adminOnly(async (req, res) => { access.remove(req.params.id); res.json(await out(req)); }));
  app.post('/api/admin/tv/:id', adminOnly(async (req, res) => { const b = req.body || {}; sources.shareTv(req.params.id, { share: b.share, everyone: b.everyone, people: b.people, groups: b.groups }); changed(); res.json(await out(req)); }));
  app.get('/api/admin/tv/:id/groups', adminOnly(async (req, res) => res.json({ groups: await sources.tvGroups(req.params.id) })));
  // Limits (lib/limits.js): they hold from the next video on; nothing playing is stopped.
  app.post('/api/admin/limits', adminOnly(async (req, res) => { limits.setEveryone(req.body || {}); res.json(await out(req)); }));
  app.post('/api/admin/limits/:uid', adminOnly(async (req, res) => {
    if (!friends.get(req.params.uid)) throw bad('That person isn’t here any more.', 404);
    limits.setPerson(req.params.uid, req.body || {});
    res.json(await out(req));
  }));
  // Plex for guests (lib/plex.js): the account everyone with no share of the owner's server watches it through.
  let guestPin = null; // {id, at}
  app.post('/api/admin/guest-plex', adminOnly(async (req, res) => {
    const b = req.body || {};
    if (b.off) plex.clearGuest();
    else if (b.own) { if (!plex.linked()) throw bad('Link your own Plex first, in TesFlix: Settings → Sources.'); plex.setGuest({ own: true }); }
    else if (b.libs !== undefined) plex.setGuestLibs(Array.isArray(b.libs) ? b.libs : null);
    sources.forgetHome('plex');
    changed();
    res.json(await out(req));
  }));
  app.post('/api/admin/guest-plex/start', adminOnly(async (req, res) => {
    const link = await plex.startPhoneLink(`${origin(req)}/admin#access`);
    guestPin = { id: link.id, at: Date.now() };
    res.json({ authUrl: link.authUrl });
  }));
  app.post('/api/admin/guest-plex/check', adminOnly(async (req, res) => {
    if (!guestPin || Date.now() - guestPin.at > 15 * 60e3) throw bad('That sign-in didn’t finish. Start it again.');
    const got = await plex.pinUser(guestPin.id);
    if (!got) return res.json({ done: false });
    guestPin = null;
    plex.setGuest({ token: got.token, user: got.user.username || got.user.title || got.user.email || 'Plex account' });
    sources.forgetHome('plex');
    changed();
    res.json({ done: true, ...(await out(req)) });
  }));
  // Requests (lib/requests.js): titles people ask for, and Overseerr.
  app.post('/api/admin/requests', adminOnly(async (req, res) => { const b = req.body || {}; requests.set({ on: b.on, auto: b.auto, url: b.url, key: b.key }); changed(); res.json(await out(req)); }));
  app.post('/api/admin/requests/test', adminOnly(async (req, res) => res.json({ ok: true, ...(await requests.test()) })));
  app.post('/api/admin/requests/:id', adminOnly(async (req, res) => {
    let error = '';
    try { await requests.act(req.params.id, String((req.body || {}).action || '')); } catch (err) { if (err.status === 404) throw err; error = err.message; }
    res.json({ ...(await out(req)), error });
  }));
  // Backup (lib/backup.js). A backup is made and read in the owner's own browser: it is never kept on the way.
  app.post('/api/admin/backup', adminOnly(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(backup.make(version, String((req.body || {}).passphrase || ''))); }));
  app.post('/api/admin/restore/check', hugeJson, adminOnly(async (req, res) => { const b = req.body || {}; res.json({ ok: true, ...backup.summary(backup.open(b.backup, String(b.passphrase || ''))) }); }));
  app.post('/api/admin/restore', hugeJson, adminOnly(async (req, res) => {
    const b = req.body || {};
    if (b.sure !== true) throw bad('Say it is meant: everything on this server is replaced.');
    const o = backup.open(b.backup, String(b.passphrase || ''));
    watchstate.reset();
    backup.restore(o);
    res.json({ ok: true, restarting: true });
    setTimeout(() => restart(), 800); // (everything held in memory is from before: the server starts again, as its container does it)
  }));
  // Branding (lib/brand.js): the pages ask for it as they open, so a change shows at the next page opened.
  app.post('/api/admin/brand', adminOnly(async (req, res) => { const b = req.body || {}; brand.set({ ...(b.name !== undefined ? { name: b.name } : {}), ...(b.accent !== undefined ? { accent: b.accent } : {}) }); changed(); res.json(await out(req)); }));
  app.post('/api/admin/brand/logo', bigJson, adminOnly(async (req, res) => { const b = req.body || {}; if (b.remove) brand.clearLogo(); else brand.setLogo(b.data); changed(); res.json(await out(req)); }));

}

/** The invite's own routes: no sign-in, the token is the permission. A wrong token counts as a wrong code does anywhere. Mounted before the sign-in gate. */
export function mountInvite(app, { wrap, origin, ipOf, changed = () => {} }) {
  const hostOf = (req) => hostIn(origin, req);
  const pins = new Map(); // invite id -> {pin, at}
  const inviteOf = (req) => {
    if (pairing.tooManyMisses(ipOf(req))) throw bad('Too many tries. Wait a few minutes.', 429);
    const i = access.byToken((req.body || {}).token);
    if (!i) { pairing.miss(ipOf(req)); throw bad('This invite isn’t good any more. Ask for a new one.', 404, 'INVITE_GONE'); }
    return i;
  };
  const shown = (req, i) => ({ ok: true, accepted: !!i.acceptedAt, account: i.acceptedAt ? i.account || '' : '', name: i.name || '', owner: ownerName(), host: hostOf(req), address: origin(req) });
  app.post('/api/invite', wrap(async (req, res) => { res.set('Cache-Control', 'no-store'); res.json(shown(req, inviteOf(req))); }));
  app.post('/api/invite/plex/start', wrap(async (req, res) => {
    const i = inviteOf(req);
    const link = await plex.startPhoneLink(`${origin(req)}/invite.html#i=${encodeURIComponent(String(req.body.token))}&p=plex`);
    for (const [k, v] of pins) if (Date.now() - v.at > 15 * 60e3) pins.delete(k);
    pins.set(i.id, { pin: link.id, at: Date.now() });
    res.json({ authUrl: link.authUrl });
  }));
  app.post('/api/invite/plex/check', wrap(async (req, res) => {
    const i = inviteOf(req), p = pins.get(i.id);
    if (!p) throw bad('That sign-in didn’t finish. Start again.', 400);
    const got = await plex.pinUser(p.pin);
    if (!got) return res.json({ done: false });
    pins.delete(i.id);
    const who = identity.plexIdentity(got.user);
    // The owner's own account needs no invite: say so, and leave the invite for whoever it was meant for.
    if (identity.isAllowed(who)) return res.json({ ...shown(req, i), done: true, ownerAccount: true, label: who.label });
    const tied = access.accept(i, who);
    changed();
    res.json({ ...shown(req, tied), done: true, label: who.label });
  }));
}
