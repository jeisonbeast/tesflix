// Apple TV (see lib/appletv.js). The page where you browse Apple TV and start watching. Signed out: TesFlix's own
// sign-in form (signin-form.js), on a phone by the QR code as Netflix's is, or in the card on a screen with a keyboard of
// its own; Apple's own dialog, shown live from the server's Chrome, is "Sign in on this screen". Signed in: Apple TV's
// own page drawn with the app's styles: a billboard of its featured titles (full width under the header, a new one
// every 8 s), Continue Watching from Apple's front page, and its rows in Apple's shapes (a tall showcase, charts with
// their places, upright posters, rows of its collections, each of which opens as a grid). The search box at the top
// searches Apple TV while this page is up (app.js). A title opens on the server and the vehicle's player takes the
// picture and sound, as it does for Prime Video. Apple TV plays live and in standard definition here, so there is no
// scrubber; its sign-in says so once (the browse pages no longer carry an SD marker).
// Signing out is in Settings → Sources.
import { $, esc, enc, goTo, isTesla, leaveOnClose, routeNow } from './util.js';
import { HELD, backdrop, chrome } from './app.js';
import { PLAY_DARK, api, hooks, reloadSession, session, signedOutBy, toast, view } from './core.js';
import { BRAND } from './icons.js';
import { current, openPlayer } from './playback.js';
import { askUntilRead, askWhenReady, readyLine, setupPage, waitLine } from './setup.js';
import { queueAttr, skeletonRows } from './cards.js';
import { attach } from './netflix-view.js';
import { stopMusic } from './music.js';
import { SD_LINE, formHtml, formParts, newDevice, ownForm, renewQr, signinUrl } from './signin-form.js';
import { mayPlay, maySignIn } from './takeover.js';
import { askWhere } from './follow.js';
import { fitBillboard as fit, slideSrc as tag, startBillboard, stopBillboard, ticksHtml } from './billboard.js';
import { takeTile } from './mvadd.js';

const here = () => /^#\/appletv(\/|$)/.test(routeNow());
let pic = null, timer = null, cwTimer = 0, watching = false, opening = false, showing = '', seq = 0, homeData = null, homeFor = '', restore = null;
// Whose screen this is (the page last read is kept only for them: each person's Apple TV is their own).
const whoNow = () => JSON.stringify([session.role, session.friend && session.friend.name, session.friend && session.friend.thumb, session.profile && session.profile.id]);
/** Close the live picture and the billboard, and stop the title on the server if one was playing (called on every change of
 *  page: the player is closed by then). */
