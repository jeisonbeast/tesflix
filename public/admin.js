// The admin page (/admin): the owner's alone (the server refuses everyone else, lib/admin.js). Its views: Live (who is here
// now and what the server does for them; the page opens on it), Today (what needs you), Problems (tickets), Speed (how long
// things take), People, Access (who may sign in, invites by email, Live TV for everyone), Sessions (how each video,
// sitting of music and game went), and Server.
// No inline styles (the page's content policy allows none): bars get their widths from here after each draw.
import { columns, spark as line, heat, heatCuts, rangeMark, rangeAxis, bandBar, fiveBands, tableView, showTip, hideTip, dayDate, wmd, md, hm, hrs, hourName, BANDS, COLORS, RAMP } from './admin-charts.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const say = (t) => { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(say.t); say.t = setTimeout(() => { $('toast').hidden = true; }, 2600); };
async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `The server answered ${r.status}`);
  return j;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
const date = (at) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const when = (at) => !at ? '' : sameDay(at, Date.now()) ? clock(at) : date(at);
const full = (at) => !at ? '' : `${sameDay(at, Date.now()) ? 'today' : date(at)} at ${clock(at)}`;
const dayOf = (at) => sameDay(at, Date.now()) ? 'Today' : sameDay(at, Date.now() - 864e5) ? 'Yesterday' : new Date(at).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
const secs = (ms) => ms >= 10000 ? `${Math.round(ms / 1000)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
const span = (s) => s >= 172800 ? `${Math.round(s / 86400)} days` : s >= 7200 ? `${Math.round(s / 3600)} h` : s >= 120 ? `${Math.round(s / 60)} min` : 'under two minutes';
const size = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b > 0 ? 'under 1 MB' : '0';
const cap = (s) => s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '';
const names = (a) => a.length > 3 ? `${a.slice(0, 3).join(', ')} and ${a.length - 3} more` : a.join(', ');
const pixels = (v) => v && v.screen ? (/^[0-9]+[x×][0-9]+/.exec(v.screen) || [''])[0].replace('x', '×') : ''; // (the page's size, as Settings → People gives it)
// A screen's size as its page said it ("898x739 at 1.65x (screen 1512x982)"): the scale rounded (a browser can say
// 1.649999976158142, which once filled the 40 characters kept and cut the rest off) and the parts set apart.
const sizeText = (s) => { const m = /^(\d+)[x×](\d+) at ([\d.]+)x(?: \(screen (\d+)x(\d+)\)?)?/.exec(String(s || '')); return !m ? String(s || '') : `${m[1]} × ${m[2]}${Number(m[3]) !== 1 ? ` at ${Math.round(Number(m[3]) * 100) / 100}×` : ''}${m[4] && m[5] ? `, screen ${m[4]} × ${m[5]}` : ''}`; };
const vehicleText = (v) => v ? [v.kind, `${v.role === 'rear' ? 'joined screen' : 'main screen'}${v.sid ? ` ${v.sid}` : ''}`].join(', ') : '';
const widths = (root) => root.querySelectorAll('[data-w]').forEach(e => { e.style.width = `${e.dataset.w}%`; });
// A build's hash opens its commit, the version the code's own page (the server says where: REPO_URL). A build with no hash ("dev") is plain text.
let repo = '';
const outLink = (href, text, cls = '') => `<a class="link ${cls}" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const buildLink = (b) => repo && /^[0-9a-f]{7,40}$/.test(String(b || '')) ? outLink(`${repo}/commit/${b}`, b, 'mono') : `<span class="mono">${esc(b || '')}</span>`;
const versionLink = (v) => repo ? outLink(repo, v) : esc(v || '');
const fail = (el, err) => { el.innerHTML = `<div class="err">${esc(err.message)}</div>`; };

// ---- charts: days in this browser's own time zone (the server is told it), redrawn as the window changes size ------
const TZ = (() => { try { return encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || ''); } catch { return ''; } })();
const keyOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** The builds begun inside a list of days, as marks on its axis: [{at: index, label}]. */
const buildMarks = (days, builds) => (builds || []).map(b => ({ at: days.indexOf(keyOf(b.at)), label: String(b.build || '').slice(0, 7) })).filter(b => b.at >= 0 && b.label);
const pct = (x) => `${Math.round(x * 100)}%`;
const fullNote = (full) => (i) => full && full[i] ? 'That day’s log was full: counts stop early' : '';
let redraw = null;
{ let t = 0; addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { if (redraw) redraw(); }, 120); }); }
const numbersLink = (id) => `<button class="link" id="${id}">Numbers</button>`;
// Plain names: services by their own names (the server's list, with these for what isn't a service), what was asked in words.
let NAMES = {};
const AREAS = { avatar: 'TesFlix', car: 'TesFlix', health: 'TesFlix', session: 'TesFlix', remote: 'TesFlix', settings: 'TesFlix', library: 'TesFlix', search: 'TesFlix', admin: 'TesFlix', diag: 'TesFlix', watch: 'Watch along', src: 'TesFlix', browser: 'Hidden browsers', server: 'Server', games: 'Games', pc: 'PC', ps: 'PlayStation', xbox: 'Xbox Cloud', xhome: 'Xbox', gfn: 'GeForce NOW' };
const svcName = (s) => { s = String(s || ''); return NAMES[s] || NAMES[s.split('-')[0]] || AREAS[s] || cap(s) || 'Server'; };
const OPS = { open: 'opening', 'film first picture': 'a film’s first picture', 'title first picture': 'a title’s first picture', 'recording first picture': 'a recording’s first picture', 'channel first picture': 'a channel’s first picture',
  'episode first picture': 'an episode’s first picture', 'first sound': 'first sound', 'player ready': 'player ready', catalogue: 'catalogue', 'video start': 'a video starting', 'game start': 'a game starting', 'age-restricted lookup': 'an age-restricted video looked up' };
