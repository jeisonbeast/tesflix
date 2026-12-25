// Sign-ins a service ended (lib/signins.js and each service's own ended path): the service's explicit refusal clears the
// sign-in and tells the person (lib/notices.js); no answer, a 5xx or a refusal of another kind changes nothing. Also the
// pacing of the checks ahead of time, the cookie verdict, and the answers asked of a service's own tab (Netflix) or
// renewal (Prime Video). No network: every service's answer is made up here.
// Usage: node test/signins-test.mjs   (part of npm test)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-signins-'));
process.env.CONFIG_DIR = dir;
fs.writeFileSync(path.join(dir, 'tesflix.json'), JSON.stringify({}));
const config = await import('../lib/config.js');
config.load();
const notices = await import('../lib/notices.js');
const signins = await import('../lib/signins.js');
const who = await import('../lib/who.js');
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const told = () => Object.keys((config.get().notices || {}).owner || {});
const reset = () => { config.update({ notices: {} }); };

// ---- What counts as an ending --------------------------------------------------------------------
const rg = signins.refusedGrant;
ok(rg(400, { error: 'invalid_grant' }) && rg(401, { error: 'invalid_grant' }) && rg(400, { error: 'interaction_required' }, ['interaction_required']),
  'a renewal refused with invalid_grant (or the service’s own word for it) is an ending');
ok(!rg(400, { error: 'invalid_client' }) && !rg(401, { error: 'unauthorized_client' }) && !rg(400, { error: 'invalid_request' }) && !rg(500, { error: 'invalid_grant' }) && !rg(400, null) && !rg(0, {}) && !rg(400, { error: 'interaction_required' }),
  '…a wrong client id of ours, a bad request, a 5xx or no answer is not');

// ---- The cookie verdict --------------------------------------------------------------------------
const RULE = { host: 'tv.apple.com', names: ['media-user-token'] };
const now = Date.UTC(2026, 11, 8);
const ck = (name, domain, days) => ({ name, domain, expires: days == null ? -1 : now / 1000 + days * 86400 });
const cv = signins.cookieVerdict;
ok(cv([ck('media-user-token', '.tv.apple.com', 100), ck('geo', '.apple.com', 1)], RULE, now, false) === 'in' && cv([ck('media-user-token', 'tv.apple.com', null)], RULE, now, true) === 'in',
  'cookie: the sign-in cookie there and not run out is signed in (one with no end too)');
ok(cv([ck('geo', '.apple.com', 1)], RULE, now, true) === 'out' && cv([ck('media-user-token', '.tv.apple.com', -2), ck('geo', '.apple.com', 1)], RULE, now, true) === 'out',
  'cookie: gone, or run out, after it was seen in this sign-in is signed out');
ok(cv([ck('geo', '.apple.com', 1)], RULE, now, false) === 'unknown' && cv([], RULE, now, true) === 'unknown' && cv(null, RULE, now, true) === 'unknown' && cv([ck('media-user-token', '.music.apple.com', 100)], RULE, now, false) === 'unknown',
  'cookie: never seen before, nothing read, or only another site’s cookie of that name says nothing');

// ---- Pacing --------------------------------------------------------------------------------------
const H = 3600e3, start = now - 10 * H; // (started ten hours ago: past the first two hours)
const keys = ['owner|youtube', 'owner|twitch', '42|youtube'];
ok(signins.due(keys, {}, now, start).length === 3, 'pacing: never checked is due');
ok(signins.due(keys, { 'owner|youtube': now - H, 'owner|twitch': now - 20 * H, '42|youtube': now - 27 * H }, now, start).join() === '42|youtube',
  'pacing: about once a day each (an hour ago and 20 hours ago are not due; 27 hours ago is)');
ok(signins.due(keys, { 'owner|youtube': now - 7 * H, 'owner|twitch': now - 5 * H, '42|youtube': now - 40 * H }, now, now - 30 * 60e3).join() === '42|youtube,owner|youtube',
  'pacing: soon after a start, whatever wasn’t looked at for six hours goes, the longest waiting first');
const spreads = Array.from({ length: 50 }, (_, i) => signins.due([`p${i}|youtube`], { [`p${i}|youtube`]: now - 23.4 * H }, now, start).length);
ok(spreads.some(x => x === 1) && spreads.some(x => x === 0), 'pacing: each person and service its own moment in the day, so they don’t all come due together');