export function closeAppleTv() {
  clearTimeout(timer); timer = null;
  clearTimeout(cwTimer);
  stopBillboard();
  if (pic) { pic.close(); pic = null; }
  if (watching) { watching = false; api('/api/appletv/leave', { body: {} }).catch(() => {}); }
}
const opts = { close: '#/settings/sources' };
const TITLE = (h) => `<div class="sc-title"><span class="ob-ico atv" aria-hidden="true">${BRAND.appletv}</span><h1>${h}</h1></div>`;
const viewUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/appletv/view?car=${encodeURIComponent(hooks.carId() || '')}`; // (car: not while another screen plays one, lib/players.js)
const BACK = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"></path></svg>';

// ---- The billboard: Apple's featured titles (its behaviour is billboard.js's, shared with Prime Video's page) ----------
function billboard(f) {
  return `<section class="bb atv-bb" id="atv-bb" aria-roledescription="carousel" aria-label="Featured on Apple TV">
    <div class="bb-art">${f.map((it, i) => `<div class="bb-slide${i ? '' : ' on'}"><img class="atv-bg" ${tag(i < 2, it.bg)} alt="" decoding="async">${it.over ? `<img class="atv-ov" ${tag(i < 2, it.over)} alt="" data-onerr="remove">` : ''}</div>`).join('')}</div>
    <h1 class="atv-brand">Apple TV</h1>
    <div class="bb-text">${bbText(f[0])}</div>
    ${ticksHtml(f, it => it.title)}
  </section>`;
}
function bbText(it) {
  const genres = (it.genres || []).filter(Boolean);
  // (On a phone the line is one line: the kind is left out, the badge leads it, and genres come off its end to fit:
  // billboard.js fitMeta. Wider screens show the badge over the title, as before.)
  return `${it.badge ? `<span class="atv-badge">${esc(it.badge)}</span>` : ''}
    ${it.logo ? `<h1 class="atv-name"><img class="bb-logo" src="${esc(it.logo)}" alt="${esc(it.title)}" data-onerr="h1"></h1>` : `<h1>${esc(it.title)}</h1>`}
    ${it.type || genres.length || it.rating ? `<div class="bb-meta">${it.badge ? `<b class="atv-badge bb-badge-m">${esc(it.badge)}</b>` : ''}${it.type ? `<span class="g bb-kind">${esc(it.type)}</span>` : ''}${genres.map(x => `<span class="g">${esc(x)}</span>`).join('')}${it.rating ? `<span><b class="tag">${esc(it.rating)}</b></span>` : ''}</div>` : ''}
    ${it.line ? `<div class="line">${esc(it.line)}</div>` : ''}
    <div class="row-btns"><button class="btn" type="button" data-play="${esc(it.id)}" data-t="${esc(it.title)}">${PLAY_DARK}Play</button></div>`;
}

// ---- The rows ---------------------------------------------------------------------------------
// Each kind of Apple's rows in its own shape (lib/appletv-home.js cardOf): the picture is the one Apple made for that shape.
// (A long press offers Up Next, as on any title: watched.js.)
const play = (it) => `href="#/appletv" data-play="${esc(it.id)}" data-t="${esc(it.title)}"${queueAttr({ sk: 'appletv', id: it.id, title: it.title, sub: it.genre || '', pic: it.pic })}`;
const art = (it, extra = '') => `<div class="art"><img loading="lazy" src="${esc(it.pic)}" alt="" data-onerr="noart" data-name="${esc(it.title)}">${extra}</div>`;
// Showcase: Apple's tall picture (the name and the awards are in it, down to its foot), Apple's line and the genre under it.
const showcaseCard = (it) => `<a class="card atv-sc" ${play(it)} aria-label="${esc(it.title)}">${art(it)}
  <div class="atv-sc-foot">${it.note ? `<p>${esc(it.note)}</p>` : ''}<span>${esc([it.type, it.genre].filter(Boolean).join(' · '))}</span></div></a>`;
// Charts: the poster (its name is in it), its place in the chart and its first genre.
const chartCard = (it, i) => `<a class="card atv-chart" ${play(it)} aria-label="${esc(`${i + 1}. ${it.title}`)}">${art(it)}
  <div class="atv-rank"><b>${i + 1}</b><span>${esc(it.genre)}</span></div></a>`;
// Bricks: upright posters from Apple's tall picture (its crop leaves the foot dark), the title's logo on that foot, a caption under.
const brickCard = (it) => `<a class="card atv-brick" ${play(it)} aria-label="${esc(it.title)}">${art(it, `<span class="atv-pshade" aria-hidden="true"></span>${it.logo ? `<img class="atv-plogo" loading="lazy" src="${esc(it.logo)}" alt="" data-onerr="remove">` : ''}`)}
  <div class="atv-cap">${esc(it.note || it.genre)}</div></a>`;
// Lockups: the poster alone (search results add the name under it).
const lockupCard = (it) => `<a class="card atv-lockup" ${play(it)} aria-label="${esc(it.title)}">${art(it)}</a>`;
const namedCard = (it) => `<a class="card atv-lockup" ${play(it)}>${art(it)}<div class="t">${esc(it.title)}</div></a>`;
const wideCard = (it) => `<a class="card wide" ${play(it)}>${art(it)}<div class="t">${esc(it.title)}</div></a>`;
// Apple's collections ("Sci-Fi", "Kids & Family"): its picture and name; it opens as a grid of its titles.
const roomCard = (it) => `<a class="card atv-room" href="#/appletv/room/${enc(it.room)}">${art(it)}<div class="atv-cap">${esc(it.title)}</div></a>`;
// Continue Watching: Apple's own picture for the episode (the show's name is in it), the bar where Apple gives one, the
// episode and the time left under it. A tap plays that episode.
const cwCard = (it) => `<a class="card atv-cw" href="#/appletv" data-play="${esc(it.id)}" data-t="${esc(it.show || it.title)}" aria-label="${esc(it.label)}"${queueAttr({ sk: 'appletv', id: it.id, title: it.show || it.title, sub: [it.code, it.title].filter(Boolean).join(' · '), pic: it.pic })}>
  ${art(it, it.frac != null ? `<div class="prog"><i data-w="${Math.round(it.frac * 100)}"></i></div>` : '')}
  <div class="t">${esc(it.title)}</div><div class="s">${esc([it.code, it.left].filter(Boolean).join(' · '))}</div></a>`;
const DRAW = { showcase: showcaseCard, chart: chartCard, brick: brickCard, lockup: lockupCard, wide: wideCard, rooms: roomCard };
const MAX_CARDS = 200; // (a row is let grow this far as it is scrolled)

const cwHtml = (d) => ((d.upNext || []).length ? `<h2>Continue Watching</h2><div class="row atv-row-cw">${d.upNext.map(cwCard).join('')}</div>` : '');
// (Continue Watching's place is kept even while it is empty: the server reads it after the rest, and it is put in a few
// seconds later, upNextLater.)
const cwSlot = (d) => `<div class="atv-cw-slot" id="atv-cw">${cwHtml(d)}</div>`;
function rowHtml(r, i, d) {
  if (r.kind === 'upnext') return cwSlot(d);
  const draw = DRAW[r.kind] || lockupCard;
  const more = r.shelf && r.next ? ` data-ri="${i}" data-shelf="${esc(r.shelf)}" data-next="${esc(r.next)}"` : '';
  return `<h2>${esc(r.title)}</h2><div class="row atv-row-${esc(r.kind)}"${more}>${r.items.map(draw).join('')}</div>`;
}
function homeHtml(d) {
  const rows = d.rows || [];
  // (Continue Watching where Apple's page has its place, or first when Apple's page didn't say)
  const cw = !rows.some(r => r.kind === 'upnext') ? cwSlot(d) : '';
  const body = rows.map((r, i) => rowHtml(r, i, d)).join('');
  if (!(d.featured || []).length && !rows.some(r => r.kind !== 'upnext') && !(d.upNext || []).length) return '<p class="muted">Nothing to show here right now.</p>';
  return `${(d.featured || []).length ? billboard(d.featured) : `<div class="lib-head"><h1>Apple TV</h1></div>`}${cw}${body}`;
}
function drawHome() {
  const d = homeData, page = $('atv');
  if (!d || !page) return;
  page.classList.remove('atv-searching');
  page.innerHTML = homeHtml(d);
  fit();
  startBillboard('atv-bb', d.featured || [], bbText, (it) => backdrop(it.bgSmall || HELD));
  moreCheck();
}

// More of a row as it is scrolled near its end: Apple's next titles for it (lib/appletv.js row), one ask per row at a time,
// until Apple has no more. (Nothing new just now, as while a title is open: asked again on a later scroll, not before 15 s.)
async function more(row) {
  if (row.dataset.busy || !row.dataset.next || Number(row.dataset.wait || 0) > Date.now()) return;
  row.dataset.busy = '1';
  const at = row.dataset.next;
  try {
    const r = await api(`/api/appletv/row?shelf=${enc(row.dataset.shelf)}&next=${enc(at)}`, { timeout: 45000 });
    if (!row.isConnected) return;
    const have = new Set([...row.querySelectorAll('[data-play]')].map(a => a.dataset.play));
    const kind = (homeData && homeData.rows[row.dataset.ri] || {}).kind || r.kind;
    const draw = DRAW[kind] || lockupCard;
    const items = (r.items || []).filter(it => !have.has(it.id)).slice(0, Math.max(0, MAX_CARDS - have.size));
    if (items.length) row.insertAdjacentHTML('beforeend', items.map((it, j) => draw(it, have.size + j)).join(''));
    const kept = homeData && homeData.rows[row.dataset.ri];
    if (kept && kept.next === at) { kept.items = kept.items.concat(items); kept.next = r.next || ''; }
    if (!r.kind) row.dataset.wait = String(Date.now() + 15000); // (not read just now)
    else if (r.next && r.next !== at && have.size + items.length < MAX_CARDS) row.dataset.next = r.next;
    else row.removeAttribute('data-next');
  } catch { if (row.isConnected) row.dataset.wait = String(Date.now() + 15000); }
  finally { delete row.dataset.busy; }
}
const nearEnd = (row) => row.scrollLeft + row.clientWidth > row.scrollWidth - Math.max(600, row.clientWidth * 0.6);
function moreCheck() { for (const row of view.querySelectorAll('.atv-page .row[data-next]')) if (nearEnd(row)) more(row); }
document.addEventListener('scroll', (e) => { const row = e.target; if (row && row.matches && row.matches('.atv-page .row[data-next]') && nearEnd(row)) more(row); }, { capture: true, passive: true });

/** Apple TV's page: signed in, its catalogue (or, with `sub` 'room', one of its collections); signed out, a way to sign in.
 *  Reached by #/appletv and #/appletv/room/<id>. */
export async function showAppleTv(sub, arg) {
  closeAppleTv();
  showing = ''; const mine = ++seq;
  if (sub === 'room' && arg) return showRoom(arg, mine);
  // Believed signed in: the page at once, its rows filling in; otherwise a quiet card while Apple is asked.
  if (session.appletv) {
    chrome(true, 'appletv');
    if (homeData && homeFor !== whoNow()) homeData = null; // (another person on this screen now: their own Apple TV, never the last one's)
    if (homeData) { view.innerHTML = '<div class="atv-page" id="atv"></div>'; drawHome(); } // (what was read before, at once: fresher rows replace it)
    else { backdrop(HELD); view.innerHTML = `<div class="atv-page fade-in" id="atv"><section class="bb atv-bb atv-bb-wait" aria-hidden="true"></section>${skeletonRows(3)}</div>`; fit(); }
  } else { chrome(false); setupPage(`<div class="sc-body sc-center">${TITLE('Apple TV')}${waitLine('Checking with Apple…')}</div>`, { ...opts, narrow: true }); }
  restore = drawHome;
  let d;
  // (The server just updated or restarted: said, and waited for here; the page opens by itself when Apple TV is ready.)
  try { d = await askWhenReady(() => askUntilRead(() => api('/api/appletv/home', { timeout: 90000 }), () => here() && mine === seq && !homeData), () => here() && mine === seq && !homeData, () => { chrome(false); setupPage(`<div class="sc-body sc-center">${TITLE('Apple TV')}${readyLine()}</div>`, { ...opts, narrow: true }); }); }
  catch (err) { if (here() && mine === seq && !homeData) fail(err && err.message); return; }
  if (!here() || mine !== seq) return;
  if (d.signedIn === false) { homeData = null; if (session.appletv) await reloadSession().catch(() => {}); return signedOut(); }
  if (d.wait) { if (!homeData) fail('Apple TV didn’t load.'); return; } // (the server couldn't read it, asked for a minute: said, with Try again; what was shown before stays)
  if (!session.appletv) await reloadSession().catch(() => {}); // (signed in on another screen, or just now: Apple TV shows in the dock)
  const same = homeData && JSON.stringify(homeData.featured) === JSON.stringify(d.featured) && homeData.rows.length === d.rows.length && JSON.stringify(homeData.upNext) === JSON.stringify(d.upNext);
  homeData = d; homeFor = whoNow();
  chrome(true, 'appletv');
  if (!$('atv')) view.innerHTML = '<div class="atv-page fade-in" id="atv"></div>';
  if (!same && !showing) drawHome();
  if (d.upNextComing) upNextLater(mine);
}

// Continue Watching, read on the server after the rest (lib/appletv.js upNextBehind): asked for once more a few seconds on
// (the server answers once it is read), and put in its place as it comes, faded in. Only that row moves what is under it.
function upNextLater(mine) {
  clearTimeout(cwTimer);
  cwTimer = setTimeout(async () => {
    if (!here() || mine !== seq) return;
    let r;
    try { r = await api('/api/appletv/home?upnext=1', { timeout: 25000 }); } catch { return; }
    if (!here() || mine !== seq || !homeData) return;
    if (r.signedIn === false) { homeData = null; await reloadSession().catch(() => {}); return signedOut(); } // (Apple ended the sign-in: seen on its front page)
    const items = Array.isArray(r.upNext) ? r.upNext : [];
    if (JSON.stringify(items) === JSON.stringify(homeData.upNext || [])) return;
    homeData.upNext = items;
    if (showing) return; // (search results are up: the page is drawn as it is now when they are cleared)
    const slot = $('atv-cw');
    if (!slot) { drawHome(); return; }
    slot.innerHTML = cwHtml(homeData);
    slot.classList.remove('atv-cw-in'); void slot.offsetWidth; slot.classList.add('atv-cw-in');
  }, 3000);
}

// One of Apple's collections: its name, and its titles as a grid of posters, with a way back to Apple TV.
async function showRoom(id, mine) {
  chrome(true, 'appletv');
  const head = (t) => `<div class="lib-head atv-room-head"><a class="glass-btn" href="#/appletv" aria-label="Back to Apple TV">${BACK}</a><h1>${esc(t)}</h1></div>`;
  view.innerHTML = `<div class="atv-page atv-room-page fade-in" id="atv">${head('')}${skeletonRows(2)}</div>`;
  let r;
  try { r = await api(`/api/appletv/room?id=${enc(id)}`, { timeout: 60000 }); }
  catch (err) { if (here() && mine === seq) $('atv').innerHTML = `${head('Apple TV')}<p class="err">${esc((err && err.message) || 'Apple TV didn’t answer.')}</p>`; return; }
  if (!here() || mine !== seq) return;
  if (r.signedIn === false) return signedOut();
  const draw = () => { if (!$('atv')) return; $('atv').classList.remove('atv-searching'); $('atv').innerHTML = `${head(r.title)}${r.items.length ? `<div class="grid atv-grid">${r.items.map(lockupCard).join('')}</div>` : '<p class="muted">Nothing to show here right now.</p>'}`; };
  restore = draw;
  if (!showing) draw();
}

function fail(msg) {
  chrome(false);
  setupPage(`<div class="sc-body sc-center">${TITLE('Apple TV')}<p class="err">${esc(msg || 'Apple TV didn’t answer.')}</p><button class="btn-s" id="atv-again" type="button">Try again</button></div>`, { ...opts, narrow: true });
  if ($('atv-again')) $('atv-again').onclick = () => showAppleTv();
}

// ---- Search: the one box at the top searches Apple TV while its page is up (app.js) ----------
let searchSeq = 0;
/** Apple TV's own search, drawn on its page of ours. `typing`: searched as it is typed (the newest wins; an emptied box
 *  brings the page back). */
export function searchAppleTv(q, typing) {
  if (!here() || !$('atv')) { if (!typing) toast('Sign in to Apple TV to search it.'); return; }
  if (!q) { searchSeq++; if (showing) clearSearch(); return; }
  if (q !== showing || !typing) search(q);
}
async function search(v) {
  const mine = ++searchSeq;
  stopBillboard();
  const page = $('atv');
  if (!showing) { page.classList.add('atv-searching'); page.innerHTML = skeletonRows(2); } // (while typing on, the results that are up stay until the new ones come)
  showing = v;
  let r;
  try { r = await api(`/api/appletv/search?q=${encodeURIComponent(v)}`, { timeout: 45000 }); }
  catch (err) { if (here() && mine === searchSeq && $('atv')) $('atv').innerHTML = `<p class="err">${esc((err && err.message) || 'Apple TV didn’t answer.')}</p>`; return; }
  if (!here() || mine !== searchSeq || r.old || !$('atv')) return; // (a newer search won: this one is stale)
  if (r.signedIn === false) return signedOut();
  const rows = (r.rows || []).map(x => `<h2>${esc(x.title)}</h2><div class="row">${x.items.map(x.kind === 'wide' ? wideCard : namedCard).join('')}</div>`).join('');
  $('atv').classList.add('atv-searching');
  $('atv').innerHTML = rows || `<p class="muted">Nothing on Apple TV for “${esc(v)}”.</p>`;
}
function clearSearch() {
  showing = ''; ++searchSeq;
  if (restore && $('atv')) restore(); else showAppleTv();
}

// ---- Signing in ---------------------------------------------------------------------------------
// TesFlix's own form, as Netflix's (signin-form.js; lib/appletv.js reads Apple's dialog for it and types into it). On the
// vehicle: a QR code for a phone, and Apple's own dialog live here ("Sign in on this screen") second. On a screen with a
// keyboard of its own (anything but the vehicle: util.js isTesla): the form in the card, Apple's dialog a tap away for a
// step the form can't show.
async function signedOut() {
  closeAppleTv();
  chrome(false);
  const mine = ++seq, title = TITLE(signedOutBy('appletv') ? 'Apple TV signed you out' : 'Sign in to Apple TV');
  const sd = ` <span class="nf-sd">${SD_LINE}</span>`; // (one line under the form with the new-device one)
  const foot = `<p class="muted nf-note">Apple may send a code to your Apple devices.${sd}</p>`;
  setupPage(`<div class="sc-body sc-center">${TITLE('Apple TV')}${waitLine('Getting Apple TV ready…')}</div>`, { ...opts, narrow: true });
  let r;
  try { r = await api('/api/appletv/pair', { body: {} }); }
  catch (err) { if (here() && mine === seq) fail((err && err.message) || 'Couldn’t start the sign-in.'); return; }
  if (!here() || mine !== seq) return;
  if (!isTesla) {
    setupPage(`<div class="sc-body">${title}${formHtml('atv')}<p class="muted nf-note">${esc(newDevice('Apple'))}${sd}</p><button class="btn ghost nfp-alt" id="atv-in" type="button">Use Apple’s page</button></div>`, { ...opts, narrow: true });
    $('atv-in').onclick = signIn;
    ownForm({ el: formParts('atv'), url: signinUrl('appletv', r.code), name: 'Apple TV', title: (view.querySelector('.sc-title h1') || {}).textContent || '', done: () => { if (here() && mine === seq) signedInNow(); },
      stuck: 'Apple didn’t move on. Check what you typed, or use Apple’s page.', again: () => { if (here() && mine === seq) showAppleTv(); } });
    return;
  }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      ${title}
      <ol class="sc-steps">
        <li><span>1</span>Scan the code with your phone</li>
        <li><span>2</span>Sign in on the form there</li>
      </ol>
      ${waitLine('Waiting for your phone…')}
      ${foot}
      <button class="btn ghost" id="atv-in" type="button">Sign in on this screen</button>
    </div>`, opts);
  $('atv-in').onclick = signIn;
  renewQr(view.querySelector('.sc-qr .qr'), r.expiresIn, () => api('/api/appletv/pair', { body: {} }), () => here() && mine === seq && !pic);
  // Signed in from the phone: the page opens by itself.
  const poll = async () => {
    if (!here() || mine !== seq || pic || !$('atv-in')) return;
    try { const s = await api('/api/appletv/status'); if (s.signedIn === true) return signedInNow(); } catch {}
    clearTimeout(timer); timer = setTimeout(poll, 3000);
  };
  clearTimeout(timer); timer = setTimeout(poll, 3000);
}
function signedInNow() {
  toast('Apple TV added. It’s in Watch now.');
  reloadSession().catch(() => {}).then(() => { if (here()) showAppleTv(); });
}