const STARTED = { cold: 'its browser starting', parked: 'its browser waking', warm: 'its browser ready' };
const ROUTES = [[/^GET \/src\/:source\/children\/:id$/, 'Opening a folder, season or album'], [/^GET \/src\/:source\/subs\//, 'Subtitles'], [/^GET \/stream\/:source\//, 'A video’s stream starting'], [/^GET \/src\/:source\/(img|art|thumb)/, 'Pictures'],
  [/^GET \/src\/:source\/search/, 'Search'], [/^GET \/src\/:source\/(hubs|home|library|sections)/, 'Home page'], [/^GET \/src\/:source\/(item|meta|children)\b/, 'A title’s page'], [/^GET \/avatar/, 'A person’s picture'], [/\/home$/, 'Home page'],
  [/\/search\b/, 'Search'], [/^POST \/[a-z]+\/open$/, 'Opening a title'], [/\/guide$/, 'Guide'], [/^POST \/health$/, 'Playback reports'], [/^POST \/car\/state$/, 'A screen’s report'], [/^GET \/session$/, 'Signing in'],
  [/^(GET|POST) \/settings$/, 'Server settings'], [/^GET \/remote\/cars$/, 'Another person’s screens'], [/\/events$/, 'Live updates'], [/\/signin\b/, 'Signing in'], [/\/(img|art|poster|thumb)\b/, 'Pictures']];
const routeName = (op) => { const hit = ROUTES.find(([re]) => re.test(String(op || ''))); return hit ? hit[1] : ''; };
const asked = (op) => { const n = routeName(op); return n ? `${esc(n)} <span class="raw mono">${esc(op)}</span>` : `<span class="mono">${esc(op)}</span>`; };

// ---- moving between views ---------------------------------------------------------------------------------------
const VIEWS = ['live', 'today', 'problems', 'speed', 'people', 'access', 'sessions', 'server'];
let view = 'live';
function go(id, arg) {
  if (!VIEWS.includes(id)) id = 'live';
  view = id; redraw = null; hideTip();
  document.querySelectorAll('main > section').forEach(s => { s.hidden = s.id !== id; });
  document.querySelectorAll('.rail button').forEach(b => b.dataset.go === id ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  { const on = document.querySelector('.rail button[aria-current="page"]'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } // (on a phone the rail is one row that scrolls: the view being shown stays in sight)
  const hash = `#${id}${arg ? `/${arg}` : ''}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  if (id === 'live') liveView();
  if (id === 'today') today();
  if (id === 'problems') { if (arg) sel = Number(arg) || sel; problems(); }
  if (id === 'speed') speed();
  if (id === 'people') people(arg);
  if (id === 'access') accessView();
  if (id === 'sessions') sessions();
  if (id === 'server') server();
}
document.addEventListener('click', (e) => {
  const g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
  const o = e.target.closest('[data-open]'); if (o) { filter = 'all'; q = ''; $('find').value = ''; go('problems', o.dataset.open); return; }
  const p = e.target.closest('[data-who]'); if (p) { go('people', p.dataset.who); return; }
});

// ---- the line that is always there --------------------------------------------------------------------------------
function status(s) {
  $('n-open').textContent = s.open || '';
  // (The same counts as Live: playing is screens that say they are playing; converted here is this server's own conversions.)
  $('n-live').textContent = s.connected || '';
  $('status').innerHTML = `<span><span class="dot ${s.open ? 'bad' : ''}"></span><b>${s.open ? plural(s.open, 'open problem') : 'Nothing open'}</b></span>
    <button class="lv-here hide-s" data-go="live">${s.connected ? `${plural(s.connected, 'person', 'people')} here` : 'Nobody here'}</button><span class="muted hide-s">${s.playing} playing</span>
    <span class="muted hide-s">${s.converted || 0} converted here</span><span class="muted hide-s">${plural(s.browsers, 'hidden browser')} of ${s.browsersMax}</span>
    <span class="muted hide-s">${s.sending ? `sending ${rateText(s.sending)}` : 'nothing sent'}</span><span class="muted hide-s">up ${span(s.upSecs)}</span>`;
  repo = s.repo || repo;
  $('foot').innerHTML = `${versionLink(s.version)} · ${buildLink(s.build)}${s.custom ? `<br>${repo ? outLink(repo, s.custom) : esc(s.custom)}${Number(s.release) > 0 ? ` · ${repo ? outLink(`${repo}/releases`, `release ${Number(s.release)}`) : `release ${Number(s.release)}`}` : ''}` : ''}`;
}

// ---- Live ---------------------------------------------------------------------------------------------------------
// Who is here now, on which screens, what each plays, how it goes out and how hard the server works for it
// (GET /api/admin/live: from memory only, so it is asked every 5 s while this view is open and the page is seen). Rows keep
// their order and height: an answer with the same rows changes only what is in their cells; a playing title's place moves
// on each second between answers.
const rateText = (x) => !(x >= 0.05) ? '0 Mb/s' : x >= 10 ? `${Math.round(x)} Mb/s` : `${x.toFixed(1)} Mb/s`;
const hms = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const ENC_SHORT = { libx264: 'CPU', h264_qsv: 'Intel GPU', h264_vaapi: 'GPU', h264_nvenc: 'Nvidia GPU' };
const encName = (e) => ENC_SHORT[String(e || '').split(':')[0]] || String(e || '');
const LEVEL = { watch: 'Watch', control: 'Control', choose: 'Choose' };
const times = (n) => n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`;
let liveD = null, liveTimer = 0, liveSig = '', liveRows = new Map(), liveMax = 10;
function spark(a, w = 72, max = liveMax) {
  if (!a || !a.length) return '';
  const h = 18, x = (i) => i / (a.length - 1) * w, y = (v) => h - Math.min(v, max) / max * h;
  const line = a.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  return `<svg class="lv-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" data-v="${a.join(',')}" role="img" aria-label="The last two minutes, ${esc(rateText(a[a.length - 1]))} now"><path class="a" d="${line} L${w} ${h} L0 ${h} Z"></path><path class="l" d="${line}"></path><circle cx="${w}" cy="${y(a[a.length - 1]).toFixed(1)}" r="2.5"></circle></svg>`;
}
const two = (a, b) => `<div class="lv-2"><span>${a}</span><span>${b || ''}</span></div>`;
function howCells(h) {
  if (!h) return ['<span class="faint">not known</span>', ''];
  const at = h.height ? `${h.height}p` : '';
  if (h.kind === 'copy') return ['Copy of the main screen’s', '<span class="muted">nothing more converted</span>'];
  if (h.kind === 'as-is') return ['Sent as it is', `<span class="muted">${[at, h.hevc && 'HEVC', 'nothing converted'].filter(Boolean).join(', ')}</span>`];
  if (h.kind === 'plex') return ['Converted by Plex', `<span class="muted">${esc(at)}</span>`];
  if (h.kind === 'here') return ['Converted here', `<span class="muted">${esc([encName(h.encoder), at ? `to ${at}${h.kbps ? ` at ${Math.round(h.kbps / 100) / 10} Mb/s` : ''}` : ''].filter(Boolean).join(', '))}</span>`];
  if (h.kind === 'sound') return ['Sound only', ''];
  if (h.kind === 'browser') return [esc(h.slot ? `Hidden browser ${h.slot} of ${h.of}` : 'Hidden browser'), `<span class="muted">${esc(h.sound ? 'sound only' : [at ? `recorded at ${at}` : 'recorded', h.encoder ? `by ${encName(h.encoder)}` : ''].filter(Boolean).join(' '))}</span>`];
  if (h.kind === 'game') return h.away ? ['Straight from NVIDIA', '<span class="muted">not through this server</span>'] : ['Game', '<span class="muted">through this server</span>'];
  return ['', ''];
}
const srvText = (x) => !x ? '<span class="faint">none</span>' : two(x.cpu != null ? `CPU ${x.cpu}%` : x.mb ? `${x.mb} MB` : '', x.cpu != null && x.mb > 100 ? `<span class="muted">${x.mb} MB</span>` : '');
const posText = (r) => r.live ? 'Live' : !r.dur ? (r.state === 'paused' ? 'Paused' : '') : `${r.state === 'paused' ? 'Paused at ' : r.state === 'buffering' ? 'Loading at ' : ''}${hms(r.t)} of ${hms(r.dur)}`;
const posCell = (r) => `<div class="lv-pos ${r.state === 'paused' ? 'paused' : ''} ${r.live || !r.dur ? 'flat' : ''}"><div class="lv-meter"><i data-w="${r.dur ? (Math.min(r.t, r.dur) / r.dur * 100).toFixed(2) : 0}"></i></div><span>${esc(posText(r))}</span></div>`;
// One screen's row, and the rows under it: the screens following it, the devices watching along from it, its phone remotes.
function screenRows(x, rows, depth = 0, last = true) {
  const role = x.following ? 'joined' : x.role === 'following' ? 'on its own' : 'main screen', at = x.following && x.level ? `at ${LEVEL[x.level] || x.level}` : '';
  const shows = x.view === 'player' || x.view === 'music' || x.view === 'game';
  const what = x.following ? '<span class="faint">the same</span>' : shows ? two(`<b>${esc(x.title || (x.view === 'game' ? 'A game' : 'Something'))}</b>`, `<span class="muted"><span class="tag">${esc(x.svc)}</span>${esc(x.sub || '')}</span>`) : '<span class="faint">Browsing</span>';
  const lately = x.lately ? `<div class="lv-2"><span><span class="dot warn"></span>${x.lately.stalls ? `Stalled ${times(x.lately.stalls)}` : plural(x.lately.problems, 'problem')}</span><span class="faint">${esc(span(Math.max(1, (Date.now() - x.lately.last) / 1000)).replace('under two minutes', 'just now'))}${x.lately.stalls && x.lately.problems ? `, ${plural(x.lately.problems, 'problem')}` : ''}${x.lately.ticket ? `, <button class="link" data-open="${x.lately.ticket}">#${x.lately.ticket}</button>` : ''}</span></div>` : 'none';
  const [h1, h2] = howCells(x.how);
  rows.push({ k: `s${x.key}`, cls: `lv-s ${depth ? 'lv-kid' : ''} ${depth && !last ? 'lv-mid' : ''}`, model: shows || x.following ? x : null, cells: [
    two(`<b>${esc(x.name)}</b>, ${esc(role)}`, `<span class="faint">${esc([at, x.key, x.since ? `since ${clock(x.since)}` : ''].filter(Boolean).join(', '))}</span>`),
    what, shows || x.following ? posCell(x) : '', x.how ? two(h1, h2) : shows ? '<span class="faint">nothing sent now</span>' : '',
    x.following ? '<span class="faint">none</span>' : x.how && x.how.kind !== 'game' ? (x.srv ? srvText(x.srv) : '<span class="faint">not known</span>') : '',
    `<div class="lv-out">${spark(x.series)}<b>${rateText(x.rate)}</b></div>`, `<span class="lv-pb ${x.lately ? 'hit' : ''}">${lately}</span>`] });
  const kids = [...(x.followers || []).map(f => ['screen', f]), ...(x.devices || []).map(d => ['device', d]), ...(x.phones || []).map(p => ['phone', p])];
  kids.forEach(([kind, k], i) => {
    const end = i === kids.length - 1;
    if (kind === 'screen') return screenRows(k, rows, 1, end);
    const cls = `lv-s lv-kid lv-dev ${end ? '' : 'lv-mid'}`;
    if (kind === 'phone') return rows.push({ k: `p${x.key}${k.name}`, cls, cells: [two(`<b>${esc(k.name)}</b>, phone remote`, ''), '<span class="faint">connected</span>', '', '', '', '', ''] });
    rows.push({ k: `w${k.key}`, cls, model: shows ? { ...x, following: x.key } : null, cells: [two(`<b>${esc(k.name)}</b>, watching along`, `<span class="faint">at ${esc(LEVEL[k.level] || k.level || '')}</span>`),
      shows ? '<span class="faint">the same</span>' : '', shows ? posCell(x) : '', two('Copy of the main screen’s', '<span class="muted">nothing more converted</span>'), '<span class="faint">none</span>',
      `<div class="lv-out">${spark(k.series)}<b>${rateText(k.rate)}</b></div>`, '<span class="lv-pb">none</span>'] });
  });
}
function liveRowsOf(d) {
  const rows = [];
  for (const p of d.people) {
    const all = p.screens.flatMap(s => [s, ...(s.followers || [])]), devs = all.flatMap(s => s.devices || []), phones = all.flatMap(s => s.phones || []);
    const sum = [plural(all.length, 'screen'), ...devs.map(x => x.name), ...(phones.length ? [phones.length === 1 ? 'a phone remote' : `${phones.length} phone remotes`] : [])].join(', ').replace(/, ([^,]*)$/, ' and $1');
    rows.push({ k: `h${p.who}`, cls: 'lv-who', head: true, cells: [`<b>${esc(p.name)}</b><span class="muted lv-sum">${esc(sum)}</span>`, `<b class="nowrap">${rateText(p.rate)}</b>`, ''] });
    p.screens.forEach(s => screenRows(s, rows));
    for (const b of p.browsers) rows.push({ k: `b${p.who}${b.svc}`, cls: 'lv-s lv-box', cells: [two(`<b>${esc(b.svc)}</b>, hidden browser ${b.slot} of ${b.of}`, `<span class="faint">${b.starting ? 'starting' : `open, unused ${esc(b.unused < 60e3 ? 'under a minute' : span(b.unused / 1000))}`}</span>`), '', '', '', srvText(b.srv), '', ''] });
  }
  return rows;
}
const rowHtml = (r) => r.head ? `<tr class="${r.cls}" data-k="${esc(r.k)}"><td colspan="5">${r.cells[0]}</td><td class="r">${r.cells[1]}</td><td></td></tr>`
  : `<tr class="${r.cls}" data-k="${esc(r.k)}">${r.cells.map((c, i) => `<td${i === 5 ? ' class="r"' : ''}>${c}</td>`).join('')}</tr>`;
function drawLive() {
  const d = liveD, el = $('live-in'), sv = d.server, n = d.people.length + d.idle.length, mem = sv.memory;
  status(d.status); $('n-people').textContent = d.peopleN || '';
  liveMax = Math.max(10, ...d.people.flatMap(p => p.screens.flatMap(s => [s, ...(s.followers || [])]).flatMap(s => [...(s.series || []), ...(s.devices || []).flatMap(x => x.series || [])])));
  const facts = [
    ['Playing', `<b>${sv.playing}</b>${sv.screens ? ` <span class="muted">of ${plural(sv.screens, 'screen')}</span>` : ''}`],
    ['Converted here', `<b>${sv.converted}</b>${sv.encoders.length ? ` <span class="muted">by ${esc(sv.encoders.map(encName).join(' and '))}</span>` : ''}`],
    ['Hidden browsers', `<b>${sv.browsers}</b> <span class="muted">of ${sv.browsersMax}</span>`],
    ['Memory in use', mem ? `<b>${(mem.usedMb / 1024).toFixed(1)} GB</b> <span class="muted">of ${(mem.limitMb / 1024).toFixed(0)} GB${mem.of === 'machine' ? ' on this machine' : ''}${sv.browsersMb ? `, hidden browsers ${(sv.browsersMb / 1024).toFixed(1)} GB` : ''}</span>` : '<span class="faint">not known yet</span>'],
    ['Sending now', `<span class="lv-sp"><b>${rateText(sv.sending)}</b>${spark(sv.series, 96, Math.max(10, ...sv.series) * 1.15)}</span>`],
  ];
  const rows = liveRowsOf(d), idleHtml = d.idle.length ? `<h2>Here, not playing</h2><table class="lv-idle"><tbody>${d.idle.map(p => `<tr data-k="i${esc(p.who)}"><td><b>${esc(p.name)}</b></td><td>${esc(p.screens.map(s => `${s.name}, ${s.role === 'following' ? 'joined screen' : 'main screen'} ${s.key}`).join('; '))}</td><td>${p.browsers.length ? esc(p.browsers.map(b => `${b.svc}’s hidden browser ${b.slot} of ${b.of}, open`).join('; ')) : ''}</td><td class="r">${esc(p.browsers.map(b => b.srv && b.srv.mb ? `${b.srv.mb} MB` : '').filter(Boolean).join(', '))}</td></tr>`).join('')}</tbody></table>` : '';
  const sig = [n, rows.map(r => `${r.k}|${r.cls}`).join(','), d.idle.map(p => p.who).join(',')].join('#');
  liveRows = new Map(rows.filter(r => r.model).map(r => [r.k, r.model]));
  if (sig === liveSig && $('lv-rows')) {
    // The same rows: only what is in them changes.
    el.querySelectorAll('.lv-facts dd').forEach((dd, i) => { if (facts[i] && dd.innerHTML !== facts[i][1]) dd.innerHTML = facts[i][1]; });
    for (const r of rows) {
      const tr = el.querySelector(`tr[data-k="${CSS.escape(r.k)}"]`); if (!tr) continue;
      const tds = tr.children, cells = r.head ? [r.cells[0], r.cells[1]] : r.cells;
      cells.forEach((c, i) => { const td = r.head && i === 1 ? tds[1] : tds[i]; if (td && td.innerHTML !== c) td.innerHTML = c; });
    }
    const idle = $('lv-idle'); if (idle && idle.innerHTML !== idleHtml) idle.innerHTML = idleHtml;
    widths(el);
    return;
  }
  liveSig = sig;
  const head = n ? `${n < WORDS.length ? WORDS[n] : n} ${n === 1 ? 'person' : 'people'} here, ${sv.playing ? `${sv.playing < WORDS.length ? WORDS[sv.playing].toLowerCase() : sv.playing} playing` : 'nothing playing'}` : 'Nobody is here';
  el.innerHTML = `<h1 class="lead">${head}</h1>
    ${n ? '' : '<p class="muted gap">Anyone who opens TesFlix shows here within 5 seconds. <button class="link" data-go="people">People</button> has when each was last here.</p>'}
    <dl class="facts lv-facts">${facts.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>
    ${d.people.length ? `<table class="lv-t" id="lv-rows"><colgroup><col class="lv-c1"><col class="lv-c2"><col class="lv-c3"><col class="lv-c4"><col class="lv-c5"><col class="lv-c6"><col class="lv-c7"></colgroup>
      <thead><tr><th>Screen</th><th>Playing</th><th class="hide-s">Where in it</th><th class="hide-s">How it’s sent</th><th class="hide-s">Server</th><th class="r">Sending</th><th class="hide-s">Last 5 min</th></tr></thead>
      <tbody>${rows.map(rowHtml).join('')}</tbody></table>` : n ? '<span id="lv-rows"></span>' : ''}
    <div id="lv-idle">${idleHtml}</div>`;
  widths(el);
}
async function liveView() {
  clearTimeout(liveTimer);
  if (view !== 'live') return;
  if (!document.hidden) {
    try { liveD = await api('/api/admin/live'); if (view === 'live') drawLive(); }
    catch (err) { if (!liveD) fail($('live-in'), err); }
  }
  if (view === 'live') liveTimer = setTimeout(liveView, 5000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && view === 'live') liveView(); });
// Between answers a playing title's place moves on by itself.
setInterval(() => {
  if (view !== 'live' || document.hidden || !liveD) return;
  for (const [k, r] of liveRows) {
    if (r.state !== 'playing' || !r.dur || r.live) continue;
    r.t = Math.min(r.dur, r.t + 1);
    const tr = document.querySelector(`#lv-rows tr[data-k="${CSS.escape(k)}"]`); if (!tr) continue;
    const s = tr.querySelector('.lv-pos span'), m = tr.querySelector('.lv-meter i');
    if (s) s.textContent = posText(r);
    if (m) m.style.width = `${(r.t / r.dur * 100).toFixed(2)}%`;
  }
}, 1000);

// ---- Today --------------------------------------------------------------------------------------------------------
let last = null;
async function today() {
  const el = $('today-in');
  let d;
  try { d = last = await api(`/api/admin/today?tz=${TZ}`); } catch (err) { return fail(el, err); }
  status(d.status); $('n-people').textContent = d.people.length;
  const n = d.todo.length + d.more;
  const todo = d.todo.map(x => x.kind === 'update'
    ? `<div class="do"><span class="dot warn"></span><div><b>An update is out.</b><br><span class="muted">You run build ${esc(x.running)}; ${esc(x.latest)} is ready. Update the container when it suits you.</span></div><button class="btn" data-go="server">Server</button></div>`
    : `<div class="do"><span class="dot bad"></span><div><b>${esc(x.ticket.title)}</b>${x.ticket.back ? ' <span class="tag x">came back</span>' : ''}<br><span class="muted">${esc(cap(x.ticket.svc) || 'Server')}${x.ticket.op ? `, ${esc(x.ticket.op)}` : ''}. ${plural(x.ticket.count, 'time')}${x.ticket.lately && x.ticket.lately !== x.ticket.count ? `, ${x.ticket.lately} in the last day` : ''}${x.ticket.people.length ? `, for ${esc(names(x.ticket.people))}` : ''}. Last ${esc(full(x.ticket.last))}.</span></div><button class="btn" data-open="${x.ticket.n}">Open #${x.ticket.n}</button></div>`).join('');
  const dealt = d.dealt.map(x => `<tr><td class="faint w-time">${esc(clock(x.at))}</td><td>${
    x.kind === 'worked' ? `<b>${esc(x.ticket.title)}</b>${x.ticket.people.length ? ` for ${esc(names(x.ticket.people))}` : ''}. It worked when tried again.`
    : x.kind === 'signedout' ? `<b>${esc(cap(x.svc))} ended ${esc(x.who)}’s sign-in.</b> Their vehicle says so, and the service’s tile opens its sign-in page.`
    : `<b>The server started</b> on build ${esc(x.build)} ${x.ok ? 'and passed its start-up checks.' : 'and a start-up check failed.'}`}</td><td class="r">${
    x.kind === 'worked' ? `<button class="link" data-open="${x.ticket.n}">#${x.ticket.n}</button>` : x.kind === 'restart' ? '<button class="link" data-go="server">Server</button>' : ''}</td></tr>`).join('');
  el.innerHTML = `<h1 class="lead">${n ? `${n < WORDS.length ? WORDS[n] : n} ${n === 1 ? 'thing' : 'things'} for you to do` : 'Nothing for you to do'}</h1>
    <p class="muted">${d.dealt.length ? `${plural(d.dealt.length, 'other thing')} today needed nothing from you.` : 'Nothing else has happened today.'}</p>
    ${n ? `<h2>For you</h2><div class="todo">${todo}</div>${d.more ? `<p class="muted gap">And ${d.more} more under <button class="link" data-go="problems">Problems</button>.</p>` : ''}` : ''}
    ${d.week ? `<div class="hrow"><h2>This week</h2><span class="sub">against the week before</span><span class="grow"></span>${numbersLink('tw-n')}</div>
    <div class="tiles" id="tw">${['sessions', 'sessions', 'speed', 'problems'].map((g, k) => `<button class="tile" data-go="${g}"><div class="l">${['Watched', 'Went smoothly', 'A video’s first picture, usually', 'Times something failed'][k]}</div><div class="v" id="tw-v${k}"></div><div class="d" id="tw-d${k}"></div><div id="tw-s${k}"></div></button>`).join('')}</div>` : ''}
    ${dealt ? `<h2>Dealt with, nothing to do</h2><table class="wide"><tbody>${dealt}</tbody></table>` : ''}
    <h2>People</h2>${peopleTable(d.people)}
    <h2>Asked for and refused</h2>
    <p class="muted read">One asked for again and again is likely our own page asking by itself: worth passing on.</p>
    ${d.refusals.length ? `<table class="wide gap"><thead><tr><th>Who</th><th>What their page asked for</th><th class="r">Times in 30 days</th><th>Last</th><th></th></tr></thead><tbody>${d.refusals.map(r => `<tr><td>${esc(r.name)}</td><td>${asked(r.op)}</td><td class="r">${r.n}</td><td class="muted">${esc(when(r.last))}</td><td>${r.often ? '<span class="tag x">asked often</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="ok-line gap">Nothing has been refused in the last 30 days.</p>'}`;
  if (d.week) { redraw = () => weekTiles(d.week); redraw(); }
}
// This week's four tiles, each with its last 14 days (the week before in grey).
function weekTiles(w) {
  const days = w.days.map(dayDate), sum = (a) => a.reduce((x, y) => x + (y || 0), 0), now7 = (a) => a.slice(7), was7 = (a) => a.slice(0, 7);
  const share = (list) => { const g = sum(list.map(x => x.good)), n = sum(list.map(x => x.n)); return n ? { p: g / n, n, rough: n - g } : null; };
  const sw = share(now7(w.smooth)), sp = share(was7(w.smooth)), fw = sum(now7(w.fails)), fp = sum(was7(w.fails)), ww = sum(now7(w.watched)), wp = sum(was7(w.watched));
  const tiles = [
    { v: hrs(ww), d: ww === wp ? 'the same as the week before' : `${ww > wp ? 'up' : 'down'} ${hrs(Math.abs(ww - wp))} on the week before`, vals: w.watched, fmt: hrs, name: 'watched' },
    { v: sw ? pct(sw.p) : '—', small: sw ? `of ${sw.n}` : '', d: !sw ? 'nothing watched this week' : `${sp ? `${Math.round(sw.p * 100) >= Math.round(sp.p * 100) ? 'up' : 'down'} ${Math.abs(Math.round(sw.p * 100) - Math.round(sp.p * 100))} points: ` : ''}${sw.rough} rough`,
      vals: w.smooth.map(x => x.n ? Math.round(x.good / x.n * 100) : null), fmt: (v) => `${v}%`, name: 'went smoothly', zero: false },
    { v: w.firstWeek == null ? '—' : secs(w.firstWeek), d: w.firstWeek == null ? 'nothing timed this week' : w.firstBefore == null ? 'nothing timed the week before' : Math.abs(w.firstWeek - w.firstBefore) / Math.max(1, w.firstBefore) < 0.15 ? 'as usual' : `${w.firstWeek > w.firstBefore ? 'slower' : 'faster'} than the week before (${secs(w.firstBefore)})`, vals: w.first, fmt: secs, name: 'usually' },
    { v: String(fw), d: fw === fp ? 'the same as the week before' : `${fw > fp ? 'up' : 'down'} from ${fp} the week before`, vals: w.fails, fmt: (v) => String(v), name: 'times', color: COLORS.bad },
  ];
  tiles.forEach((t, k) => {
    const v = $(`tw-v${k}`); if (!v) return;
    v.innerHTML = `${esc(t.v)}${t.small ? `<small>${esc(t.small)}</small>` : ''}`;
    $(`tw-d${k}`).textContent = t.d;
    line($(`tw-s${k}`), { values: t.vals, from: 7, fmt: t.fmt, name: t.name, color: t.color, zero: t.zero, title: (i) => wmd(days[i]), label: `${t.name}, the last 14 days`, note: k === 3 ? fullNote(w.full) : null });
  });
  tableView($('tw-n'), $('tw'), ['Day', 'Watched', 'Went smoothly', 'First picture, usually', 'Times something failed'],
    days.map((d, i) => [wmd(d), hrs(w.watched[i]), w.smooth[i].n ? `${Math.round(w.smooth[i].good / w.smooth[i].n * 100)}% of ${w.smooth[i].n}` : '', w.first[i] == null ? '' : secs(w.first[i]), String(w.fails[i])]).reverse());
}
const peopleTable = (rows) => `<table class="wide"><thead><tr><th>Person</th><th>Vehicle</th><th>Doing</th><th class="r">Data this month</th><th class="r">Problems today</th></tr></thead><tbody>${rows.map(p => `<tr class="person" data-who="${esc(p.who)}"><td><b>${esc(p.name)}</b></td>
  <td>${p.connected ? esc(p.vehicles.filter(v => v.online).map(vehicleText).join('; ') || 'connected') : `<span class="faint">not connected${p.seen ? `, last here ${esc(when(p.seen))}` : ''}</span>`}</td>
  <td>${p.connected ? esc(p.doing || 'Browsing') : ''}</td><td class="r">${p.month ? size(p.month) : '<span class="faint">0</span>'}</td><td class="r">${p.problems || '<span class="faint">0</span>'}</td></tr>`).join('')}</tbody></table>`;

// ---- Problems -----------------------------------------------------------------------------------------------------
let list = [], filter = 'open', sel = 0, q = '', shownTicket = 0;
const plain = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, '');
const shown = () => list.filter(p => (filter === 'all' || p.state === filter) && (!q || plain([p.n, p.title, p.svc, p.op, p.code, ...p.people].join(' ')).includes(q)));
let fails = null, ranBuilds = [];
async function problems() {
  try { const d = await api(`/api/admin/tickets?tz=${TZ}`); list = d.list; fails = d.fails; ranBuilds = d.builds || []; for (const k of ['open', 'fixed', 'ignored']) $(`c-${k}`).textContent = d.counts[k] || 0; $('n-open').textContent = d.counts.open || ''; }
  catch (err) { return fail($('rows'), err); }
  redraw = () => { failsChart(); ticketChart(); };
  draw();
}
// Times something failed, a day for 30 days: the picked problem's service picked out in red, everything else grey.
function failsChart() {
  const el = $('fails'); if (!fails) { el.innerHTML = ''; return; }
  const p = list.find(x => x.n === sel), svc = p ? p.svc || 'server' : '', days = fails.days.map(dayDate), name = svc ? cap(svc) : '';
  const mine = fails.bySvc.map(x => (svc && x[svc]) || 0), rest = fails.bySvc.map((x, i) => Object.values(x).reduce((a, b) => a + b, 0) - mine[i]);
  el.innerHTML = `<div class="hrow"><h2>Times something failed</h2><span class="sub">30 days</span><span class="grow"></span>${numbersLink('fails-n')}</div>
    <div class="legend">${svc ? `<span><i class="sw-bad"></i>${esc(name)}, the picked problem’s service</span><span><i class="sw-past"></i>everything else</span>` : '<span><i class="sw-past"></i>every service</span>'}<span><svg width="10" height="12" aria-hidden="true"><line x1="5" x2="5" y1="0" y2="12" stroke="#55555d"/></svg>a build began</span></div><div id="fails-c"></div>`;
  columns($('fails-c'), { days, height: 96, label: 'Times something failed a day, 30 days', series: svc ? [{ name: 'everything else', color: COLORS.past, values: rest }, { name, color: COLORS.bad, values: mine }] : [{ name: 'times', color: COLORS.past, values: rest }],
    fmt: (v) => String(Math.round(v)), builds: buildMarks(fails.days, ranBuilds), total: 'in all', min: 4, note: fullNote(fails.full) });
  tableView($('fails-n'), $('fails-c'), ['Day', ...(svc ? [name, 'Everything else'] : []), 'In all'], days.map((d, i) => [wmd(d), ...(svc ? [String(mine[i]), String(rest[i])] : []), String(mine[i] + rest[i])]).reverse());
}
// One problem's own days: each time kept (the latest 50) on the same 30 days, builds marked.
let shownP = null;
function ticketChart() {
  const host = $('tk-c'); if (!host || !fails || !shownP) return;
  const per = fails.days.map(() => 0), at = new Map(fails.days.map((k, i) => [k, i]));
  for (const t of shownP.times) { const i = at.get(keyOf(t.at)); if (i != null) per[i]++; }
  const days = fails.days.map(dayDate);
  columns(host, { days, height: 84, label: `Each time #${shownP.n} happened, by day`, series: [{ name: 'times', color: COLORS.bad, values: per }], fmt: (v) => String(Math.round(v)), builds: buildMarks(fails.days, ranBuilds), min: 4 });
  tableView($('tk-n'), host, ['Day', 'Times'], days.map((d, i) => [wmd(d), String(per[i])]).filter(r => r[1] !== '0').reverse());
}
function draw() {
  const rows = shown();
  if (!rows.some(p => p.n === sel)) sel = rows.length ? rows[0].n : 0;
  document.querySelectorAll('.chips button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.f === filter)));
  let day = '';
  $('rows').innerHTML = rows.length ? rows.map(p => { const d = dayOf(p.last), head = d !== day ? `<div class="day">${day = d}</div>` : ''; return `${head}<div class="t ${p.state !== 'open' ? 'done' : ''}" role="option" aria-selected="${p.n === sel}" data-n="${p.n}">
      <span class="num mono">#${p.n}</span><span class="ttl">${esc(p.title)}</span><span class="when">${esc(when(p.last))}</span>
      <span></span><span class="sub"><span class="tag">${esc(p.svc || 'server')}</span>${p.back ? '<span class="tag x">came back</span>' : ''}${p.count > 1 ? `${p.count} times · ` : ''}${esc(names(p.people))}</span></div>`; }).join('')
    : `<div class="empty">${q ? 'Nothing matches that.' : filter === 'open' ? 'Nothing open.' : 'Nothing here.'}</div>`;
  if (sel) history.replaceState(null, '', `#problems/${sel}`);
  failsChart();
  detail();
}
async function detail() {
  const el = $('detail');
  if (!sel) { shownTicket = 0; el.innerHTML = '<div class="empty">No problem is picked.</div>'; return; }
  const want = sel;
  let p;
  try { p = await api(`/api/admin/tickets/${want}`); } catch (err) { return fail(el, err); }
  if (want !== sel) return; // (another was picked meanwhile)
  shownTicket = want;
  const b = p.began || {}, ran = b.buildSince ? (p.first - b.buildSince) / 1000 : -1;
  const began = `First seen ${full(p.first)} on build ${p.firstBuild || 'unknown'}${p.firstBuild && p.firstBuild === b.running ? ', the one running now' : ''}.`
    + (ran < 0 ? '' : ran < 3600 ? ' That build had been running for under an hour: it may have come in with that update.' : ` That build had been running for ${span(ran)} by then, so it is unlikely to have come in with the update.`)
    + (b.buildSince && !b.earlier ? ' The server has no record of an earlier build to compare with.' : '')
    + (p.builds.length > 1 ? ` Seen on ${p.builds.length} builds: ${p.builds.join(', ')}.` : '');
  el.innerHTML = `<div class="head"><h1><span class="faint mono">#${p.n}</span> ${esc(p.title)}</h1></div>
    <div class="act">${p.state === 'open' ? '<button class="btn go" data-set="fixed">Mark fixed</button><button class="btn" data-set="ignored">Ignore this kind</button>' : '<button class="btn" data-set="open">Open again</button>'}<button class="btn" id="copy">Copy report</button></div>
    <dl class="facts"><div><dt>State</dt><dd>${p.state === 'open' ? '<span class="dot bad"></span>Open' : p.state === 'fixed' ? '<span class="dot"></span>Fixed' : 'Ignored'}${p.back ? ' <span class="tag x">came back</span>' : ''}</dd></div><div><dt>Service</dt><dd>${esc(cap(p.svc) || 'Server')}</dd></div><div><dt>Happened</dt><dd>${plural(p.count, 'time')}, ${plural(p.people.length, 'person', 'people')}</dd></div><div><dt>Last</dt><dd>${esc(full(p.last))}</dd></div></dl>
    <div class="hrow"><h2>When it happened</h2><span class="sub">${p.count > p.times.length ? `the latest ${p.times.length} times` : 'each time'}, 30 days</span><span class="grow"></span>${numbersLink('tk-n')}</div><div class="tl" id="tk-c"></div>
    <p class="said"><span class="faint">What was recorded${p.op ? `, for “${esc(p.op)}”` : ''}</span><br>${esc(p.title)}${p.code ? ` <span class="faint mono">${esc(p.code)}</span>` : ''}</p>
    ${p.around.length ? `<h2>Around the latest time, for the same person</h2><ol class="steps">${p.around.map(r => `<li class="${r.kind === 'problem' ? 'fail' : ''}"><span class="faint">${esc(clock(r.at))}</span><span>${esc([cap(r.svc), r.op].filter(Boolean).join(': '))}${r.error ? `: ${esc(r.error)}` : ''}${r.text ? `: ${esc(r.text)}` : ''}${r.steps ? ` <span class="faint">[${esc(r.steps.join(', '))}]</span>` : ''}</span><span class="ms">${r.ms != null ? secs(r.ms) : ''}</span></li>`).join('')}</ol>` : ''}
    <h2>Each time it happened</h2>
    <table><thead><tr><th>Reference shown</th><th>Who</th><th>Vehicle</th><th>Its screen and browser</th><th>Page build</th><th>When</th></tr></thead><tbody>${p.times.map(t => `<tr><td class="mono">${esc(t.ref || '')}</td><td>${esc(t.name)}</td><td>${esc(vehicleText(t.vehicle)) || '<span class="faint">not known</span>'}</td><td class="muted">${t.vehicle ? esc([sizeText(t.vehicle.screen), t.vehicle.browser].filter(Boolean).join(', ')) : ''}</td><td class="mono muted">${esc((t.vehicle && t.vehicle.build) || '')}</td><td class="muted nowrap">${esc(full(t.at))}</td></tr>`).join('')}</tbody></table>
    ${p.count > p.times.length ? `<p class="muted gap">The latest ${p.times.length} of ${p.count}.</p>` : ''}
    <h2>When it began</h2><p class="read">${esc(began)}</p>
    <h2>Your notes</h2><textarea id="notes" aria-label="Notes" placeholder="What you found, what you changed">${esc(p.notes || '')}</textarea>
    <h2>Report</h2><p class="muted">Names removed.</p><pre class="bundle" id="bundle">${esc(p.bundle || '')}</pre>`;
  shownP = p; ticketChart();
  $('notes').addEventListener('change', async (e) => { try { await api(`/api/admin/tickets/${p.n}`, { notes: e.target.value }); say('Notes saved.'); } catch (err) { say(err.message); } });
  $('copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('bundle').textContent); say('Copied.'); } catch { say('Couldn’t copy. Select the text under “Report”.'); } });
}
async function setState(st) {
  if (!sel) return;
  try { await api(`/api/admin/tickets/${sel}`, { state: st }); } catch (err) { return say(err.message); }
  say(st === 'fixed' ? `#${sel} marked fixed. It opens again by itself if it happens again.` : st === 'ignored' ? `#${sel} ignored. It goes on being counted, and stays out of Open.` : `#${sel} is open again.`);
  problems();
}
function move(d) { const l = shown(), i = l.findIndex(p => p.n === sel), n = l[Math.max(0, Math.min(l.length - 1, i + d))]; if (n && n.n !== sel) { sel = n.n; draw(); const el = document.querySelector('.t[aria-selected="true"]'); if (el) el.scrollIntoView({ block: 'nearest' }); } }
$('rows').addEventListener('click', (e) => { const t = e.target.closest('.t'); if (t) { sel = Number(t.dataset.n); draw(); } });
$('detail').addEventListener('click', (e) => { const b = e.target.closest('[data-set]'); if (b) setState(b.dataset.set); });
document.querySelector('.chips').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; draw(); } });
$('find').addEventListener('input', (e) => { q = plain(e.target.value.trim()); draw(); });
document.addEventListener('keydown', (e) => {
  if (view !== 'problems' || e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = /^(INPUT|TEXTAREA)$/.test(e.target.tagName);
  if (e.key === 'Escape' && typing) { e.target.blur(); return; }
  if (typing) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || e.key === 'ArrowDown') { e.preventDefault(); move(1); }
  else if (k === 'k' || e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
  else if (k === 'f') setState('fixed');
  else if (k === 'i') setState('ignored');
  else if (e.key === '/') { e.preventDefault(); $('find').focus(); }
});

// ---- Speed --------------------------------------------------------------------------------------------------------
// How long things take to start, each row judged in words: against this server's own 30 days first, then against what
// is expected of its kind. One range mark a row on one log scale. The requests that kept people waiting under it.
let spDays = 30, spData = null;
// What is expected of each kind of thing (said once, above the table).
const expectOf = (r) => /first picture|first sound|^video start$/.test(r.op) ? 2000 : r.op === 'game start' ? 15000 : r.start === 'warm' || r.start === 'parked' ? 1000 : /^(open|start|catalogue|player ready)$/.test(r.op) ? 10000 : 2000;
function judge(r, withWeek) {
  if (r.times <= 5) return { g: 'few', ic: 'ok', t: 'too few to judge' };
  const w = withWeek && r.week && r.week.n >= 5 ? r.week.typical : null;
  if (w != null && w > r.typical * 1.3 && w - r.typical > 200) return { g: 'look', ic: 'up', t: r.typical >= 50 ? `${Math.round((w / r.typical - 1) * 100)}% slower this week` : `slower this week: ${secs(w)}` };
  if (r.typical > r.expect) return { g: 'look', ic: 'up', t: `usually over ${secs(r.expect)}` };
  if (r.most > r.expect * 2) return { g: 'look', ic: 'up', t: `one in ten over ${secs(r.most)}` };
  if (w != null && w < r.typical * 0.75 && r.typical - w > 100) return { g: 'fine', ic: 'good', t: `${Math.round((1 - w / r.typical) * 100)}% faster this week` };
  return { g: 'fine', ic: 'ok', t: 'as expected' };
}
const msText = (v) => v < 10 ? 'under 10 ms' : secs(v);
async function speed() {
  const el = $('speed-in');
  try { spData = await api(`/api/admin/speed?days=${spDays}&tz=${TZ}`); } catch (err) { return fail(el, err); }
  NAMES = spData.names || NAMES;
  drawSpeed();
}
function drawSpeed() {
  const el = $('speed-in'), d = spData, week = d.days === 30, t = d.tiles;
  const rows = d.list.map(r => ({ ...r, expect: expectOf(r) })).map(r => ({ r, j: judge(r, week) })).sort((a, b) => b.r.typical - a.r.typical);
  const GROUPS = [['look', 'Needs a look'], ['fine', 'As expected'], ['few', 'Too few times to judge']];
  const tile = (label, f, dline) => `<div class="tile"><div class="l">${label}</div><div class="v">${f}</div><div class="d">${dline}</div><div class="tk"></div></div>`;
  const s = t.slow, before = s.before == null ? `${d.days} days` : Math.abs(s.share - s.before) < 0.001 ? `the same as the ${d.days} days before` : `${s.share < s.before ? 'down' : 'up'} from ${(s.before * 100).toFixed(1)}% the ${d.days} days before`;
  const nameOf = (r) => r.svc === 'browser' && r.op === 'start' ? ['A hidden browser starting', ''] : [svcName(r.svc), OPS[r.op] || r.op];
  let body = '';
  for (const [g, title] of GROUPS) {
    const list = rows.filter(x => x.j.g === g); if (!list.length) continue;
    body += `<tr class="grp"><td colspan="9"><b>${title}</b> ${list.length}</td></tr>`;
    body += list.map(({ r, j }) => { const [a, b] = nameOf(r), i = rows.findIndex(x => x.r === r); return `<tr class="row ${g === 'few' ? 'few' : ''}" tabindex="0" data-i="${i}"><td><b>${esc(a)}</b>${b ? `, ${esc(b)}` : ''}</td><td class="muted">${esc(STARTED[r.start] || '')}</td><td class="r">${r.times.toLocaleString()}</td>
      <td class="rng"><div class="rm"></div></td><td class="r num">${msText(r.typical)}</td><td class="r num">${msText(r.most)}</td><td class="r num">${msText(r.slowest)}</td><td class="r num">${week && r.week ? msText(r.week.typical) : ''}</td>
      <td class="judge"><i class="ic ${j.ic}"></i>${esc(j.t)}</td></tr>`; }).join('');
  }
  const slow = d.requests;
  el.innerHTML = `<div class="bar flat"><h1>Speed</h1><span class="grow"></span><div class="chips range" role="group" aria-label="Range">${[7, 30].map(n => `<button data-sd="${n}" aria-pressed="${n === d.days}">${n} days</button>`).join('')}</div></div>
    <div class="tiles three" id="sp-t">
      ${tile('A video’s first picture', t.first ? secs(t.first.typical) : '—', t.first ? `usually; nine in ten under ${secs(t.first.most)}` : 'nothing timed yet')}
      ${tile('A service opening, its browser starting', t.cold ? secs(t.cold.typical) : '—', t.cold ? `usually; nine in ten under ${secs(t.cold.most)}` : 'nothing timed yet')}
      ${tile('Requests that took 3 s or more', s.n ? `${(s.share * 100).toFixed(1)}%<small>${s.slow.toLocaleString()} of ${s.n.toLocaleString()}</small>` : '—', s.n ? esc(before) : 'nothing asked yet')}
    </div>
    <div class="hrow"><h2>How long things take to start</h2><span class="sub">${week ? 'compared with this server’s own last 30 days' : 'the last 7 days'}</span><span class="grow"></span>${rows.length ? '<button class="link" id="sp-nums">Numbers</button>' : ''}</div>
    ${rows.length ? `<p class="expect">Expected: a first picture or sound under 2 s; a service opening under 10 s when its browser has to start, under 1 s when it is ready; a game under 15 s.</p>
    <div class="legend"><span><svg width="44" height="12" aria-hidden="true"><rect x="0" y="0" width="44" height="12" rx="3" fill="#18181c"/><rect x="8" y="3" width="20" height="6" rx="3" fill="#2370cd"/><circle cx="8" cy="6" r="4" fill="#6aabf1" stroke="#0b0b0c" stroke-width="2"/><line x1="28" x2="40" y1="6.5" y2="6.5" stroke="#6f6f76"/><line x1="40.5" x2="40.5" y1="2" y2="11" stroke="#a3a3aa" stroke-width="1.5"/></svg>usually, nine in ten under, slowest</span>
      ${week ? '<span><svg width="10" height="8" aria-hidden="true"><path d="M1,0h8l-4,6z" fill="#F5F5F7"/></svg>usually, this week</span>' : ''}<span><i class="zone"></i>expected</span><span class="faint">each step ten times the one before</span></div>
    <table class="speedt" id="sp-st"><thead><tr><th>What</th><th>Started with</th><th class="r">Times</th><th class="rng"><div id="sp-axis"></div></th><th class="r num">Usually</th><th class="r num">Nine in ten under</th><th class="r num">Slowest</th><th class="r num">${week ? 'This week' : ''}</th><th>Judgement</th></tr></thead><tbody>${body}</tbody></table>`
    : '<p class="ok-line">Nothing has been timed yet. Timings begin with the next video, song or game that starts.</p>'}
    <div class="hrow"><h2>Requests that kept people waiting</h2><span class="sub">time until the server began to answer</span><span class="grow"></span>${numbersLink('sp-qn')}</div>
    <div class="legend"><span><i class="sw-warn"></i>3 s or more</span><span><i class="sw-bad"></i>failed</span><span><svg width="10" height="12" aria-hidden="true"><line x1="5" x2="5" y1="0" y2="12" stroke="#55555d"/></svg>a build began</span></div>
    <div id="sp-q"></div>
    ${slow.length ? `<div class="legend gap2"><span class="faint">How long they took:</span>${BANDS.map((b, i) => `<span><i class="sw-r${i}"></i>${b}</span>`).join('')}</div>
    <table class="wide reqt"><thead><tr><th>Service</th><th>What was asked</th><th class="r">Times</th><th>How long they took</th><th class="r">3 s or more</th><th class="r">Failed</th><th class="r">Longest</th><th class="r">People</th></tr></thead><tbody>${slow.map((r, i) => {
      const share = r.n ? r.slow / r.n : 0;
      return `<tr class="row"><td>${esc(svcName(r.svc))}</td><td>${asked(r.op)}</td><td class="r">${r.n.toLocaleString()}</td><td class="bands"><div id="sp-b${i}"></div></td>
        <td class="r judge">${share >= 0.25 && r.n > 5 ? '<i class="ic up"></i>' : ''}${r.slow.toLocaleString()} <span class="faint">${r.n ? pct(share) : ''}</span></td><td class="r">${r.failed || '<span class="faint">0</span>'}</td><td class="r">${secs(r.max)}</td><td class="r">${r.people}</td></tr>`; }).join('')}</tbody></table>`
    : '<p class="ok-line gap">No request took 3 s or more or failed.</p>'}`;
  redraw = () => speedCharts(rows, week);
  redraw();
  const nb = $('sp-nums'); if (nb) nb.onclick = () => { const st = $('sp-st'); st.classList.toggle('nums'); nb.textContent = st.classList.contains('nums') ? 'Range marks' : 'Numbers'; if (!st.classList.contains('nums')) speedCharts(rows, week); };
}
function speedCharts(rows, week) {
  const d = spData, days = d.daily.days.map(dayDate), el = $('speed-in');
  const ax = $('sp-axis'); if (ax) rangeAxis(ax);
  el.querySelectorAll('#sp-st tr.row').forEach(tr => { const { r } = rows[Number(tr.dataset.i)]; rangeMark(tr.querySelector('.rm'), { ...r, few: r.times <= 5, week: week && r.week && r.week.n >= 5 ? r.week.typical : null }); });
  const k = el.querySelectorAll('#sp-t .tk'), title = (i) => wmd(days[i]);
  line(k[0], { values: d.daily.first, fmt: secs, name: 'usually', title, zero: false, label: 'A video’s first picture, the middle time each day' });
  line(k[1], { values: d.daily.cold, fmt: secs, name: 'usually', title, zero: false, label: 'A service opening with its browser starting, the middle time each day' });
  line(k[2], { values: d.daily.slow, fmt: (v) => `${v} requests`, name: '3 s or more', title, color: COLORS.warn, label: 'Requests that took 3 s or more, each day', note: fullNote(d.daily.full) });
  columns($('sp-q'), { days, height: 100, label: 'Requests that took 3 s or more, and failed, a day', series: [{ name: '3 s or more', color: COLORS.warn, values: d.daily.slow }, { name: 'failed', color: COLORS.bad, values: d.daily.failed }],
    fmt: (v) => String(Math.round(v)), builds: buildMarks(d.daily.days, d.builds), total: 'in all', min: 4, note: (i) => [`${d.daily.n[i].toLocaleString()} requests in all`, fullNote(d.daily.full)(i)].filter(Boolean).join('. ') });
  tableView($('sp-qn'), $('sp-q'), ['Day', 'Requests', '3 s or more', 'Failed'], days.map((x, i) => [wmd(x), d.daily.n[i].toLocaleString(), String(d.daily.slow[i]), String(d.daily.failed[i])]).reverse());
  d.requests.forEach((r, i) => { const host = $(`sp-b${i}`); if (host) bandBar(host, fiveBands(r.bands), `${svcName(r.svc)}: ${routeName(r.op) || r.op}`, `${r.n.toLocaleString()} in ${d.days} days`); });
}
// A row's numbers on hover or focus: usually, nine in ten, slowest, this week, expected, how many times, and its steps.
function speedTip(tr, cx, cy) {
  const rows = spData.list.map(r => ({ ...r, expect: expectOf(r) })).sort((a, b) => b.typical - a.typical), r = rows[Number(tr.dataset.i)]; if (!r) return;
  const week = spData.days === 30 && r.week && r.week.n >= 5, [a, b] = r.svc === 'browser' && r.op === 'start' ? ['A hidden browser starting', ''] : [svcName(r.svc), OPS[r.op] || r.op];
  showTip(cx, cy, [a, b, STARTED[r.start]].filter(Boolean).join(', '), [
    { color: '#6aabf1', value: msText(r.typical), label: 'usually' }, { color: '#2370cd', value: msText(r.most), label: 'nine in ten under' }, { color: '#a3a3aa', value: msText(r.slowest), label: 'slowest' },
    ...(week ? [{ color: COLORS.ink, value: msText(r.week.typical), label: `usually this week, ${r.week.n} times` }] : []), { value: `under ${secs(r.expect)}`, label: 'expected' }],
    `${r.times} times in ${spData.days} days${r.steps.length ? `. Steps, usually: ${r.steps.map(s => `${s.name} ${secs(s.typical)}`).join(', ')}` : ''}`);
}
$('speed-in').addEventListener('click', (e) => { const b = e.target.closest('[data-sd]'); if (b) { spDays = Number(b.dataset.sd); speed(); } });
$('speed-in').addEventListener('pointermove', (e) => { const tr = e.target.closest('#sp-st tr.row'); if (tr) speedTip(tr, e.clientX, e.clientY); });
$('speed-in').addEventListener('pointerout', (e) => { const tr = e.target.closest('#sp-st tr.row'); if (tr && !tr.contains(e.relatedTarget)) hideTip(); });
$('speed-in').addEventListener('focusin', (e) => { const tr = e.target.closest('#sp-st tr.row'); if (tr) { const b = tr.getBoundingClientRect(); speedTip(tr, b.left + Math.min(420, b.width / 2), b.top + 4); } });
$('speed-in').addEventListener('focusout', (e) => { if (e.target.closest('#sp-st tr.row')) hideTip(); });

// ---- People -------------------------------------------------------------------------------------------------------
async function people(who) {
  const el = $('people-in');
  try { if (!last) last = await api('/api/admin/today'); } catch (err) { return fail(el, err); }
  el.innerHTML = `<h1>People</h1><p class="muted">You and the friends you have switched on. Pick one for their vehicles and what went wrong for them.</p><h2>Everyone</h2>${peopleTable(last.people)}<div id="person"></div>`;
  if (!who) return;
  let p;
  try { p = await api(`/api/admin/person?who=${encodeURIComponent(who)}`); } catch (err) { return fail($('person'), err); }
  history.replaceState(null, '', `#people/${who}`);
  $('person').innerHTML = `<h2>${esc(p.name)}: vehicles and screens</h2>
    ${p.vehicles.length ? `<table class="wide"><thead><tr><th>Screen</th><th>Size</th><th>Browser</th><th>Page build</th><th>First seen</th><th>Last seen</th></tr></thead><tbody>${p.vehicles.map(v => `<tr><td>${v.online ? '<span class="dot"></span>' : ''}${esc(vehicleText(v))}</td><td title="${esc(v.screen)}">${esc(sizeText(v.screen))}</td><td>${esc(v.browser)}</td><td class="mono muted">${esc(v.build)}</td><td class="muted">${esc(when(v.first))}</td><td class="muted">${esc(full(v.seen))}</td></tr>`).join('')}</tbody></table>` : '<p class="ok-line">No screen of theirs has opened TesFlix since this was first recorded.</p>'}
    <h2>${esc(p.name)}: problems</h2>
    ${p.tickets.length ? `<table class="wide"><tbody>${p.tickets.map(t => `<tr><td class="w-time"><button class="link mono" data-open="${t.n}">#${t.n}</button></td><td>${esc(t.title)}</td><td><span class="tag">${esc(t.svc || 'server')}</span>${t.state}</td><td class="r">${plural(t.count, 'time')}</td><td class="muted nowrap">${esc(full(t.last))}</td></tr>`).join('')}</tbody></table>` : '<p class="ok-line">None recorded.</p>'}
    <h2>${esc(p.name)}: requests that were slow or failed, 30 days</h2>
    ${p.requests.length ? `<table class="wide"><thead><tr><th>Service</th><th>What was asked</th><th class="r">Times</th><th class="r">Three seconds or more</th><th class="r">Failed</th><th class="r">Longest</th></tr></thead><tbody>${p.requests.map(r => `<tr><td>${esc(svcName(r.svc))}</td><td>${asked(r.op)}</td><td class="r">${r.n}</td><td class="r">${r.slow}</td><td class="r">${r.failed}</td><td class="r">${secs(r.max)}</td></tr>`).join('')}</tbody></table>` : '<p class="ok-line">None.</p>'}
    ${p.refusals.length ? `<h2>${esc(p.name)}: asked for and refused</h2><table class="wide"><tbody>${p.refusals.map(r => `<tr><td>${asked(r.op)}</td><td class="r">${plural(r.n, 'time')}</td><td class="muted">${esc(when(r.last))}</td></tr>`).join('')}</tbody></table>` : ''}`;
  $('person').scrollIntoView({ block: 'start' });
}

// ---- Access -------------------------------------------------------------------------------------------------------
// Who may sign in besides the owner (the people the Plex server is shared with, the invited only, or anyone with a Plex
// account), whether they wait to be let in, the invites and the mail server that sends them, and the Live TV providers
// everyone gets. The one view that sets things: each change is saved as it is made and the view drawn again from what
// the server answers, except the mail server's form, which is saved with its button.
const IC = {
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"></circle><path d="M11 12l9-9M16 7l3 3"></path></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"></rect><path d="M4 8l8 5.5L20 8"></path></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"></path></svg>',
  gauge: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16a8 8 0 1116 0"></path><path d="M12 16l4-5"></path></svg>',
  plex: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="3"></rect><path d="M10 8.5l4.5 2.5-4.5 2.5z"></path><path d="M8 21h8"></path></svg>',
  ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4z"></path><path d="M12 8v5M9.5 10.5h5"></path></svg>',
  box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8l8-4 8 4v8l-8 4-8-4z"></path><path d="M4 8l8 4 8-4M12 12v8"></path></svg>',
  brush: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><circle cx="8.5" cy="10" r="1"></circle><circle cx="12" cy="7.5" r="1"></circle><circle cx="15.5" cy="10" r="1"></circle><path d="M12 21c-1.4 0-2-.9-2-1.9 0-1 1-1.4 1-2.6"></path></svg>',
  tv: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="12" rx="2.5"></rect><path d="M8 3l4 4 4-4"></path></svg>',
};
const MODES = [
  ['plex', 'Plex sharing', 'People you share your Plex server with. How TesFlix has always worked.'],
  ['invite', 'Private', 'Only people you invite, and the ones already switched on. Nobody new gets in without an invite.'],
  ['open', 'Open', 'Anyone with a Plex account who has your address. Best with a stream limit set on the server.'],
];
const INV_STATE = { accepted: ['good', 'Accepted'], sent: ['info', 'Sent'], ready: ['', 'Not sent'], failed: ['bad', 'Didn’t send'], expired: ['warn', 'Expired'], revoked: ['', 'Revoked'] };
const SECURE = [['starttls', 'STARTTLS'], ['tls', 'TLS'], ['none', 'None']];
const INV_ORDER = ['failed', 'ready', 'sent', 'accepted', 'expired', 'revoked']; // (what wants the owner first)
const KIND = { xtream: 'Provider login', m3u: 'Playlist', streams: 'Stream links' };
let ax = null, axLink = null, axMail = null, axSaid = null;
let axTvOpen = new Set(), axTvGroups = {}, axBrand = null, axBrandSaid = null, axLimOpen = new Set();
// Limits: a choice is a value, '' for "as everyone" (or as the server), 0 for no limit.
const STREAM_OPTS = [1, 2, 3, 4, 6, 8], GB_OPTS = [5, 10, 25, 50, 100, 250, 500];
const gbText = (b) => b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e10 ? 0 : 1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b > 0 ? 'under 1 MB' : '0';
const pick = (id, cur, opts, first, none, unit, attrs = '') => `<select class="in sel" id="${id}" ${attrs}>${first ? `<option value=""${cur === undefined || cur === null ? ' selected' : ''}>${esc(first)}</option>` : ''}${[...new Set([...opts, ...(cur > 0 ? [cur] : [])])].sort((a, b) => a - b).map(v => `<option value="${v}"${cur === v ? ' selected' : ''}>${v}${unit}</option>`).join('')}${none ? `<option value="0"${cur === 0 ? ' selected' : ''}>${esc(none)}</option>` : ''}</select>`;
const heightPick = (id, cur, first, attrs = '') => `<select class="in sel" id="${id}" ${attrs}><option value=""${cur ? '' : ' selected'}>${esc(first)}</option>${(ax.heights || [2160, 1440, 1080, 720, 480, 360]).map(h => `<option value="${h}"${cur === h ? ' selected' : ''}>${h}p</option>`).join('')}</select>`;
const SWATCHES = ['#4c9dff', '#7c5cff', '#ff5a36', '#ff2d55', '#ffb020', '#30d158', '#14b8a6', '#f5f5f7'];
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
const inkOn = (hex) => { const n = parseInt(String(hex).slice(1), 16), lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) > 0.4 ? '#050506' : '#ffffff'; };
const initial = (s) => (String(s || '?').trim()[0] || '?').toUpperCase();
const sayBad = (t) => { say(t); $('toast').classList.add('bad'); setTimeout(() => $('toast').classList.remove('bad'), 2600); };
async function accessView() {
  const el = $('access-in');
  try { ax = await api('/api/admin/access'); } catch (err) { return fail(el, err); }
  if (ax.guest && ax.guest.slow) setTimeout(() => { if (view === 'access' && ax && ax.guest && ax.guest.slow) accessView(); }, 5000); // (Plex was slow: asked again by itself)
  drawAccess();
}
function inviteRow(i) {
  const [cls, word] = INV_STATE[i.state] || ['', i.state], gone = i.state === 'revoked' || i.state === 'expired';
  const day = (at) => sameDay(at, Date.now()) ? 'today' : date(at);
  const whenLine = i.state === 'accepted' ? `${i.account ? `As ${esc(i.account)} · ` : ''}${esc(day(i.acceptedAt))}` : i.state === 'failed' ? esc(i.sendError) : i.state === 'sent' ? `Sent ${esc(day(i.sentAt))} · link good until ${esc(date(i.expiresAt))}`
    : i.state === 'ready' ? `Made ${esc(day(i.createdAt))} · link good until ${esc(date(i.expiresAt))}` : i.state === 'expired' ? 'Link too old. Send it again for a new one.' : 'Taken back';
  const acts = i.state === 'revoked' ? `<button class="b sm quiet" data-inv-remove="${esc(i.id)}">Remove</button>`
    : i.state === 'accepted' ? `<button class="b sm quiet danger" data-inv-revoke="${esc(i.id)}" data-name="${esc(i.name || i.email)}">Revoke</button>`
    : `<button class="b sm" data-inv-send="${esc(i.id)}"${ax.smtp.ready ? '' : ' disabled title="Set up the mail server first"'}>${i.sentAt ? 'Send again' : 'Send'}</button><button class="b sm quiet" data-inv-link="${esc(i.id)}">Copy link</button><button class="b sm quiet danger" data-inv-revoke="${esc(i.id)}" data-name="${esc(i.name || i.email)}">Revoke</button>`;
  return `<div class="inv ${gone ? 'off' : ''}"><span class="av">${esc(initial(i.name || i.email))}</span><span class="who"><b>${esc(i.name || i.email)}</b><span>${i.name ? esc(i.email) : 'No name given'}</span></span>
    <span class="state ${cls}">${word}</span><span class="when ${i.state === 'failed' ? 'bad' : ''}">${whenLine}</span><span class="acts">${acts}</span></div>`;
}
function drawAccess() {
  const el = $('access-in'), d = ax, m = axMail || d.smtp;
  const live = d.invites.filter(i => i.state !== 'revoked'), accepted = d.invites.filter(i => i.state === 'accepted').length, pending = d.invites.filter(i => ['sent', 'ready', 'failed'].includes(i.state)).length;
  $('n-access').textContent = (d.waiting || 0) + d.requests.list.filter(r => r.state === 'waiting' || r.state === 'failed').length || '';
  const modeName = (MODES.find(x => x[0] === d.mode) || MODES[0])[1];
  el.innerHTML = `<div class="ax">
    <div class="ax-head"><div><h1>Access</h1><p class="muted">Who may sign in besides you, the invites you have sent, and what everyone on this server gets.</p></div>
      <div class="ax-sum"><span><b>${esc(modeName)}</b> sign-in</span><span><b>${accepted}</b> accepted</span><span><b>${pending}</b> pending</span>${d.waiting ? `<span><b>${d.waiting}</b> waiting to be let in</span>` : ''}</div></div>

    <div class="panel"><header><span class="ico">${IC.key}</span><h2>Who may sign in</h2><span class="grow"></span></header><p class="sub">Everyone signs in with their own Plex account and their own services. Only you use yours.</p>
      <div class="body"><div class="modes" role="radiogroup" aria-label="Who may sign in">${MODES.map(([id, name, text]) => `<button class="mode" role="radio" aria-checked="${d.mode === id}" data-mode="${id}"><span class="top"><b>${name}</b><span class="radio"></span></span><span class="d">${text}</span></button>`).join('')}</div>
        <label class="opt"><span class="grow"><b>Let people in at once</b><span class="d">${d.mode === 'invite' ? 'On a private server everyone who gets in was invited or switched on by you, so nobody waits.' : 'Off, a new person waits until you approve them in TesFlix: Settings → People.'}</span></span>
          <input type="checkbox" class="sw" id="ax-auto" ${d.autoApprove || d.mode === 'invite' ? 'checked' : ''} ${d.mode === 'invite' ? 'disabled' : ''} aria-label="Let people in at once"></label>
        ${d.mode === 'open' ? '<p class="hintline">Open means anyone who learns your address can use this server’s processor, memory and upload. Set <code>MAX_STREAMS</code> and <code>FRIEND_STREAMS</code> on the container, and switch people off in Settings → People.</p>' : ''}
        ${d.mode === 'plex' && !d.plex ? '<p class="hintline">No Plex server is linked here, so there is nobody it is shared with. Invite people, or choose Private or Open.</p>' : ''}</div></div>

    <div class="panel"><header><span class="ico">${IC.send}</span><h2>Invites</h2><span class="grow"></span><span class="state ${d.smtp.ready ? 'good' : 'warn'}">${d.smtp.ready ? 'Mail ready' : 'Mail not set up'}</span></header>
      <p class="sub">An invite lets one person in, in any mode, without sharing your Plex server with them. They accept it with their Plex account and never wait.</p>
      <div class="body"><form class="inv-new" id="ax-new" novalidate>
          <label class="f"><span>Name <i>optional</i></span><input class="in" id="ax-name" maxlength="60" autocomplete="off" placeholder="Alex"></label>
          <label class="f"><span>Email</span><input class="in" id="ax-email" type="email" maxlength="254" autocomplete="off" placeholder="alex@example.com" required></label>
          <button class="b pri" type="submit" id="ax-send"${d.smtp.ready ? '' : ' disabled title="Set up the mail server below first"'}>Send invite</button>
          <button class="b" type="button" id="ax-make">Make a link</button></form>
        ${axLink ? `<div class="linkbox"><input class="in" id="ax-linkbox" readonly value="${esc(axLink.link)}" aria-label="The invite’s link"><button class="b pri" id="ax-copy">Copy</button></div><p class="linknote">For ${esc(axLink.for)}. Shown once: copy it now and pass it on yourself. It works for 14 days and for one Plex account.</p>` : ''}
        ${d.addressSet ? '' : `<p class="hintline plain">Links in invites point to <code>${esc(d.address)}</code>, the address you are using now. Set <code>PUBLIC_URL</code> on the container to fix it.</p>`}
        <div class="inv-list">${live.length || d.invites.length ? [...d.invites].sort((x, y) => INV_ORDER.indexOf(x.state) - INV_ORDER.indexOf(y.state) || y.createdAt - x.createdAt).map(inviteRow).join('') : '<div class="empty"><b>No invites yet</b>Send the first one above.</div>'}</div></div></div>

    <div class="panel"><header><span class="ico">${IC.mail}</span><h2>Mail server</h2><span class="grow"></span><span class="state ${d.smtp.ready ? 'good' : ''}">${d.smtp.ready ? `Sends as ${esc(d.smtp.from)}` : 'Not set up'}</span></header>
      <p class="sub">The SMTP server invites are sent through: your mail provider’s, or a relay of your own. The password is kept on this server and never shown again.</p>
      <div class="body"><form id="ax-mail" novalidate><div class="fields">
          <label class="f c5"><span>Host</span><input class="in" id="sm-host" value="${esc(m.host)}" placeholder="smtp.example.com" autocomplete="off" spellcheck="false"></label>
          <label class="f c2"><span>Port</span><input class="in" id="sm-port" value="${esc(m.port)}" inputmode="numeric" maxlength="5" autocomplete="off"></label>
          <div class="f c5"><span>Security</span><div class="seg" role="group" aria-label="Security">${SECURE.map(([id, name]) => `<button type="button" data-sec="${id}" aria-pressed="${m.secure === id}">${name}</button>`).join('')}</div></div>
          <label class="f c6"><span>User name <i>empty for a relay that needs none</i></span><input class="in" id="sm-user" value="${esc(m.user)}" autocomplete="off" spellcheck="false"></label>
          <label class="f c6"><span>Password</span><input class="in" id="sm-pass" type="password" autocomplete="new-password" placeholder="${d.smtp.hasPass ? 'Saved. Type to replace it' : ''}"></label>
          <label class="f c4"><span>From address</span><input class="in" id="sm-from" type="email" value="${esc(m.from)}" placeholder="tesflix@example.com" autocomplete="off" spellcheck="false"></label>
          <label class="f c4"><span>From name</span><input class="in" id="sm-name" value="${esc(m.fromName)}" maxlength="60" autocomplete="off"></label>
          <label class="f c4"><span>Reply to <i>optional</i></span><input class="in" id="sm-reply" type="email" value="${esc(m.replyTo)}" autocomplete="off" spellcheck="false"></label></div>
        <div class="row-end"><button class="b pri" type="submit" id="sm-save">Save</button><span class="said ${axSaid ? axSaid.cls : ''}" id="sm-said" role="status">${axSaid ? esc(axSaid.text) : ''}</span><span class="grow"></span>
          <input class="in" id="sm-to" type="email" placeholder="Send a test to…" aria-label="Send a test to" autocomplete="off"${d.smtp.ready ? '' : ' disabled'}><button class="b" type="button" id="sm-test"${d.smtp.ready ? '' : ' disabled'}>Send a test</button></div></form></div></div>

    ${guestPanel(d)}
    ${requestsPanel(d)}
    ${limitsPanel(d)}
    ${tvPanel(d)}
    ${brandPanel(d)}
    ${backupPanel(d)}</div>`;
  widths(el);
  paintBrand(el);
  wireAccess(el);
  wireMore(el);
}
// Plex for guests: the one Plex account everyone with no share of the owner's server watches it through (lib/plex.js on
// the server). Each such person's watch history is their own, kept by TesFlix; Plex is told nothing.
let axGuestWait = null; // a Plex sign-in for a second account is under way: {timer, until}
function guestPanel(d) {
  const g = d.guest || { on: false }, libs = g.libs, all = !libs;
  const state = !g.on ? ['', 'Off'] : g.ended ? ['bad', 'Signed out by Plex'] : g.slow ? ['', 'Checking…'] : g.reaches ? ['good', `On${g.user ? ` · ${g.user}` : ''}`] : ['warn', 'Can’t see your server'];
  const body = axGuestWait ? `<div class="guest-wait"><span class="spin" aria-hidden="true"></span><span class="grow"><b>Waiting for Plex…</b><span class="d">Sign in to the account for guests in the tab that opened. This page carries on by itself.</span></span><button class="b" id="gp-cancel">Cancel</button></div>`
    : !g.on ? `<div class="modes two"><button class="mode" id="gp-other"><span class="top"><b>A second Plex account</b><span class="tagline">Recommended</span></span><span class="d">Share only the libraries you choose with it in Plex, then sign it in here. Guests see those and nothing else.</span></button>
        <button class="mode" id="gp-own"${d.plex ? '' : ' disabled'}><span class="top"><b>My own Plex account</b></span><span class="d">${d.plex ? 'Nothing to set up. You then choose here which of your libraries guests see.' : 'Link your own Plex first, in TesFlix: Settings → Sources.'}</span></button></div>`
    : `<div class="opt"><span class="grow"><b>${g.own ? 'Your own Plex account' : esc(g.user || 'A second Plex account')}</b><span class="d">${g.ended ? 'Plex ended this sign-in. Sign the account in again.' : g.slow ? 'Plex is slow to answer. Open this view again in a moment.' : g.reaches ? 'Guests watch your Plex server through it, each with their own watch history.' : 'This account can’t see your Plex server. In Plex, share libraries with it, then open this view again.'}</span></span>
        <button class="b sm" id="gp-other">${g.own ? 'Use another account' : 'Sign in again'}</button><button class="b sm quiet danger" id="gp-off">Turn off</button></div>
      ${g.reaches && g.libraries.length ? `<div class="tv-sub flat"><span class="lbl">Libraries guests see</span><div class="picks"><button type="button" class="chip" data-gplib="" aria-pressed="${all}">All it has</button>${g.libraries.map(l => `<button type="button" class="chip" data-gplib="${esc(l.key)}" aria-pressed="${!all && libs.includes(l.key)}">${esc(l.title)}</button>`).join('')}</div></div>` : ''}`;
  return `<div class="panel"><header><span class="ico">${IC.plex}</span><h2>Plex for guests</h2><span class="grow"></span><span class="state ${state[0]}">${esc(state[1])}</span></header>
    <p class="sub">Everyone who has a place here but no share of your Plex server watches it through one Plex account you choose. People you do share your server with keep their own Plex view, as before.</p>
    <div class="body">${body}
      <p class="hintline plain">Each guest’s watch history, where they left off and their Continue Watching are their own, kept by TesFlix. Plex is told nothing, so nobody’s history mixes with anyone else’s or with the account’s. Plex’s terms are written for one person an account: sharing one is at your own risk.</p></div></div>`;
}
// Requests: titles people ask for from the search page, and Overseerr to hand them on to (lib/requests.js on the server).
const RQ_STATE = { waiting: ['warn', 'Waiting for you'], failed: ['bad', 'Didn’t reach Overseerr'], sent: ['info', 'On its way'], available: ['good', 'In the library'], declined: ['', 'Declined'] };
let axSeerr = null, axSeerrSaid = null, axBackup = null; // (what is typed into Overseerr's fields; what the last test said; a backup read and waiting to be put back)
function requestsPanel(d) {
  const q = d.requests, o = axSeerr || { url: q.overseerr.url }, wait = q.list.filter(r => r.state === 'waiting' || r.state === 'failed').length;
  const row = (r) => {
    const [cls, word] = RQ_STATE[r.state] || ['', r.state], open = r.state === 'waiting' || r.state === 'failed';
    const acts = open ? `<button class="b sm pri" data-rq="${esc(r.id)}" data-act="approve">${r.tmdb && q.overseerr.ready ? 'Send to Overseerr' : 'Approve'}</button><button class="b sm quiet danger" data-rq="${esc(r.id)}" data-act="decline">Decline</button>`
      : `${r.state === 'sent' ? `<button class="b sm quiet" data-rq="${esc(r.id)}" data-act="available">Mark as here</button>` : ''}<button class="b sm quiet" data-rq="${esc(r.id)}" data-act="remove">Remove</button>`;
    return `<div class="inv rq"><span class="av">${esc(initial(r.title))}</span><span class="who"><b>${esc(r.title)}${r.year ? ` <i class="yr">${r.year}</i>` : ''}</b><span>${esc([r.mediaType === 'tv' ? 'Show' : r.mediaType === 'movie' ? 'Film' : 'In their words', `asked by ${r.who || 'someone'}`, when(r.at)].filter(Boolean).join(' · '))}</span></span>
      <span class="state ${cls}">${word}</span><span class="when ${r.state === 'failed' ? 'bad' : ''}">${esc(r.state === 'failed' ? r.error : r.note || '')}</span><span class="acts">${acts}</span></div>`;
  };
  return `<div class="panel"><header><span class="ico">${IC.ask}</span><h2>Requests</h2><span class="grow"></span><span class="state ${!q.on ? '' : wait ? 'warn' : 'good'}">${!q.on ? 'Off' : wait ? `${wait} waiting` : 'On'}</span></header>
    <p class="sub">Let people ask for a film or show that isn’t in your library, from the search page. You see every request here, and can hand them to Overseerr.</p>
    <div class="body"><label class="opt"><span class="grow"><b>People may ask for titles</b><span class="d">Under their search results: “Not in the library? Ask for it.”</span></span><input type="checkbox" class="sw" id="rq-on" ${q.on ? 'checked' : ''} aria-label="People may ask for titles"></label>
      <label class="opt"><span class="grow"><b>Send requests to Overseerr at once</b><span class="d">${q.overseerr.ready ? 'Off, each waits here for you to approve it.' : 'Set Overseerr up below first.'}</span></span><input type="checkbox" class="sw" id="rq-auto" ${q.auto && q.overseerr.ready ? 'checked' : ''} ${q.overseerr.ready ? '' : 'disabled'} aria-label="Send requests to Overseerr at once"></label>
      <form id="rq-seerr" class="gap14" novalidate><div class="fields"><label class="f c6"><span>Overseerr’s address</span><input class="in" id="os-url" value="${esc(o.url)}" placeholder="http://192.168.1.10:5055" autocomplete="off" spellcheck="false"></label>
          <label class="f c6"><span>API key <i>Overseerr: Settings → General</i></span><input class="in" id="os-key" type="password" autocomplete="new-password" placeholder="${q.overseerr.hasKey ? 'Saved. Type to replace it' : ''}"></label></div>
        <div class="row-end"><button class="b pri" type="submit">Save</button><button class="b" type="button" id="os-test"${q.overseerr.ready ? '' : ' disabled'}>Test</button><span class="said ${axSeerrSaid ? axSeerrSaid.cls : ''}" id="os-said" role="status">${axSeerrSaid ? esc(axSeerrSaid.text) : ''}</span></div></form>
      <div class="inv-list">${q.list.length ? q.list.map(row).join('') : `<div class="empty"><b>No requests yet</b>${q.on ? 'They show up here as people ask.' : 'Switch requests on above.'}</div>`}</div>
      ${q.overseerr.ready ? '' : '<p class="hintline plain">Without Overseerr, people ask in their own words (a title and a note) and you see to each one yourself.</p>'}</div></div>`;
}
// Backup: the whole server as one file, and putting one back (lib/backup.js on the server).
function backupPanel() {
  const b = axBackup;
  return `<div class="panel"><header><span class="ico">${IC.box}</span><h2>Backup</h2><span class="grow"></span></header>
    <p class="sub">Everything this server keeps, in one file: sources and sign-ins, people, invites, limits, branding and each guest’s watch history. For moving to another machine, or coming back from a mistake.</p>
    <div class="body"><div class="fields"><label class="f c6"><span>Passphrase <i>optional: seals the file</i></span><input class="in" id="bk-pass" type="password" autocomplete="new-password" placeholder="At least 8 characters"></label>
        <div class="f c6"><span>&nbsp;</span><div class="row-btns"><button class="b pri" id="bk-make">Download a backup</button><input type="file" id="bk-file" accept=".json,application/json" hidden><button class="b" id="bk-pick">Restore from a file…</button></div></div></div>
      ${b ? `<div class="restore"><b>${b.error ? 'That file can’t be restored' : `Backup from ${esc(full(b.at))}`}</b>
        ${b.error ? `<p class="said bad">${esc(b.error)}</p>${b.needsPass ? '<p class="d">Type its passphrase above, then choose the file again.</p>' : ''}`
          : `<p class="d">${esc([b.version ? `TesFlix ${b.version}` : '', b.owner ? `owner ${b.owner}` : '', plural(b.sources, 'source'), plural(b.people, 'person', 'people'), plural(b.invites, 'invite'), plural(b.histories, 'watch history', 'watch histories'), b.logo ? 'a logo' : ''].filter(Boolean).join(' · '))}</p>
          <p class="hintline">Restoring replaces everything on this server with this backup, then starts the server again. You may have to sign in again. What is here now is kept beside it in <code>/config</code>.</p>
          <div class="row-end"><button class="b pri danger-fill" id="bk-restore">Replace this server with it</button><button class="b quiet" id="bk-cancel">Cancel</button></div>`}</div>` : ''}
      <p class="hintline plain">A backup holds every sign-in on this server, so keep it as private as <code>/config</code>. Sealed with a passphrase, it opens for nobody without it.</p></div></div>`;
}
// Limits: one line for everyone, and a line of their own for anyone it should differ for (lib/limits.js on the server).
function limitsPanel(d) {
  const L = d.limits, sv = L.server, own = d.people.filter(p => Object.keys(p.set).length).length;
  const person = (p) => {
    const open = axLimOpen.has(p.uid), cap = p.bytes, share = cap ? Math.min(100, p.used / cap * 100) : 0, over = cap && p.used >= cap;
    const line = [p.streams ? `${p.streams} at once` : 'no limit at once', p.height ? `${p.height}p` : 'any picture', cap ? `${gbText(cap)} a month` : 'no data limit'].join(' · ');
    return `<div class="lim ${p.on ? '' : 'off'}"><span class="av">${esc(initial(p.name))}</span><span class="who"><b>${esc(p.name)}</b><span>${esc(line)}${Object.keys(p.set).length ? ' <i class="own">own limits</i>' : ''}</span></span>
      <span class="use"><span class="meter ${over ? 'over' : ''}"><i data-w="${share.toFixed(1)}"></i></span><span>${esc(gbText(p.used))}${cap ? ` of ${esc(gbText(cap))}` : ' this month'}</span></span>
      <span class="acts"><button class="b sm ${open ? '' : 'quiet'}" data-lim-open="${esc(p.uid)}" aria-expanded="${open}">${open ? 'Done' : 'Change'}</button></span>
      ${open ? `<div class="lim-edit"><label class="f"><span>Videos at once</span>${pick(`lp-s-${p.uid}`, p.set.streams, STREAM_OPTS, 'As everyone', 'No limit', '', `data-lim="${esc(p.uid)}" data-k="streams"`)}</label>
        <label class="f"><span>Best picture</span>${heightPick(`lp-h-${p.uid}`, p.set.height, 'As everyone', `data-lim="${esc(p.uid)}" data-k="height"`)}</label>
        <label class="f"><span>Data a month</span>${pick(`lp-g-${p.uid}`, p.set.gb, GB_OPTS, 'As everyone', 'No limit', ' GB', `data-lim="${esc(p.uid)}" data-k="gb"`)}</label></div>` : ''}</div>`;
  };
  return `<div class="panel"><header><span class="ico">${IC.gauge}</span><h2>Limits</h2><span class="grow"></span><span class="state ${own ? 'info' : ''}">${own ? `${plural(own, 'person', 'people')} with their own` : 'Same for everyone'}</span></header>
    <p class="sub">How much each person may use. A change holds from the next video on, with no restart. You have no limit but the server’s.</p>
    <div class="body"><div class="fields">
        <label class="f c3"><span>Whole server, at once</span>${pick('lim-total', L.total, [2, 4, 6, 8, 12, 16], `Server setting (${sv.total || 'no limit'})`, 'No limit', ' videos', 'data-all="total"')}</label>
        <label class="f c3"><span>Each person, at once</span>${pick('lim-streams', L.everyone.streams, STREAM_OPTS, `Server setting (${sv.streams || 'no limit'})`, 'No limit', '', 'data-all="streams"')}</label>
        <label class="f c3"><span>Best picture</span>${heightPick('lim-height', L.everyone.height, `Server setting (${sv.height ? `${sv.height}p` : 'no limit'})`, 'data-all="height"')}</label>
        <label class="f c3"><span>Data a month</span>${pick('lim-gb', L.everyone.gb || undefined, GB_OPTS, 'No limit', '', ' GB', 'data-all="gb"')}</label></div>
      <div class="inv-list lim-list">${d.people.length ? d.people.map(person).join('') : '<div class="empty"><b>Nobody else yet</b>People show up here once they are let in, each with what they have used this month.</div>'}</div>
      <p class="hintline plain">The picture’s size holds for Plex, Jellyfin, Live TV and YouTube. Out of data, a person can still browse; nothing new plays until the 1st.</p></div></div>`;
}
// Live TV: each of the owner's sources for nobody else, everyone, or the people chosen; all of it or some channel groups.
function tvPanel(d) {
  const shared = d.tv.filter(t => t.share !== 'none').length, on = d.people.filter(p => p.on);
  const card = (t) => {
    const open = axTvOpen.has(t.id), groups = axTvGroups[t.id], some = t.groups.length;
    return `<div class="tv-card"><div class="tv-top"><span class="grow"><b>${esc(t.name)}</b><span class="d">${esc([KIND[t.kind] || 'Live TV', t.channels != null ? plural(t.channels, 'channel') : ''].filter(Boolean).join(' · '))}</span></span>
        <div class="seg tv-seg" role="group" aria-label="Share ${esc(t.name)} with">${[['none', 'Only me'], ['all', 'Everyone'], ['people', 'Chosen people']].map(([v, n]) => `<button type="button" data-tvshare="${esc(t.id)}" data-v="${v}" aria-pressed="${t.share === v}">${n}</button>`).join('')}</div></div>
      ${t.share === 'people' ? `<div class="tv-sub"><span class="lbl">Who gets it</span>${on.length ? `<div class="picks">${on.map(p => `<button type="button" class="chip" data-tvp="${esc(t.id)}" data-uid="${esc(p.uid)}" aria-pressed="${t.people.includes(p.uid)}">${esc(p.name)}</button>`).join('')}</div>` : '<p class="muted">Nobody else is let in yet. People show up here once they are.</p>'}</div>` : ''}
      ${t.share !== 'none' ? `<div class="tv-sub"><span class="lbl">What they get</span><div class="picks"><button type="button" class="chip" data-tvall="${esc(t.id)}" aria-pressed="${!some}">All of it</button><button type="button" class="chip" data-tvopen="${esc(t.id)}" aria-pressed="${!!some}" aria-expanded="${open}">${some ? `${plural(some, 'channel group')} only` : 'Some channel groups…'}</button></div>
          ${open ? (groups ? `<div class="picks groups">${groups.map(g => `<button type="button" class="chip sm" data-tvg="${esc(t.id)}" data-g="${esc(g.name)}" aria-pressed="${t.groups.includes(g.name)}">${esc(g.name)} <i>${g.count}</i></button>`).join('') || '<p class="muted">This source has no channel groups.</p>'}</div><p class="linknote">Chosen groups share live channels only: the source’s films and series stay yours.</p>` : '<p class="muted">Reading its groups…</p>') : ''}</div>` : ''}</div>`;
  };
  return `<div class="panel"><header><span class="ico">${IC.tv}</span><h2>Live TV sharing</h2><span class="grow"></span><span class="state ${shared ? 'good' : ''}">${shared} shared</span></header>
    <p class="sub">Give people one of your Live TV sources, beside any they add themselves. They can’t change it or see its login, and each keeps their own favourites.</p>
    <div class="body">${d.tv.length ? `<div class="tvs">${d.tv.map(card).join('')}</div><p class="hintline plain">Each person watching uses one of your provider’s streams. Most plans allow one or two at a time.</p>`
      : '<div class="empty"><b>No Live TV source yet</b>Add one in TesFlix: Settings → Sources → Watch → Add → Live TV. It shows up here to share.</div>'}</div></div>`;
}
// Branding: this server's own name, colour and logo on the sign-in screen, the phone's pages, invites and their mail.
function brandPanel(d) {
  const b = axBrand || { name: d.brand.custom ? d.brand.name : '', accent: d.brand.accent || '' };
  return `<div class="panel"><header><span class="ico">${IC.brush}</span><h2>Branding</h2><span class="grow"></span><span class="state ${d.brand.custom || d.brand.accent || d.brand.logo ? 'good' : ''}">${d.brand.custom || d.brand.accent || d.brand.logo ? 'Your own' : 'TesFlix’s own'}</span></header>
    <p class="sub">Your name, colour and logo on the sign-in screen, the phone’s sign-in page, invites and their email, and the bar at the top of the app.</p>
    <div class="body"><form id="ax-brand" novalidate><div class="brand-grid"><div class="brand-set">
          <label class="f"><span>Name <i>up to 32 characters</i></span><input class="in" id="br-name" maxlength="32" value="${esc(b.name)}" placeholder="TesFlix" autocomplete="off"></label>
          <div class="f"><span>Colour</span><div class="swatches">${SWATCHES.map(c => `<button type="button" class="sw-c" data-swatch="${c}" aria-label="${c}" aria-pressed="${String(b.accent).toLowerCase() === c}"></button>`).join('')}
            <input class="in hex" id="br-accent" value="${esc(b.accent)}" placeholder="#4c9dff" maxlength="7" autocomplete="off" spellcheck="false" aria-label="Colour as #rrggbb"><button type="button" class="b sm quiet" id="br-noaccent">None</button></div></div>
          <div class="f"><span>Logo <i>PNG, JPEG or WebP; square works best</i></span><div class="logo-row"><span class="logo-box" id="br-logobox">${d.brand.logo ? `<img src="${esc(d.brand.logo)}" alt="">` : '<svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#F5F5F7"></rect><path d="M12.5 9.5l10 6.5-10 6.5z" fill="#050506"></path></svg>'}</span>
            <input type="file" id="br-file" accept="image/png,image/jpeg,image/webp" hidden><button type="button" class="b" id="br-pick">${d.brand.logo ? 'Replace…' : 'Choose a picture…'}</button>${d.brand.logo ? '<button type="button" class="b quiet danger" id="br-nologo">Remove</button>' : ''}</div></div>
          <div class="row-end"><button class="b pri" type="submit" id="br-save">Save</button><span class="said ${axBrandSaid ? axBrandSaid.cls : ''}" id="br-said" role="status">${axBrandSaid ? esc(axBrandSaid.text) : ''}</span></div></div>
        <div class="brand-view" aria-hidden="true"><span class="bv-cap">Preview</span><div class="bv-card" id="br-view"><div class="bv-glow"></div><div class="bv-mark"><span class="bv-logo">${d.brand.logo ? `<img src="${esc(d.brand.logo)}" alt="">` : '<svg width="22" height="22" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#F5F5F7"></rect><path d="M12.5 9.5l10 6.5-10 6.5z" fill="#050506"></path></svg>'}</span><b id="bv-name"></b></div>
            <span class="bv-eye">Invitation</span><span class="bv-title">You’re invited</span><span class="bv-btn">Accept your invite</span></div></div></div></form></div></div>`;
}
// The preview, drawn from what is in the form now (colours are set from here: the page's content policy allows no inline styles).
function paintBrand(el) {
  const v = el.querySelector('#br-view'); if (!v) return;
  const name = ($('br-name').value || '').trim() || 'TesFlix', c = isHex($('br-accent').value.trim()) ? $('br-accent').value.trim().toLowerCase() : '';
  $('bv-name').textContent = name;
  v.style.setProperty('--bv', c || '#f5f5f7'); v.style.setProperty('--bv-ink', inkOn(c || '#f5f5f7')); v.classList.toggle('tinted', !!c);
  el.querySelectorAll('[data-swatch]').forEach(b => { b.style.background = b.dataset.swatch; b.setAttribute('aria-pressed', String(b.dataset.swatch === c)); });
}
// A chosen picture, made small enough to keep: drawn at 512 pixels across at most and handed on as a data: address.
const readLogo = (file) => new Promise((resolve, reject) => {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error('A logo is a PNG, JPEG or WebP picture.'));
  const url = URL.createObjectURL(file), img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const k = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let data = c.toDataURL('image/png');
    if (data.length > 500000) data = c.toDataURL('image/webp', 0.9);
    if (data.length > 540000 || !/^data:image\/(png|webp);base64,/.test(data)) return reject(new Error('That picture is too big to keep. Try a simpler or smaller one.'));
    resolve(data);
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file couldn’t be read as a picture.')); };
  img.src = url;
});
function wireRequests(el, change, keep) {
  if (!$('rq-on')) return;
  $('rq-on').onchange = (e) => change('/api/admin/requests', { on: e.target.checked }, () => say(e.target.checked ? 'People can ask for titles' : 'Requests are off'));
  $('rq-auto').onchange = (e) => change('/api/admin/requests', { auto: e.target.checked }, () => say(e.target.checked ? 'Requests go to Overseerr at once' : 'Requests wait for you'));
  $('rq-seerr').onsubmit = async (e) => {
    e.preventDefault(); keep();
    try { ax = await api('/api/admin/requests', { url: $('os-url').value.trim(), key: $('os-key').value }); axSeerr = null; axSeerrSaid = { cls: 'good', text: 'Saved' }; }
    catch (err) { axSeerrSaid = { cls: 'bad', text: err.message }; }
    drawAccess();
  };
  $('os-test').onclick = async () => {
    const said = $('os-said'); said.className = 'said'; said.textContent = 'Asking Overseerr…'; $('os-test').disabled = true;
    try { const r = await api('/api/admin/requests/test', {}); said.className = 'said good'; said.textContent = `Overseerr ${r.version || ''} answered, and took the key.`; }
    catch (err) { said.className = 'said bad'; said.textContent = err.message; }
    $('os-test').disabled = false; axSeerrSaid = null;
  };
  el.querySelectorAll('[data-rq]').forEach(b => { b.onclick = () => { b.disabled = true; change(`/api/admin/requests/${encodeURIComponent(b.dataset.rq)}`, { action: b.dataset.act }, (r) => { if (r.error) sayBad(r.error); else say({ approve: 'Approved', decline: 'Declined', available: 'Marked as in the library', remove: 'Removed' }[b.dataset.act]); }); }; });
}
function wireBackup() {
  if (!$('bk-make')) return;
  $('bk-make').onclick = async () => {
    const pass = $('bk-pass').value;
    if (pass && pass.length < 8) return sayBad('A passphrase is at least 8 characters.');
    $('bk-make').disabled = true;
    try {
      const b = await api('/api/admin/backup', { passphrase: pass });
      const url = URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' })), a = document.createElement('a'), d = new Date();
      a.href = url; a.download = `tesflix-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}${b.sealed ? '-sealed' : ''}.json`;
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      say(b.sealed ? 'Sealed backup downloaded' : 'Backup downloaded');
    } catch (err) { sayBad(err.message); }
    $('bk-make').disabled = false;
  };
  $('bk-pick').onclick = () => $('bk-file').click();
  $('bk-file').onchange = async () => {
    const f = $('bk-file').files[0]; if (!f) return;
    const pass = $('bk-pass').value;
    let text = '';
    try { if (f.size > 60e6) throw new Error('That file is too big to be a TesFlix backup.'); text = await f.text(); const r = await api('/api/admin/restore/check', { backup: text, passphrase: pass }); axBackup = { ...r, text, pass }; }
    catch (err) { axBackup = { error: err.message, needsPass: /passphrase/i.test(err.message) }; }
    drawAccess();
  };
  if ($('bk-cancel')) $('bk-cancel').onclick = () => { axBackup = null; drawAccess(); };
  if ($('bk-restore')) $('bk-restore').onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Replace everything: sure?'; return; }
    b.disabled = true; b.textContent = 'Restoring…';
    try {
      await api('/api/admin/restore', { backup: axBackup.text, passphrase: axBackup.pass, sure: true });
      axBackup = null;
      $('access-in').innerHTML = '<div class="ax"><div class="panel"><div class="body"><div class="guest-wait"><span class="spin" aria-hidden="true"></span><span class="grow"><b>Restored. The server is starting again…</b><span class="d">This page opens again by itself. If it asks you to sign in, sign in as the backup’s owner.</span></span></div></div></div></div>';
      const back = setInterval(async () => { try { const r = await fetch('/healthz', { cache: 'no-store' }); if (r.ok) { clearInterval(back); location.reload(); } } catch {} }, 2500);
    } catch (err) { sayBad(err.message); b.disabled = false; b.textContent = 'Replace this server with it'; b.dataset.sure = ''; }
  };
}
function wireGuest(el, change) {
  const stop = () => { if (axGuestWait) { clearInterval(axGuestWait.timer); axGuestWait = null; } };
  if ($('gp-cancel')) $('gp-cancel').onclick = () => { stop(); drawAccess(); };
  if ($('gp-own')) $('gp-own').onclick = () => change('/api/admin/guest-plex', { own: true }, () => say('Guests watch through your account. Choose their libraries below'));
  if ($('gp-off')) $('gp-off').onclick = (e) => { const b = e.currentTarget; if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Turn off: sure?'; b.classList.remove('quiet'); return; } change('/api/admin/guest-plex', { off: true }, () => say('Off. Guests keep their watch history for when it is on again')); };
  if ($('gp-other')) $('gp-other').onclick = async () => {
    // The tab is opened at the press itself (a browser lets no later one open), and sent to Plex once the server says where.
    const tab = window.open('', '_blank');
    try {
      const r = await api('/api/admin/guest-plex/start', {});
      if (tab) { try { tab.opener = null; } catch {} tab.location = r.authUrl; } else location.href = r.authUrl;
    } catch (err) { if (tab) tab.close(); return sayBad(err.message); }
    stop();
    axGuestWait = { until: Date.now() + 10 * 60e3, timer: setInterval(async () => {
      if (!axGuestWait) return;
      if (Date.now() > axGuestWait.until) { stop(); sayBad('Plex didn’t confirm the sign-in. Start it again.'); return drawAccess(); }
      try { const c = await api('/api/admin/guest-plex/check', {}); if (c.done) { stop(); ax = c; say('The account for guests is signed in'); drawAccess(); } }
      catch (err) { stop(); sayBad(err.message); drawAccess(); }
    }, 2500) };
    drawAccess();
  };
  el.querySelectorAll('[data-gplib]').forEach(b => { b.onclick = () => {
    const g = ax.guest, k = b.dataset.gplib, every = g.libraries.map(l => l.key);
    if (!k) return change('/api/admin/guest-plex', { libs: null });
    const now = g.libs ? [...g.libs] : [], next = now.includes(k) ? now.filter(x => x !== k) : [...now, k];
    change('/api/admin/guest-plex', { libs: next.length === every.length && every.every(x => next.includes(x)) ? null : next });
  }; });
}
function wireMore(el) {
  const keep = () => { if ($('sm-host')) { const f = mailForm(); axMail = { ...f, pass: undefined }; } if ($('br-name')) axBrand = { name: $('br-name').value, accent: $('br-accent').value.trim() }; if ($('os-url')) axSeerr = { url: $('os-url').value }; };
  const change = async (path, body, done) => {
    keep();
    try { const r = await api(path, body); ax = r; if (done) done(r); }
    catch (err) { sayBad(err.message); }
    drawAccess();
  };
  const val = (e) => (e.value === '' ? null : Number(e.value));
  wireGuest(el, change);
  wireRequests(el, change, keep);
  wireBackup();
  // limits
  el.querySelectorAll('[data-all]').forEach(i => { i.onchange = () => change('/api/admin/limits', { [i.dataset.all]: i.dataset.all === 'gb' && i.value === '' ? 0 : val(i) }, () => say('Saved. It holds from the next video on')); });
  el.querySelectorAll('[data-lim-open]').forEach(b => { b.onclick = () => { keep(); const u = b.dataset.limOpen; if (axLimOpen.has(u)) axLimOpen.delete(u); else axLimOpen.add(u); drawAccess(); }; });
  el.querySelectorAll('[data-lim]').forEach(i => { i.onchange = () => change(`/api/admin/limits/${encodeURIComponent(i.dataset.lim)}`, { [i.dataset.k]: val(i) }, () => say('Saved')); });
  // Live TV
  const tvOf = (id) => ax.tv.find(t => t.id === id) || { people: [], groups: [] };
  const loadGroups = async (id) => { if (axTvGroups[id]) return; try { axTvGroups[id] = (await api(`/api/admin/tv/${encodeURIComponent(id)}/groups`)).groups; } catch (err) { axTvGroups[id] = []; sayBad(err.message); } drawAccess(); };
  el.querySelectorAll('[data-tvshare]').forEach(b => { b.onclick = () => { if (b.getAttribute('aria-pressed') === 'true') return; change(`/api/admin/tv/${encodeURIComponent(b.dataset.tvshare)}`, { share: b.dataset.v }, () => say(b.dataset.v === 'all' ? 'Everyone has it now' : b.dataset.v === 'people' ? 'Choose who gets it' : 'It is yours alone again')); }; });
  el.querySelectorAll('[data-tvp]').forEach(b => { b.onclick = () => { const t = tvOf(b.dataset.tvp), uid = b.dataset.uid, people = t.people.includes(uid) ? t.people.filter(x => x !== uid) : [...t.people, uid]; change(`/api/admin/tv/${encodeURIComponent(b.dataset.tvp)}`, { share: 'people', people }); }; });
  el.querySelectorAll('[data-tvall]').forEach(b => { b.onclick = () => { axTvOpen.delete(b.dataset.tvall); change(`/api/admin/tv/${encodeURIComponent(b.dataset.tvall)}`, { groups: [] }, () => say('All of it is shared')); }; });
  el.querySelectorAll('[data-tvopen]').forEach(b => { b.onclick = () => { keep(); const id = b.dataset.tvopen; if (axTvOpen.has(id)) axTvOpen.delete(id); else { axTvOpen.add(id); loadGroups(id); } drawAccess(); }; });
  el.querySelectorAll('[data-tvg]').forEach(b => { b.onclick = () => { const t = tvOf(b.dataset.tvg), g = b.dataset.g, groups = t.groups.includes(g) ? t.groups.filter(x => x !== g) : [...t.groups, g]; change(`/api/admin/tv/${encodeURIComponent(b.dataset.tvg)}`, { groups }); }; });
  // branding
  if (!$('ax-brand')) return;
  $('br-name').oninput = () => paintBrand(el);
  $('br-accent').oninput = () => paintBrand(el);
  el.querySelectorAll('[data-swatch]').forEach(b => { b.onclick = () => { $('br-accent').value = b.dataset.swatch; paintBrand(el); }; });
  $('br-noaccent').onclick = () => { $('br-accent').value = ''; paintBrand(el); };
  $('ax-brand').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('br-name').value.trim(), accent = $('br-accent').value.trim().toLowerCase();
    if (accent && !isHex(accent)) { axBrandSaid = { cls: 'bad', text: 'A colour is written #rrggbb, such as #4c9dff.' }; keep(); return drawAccess(); }
    keep();
    try { ax = await api('/api/admin/brand', { name, accent }); axBrand = null; axBrandSaid = { cls: 'good', text: 'Saved. Pages show it the next time they open.' }; }
    catch (err) { axBrandSaid = { cls: 'bad', text: err.message }; }
    drawAccess();
  };
  $('br-pick').onclick = () => $('br-file').click();
  $('br-file').onchange = async () => {
    const f = $('br-file').files[0]; if (!f) return;
    keep();
    try { const data = await readLogo(f); ax = await api('/api/admin/brand/logo', { data }); axBrandSaid = { cls: 'good', text: 'Logo saved.' }; }
    catch (err) { axBrandSaid = { cls: 'bad', text: err.message }; }
    drawAccess();
  };
  if ($('br-nologo')) $('br-nologo').onclick = () => change('/api/admin/brand/logo', { remove: true }, () => { axBrandSaid = { cls: 'good', text: 'Logo removed.' }; });
}
const mailForm = () => ({ host: $('sm-host').value.trim(), port: Number($('sm-port').value), secure: (document.querySelector('#ax-mail .seg [aria-pressed="true"]') || {}).dataset?.sec || 'starttls', user: $('sm-user').value.trim(), pass: $('sm-pass').value, from: $('sm-from').value.trim(), fromName: $('sm-name').value.trim(), replyTo: $('sm-reply').value.trim() });
function wireAccess(el) {
  // One change at a time: the answer is the whole view again. What was typed into the mail form is kept across a redraw.
  const keepMail = () => { const f = mailForm(); axMail = { ...f, pass: undefined }; if ($('br-name')) axBrand = { name: $('br-name').value, accent: $('br-accent').value.trim() }; };
  const change = async (path, body, done) => {
    keepMail();
    try { const r = await api(path, body); ax = r; if (done) done(r); if (r.error) sayBad(r.error); }
    catch (err) { sayBad(err.message); }
    drawAccess();
  };
  el.querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => { if (b.getAttribute('aria-checked') === 'true') return; change('/api/admin/access', { mode: b.dataset.mode }, () => say(`${(MODES.find(x => x[0] === b.dataset.mode) || [])[1]} sign-in is on`)); }; });
  $('ax-auto').onchange = (e) => change('/api/admin/access', { autoApprove: e.target.checked }, () => say(e.target.checked ? 'New people are let in at once' : 'New people wait for you'));
  el.querySelectorAll('[data-sec]').forEach(b => { b.onclick = () => { el.querySelectorAll('[data-sec]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); if (b.dataset.sec === 'tls' && $('sm-port').value === '587') $('sm-port').value = '465'; if (b.dataset.sec === 'starttls' && $('sm-port').value === '465') $('sm-port').value = '587'; }; });
  const invite = (send) => {
    const email = $('ax-email').value.trim(), name = $('ax-name').value.trim();
    if (!email) { $('ax-email').focus(); return sayBad('Give the person’s email address.'); }
    axLink = null;
    change('/api/admin/invites', { email, name, send }, (r) => { if (r.link) axLink = { link: r.link, for: name || email }; else if (!r.error) say(`Invite sent to ${email}`); });
  };
  $('ax-new').onsubmit = (e) => { e.preventDefault(); if (!$('ax-send').disabled) invite(true); else invite(false); };
  $('ax-make').onclick = () => invite(false);
  if ($('ax-copy')) {
    $('ax-linkbox').onfocus = (e) => e.target.select();
    $('ax-copy').onclick = async () => { try { await navigator.clipboard.writeText(axLink.link); say('Link copied'); } catch { $('ax-linkbox').focus(); $('ax-linkbox').select(); say('Select the link and copy it'); } };
  }
  el.querySelectorAll('[data-inv-send]').forEach(b => { b.onclick = () => { b.disabled = true; change(`/api/admin/invites/${encodeURIComponent(b.dataset.invSend)}/send`, {}, (r) => { if (!r.error) say('Invite sent'); }); }; });
  el.querySelectorAll('[data-inv-link]').forEach(b => { b.onclick = () => change(`/api/admin/invites/${encodeURIComponent(b.dataset.invLink)}/link`, {}, (r) => { const i = r.invites.find(x => x.id === b.dataset.invLink) || {}; axLink = { link: r.link, for: i.name || i.email || 'this invite' }; }); });
  el.querySelectorAll('[data-inv-revoke]').forEach(b => { b.onclick = () => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Revoke: sure?'; b.classList.remove('quiet'); setTimeout(() => { if (b.isConnected) { b.dataset.sure = ''; b.textContent = 'Revoke'; b.classList.add('quiet'); } }, 4000); return; } change(`/api/admin/invites/${encodeURIComponent(b.dataset.invRevoke)}/revoke`, {}, () => say(`${b.dataset.name}’s invite is taken back`)); }; });
  el.querySelectorAll('[data-inv-remove]').forEach(b => { b.onclick = () => change(`/api/admin/invites/${encodeURIComponent(b.dataset.invRemove)}/remove`, {}); });
  $('ax-mail').onsubmit = async (e) => {
    e.preventDefault();
    const f = mailForm();
    $('sm-save').disabled = true;
    try { ax = await api('/api/admin/smtp', f); axMail = null; axSaid = { cls: 'good', text: 'Saved' }; }
    catch (err) { axMail = { ...f, pass: undefined }; axSaid = { cls: 'bad', text: err.message }; }
    drawAccess();
  };
  $('sm-test').onclick = async () => {
    const to = $('sm-to').value.trim();
    if (!to) { $('sm-to').focus(); return sayBad('Give an address to send the test to.'); }
    const said = $('sm-said');
    $('sm-test').disabled = true; said.className = 'said'; said.textContent = 'Sending…';
    try { await api('/api/admin/smtp/test', { to }); said.className = 'said good'; said.textContent = `Sent to ${to}. Check that inbox.`; }
    catch (err) { said.className = 'said bad'; said.textContent = err.message; }
    $('sm-test').disabled = false; axSaid = null;
  };
}

// ---- Server -------------------------------------------------------------------------------------------------------
// Each build over its first three days (or until the next began), beside the one before it: problems a day, how much
// went smoothly, a video's first picture. Worse than the one before is marked.
function buildsTable(list) {
  const rate = (b) => b.fails == null ? null : b.span >= 864e5 ? b.fails / (b.span / 864e5) : null;
  const up = '<i class="ic up"></i>', was = (t) => ` <span class="faint">was ${t}</span>`;
  const rows = list.map((b, i) => {
    const p = list[i + 1], r = rate(b), pr = p ? rate(p) : null;
    const fails = b.fails == null ? '<span class="faint">not kept</span>' : r == null ? `${b.fails} <span class="faint">so far</span>`
      : `${r > 0 && pr != null && r > pr * 1.5 && r - pr >= 1 ? up : ''}${r.toFixed(1)}${pr != null ? was(pr.toFixed(1)) : ''}`;
    const smooth = b.smooth == null ? '<span class="faint">none</span>' : `${p && p.smooth != null && b.judged >= 5 && p.smooth - b.smooth >= 0.05 ? up : ''}${pct(b.smooth)}${p && p.smooth != null && Math.round(p.smooth * 100) !== Math.round(b.smooth * 100) ? was(pct(p.smooth)) : ''}`;
    const first = b.first == null ? '<span class="faint">none</span>' : `${p && p.first != null && b.first > p.first * 1.3 && b.first - p.first > 200 ? up : ''}${secs(b.first)}${p && p.first != null && secs(p.first) !== secs(b.first) ? was(secs(p.first)) : ''}`;
    return `<tr><td>${buildLink(b.build)}</td><td>${esc(b.version || '')}</td><td class="muted">${esc(full(b.at))}</td><td class="r">${b.until ? esc(span((b.until - b.at) / 1000)) : `${esc(span(Math.max(1, (Date.now() - b.at) / 1000)))}, running`}</td>
      <td class="r judge">${fails}</td><td class="r judge">${smooth}</td><td class="r judge">${first}</td></tr>`;
  }).join('');
  return `<table class="wide"><thead><tr><th>Build</th><th>Version</th><th>First run</th><th class="r">Ran for</th><th class="r">Failures a day</th><th class="r">Went smoothly</th><th class="r">First picture, usually</th></tr></thead><tbody>${rows}</tbody></table>`;
}
// Where the server stands on the network: what a search for a console at home covers, and why (lib/games/ps.js network()).
// How it is connected is a guess from its addresses, and is said as one.
const NET_MODES = { host: 'On the host’s network, it looks', bridge: 'On Docker’s inner network, not the home’s, it looks', container: 'In a container, on a network of its own', plain: 'Not in a container' };
function networkPart(n) {
  if (!n) return '';
  const home = n.nets.filter(x => !/inner network/.test(x.from));
  return `<div class="hrow"><h2>Network</h2><span class="sub">what a search for a PlayStation at home covers</span></div><dl class="two wide">
      <dt>Connected</dt><dd>${esc(NET_MODES[n.mode] || 'Not known')}</dd>
      <dt>Its own addresses</dt><dd class="mono">${esc(n.own.join(', ') || 'none')}</dd>
      <dt>Home networks searched</dt><dd>${home.length ? home.map(x => `<span class="mono">${esc(x.net)}</span> <span class="muted">from ${esc(x.from)}</span>`).join('<br>') : 'None known yet: a console is found by typing its address, or by setting <span class="mono">PS_SCAN</span> on the container'}</dd></dl>
    ${n.mode === 'bridge' && !home.length ? '<p class="muted read">On Docker’s inner network the server can’t see which network the home is on. It learns one from a gaming PC, a source at home such as Plex, a device at home opening the page, or <span class="mono">PS_SCAN</span>.</p>' : ''}
    <div class="acts"><button class="btn" id="net-copy">Copy report</button><span class="muted" id="net-said"></span></div>
    <pre class="bundle" id="net-line" hidden>${esc(n.line)}</pre>`;
}
// The hidden browsers' memory over the last 7 days (lib/browsermem.js, a sample a minute): each service's usual and high
// (19 in 20 minutes under) by what it was doing, and the whole container's beside what BROWSER_MEMORY_GB allows them.
const MEM_STATES = [['starting', 'Starting'], ['using', 'In use'], ['away', 'Idle, page put away'], ['idle', 'Idle']];
const gbOf = (mb) => `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB`;
function browserMemPart(m) {
  const head = '<div class="hrow"><h2>Browser memory</h2><span class="sub">usual and high, by what it was doing, last 7 days</span></div>';
  if (!m) return `${head}<p class="ok-line">Nothing measured yet. It is measured each minute.</p>`;
  const c = m.container, cell = (f) => (f ? `<td class="r" title="${plural(f.n, 'minute')}, at most ${f.max} MB">${f.typical} MB <span class="faint">high ${f.high}</span></td>` : '<td class="r faint">–</td>');
  return `${head}<p class="muted">${c ? `Whole container: usually <b>${gbOf(c.typical)}</b>, high <b>${gbOf(c.high)}</b>, with up to ${plural(m.most, 'browser')} at once. ` : ''}Browsers are allowed ${gbOf(m.allowMb)}.</p>
    ${m.services.length ? `<table class="wide"><thead><tr><th>Service</th>${MEM_STATES.map(([, t]) => `<th class="r">${t}</th>`).join('')}</tr></thead><tbody>${m.services.map(x => `<tr><td>${esc(x.svc)}</td>${MEM_STATES.map(([k]) => cell(x.states[k])).join('')}</tr>`).join('')}</tbody></table>` : '<p class="ok-line">No browser ran.</p>'}`;
}
async function server() {
  const el = $('server-in');
  let d;
  try { d = await api('/api/admin/server'); } catch (err) { return fail(el, err); }
  repo = d.repo || repo;
  const bad = d.checks.filter(c => !c.ok), up = d.update || {};
  const gb = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
  el.innerHTML = `<h1>Server</h1>
    <h2>Now</h2><dl class="two wide">
      <dt>Version</dt><dd>${versionLink(d.version)}, build ${buildLink(d.build)}${up.available ? ` <span class="tag x">update ready: ${buildLink(up.latest)}</span>` : ''}</dd>
      <dt>Running for</dt><dd>${span(d.upSecs)}</dd><dt>Runs as user</dt><dd class="mono">${esc(d.runsAs || 'not known')}</dd>
      <dt>Video encoder</dt><dd>${esc(d.encoder)}</dd><dt>Memory in use</dt><dd>${d.browsersMemMb ? `${gb(d.memoryMb + d.browsersMemMb)}: TesFlix ${d.memoryMb} MB, hidden browsers ${gb(d.browsersMemMb)}` : `${d.memoryMb} MB, hidden browsers not measured yet`}</dd>
      <dt>Hidden browsers</dt><dd>${d.browsers} running for ${plural(d.browserPeople || 0, 'person', 'people')}, room for ${d.browsersMax}, ${d.browsersEach} a person at once; their profiles take ${gb(d.browserDiskMb)} on disk</dd><dt>Node</dt><dd>${esc(d.node)}</dd></dl>
    ${browserMemPart(d.browserMemory)}
    ${networkPart(d.network)}
    <h2>Start-up checks</h2><p class="muted">${bad.length ? `${plural(bad.length, 'check')} failed.` : 'All passed.'} Last run ${esc(full(d.at))}.</p>
    <table class="wide gap"><tbody>${d.checks.map(c => `<tr><td><span class="dot ${c.ok ? '' : 'bad'}"></span>${esc(c.name)}</td><td class="muted">${esc(c.ok ? c.detail : [c.detail, c.fix].filter(Boolean).join('. '))}</td></tr>`).join('')}</tbody></table>
    <h2>What the container said as it started</h2>${d.startup.length ? `<pre class="bundle">${esc(d.startup.join('\n'))}</pre>` : '<p class="ok-line">Nothing kept yet: it is kept from the next restart.</p>'}
    <div class="hrow"><h2>Builds this server has run</h2><span class="sub">each against the one before it, its first 3 days</span></div>${buildsTable(d.builds)}
    <h2>Ways of converting video</h2><p class="muted read">A one-second test of each. Plex converts its own titles; this is for what TesFlix converts itself.</p><div id="sv-enc" class="gap"><p class="ok-line">Testing…</p></div>`;
  if ($('net-copy')) $('net-copy').onclick = async () => { const t = `TesFlix ${d.version} (${d.build}). ${$('net-line').textContent}`; try { await navigator.clipboard.writeText(t); $('net-said').textContent = 'Copied.'; } catch { $('net-line').hidden = false; $('net-said').textContent = 'Couldn’t copy. Select the text below.'; } };
  const into = (id, html) => { if ($(id)) $(id).innerHTML = html; }, none = (t) => `<p class="ok-line">${t}</p>`;
  const ENC = { libx264: 'CPU (libx264)', h264_qsv: 'Intel GPU, QSV route (h264_qsv)', h264_vaapi: 'Intel Quick Sync or AMD GPU (h264_vaapi)', h264_nvenc: 'Nvidia GPU (h264_nvenc)' };
  api('/api/diag/encoders').then(t => into('sv-enc', `<table class="wide"><tbody>${t.list.map(x => `<tr><td><span class="dot ${x.ok ? '' : x.name === t.inUse ? 'bad' : 'off'}"></span>${esc(ENC[x.name] || x.name)}${x.name === t.inUse ? ' <span class="tag">in use</span>' : ''}</td><td class="muted">${esc(x.ok ? `works, ${(x.ms / 1000).toFixed(1)} s for the test` : x.name !== 'libx264' && x.name !== 'h264_nvenc' && !t.gpu ? 'not available: the GPU isn’t passed to the container (/dev/dri)' : `not available on this server${x.why ? `: ${x.why}` : ''}`)}</td></tr>`).join('')}</tbody></table>`)).catch(err => into('sv-enc', none(esc(err.message))));
}

// ---- Sessions -----------------------------------------------------------------------------------------------------
// Each video, sitting of music and game: one row that opens to what happened along it. Only what was recorded is
// shown: a row with no timeline has no strip, and a game's record doesn't say which vehicle.
let sData = null, sKind = 'all', sRough = false, sWho = 'all';
const mins = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${s || 0} s`;
const SEG = { wait: 'Starting', ok: 'Playing', low: 'Playing at a lower picture', stall: 'Stalled', pause: 'Paused', error: 'Stopped by an error', end: 'After its end', gap: 'Not recorded', lag: 'Slow to respond', slow: 'Pictures lost' };
const SEG_ORDER = Object.keys(SEG);
// The filters are the server's (lib/sessions.js view): the counts beside them and the line under them follow all three.
async function sessions() {
  const el = $('sessions-in');
  try { sData = await api(`/api/admin/sessions?who=${encodeURIComponent(sWho)}&kind=${sKind}&rough=${sRough ? 1 : 0}&tz=${TZ}`); } catch (err) { return fail(el, err); }
  drawSessions();
}
// A row's phrases ("Rough: 6.5% dropped; 1 stall, 10 s", the vehicle's parts) break only between them; the dot stays with the first.
const phrases = (list, sep, dot) => list.filter(Boolean).map((p, i) => `<span class="nowrap">${!i && dot != null ? `<span class="dot ${dot}"></span>` : ''}${esc(p)}</span>`).join(sep);
const wentHtml = (x) => phrases(String(x.went || '').split('; '), '; ', x.v === 'good' ? '' : x.v);
// A session's bar (lib/sessions.js segments: [kind, seconds] in order): each stretch at its place in time, with ticks under
// it, the key, and above it whose it was, on which screen, and how much of it played. Each stretch says what it was, from
// when to when, on hover, tap or focus (the tip: tipAt).
const clockS = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }).toLowerCase();
const TICKS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
function bar(x) {
  const total = x.segs.reduce((n, [, v]) => n + v, 0) || 1, short = total < 600, ck = short ? clockS : clock;
  let from = 0;
  const parts = x.segs.map(([k, n]) => { const p = { k, from, n }; from += n; return p; });
  const step = TICKS.find(t => total / t <= 6) || 7200, unit = (t) => t >= 3600 ? `${t / 3600} h` : t >= 60 ? `${t / 60} min` : `${t} s`, ticks = [];
  for (let t = step; t < total; t += step) if (t / total > 0.1 && t / total < 0.84) ticks.push(`<span data-x="${(t / total * 100).toFixed(3)}">${unit(t)}</span>`);
  return `<div class="tl-bar" role="list" aria-label="The session from start to end" data-at="${x.at}" data-short="${short ? 1 : 0}">${parts.map(p => `<i role="listitem" tabindex="0" class="${p.k}" data-from="${p.from}" data-n="${p.n}" data-total="${total}"
      aria-label="${esc(`${SEG[p.k] || p.k}, ${ck(x.at + p.from * 1000)} to ${ck(x.at + (p.from + p.n) * 1000)}, ${mins(p.n)}`)}"></i>`).join('')}${parts.filter(p => p.k === 'error').map(p => `<b data-x="${(p.from / total * 100).toFixed(3)}"></b>`).join('')}</div>
    <div class="tl-ticks" aria-hidden="true"><span class="first" data-x="0">${esc(ck(x.at))}</span>${ticks.join('')}<span class="last" data-x="100">${x.going ? 'now' : esc(ck(x.at + total * 1000))}</span></div>
    <div class="tl-key">${[...new Set(x.segs.map(s => s[0]))].sort((a, b) => SEG_ORDER.indexOf(a) - SEG_ORDER.indexOf(b)).map(k => `<span><i class="${k}"></i>${esc((SEG[k] || k).toLowerCase())}</span>`).join('')}${parts.some(p => p.k === 'error') ? '<span><span class="x">×</span>the error</span>' : ''}</div>`;
}
// Each stretch placed (no inline styles: the page's content policy allows none), 2 px apart and never under 3 px.
const placeBars = (root) => {
  root.querySelectorAll('.tl-bar i').forEach(e => { const f = +e.dataset.from, n = +e.dataset.n, t = +e.dataset.total; e.style.left = `${(f / t * 100).toFixed(4)}%`; e.style.width = `max(3px, calc(${(n / t * 100).toFixed(4)}% - 2px))`; });
  root.querySelectorAll('.tl-bar b, .tl-ticks span').forEach(e => { e.style.left = `${e.dataset.x}%`; });
};
// The line above the bar: whose, on which screen, what; and how much of it played (playing, at any picture).
const whose = (x) => `<p class="tl-who"><span>${x.name ? `<b>${esc(x.name)}</b>` : '<span class="faint">Person not recorded</span>'}${x.vehicle ? ` on ${esc(vehicleText(x.vehicle))}` : ''}${x.what ? `, ${esc(x.what)}` : ''}</span>${x.segs.length ? `<span>Played <b>${mins(x.secs)}</b>, open ${mins(x.open ?? x.secs)}</span>` : ''}</p>`;
// A game's delay: how much, and where it comes from (lib/sessions.js gameDelay).
const delayHtml = (d) => `<div class="gd"><div class="gd-h"><b>Delay ${d.usual} ms</b> usually<span class="muted">, ${d.worst} ms at worst${d.unmeasured ? `; ${esc(d.unmeasured)} not measured` : ''}</span></div>
          <div class="gd-bar" aria-hidden="true">${d.parts.map((p, i) => `<i class="p${i + 3 - d.parts.length}" data-w="${d.usual ? p[1] / d.usual * 100 : 0}"></i>`).join('')}</div>
          <div class="tl-key">${d.parts.map((p, i) => `<span><i class="p${i + 3 - d.parts.length}"></i>${esc(p[0])} <b>${p[1]} ms</b></span>`).join('')}</div></div>`;
// What a session opens to: whose it was, its bar, its facts, and Copy report. `k` names it for Copy report: a row's number, or row.part.
function sessionDetails(x, k) {
  return `${whose(x)}${x.segs.length ? bar(x) : x.kind === 'video' ? '<p class="faint">This page’s build sent no record of what happened along the way.</p>' : ''}
        ${x.delay ? delayHtml(x.delay) : ''}<dl class="facts">${x.facts.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
        <div class="acts"><button class="btn" data-copys="${k}">Copy report</button>${x.file ? `<a class="btn" href="/api/games/telemetry/${encodeURIComponent(x.file)}" target="_blank" rel="noopener">Full record</a>` : ''}${x.ticket ? `<button class="btn" data-open="${x.ticket}">Open #${x.ticket}</button>` : ''}</div>`;
}
// The tip: what a stretch of a bar, or a point of a rate line, was. One for the page, by the pointer or the focused stretch.
function tipAt(e) {
  const tip = $('tip'), seg = e.target.closest && e.target.closest('.tl-bar i'), sp = !seg && e.target.closest && e.target.closest('svg.lv-spark');
  if (!seg && !sp) { tip.hidden = true; return; }
  if (seg) {
    const b = seg.parentElement, at = Number(b.dataset.at), ck = b.dataset.short === '1' ? clockS : clock, f = +seg.dataset.from, n = +seg.dataset.n;
    tip.innerHTML = `${esc(SEG[seg.classList[0]] || '')} <span>${esc(ck(at + f * 1000))} to ${esc(ck(at + (f + n) * 1000))}, ${esc(mins(n))}</span>`;
  } else {
    const a = String(sp.dataset.v || '').split(',').map(Number), r = sp.getBoundingClientRect(), i = Math.max(0, Math.min(a.length - 1, Math.round((e.clientX - r.left) / r.width * (a.length - 1)))), ago = (a.length - 1 - i) * 5;
    tip.innerHTML = `${esc(rateText(a[i] || 0))} <span>${ago ? `${ago} s ago` : 'now'}</span>`;
  }
  tip.hidden = false;
  const r = (seg || sp).getBoundingClientRect(), x = e.type === 'focusin' || e.clientX == null ? r.left + r.width / 2 : e.clientX;
  tip.style.left = `${Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, x - tip.offsetWidth / 2))}px`; tip.style.top = `${r.top - 34}px`;
}
for (const ev of ['pointermove', 'pointerdown', 'focusin']) document.addEventListener(ev, tipAt);
document.addEventListener('scroll', () => { $('tip').hidden = true; }, true);
function drawSessions() {
  const el = $('sessions-in'), d = sData, list = d.list, n = d.counts, who = d.people;
  const chip = (attr, v, label, on, c) => `<button data-${attr}="${esc(v)}" aria-pressed="${on}">${esc(label)}${c == null ? '' : `<i>${c}</i>`}</button>`;
  const at = (x) => `${dayOf(x.at).replace(/^(\w+day), /, '')} ${clock(x.at)}`;
  el.innerHTML = `<div class="bar flat"><h1>Sessions</h1>
      <div class="chips" role="group" aria-label="Kind">${[['all', 'All'], ['video', 'Video'], ['music', 'Music'], ['game', 'Games']].map(([k, l]) => chip('sk', k, l, k === sKind, n[k])).join('')}</div>
      <div class="chips">${chip('rough', '1', 'Rough only', sRough, n.rough)}</div>
      ${who.length > 1 ? `<div class="chips" role="group" aria-label="Person">${chip('sw', 'all', 'Everyone', sWho === 'all')}${who.map(([w, nm]) => chip('sw', w, nm, w === sWho)).join('')}</div>` : ''}
      ${d.since && d.charts ? `<span class="grow"></span><div class="chips range" role="group" aria-label="Range">${[7, 30].map(n => chip('sr', n, `${n} days`, n === sRange)).join('')}</div>` : ''}
    </div>
    <p class="muted gap2">${!d.since ? 'Nothing has been watched, heard or played since sessions began to be kept.' : `Since ${esc(date(d.since))}: ${plural(list.length, 'session')}, ${mins(d.secs)}. ${d.smooth} went smoothly; ${d.rough === 1 ? '1 was' : `${d.rough} were`} rough${d.unknown ? `; ${d.unknown} not measured` : ''}.`}</p>
    ${d.since && d.charts ? sessionChartsHtml(d.charts) : ''}
    ${d.since ? `<h2>Each session</h2><div class="over"><table class="sess"><thead><tr><th class="w-when">When</th><th>Who</th><th>What</th><th>Vehicle</th><th class="r">Length</th><th class="r">Wait to start</th><th>How it went</th></tr></thead><tbody>${list.map((x, i) => `
      <tr class="clk" data-x="${i}"><td class="muted nowrap">${esc(at(x))}</td><td class="nowrap">${esc(x.name) || '<span class="faint">not recorded</span>'}</td>
        <td class="what" title="${esc([x.what, x.svc].filter(Boolean).join(' · '))}"><div class="wt">${x.what ? `<b>${esc(x.what)}</b>` : ''}<span class="muted">${esc(x.svc)}</span></div></td><td class="muted veh">${phrases(x.vehicle ? [x.vehicle.kind, vehicleText({ ...x.vehicle, kind: '' }).replace(/^, /, '') + (pixels(x.vehicle) ? `, ${pixels(x.vehicle)}` : '')] : [], ', ') || '<span class="faint">not recorded</span>'}</td>
        <td class="r nowrap">${x.going ? `<span class="live">${mins(x.secs)}, playing</span>` : mins(x.secs)}${x.starts ? ` <span class="faint">· ${x.starts} starts</span>` : ''}</td><td class="r nowrap">${x.wait == null ? '' : `${(x.wait / 1000).toFixed(1)} s`}</td>
        <td class="went">${wentHtml(x)}${x.ticket ? ` <button class="link" data-open="${x.ticket}">#${x.ticket}</button>` : ''}</td></tr>
      <tr class="exp" id="sx-${i}" hidden><td colspan="7"><div class="sx">
        ${x.parts ? `<div class="starts">${x.parts.map((p, j) => `<div class="start"><button class="srow" data-part="${i}.${j}" aria-expanded="false"><span class="nowrap">${esc(at(p))}</span><span class="nowrap">${mins(p.secs)}</span><span>${wentHtml(p)}</span></button>
          <div class="sdet" id="sp-${i}-${j}" hidden>${sessionDetails(p, `${i}.${j}`)}</div></div>`).join('')}</div>` : sessionDetails(x, i)}</div></td></tr>`).join('') || '<tr><td colspan="7" class="muted">No session fits.</td></tr>'}</tbody></table></div>
    <p class="faint read gap2">Kept 30 days. A session is one video, one game, or one sitting of music; a title started again on the same screen within five minutes is one session. “Rough” is more than 1% of pictures dropped that the screen could have drawn, a stall over two seconds, a reconnect, or an end by an error; for a game, a freeze over two seconds, more than five breaks in the sound, a usual delay over 100 ms, or more than 20% of its pictures lost on the way. A game’s delay leaves out the PC’s or service’s own encoding, which isn’t measured.</p>` : ''}`;
  placeBars(el); widths(el);
  el._list = list;
  if (d.since && d.charts) { redraw = () => sessionCharts(d.charts); redraw(); widths(el); }
}
// Watched a day by kind, the hours of the week, and how video went on each kind of vehicle: everyone together.
let sRange = 30;
function sessionChartsHtml(c) {
  const v = c.vehicles[sRange] || [];
  return `<div class="hrow"><h2>Watched a day</h2><span class="grow"></span>${numbersLink('ss-wn')}</div>
    <div class="legend"><span><i class="sw-video"></i>Video</span><span><i class="sw-music"></i>Music</span><span><i class="sw-game"></i>Games</span></div><div id="ss-w"></div>
    <div class="hrow"><h2>When people watch</h2><span class="sub">time watched in each hour of the week, ${sRange} days</span><span class="grow"></span>${numbersLink('ss-hn')}</div>
    <div id="ss-h"></div><div class="legend gap2" id="ss-hl"></div>
    <div class="hrow"><h2>How playback went, by vehicle</h2><span class="sub">video, ${sRange} days</span></div>
    ${v.length ? `<table class="wide"><thead><tr><th>Vehicle</th><th class="r">Sessions</th><th>Went smoothly</th><th class="r">First picture, usually</th><th class="r">Pictures dropped, usually</th><th class="r">Sound gaps an hour</th></tr></thead><tbody>${v.map(x => `<tr><td>${esc(x.name)}</td><td class="r">${x.n}</td>
      <td>${x.smooth == null ? '<span class="faint">not judged</span>' : `<span class="meter" role="img" aria-label="${pct(x.smooth)}"><i data-w="${(x.smooth * 100).toFixed(1)}"></i></span>${pct(x.smooth)}`}</td>
      <td class="r">${x.first == null ? '<span class="faint">not timed</span>' : secs(x.first)}</td><td class="r">${x.dropped == null ? '<span class="faint">not measured</span>' : `${x.dropped.toFixed(1)}%`}</td><td class="r">${x.gaps == null ? '<span class="faint">not measured</span>' : x.gaps.toFixed(1)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="ok-line">No video was watched in these days.</p>'}`;
}
function sessionCharts(c) {
  const n = sRange, keys = c.days.slice(-n), days = keys.map(dayDate), cut = (a) => a.slice(-n), K = [['video', 'Video'], ['music', 'Music'], ['game', 'Games']];
  const series = K.map(([k, name]) => ({ name, color: COLORS[k], values: cut(c.watched[k]) }));
  const before = c.games.kept >= 60 && c.games.since ? keyOf(c.games.since) : '';
  columns($('ss-w'), { days, height: 120, label: `Time watched each day by kind, ${n} days`, series, fmt: (m, axis) => axis ? (m ? `${Math.round(m / 60)} h` : '0') : (m ? hm(m) : 'nothing'), total: 'in all', min: 120, scale: 60,
    note: (i) => before && keys[i] < before ? 'Games: only the newest 60 are kept' : '' });
  tableView($('ss-wn'), $('ss-w'), ['Day', 'Video', 'Music', 'Games'], days.map((d, i) => [wmd(d), ...series.map(se => se.values[i] ? hm(se.values[i]) : '0')]).reverse());
  const grid = c.hours[n], cuts = heatCuts(grid);
  heat($('ss-h'), { grid, name: `watched over ${n} days`, label: `Time watched by weekday and hour, ${n} days`, cell: 18 });
  $('ss-hl').innerHTML = `<span><i class="sw-none"></i>nothing</span>${RAMP.map((_, i) => `<span><i class="sw-r${i}"></i>${i === 0 ? `up to ${hm(cuts[0])}` : i === 4 ? `over ${hm(cuts[3])}` : `${hm(cuts[i - 1])} to ${hm(cuts[i])}`}</span>`).join('')}`;
  const WD = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
  tableView($('ss-hn'), $('ss-hl'), ['Weekday', ...Array.from({ length: 8 }, (_, k) => `${hourName(k * 3)} to ${hourName(k * 3 + 3)}`)], WD.map((w, d) => [w, ...Array.from({ length: 8 }, (_, k) => { const m = grid[d].slice(k * 3, k * 3 + 3).reduce((a, b) => a + b, 0); return m ? hm(m) : '0'; })]));
}
$('sessions-in').addEventListener('click', (e) => {
  const k = e.target.closest('[data-sk]'); if (k) { sKind = k.dataset.sk; return sessions(); }
  const w = e.target.closest('[data-sw]'); if (w) { sWho = w.dataset.sw; return sessions(); }
  const rg = e.target.closest('[data-sr]'); if (rg) { sRange = Number(rg.dataset.sr); return drawSessions(); }
  if (e.target.closest('[data-rough]')) { sRough = !sRough; return sessions(); }
  const sp = e.target.closest('[data-part]');
  if (sp) { const [i, j] = sp.dataset.part.split('.'), d = $(`sp-${i}-${j}`); d.hidden = !d.hidden; sp.setAttribute('aria-expanded', String(!d.hidden)); return; }
  const c = e.target.closest('[data-copys]');
  if (c) {
    // What is passed on has no name and no title: the person is "the owner" or "a friend".
    const [i, j] = String(c.dataset.copys).split('.'), row = $('sessions-in')._list[Number(i)], x = j == null ? row : row.parts[Number(j)];
    const text = [`TesFlix session: ${x.kind} on ${x.svc}, ${x.who === 'owner' ? 'the owner' : x.who ? 'a friend' : 'person not recorded'}${x.vehicle ? `, ${vehicleText(x.vehicle)} ${x.vehicle.screen || ''} ${x.vehicle.browser || ''}`.trimEnd() : ''}`,
      `Began ${new Date(x.at).toISOString().replace('T', ' ').slice(0, 19)} UTC   Length ${mins(x.secs)}${x.wait == null ? '' : `   Wait to start ${(x.wait / 1000).toFixed(1)} s`}`, `How it went: ${x.went}`,
      ...(x.delay ? [`Delay: ${x.delay.usual} ms usually, ${x.delay.worst} ms at worst (${x.delay.parts.map(([a, n]) => `${a.toLowerCase()} ${n}`).join(', ')})`] : []), ...x.facts.map(([a, b]) => `${a}: ${b}`), ...(x.segs.length ? [`Along it: ${x.segs.map(([s, n]) => `${SEG[s].toLowerCase()} ${mins(n)}`).join(', ')}`] : [])].join('\n');
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    return say('Copied.');
  }
  if (e.target.closest('a, button')) return;
  const r = e.target.closest('tr.clk'); if (r) { const x = $(`sx-${r.dataset.x}`); x.hidden = !x.hidden; }
});

// ---- Words cut off -------------------------------------------------------------------------------------------------
// Words cut off with "…" (a title or a line too long for its column, anywhere on the page, as drawn now or later): held
// under the pointer a moment, they slide along to show the rest at an easy pace, wait, and slide back, again and again
// while the pointer stays; it leaves, they slide back, quicker. With reduced motion, the whole of them as the pointer's tip instead.
const SLIDE = { speed: 45, wait: 350, end: 1200, start: 800 }; // (px a second; ms before it starts, at the end, at the start)
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function cutOf(t) {
  for (let e = t, i = 0; e && e.nodeType === 1 && e !== document.body && i < 4; e = e.parentElement, i++) {
    if (getComputedStyle(e).textOverflow === 'ellipsis') return e.scrollWidth > e.clientWidth + 1 ? e : null;
  }
  return null;
}
// One slide of `el`'s words to `to` (px along), eased at both ends; a newer slide of it ends this one.
function slideTo(el, to, after = 0, fast = false) {
  const from = el.scrollLeft, d = Math.abs(to - from), me = (el._slide || 0) + 1;
  el._slide = me;
  if (!d) return new Promise(r => setTimeout(r, after));
  const ms = Math.max(fast ? 300 : 600, d / (SLIDE.speed * (fast ? 3 : 1)) * 1000);
  return new Promise((done) => {
    const t0 = performance.now() + after;
    const tick = (now) => {
      if (el._slide !== me) return done();
      const k = Math.min(1, Math.max(0, (now - t0) / ms)), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      el.scrollLeft = from + (to - from) * e;
      if (k < 1) requestAnimationFrame(tick); else done();
    };
    requestAnimationFrame(tick);
  });
}
let held = null;
document.addEventListener('pointerover', async (e) => {
  if (e.pointerType === 'touch') return;
  const el = cutOf(e.target);
  if (!el || el === held) return;
  if (calm()) { if (!el.title) el.title = el.textContent.trim(); return; }
  held = el;
  let first = true;
  while (held === el) {
    await slideTo(el, el.scrollWidth - el.clientWidth, first ? SLIDE.wait : SLIDE.start);
    first = false;
    if (held !== el) break;
    await slideTo(el, 0, SLIDE.end);
  }
});
document.addEventListener('pointerout', (e) => {
  if (!held || (e.relatedTarget && held.contains(e.relatedTarget))) return;
  if (!held.contains(e.target)) return;
  const el = held; held = null;
  slideTo(el, 0, 0, true); // (back to the start quicker than it read)
});

// ---- start --------------------------------------------------------------------------------------------------------
// The page opens on Live (no address after #); a link to any other view (#people/owner, #problems/12) opens that one.
{ const [id, arg] = location.hash.slice(1).split('/'); go(id || 'live', arg ? decodeURIComponent(arg) : ''); if (view !== 'today' && view !== 'live') api('/api/admin/today').then(d => { last = d; status(d.status); $('n-people').textContent = d.people.length; }).catch(() => {}); }
// The line at the top kept current each minute; while Live is open, Live's own answers keep it current instead.
setInterval(() => { if (document.hidden || view === 'live') return; if (view === 'today') today(); else api('/api/admin/today').then(d => { last = d; status(d.status); }).catch(() => {}); }, 60000);