const ran = [];
const people = () => [{ role: 'owner', uid: 'owner' }, { role: 'friend', uid: '42' }];
const checks = {
  alpha: { has: () => true, run: async () => { ran.push(`${who.ctx().uid}|alpha`); } },
  beta: { has: () => who.ctx().uid === 'owner', run: async () => { ran.push(`${who.ctx().uid}|beta`); throw new Error('fetch failed'); } },
};
const t0 = Date.now();
const a = await signins.one(people, checks, t0), b = await signins.one(people, checks, t0 + 1000), c = await signins.one(people, checks, t0 + 2000), d = await signins.one(people, checks, t0 + 3000);
ok(ran.length === 3 && new Set(ran).size === 3 && a && b && c && d === null, 'pacing: one check at a time, each person’s in their own context; nothing more once each has had its look');
ok(ran.includes('owner|beta') && !ran.includes('42|beta'), 'pacing: only the services a person is signed in to are checked');
ok(await signins.one(people, checks, t0 + 3 * H) === null && await signins.one(people, checks, t0 + 26 * H) !== null, 'pacing: a check that couldn’t ask (no answer) waits its day like any other, and the next day it comes round again');
ok(told().length === 0, 'pacing: a check that couldn’t ask tells nobody anything');

// ---- The cookie look -----------------------------------------------------------------------------
let kept = true, ended = 0, reads = 0;
signins.cookieRule('appletv', { ...RULE, has: () => kept, ended: () => { ended++; kept = false; } });
const read = (list) => async () => { reads++; return list; };
const l1 = await signins.lookCookies('owner', read([ck('media-user-token', '.tv.apple.com', 100)]), now);
const l2 = await signins.lookCookies('owner', read([ck('geo', '.apple.com', 1)]), now + 60e3);
ok(l1.appletv === 'in' && l2 === null && reads === 1 && ended === 0, 'cookies: read at most every few hours a person (a second look a minute later reads nothing)');
const l3 = await signins.lookCookies('owner', read([]), now + 5 * H);
ok(l3.appletv === 'unknown' && ended === 0, 'cookies: nothing read is no ending');
const l4 = await signins.lookCookies('owner', read([ck('geo', '.apple.com', 1)]), now + 10 * H);
ok(l4.appletv === 'out' && ended === 1, 'cookies: the sign-in cookie gone after it was seen ends the sign-in, through the service’s own path');
signins.forgetSeen('owner', 'appletv'); kept = true;
const l5 = await signins.lookCookies('owner', read([ck('geo', '.apple.com', 1)]), now + 15 * H);
ok(l5.appletv === 'unknown' && ended === 1, 'cookies: in a new sign-in, a cookie seen in the one before says nothing');
kept = false;
ok(await signins.lookCookies('owner', read([]), now + 30 * H) === null, 'cookies: nobody signed in to a service a cookie speaks for: nothing is read');

// ---- A service asked from its own tab (pageRule) --------------------------------------------------
let says = null, asks = 0, pEnded = 0, pKept = true;
signins.pageRule('pagey', { has: () => pKept, ask: async () => { asks++; if (says instanceof Error) throw says; return says; }, ended: () => { pEnded++; pKept = false; } });
const p1 = await signins.lookCookies('7', read([]), now);
const p2 = await signins.lookCookies('7', read([]), now + 30 * 60e3);
ok(p1 && p1.pagey === undefined && asks === 2 && pEnded === 0, 'page: no quiet tab to ask from counts for nothing: asked again at the next look');
says = 'unknown';
const p3 = await signins.lookCookies('7', read([]), now + 60 * 60e3), p4 = await signins.lookCookies('7', read([]), now + 90 * 60e3);
ok(p3.pagey === 'unknown' && p4 === null && asks === 3 && pEnded === 0, 'page: an answer that says nothing ends nothing, and the next ask waits the few hours');
says = new Error('tab gone');
ok((await signins.lookCookies('7', read([]), now + 6 * H)).pagey === 'unknown' && pEnded === 0, 'page: an ask that fails is no ending');
says = 'out';
ok((await signins.lookCookies('7', read([]), now + 11 * H)).pagey === 'out' && pEnded === 1, 'page: the service sending it to its sign-in ends it, through its own path');
pKept = false;