// Apple's own sign-in dialog, live from the person's tab on the server, and nothing else of Apple's site: the
// server opens the dialog and hides the rest (lib/appletv.js signin()), and only the part of the picture the
// dialog is in is shown (`dialog`, where it sits in the 1280×720 page). The person types their Apple Account and
// Apple's code themselves; what they type goes straight to that page (netflix-view.js) and stays nowhere here.
async function signIn() {
  // (Apple's page comes to the front of the person's hidden Chrome: asked first if another of their screens plays one.)
  if (!(await maySignIn('appletv').catch((err) => { toast(err.message); return false; }))) return;
  closeAppleTv();
  stopMusic(); // (the person's one sound card on the server is Apple TV's from here)
  setupPage(`<div class="sc-body">
      ${TITLE('Sign in to Apple TV')}
      <div class="atv-crop" id="atv-crop"><div class="atv-whole" id="atv-whole"><canvas id="atv-pic" width="1280" height="720" tabindex="0" aria-label="Apple’s sign-in"></canvas><input class="atv-type" id="atv-type" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Type into Apple’s sign-in" hidden></div><div class="atv-wait" id="atv-wait">${waitLine('Opening Apple’s sign-in…')}</div></div>
    </div>`, { close: '#/appletv' });
  let d = { x: 240, y: 76, w: 800, h: 564 };
  $('atv-crop').style.aspectRatio = `${d.w} / ${d.h}`; // (the card is its full shape from the start, with the waiting line in it)
  try {
    const r = await api('/api/appletv/signin', { body: {}, timeout: 60000 });
    if (r && r.signedIn === true) { if (here()) showAppleTv(); return; } // (signed in already: there is nothing to sign in to)
    if (r && r.dialog) d = r.dialog;
  } catch (err) { toast((err && err.message) || 'Apple’s sign-in didn’t open.'); }
  if (!here() || !$('atv-pic')) return;
  // (The whole 1280×720 picture is laid out larger than the box and moved, so the box shows the dialog's part of it.)
  $('atv-crop').style.aspectRatio = `${d.w} / ${d.h}`;
  Object.assign($('atv-whole').style, { width: `${1280 / d.w * 100}%`, height: `${720 / d.h * 100}%`, left: `${-d.x / d.w * 100}%`, top: `${-d.y / d.h * 100}%` });
  pic = attach({ pic: $('atv-pic'), type: $('atv-type'), url: viewUrl(),
    onFirst: () => { if ($('atv-wait')) $('atv-wait').remove(); },
    onMessage: (m) => { if (m && m.t === 'signed' && here()) signedInNow(); },
    onClose: (reason) => { pic = null; if (reason) toast(reason); } });
}

// ---- What a tap does ------------------------------------------------------------------------
document.addEventListener('click', (e) => {
  if (!e.target.closest || !e.target.closest('.atv-page')) return;
  const p = e.target.closest('[data-play]');
  if (p) { e.preventDefault(); if (p.dataset.play) playAppleTv(p.dataset.play, p.dataset.t || ''); }
});
/** Start a title (or, from Continue Watching, an episode): Apple TV opens it in the person's hidden browser on the server,
 *  and the vehicle's player takes the picture and sound from there (as Prime Video's playPrime does). A following screen
 *  at Choose is asked "Play where?" first (public/follow.js); `justHere`: answered already. */
export async function playAppleTv(id, title = '', justHere = false) {
  if (takeTile('appletv', id, { title })) return; // (adding tiles to a multi-view: added, not opened here. public/mvadd.js)
  if (opening) return;
  if (!justHere && askWhere('video', { sk: 'appletv', id: String(id), title }, () => playAppleTv(id, title, true))) return;
  opening = true;
  try {
    if (!(await mayPlay('appletv', title))) return; // (playing on another of the person's screens: asked first, public/takeover.js)
    toast(`Starting ${title || 'Apple TV'}…`);
    const r = await api('/api/appletv/open', { body: { id, title }, timeout: 90000 });
    stopMusic(); // (the person's one sound card on the server is Apple TV's from here)
    watching = true;
    openPlayer('appletv', r.id, false, true);
    // (Left when its player closes or goes on to another source, wherever the screen is. Its loop here looked only while the
    // Apple TV page was up, so a title started by id elsewhere (a phone, Up Next) played on until a change of page or the put-away.)
    leaveOnClose('appletv', { watching: () => watching, starting: () => opening, pageOwns: () => false, showing: () => (current ? current.sk : ''),
      leave: async () => { watching = false; await api('/api/appletv/leave', { body: {} }).catch(() => {}); } });
  } catch (err) {
    toast((err && err.message) || 'Apple TV didn’t start that.');
    if (err && err.code === 'APPLETV_SIGNED_OUT') { homeData = null; await reloadSession().catch(() => {}); if (here()) signedOut(); else goTo('#/appletv'); } // (Apple ended the sign-in: its sign-in page)
  } finally { opening = false; }
}