// ---- Netflix's answer to /browse, asked from its quiet page ---------------------------------------
const nf = await import('../lib/netflix.js');
const bv = nf.browseVerdict;
ok(bv({ s: 200, u: 'https://www.netflix.com/browse', r: false }) === 'in', 'Netflix: /browse answered by /browse itself is signed in (seen in a signed-in Chrome 2026-12-08)');
ok(bv({ s: 200, u: 'https://www.netflix.com/login', r: true }) === 'out' && bv({ s: 200, u: 'https://www.netflix.com/gb/login?nextpage=x', r: true }) === 'out',
  'Netflix: sent on to its sign-in page is signed out (seen for a visitor 2026-12-08), a country’s address too');
ok(bv({ s: 200, u: 'https://www.netflix.com/signup', r: true }) === 'unknown' &&bv({ s: 503, u: 'https://www.netflix.com/browse', r: false }) === 'unknown' && bv({ s: 0, u: 'https://www.netflix.com/browse', r: false }) === 'unknown'
  && bv({ s: 200, u: 'https://www.netflix.com/login', r: false }) === 'unknown' && bv({ s: 200, u: 'https://evil.example/login', r: true }) === 'unknown' && bv({ s: 200, u: 'https://www.netflix.com/browse-x', r: false }) === 'unknown'
  && bv({ s: 200, u: 'https://www.netflix.com/clearcookies', r: true }) === 'unknown' && bv(null) === 'unknown' && bv({}) === 'unknown',
  'Netflix: a sign-up page, a 5xx, no answer, an address not Netflix’s or any other shape is unknown, never signed out');
ok(await nf.proveSignin('owner') === null, 'Netflix: no tab up: nothing is asked (and nothing started)');

// ---- Each service: its explicit refusal clears and tells; anything else changes nothing ------------
const realFetch = globalThis.fetch;
let answer = null; // (url, init) => Response, or throws
globalThis.fetch = async (url, init) => answer(String(url), init || {});
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const offline = () => { throw new TypeError('fetch failed'); };
const tries = async (fn) => { try { await fn(); return 'resolved'; } catch (e) { return `threw ${e.status || ''}`; } };

const stremio = await import('../lib/stremio.js');
const stremioIn = () => config.update({ stremio: { accounts: { owner: { authKey: 'key-0123456789', email: 'a@b.c' } } } });
stremioIn(); reset();
answer = () => { offline(); };
ok(await tries(() => stremio.proveSignin()) === 'threw 502' && stremio.signedIn() && !told().length, 'Stremio: no answer keeps the sign-in and tells nobody');
answer = () => json(200, { error: { code: 2, message: 'Something about auth went wrong' } });
ok(await tries(() => stremio.proveSignin()) !== 'resolved' && stremio.signedIn() && !told().length, 'Stremio: another error (even one that mentions auth) keeps it');
answer = () => json(200, { error: { code: 1, message: 'Session does not exist' } });
ok(await tries(() => stremio.proveSignin()) === 'resolved' && !stremio.signedIn() && told().includes('stremio'), 'Stremio: its own “Session does not exist” clears the sign-in and tells the person');
ok(stremio.signedOutAnswer({ code: 1, message: 'Session does not exist' }) && !stremio.signedOutAnswer({ code: 1, message: 'Something else' }) && !stremio.signedOutAnswer({ code: 3, message: 'session does not exist' }), 'Stremio: only that answer is a signed-out one');

const xbox = await import('../lib/games/xbox.js');
const xboxIn = () => config.update({ xbox: { accounts: { owner: { refresh: 'refresh-token-x', name: 'Gamer' } } } });
xboxIn(); reset();
answer = () => { offline(); };
ok(await tries(() => xbox.proveSignin()) !== 'resolved' && xbox.signedIn() && !told().length, 'Xbox: no answer keeps it');
answer = () => json(400, { error: 'invalid_request', error_description: 'AADSTS900144' });
ok(await tries(() => xbox.proveSignin()) !== 'resolved' && xbox.signedIn() && !told().length, 'Xbox: a 400 that isn’t invalid_grant keeps it (it was taken for a sign-out before)');
answer = () => json(503, {});
ok(await tries(() => xbox.proveSignin()) !== 'resolved' && xbox.signedIn() && !told().length, 'Xbox: Microsoft down keeps it');
answer = () => json(400, { error: 'invalid_grant', error_description: 'AADSTS70000' });
ok(await tries(() => xbox.proveSignin()) === 'resolved' && !xbox.signedIn() && told().includes('xbox'), 'Xbox: invalid_grant clears the sign-in and tells the person');

const ps = await import('../lib/games/ps.js');
const psIn = () => { config.get().ps = { accountId: 'acc', consoles: [], psn: { refresh: 'psn-refresh', name: 'P' } }; config.save(); };
psIn(); reset();
answer = () => json(503, { error: 'server_error' });
ok(await tries(() => ps.proveSignin()) !== 'resolved' && ps.psnSignedIn() && !told().length, 'PlayStation: Sony down keeps it');
answer = () => json(400, { error: 'invalid_scope' });
ok(await tries(() => ps.proveSignin()) !== 'resolved' && ps.psnSignedIn() && !told().length, 'PlayStation: a 400 that isn’t invalid_grant keeps it');
answer = () => json(400, { error: 'invalid_grant', error_description: 'Invalid refresh token', error_code: 4159 });
ok(await tries(() => ps.proveSignin()) === 'resolved' && !ps.psnSignedIn() && told().includes('psn'), 'PlayStation: invalid_grant clears the sign-in and tells the person');

const twitch = await import('../lib/twitch.js');
const twitchIn = () => config.update({ twitch: { accounts: { owner: { token: 'tok', refresh: 'ref', name: 'T' } } } });
twitchIn(); reset();
answer = () => { offline(); };
ok(await tries(() => twitch.proveSignin()) !== 'resolved' && twitch.signedIn() && !told().length, 'Twitch: no answer keeps it');
answer = (u) => (u.endsWith('/validate') ? json(401, { status: 401, message: 'invalid access token' }) : json(503, {}));
ok(await tries(() => twitch.proveSignin()) === 'resolved' && twitch.signedIn() && !told().length, 'Twitch: a token it calls invalid, while its renewal is down, keeps it');
answer = (u) => (u.endsWith('/validate') ? json(200, { expires_in: 3600 }) : json(400, {}));
ok(await tries(() => twitch.proveSignin()) === 'resolved' && twitch.signedIn() && !told().length, 'Twitch: a token it calls good is good');
answer = (u) => (u.endsWith('/validate') ? json(401, { status: 401, message: 'invalid access token' }) : json(400, { status: 400, message: 'Invalid refresh token' }));
ok(await tries(() => twitch.proveSignin()) === 'resolved' && !twitch.signedIn() && told().includes('twitch'), 'Twitch: an invalid token that can’t be renewed clears the sign-in and tells the person');
config.update({ twitch: { accounts: { owner: { token: 'tok', refresh: '', name: 'T' } } } }); reset();
answer = (u) => (u.endsWith('/validate') ? json(401, { status: 401, message: 'invalid access token' }) : json(400, {}));
ok(await tries(() => twitch.proveSignin()) === 'resolved' && !twitch.signedIn() && told().includes('twitch'), 'Twitch: with no renewing token, the person is told too (cleared without a word before)');

const ytv = await import('../lib/youtubetv.js');
const ytvIn = () => config.update({ ytv: { accounts: { owner: { token: 'old', refresh: '1//refresh', until: 0, name: 'Y', plan: true } } } });
const page = '<html><script src="/s/tv/m=base"></script>"INNERTUBE_CLIENT_NAME":"TVHTML5","INNERTUBE_CLIENT_VERSION":"7.20261201","INNERTUBE_CONTEXT_CLIENT_NAME":7</html>';
const script = 'a={clientId:"123-abc.apps.googleusercontent.com",b:"secret-1234567"}';
const google = (status, body) => (u) => (u.includes('/o/oauth2/token') ? json(status, body) : u.includes('m=base') ? new Response(script) : new Response(page));
ytvIn(); reset();
answer = google(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
ok(await tries(() => ytv.proveSignin()) !== 'resolved' && ytv.signedIn() && !told().length, 'YouTube TV: a client id Google doesn’t know (read wrong off its page) keeps the sign-in');
answer = google(500, {});
ok(await tries(() => ytv.proveSignin()) !== 'resolved' && ytv.signedIn() && !told().length, 'YouTube TV: Google down keeps it');
answer = (u) => (u.includes('/o/oauth2/token') ? offline() : google(200, {})(u));
ok(await tries(() => ytv.proveSignin()) !== 'resolved' && ytv.signedIn() && !told().length, 'YouTube TV: no answer keeps it');
answer = google(200, { access_token: 'new', expires_in: 3600 });
ok(await ytv.proveSignin() === true && ytv.signedIn(), 'YouTube TV: a renewal that works says so');
answer = google(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
ok(await ytv.proveSignin() === false && !ytv.signedIn() && told().includes('ytv'), 'YouTube TV: invalid_grant clears the sign-in and tells the person');

const prime = await import('../lib/prime.js');
const rr = prime.renewalVerdict;
const amazonNo = (what = 'source_token') => ({ error_index: '0', error: 'InvalidValue', error_description: `The request has an invalid parameter : ${what}`, response: { error: { code: 'InvalidValue', message: `The request has an invalid parameter : ${what}` } }, request_id: 'r' });
ok(rr(200, { access_token: 'Atna|x', token_type: 'bearer', expires_in: 3600 }) === 'in', 'Prime Video: a renewal with an access token holds (its shape as seen 2026-12-08)');
ok(rr(400, amazonNo()) === 'out' && rr(400, { response: { error: { code: 'InvalidValue', message: 'The request has an invalid parameter : source_token' } } }) === 'out' && rr(400, { error: 'invalid_grant' }) === 'out',
  'Prime Video: Amazon refusing the token itself (InvalidValue on source_token, as seen) is an ending');
ok(rr(400, amazonNo('app_name')) === 'unknown' && rr(400, { error: 'MissingValue', error_description: 'The request is missing a required parameter : source_token' }) === 'unknown' && rr(429, {}) === 'unknown' && rr(500, amazonNo()) === 'unknown'
  && rr(200, {}) === 'unknown' && rr(200, null) === 'unknown' && rr(403, amazonNo()) === 'unknown' && rr(400, { error: 'invalid_client' }) === 'unknown',
  'Prime Video: another parameter named, a missing value, a 429, a 5xx, a 200 with no token or anything odd is not');
const primeIn = () => config.update({ prime: { accounts: { owner: { name: 'P', domain: 'amazon.com', serial: 's', deviceType: 'd', refresh: 'Atnr|r', cookies: [{ name: 'at-main', value: 'v' }], at: '' } } } });
primeIn(); reset();
let primeAsk = null;
answer = (u, init) => { primeAsk = { u, body: String(init.body || '') }; return offline(); };
ok(await tries(() => prime.proveSignin()) !== 'resolved' && prime.signedIn() && !told().length && /api\.amazon\.com\/auth\/token$/.test(primeAsk.u) && /source_token_type=refresh_token/.test(primeAsk.body), 'Prime Video: no answer keeps it (asked of Amazon’s device renewal)');
answer = () => json(429, { error: 'TooManyRequests' });
ok(await tries(() => prime.proveSignin()) !== 'resolved' && prime.signedIn() && !told().length, 'Prime Video: busy keeps it');
answer = () => json(400, amazonNo('app_version'));
ok(await tries(() => prime.proveSignin()) !== 'resolved' && prime.signedIn() && !told().length, 'Prime Video: a refusal of something else of ours keeps it');
answer = () => json(200, { access_token: 'Atna|new', token_type: 'bearer', expires_in: 3600 });
ok(await prime.proveSignin() === true && prime.signedIn() && !told().length && (await prime.check()) === 'signed in', 'Prime Video: a renewal that works says so, and Diagnostics says signed in from it');
answer = () => json(400, amazonNo());
ok(await tries(() => prime.check()) !== 'resolved' && !prime.signedIn() && told().includes('prime'), 'Prime Video: Amazon refusing the token clears the sign-in and tells the person (Diagnostics found it)');
primeIn(); reset();
ok(await prime.proveSignin() === false && !prime.signedIn() && told().includes('prime'), 'Prime Video: the same from the daily check');

const gfn = await import('../lib/games/gfn.js');
const gfnIn = () => config.update({ gfn: { accounts: { owner: { refresh: 'nv-refresh', name: 'G' } } } });
gfnIn(); reset();
answer = () => json(400, { error: 'unauthorized_client', error_description: 'client not allowed this grant' });
ok(await tries(() => gfn.games()) !== 'resolved' && gfn.signedIn() && !told().length, 'GeForce NOW: unauthorized_client (our client id refused the grant) keeps the sign-in');
answer = () => json(400, { error: 'invalid_grant' });
ok(await tries(() => gfn.games()) === 'threw 409' && !gfn.signedIn() && told().includes('gfn'), 'GeForce NOW: invalid_grant clears the sign-in and tells the person');

const iptv = await import('../lib/iptv.js');
ok(iptv.refusedLogin({ user_info: { auth: 0 } }) && !iptv.refusedLogin([]) && !iptv.refusedLogin({ user_info: { auth: 1 } }) && !iptv.refusedLogin(null), 'Live TV: an Xtream login refused is told from an empty list');

// YouTube: a video's refusal (age-restricted, private…) is the person's to be told, a 4xx and remembered a while; an
// age-restricted one is asked again as the person only with their own sign-in, and what that gives is theirs alone.
// No network and no yt-dlp: every answer here comes from what is kept.
{
  const yt = await import('../lib/youtube.js'), L = yt.lookupsForTest;
  const AGE = 'ERROR: [youtube] KInfw7kCPkc: Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser or --cookies for the authentication.';
  const r = (line) => yt.refusalOf(line);
  ok(r(AGE).kind === 'age' && r(AGE).status === 403, 'YouTube: yt-dlp’s age gate (the line it gave for the reported video) is age-restricted, a 403');
  ok(r('ERROR: [youtube] x: Sign in to confirm you’re not a bot. Use --cookies').status === 503 && !r('Sign in to confirm you’re not a bot').kind, 'YouTube: a bot check stays a failure (503, reported)');
  ok(!r('ERROR: [youtube] x: Sign in to manage this page').kind && !r('ERROR: usage message: sign in').kind, 'YouTube: "page", "usage" or "message" with "sign in" is not taken for an age gate');
  ok(r('ERROR: [youtube] x: Private video. Sign in if you’ve been granted access to this video').kind === 'private', 'YouTube: a private video');
  ok(r('ERROR: [youtube] x: Join this channel to get access to members-only content like this video').kind === 'members', 'YouTube: members only');
  ok(r('ERROR: [youtube] x: Video unavailable. This video is no longer available because the YouTube account associated with this video has been terminated.').status === 404, 'YouTube: a video that is gone is a 404');
  ok(r('ERROR: [youtube] x: The uploader has not made this video available in your country').kind === 'region', 'YouTube: not in this country');
  ok(r('ERROR: [youtube] x: This content isn’t available, try again later.').status === 503 && !r('ERROR: [youtube] x: The following content is not available on this app.').kind, 'YouTube: "try again later" (YouTube limiting) and "not available on this app" stay failures, not "gone"');

  const run = (uid, fn) => who.run(uid === 'owner' ? who.OWNER : who.make('friend', uid), fn);
  const got = (uid, id, o) => run(uid, () => yt.resolve(id, 720, o)).then(v => ({ v }), e => ({ e }));
  L.reset(); config.update({ youtube: {} });
  const ID = 'KInfw7kCPkc';
  L.refuse(`:${ID}`, Object.assign(new Error('This video is age-restricted.'), { kind: 'age', status: 403, code: 'YT_AGE', raw: AGE }));
  L.mine('f1', ID, 720, { id: ID, title: 'Theirs', mine: true });
  let a = await got('owner', ID);
  ok(a.e && a.e.status === 403 && a.e.code === 'YT_SIGNIN' && /Sign in to YouTube/.test(a.e.message), 'YouTube: age-restricted, not signed in: 403 that says to sign in (YT_SIGNIN), nothing asked of YouTube');
  a = await got('f2', ID);
  ok(a.e && a.e.code === 'YT_SIGNIN', 'YouTube: another person never gets one person’s signed-in lookup');
  a = await got('f1', ID);
  ok(a.v && a.v.title === 'Theirs', 'YouTube: the person it was looked up as gets their own lookup back');
  a = await got('owner', ID, { warm: true });
  ok(a.e && a.e.code === 'YT_AGE', 'YouTube: a warm-up of an age-restricted video is never asked as anyone');
  config.update({ youtube: { credentials: { access_token: 'x', refresh_token: 'y' } } });
  L.refuse(`owner:${ID}`, Object.assign(new Error('YouTube won’t play this age-restricted video for your account.'), { kind: 'age', status: 403, code: 'YT_REFUSED' }));
  a = await got('owner', ID);
  ok(a.e && a.e.code === 'YT_REFUSED' && a.e.status === 403, 'YouTube: signed in and refused as the person: their refusal is remembered, a 403');
  yt.forget('f1');
  a = await got('f1', ID);
  ok(a.e && a.e.code === 'YT_SIGNIN', 'YouTube: a friend forgotten: their signed-in lookup goes with them');
  // A bot check on the signed-out look-up: played, it is looked up as the person when they are signed in; a warm-up isn't.
  {
    const BOT = () => Promise.reject(Object.assign(new Error('YouTube wants to check this isn’t a bot. Try again in a minute.'), { status: 503, code: 'YT_BOT', kind: '' }));
    let asked = 0, anon = 0;
    L.stand({ anon: () => { anon++; return BOT(); }, mine: (vid) => { asked++; return Promise.resolve({ id: vid, title: 'As the person' }); } });
    const B = 'ccccccccccc';
    a = await got('owner', B);
    ok(a.v && a.v.title === 'As the person' && asked === 1, 'YouTube: a bot check on the look-up, signed in: played as the person instead');
    a = await got('owner', 'ddddddddddd', { warm: true });
    ok(a.e && a.e.code === 'YT_BOT' && asked === 1, 'YouTube: a warm-up turned away by a bot check is not asked again as the person');
    const credsWere = config.get().youtube;
    config.update({ youtube: {} });
    a = await got('owner', 'eeeeeeeeeee');
    ok(a.e && a.e.code === 'YT_BOT' && asked === 1, 'YouTube: a bot check, not signed in: the bot check is said');
    config.update({ youtube: credsWere });
    const before = anon;
    a = await got('owner', 'fffffffffff');
    ok(a.v && asked === 2 && anon === before, 'YouTube: for a while after a bot check, the signed-in go straight to their own look-up');
    const T2 = yt.subsForTest, t1 = Date.now();
    T2.clock(() => t1 + 16 * 60e3);
    a = await got('owner', 'ggggggggggg');
    ok(anon === before + 1 && asked === 3, 'YouTube: fifteen minutes on, the signed-out look-up is tried again first');
    T2.clock(() => Date.now());
    L.stand(null);
  }
  L.refuse(':aaaaaaaaaaa', Object.assign(new Error('This video is private.'), { kind: 'private', status: 403, code: 'YT_PRIVATE' }));
  L.refuse(':bbbbbbbbbbb', Object.assign(new Error('This hasn’t started yet.'), { kind: 'upcoming', status: 409, code: 'YT_UPCOMING' }));
  a = await got('f3', 'aaaaaaaaaaa');
  ok(a.e && a.e.code === 'YT_PRIVATE' && a.e.status === 403, 'YouTube: a refusal looked up a moment ago is answered from memory');
  const T = yt.subsForTest, t0 = Date.now();
  T.clock(() => t0 + 2 * 60e3);
  ok(L.remembered(':aaaaaaaaaaa') && !L.remembered(':bbbbbbbbbbb'), 'YouTube: a live stream not started yet is remembered a minute, a private video longer');
  T.clock(() => t0 + 11 * 60e3);
  ok(!L.remembered(':aaaaaaaaaaa') && !L.remembered(`:${ID}`), 'YouTube: after ten minutes YouTube is asked again');
  T.clock(() => Date.now()); L.reset(); config.update({ youtube: {} });

  // The picture and sound from a player answer: H.264 up to the height, the original language's AAC, nothing protected.
  const sd = { adaptiveFormats: [
    { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', height: 1080, bitrate: 4e6, signatureCipher: 's=x&sp=sig&url=https%3A%2F%2Fr.googlevideo.com%2Fvideoplayback%3Fitag%3D137' },
    { itag: 136, mimeType: 'video/mp4; codecs="avc1.4d401f"', height: 720, bitrate: 2e6, url: 'https://r.googlevideo.com/videoplayback?itag=136' },
    { itag: 247, mimeType: 'video/webm; codecs="vp9"', height: 720, bitrate: 1e6, url: 'https://r.googlevideo.com/videoplayback?itag=247' },
    { itag: 135, mimeType: 'video/mp4; codecs="avc1.4d401e"', height: 480, bitrate: 1e6, url: 'https://x', drmFamilies: ['WIDEVINE'] },
    { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130e3, url: 'https://r.googlevideo.com/videoplayback?itag=140', audioTrack: { audioIsDefault: true } },
    { itag: 139, mimeType: 'audio/mp4; codecs="mp4a.40.5"', bitrate: 50e3, url: 'https://r.googlevideo.com/videoplayback?itag=139', audioTrack: { audioIsDefault: true } },
    { itag: 141, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 260e3, url: 'https://r.googlevideo.com/videoplayback?itag=141', audioTrack: { audioIsDefault: false } },
  ] };
  const p = yt.pickFiles(sd, 720), p1 = yt.pickFiles(sd, 1080), p0 = yt.pickFiles(sd, 144);
  ok(p.video.itag === 136 && p.audio.itag === 140 && p1.video.itag === 137 && p0.video.itag === 136, 'YouTube: plain links: H.264 up to the height (the smallest when none is that small), the default language’s best AAC');
  ok(yt.pickFiles({ adaptiveFormats: [], formats: [{ itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', height: 360, url: 'https://x/18' }] }, 720).video.itag === 18 && !yt.pickFiles({ adaptiveFormats: [] }, 720), 'YouTube: plain links: picture and sound in one when there is nothing else, nothing when nothing');
  const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a1",DEFAULT=YES,URI="audio/a1.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="a1"\nv1080.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="a1"\nv720.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="vp09.00.40.08,mp4a.40.2",AUDIO="a1"\nvp9.m3u8\n';
  const h = yt.pickHls(master, 'https://manifest.googlevideo.com/api/manifest/hls_variant/x/index.m3u8', 720);
  ok(h.video.url.endsWith('/v720.m3u8') && h.video.height === 720 && h.audio.endsWith('/audio/a1.m3u8'), 'YouTube: an HLS list: the H.264 size up to the height, and its sound list');

  // A kept lookup lives an hour at most, never past what its links say (expire, less 10 minutes); a refused link drops it.
  const exp = Math.floor(Date.now() / 1000) + 30 * 60;
  ok(yt.linkExpiry(`https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/${exp}/ei/x/index.m3u8`) === exp * 1000 && yt.linkExpiry(`https://r1.googlevideo.com/videoplayback?expire=${exp}&itag=137`) === exp * 1000 && yt.linkExpiry('https://x/') === 0,
    'YouTube: a link’s expiry is read from its path or its query');
  const now = Date.now(), u = L.keepUntil({ video: { url: `https://manifest.googlevideo.com/api/manifest/hls_playlist/expire/${exp}/x` } }, now);
  ok(u === exp * 1000 - 10 * 60e3 && L.keepUntil({ video: { url: 'https://x/' } }, now) === now + 3600e3, 'YouTube: kept until 10 minutes before its links expire, else an hour');
  L.reset(); L.anon('ccccccccccc', 720, {}); L.anon('ccccccccccc', 1080, {}); L.mine('owner', 'ccccccccccc', 720, {}); L.mine('f9', 'ccccccccccc', 720, {}); L.anon('ddddddddddd', 720, {});
  run('owner', () => yt.drop('ccccccccccc'));
  ok(L.kept().sort().join() === 'ddddddddddd:720,f9:ccccccccccc:720', `YouTube: a refused link drops the video's kept lookups (everyone's, and the asker's own), not another person's (${L.kept().join(' ')})`);
  L.reset();

  // YouTube's unscrambling code runs in a node of its own (lib/yt-eval.js), never in the server.
  const E = (code, env, o) => yt.evalPlayer(code, env, o).then(v => ({ v }), e => ({ e }));
  let x = await E('function process(n, sp, s) { return { n: n + "!", sig: s.split("").reverse().join("") }; }', { n: 'abc', sp: 'sig', sig: 'xyz' });
  ok(x.v && x.v.n === 'abc!' && x.v.sig === 'zyx', 'YouTube player code: run apart, its answer comes back');
  const t1 = Date.now();
  x = await E('function process() { for (;;) {} }', {}, { timeoutMs: 1200 });
  ok(x.e && /too long/.test(x.e.message) && Date.now() - t1 < 3000, 'YouTube player code: one that never ends is stopped');
  x = await E('function process() { throw new Error("boom"); }', {});
  ok(x.e && /boom/.test(x.e.message), 'YouTube player code: one that throws is a failure');
  x = await E('function process() { return { n: "x".repeat(200000) }; }', {});
  ok(x.e && /too much/.test(x.e.message), 'YouTube player code: an answer over 64 KB is refused');
  x = await E('function process() { return { n: 5, sig: { a: 1 } }; }', {});
  ok(x.v && x.v.n === undefined && x.v.sig === undefined, 'YouTube player code: only strings are taken from its answer');
  process.env.TESFLIX_TEST_SECRET = 'sekrit-123';
  x = await E(`function process() { const r = [];
    try { r.push(typeof globalThis.process, typeof require); } catch (e) { r.push('x'); }
    try { const P = this.constructor.constructor('return process')(); r.push(JSON.stringify(P.env)); } catch (e) { r.push('no process'); }
    return { n: r.join('|') }; }`, {});
  delete process.env.TESFLIX_TEST_SECRET;
  ok(x.v && !/sekrit/.test(String(x.v.n)) && /^undefined\|undefined\|no process$/.test(String(x.v.n)), `YouTube player code: no server process, environment or require reachable (${x.v && x.v.n})`);
}

globalThis.fetch = realFetch;
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
