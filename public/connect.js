// Phone side of "Add a source": the code shown on the car authorises this
// page to add one source to the TesFlix server.
import { $, esc, clean, pretty, sleep } from './util.js';

const hash = new URLSearchParams(location.hash.slice(1));
const fromQr = clean(hash.get('c')).length === 8;
if (hash.get('c')) $('code').value = pretty(clean(hash.get('c')));
// Keep the code out of the address bar and history once it's in the field.
history.replaceState(null, '', location.pathname);

// Scanned from the car: show the code as a small pill instead of a field.
function showCode() {
  $('code-row').hidden = true;
  $('code-pill').hidden = false;
  $('code-pill-t').textContent = $('code').value;
}
if (fromQr) showCode();

$('code').addEventListener('input', () => { $('code').value = pretty(clean($('code').value)); });

function err(msg) { $('err').textContent = msg || ''; }

async function post(path, body = {}) {
  const code = clean($('code').value);
  if (code.length !== 8) throw new Error('Enter the 8-character code from the vehicle’s screen.');
  const r = await fetch(`/api/pair/${code}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'TesFlix didn’t answer. Try again.');
  return j;
}

function done(name, where) {
  $('app').innerHTML = `<header class="ph-head"><span class="ph-brand"><img src="favicon.svg" alt="">TesFlix</span></header>
    <div class="ph-done fade-in" role="status"><span class="tick" aria-hidden="true"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg></span>
    <h1>${esc(name || 'Your media')} added</h1><p>${where === 'tv' ? 'It’s in Live TV on the vehicle.' : where === 'stremio' ? 'It’s in Stremio on the vehicle.' : 'Pick libraries on the vehicle.'}</p></div>`;
}

// Tabs
function showTab(t) {
  document.querySelectorAll('#tabs button').forEach(b => { const on = b.dataset.t === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
  document.querySelectorAll('form[data-t]').forEach(f => { f.hidden = f.dataset.t !== t; });
  err('');
}
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.t); };

// IPTV: an Xtream login, a playlist link or one stream's link
let kind = 'xtream';
document.querySelectorAll('[data-k]').forEach(b => {
  b.onclick = () => {
    kind = b.dataset.k;
    document.querySelectorAll('[data-k]').forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
    $('k-xtream').hidden = kind !== 'xtream';
    $('k-m3u').hidden = kind !== 'm3u';
    $('k-stream').hidden = kind !== 'stream';
    $('k-guide').hidden = kind === 'stream'; // (one stream has no guide to name)
    err('');
  };
});

document.querySelectorAll('[data-show]').forEach(b => {
  b.onclick = () => { const i = $(b.dataset.show); const show = i.type === 'password'; i.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show'; };
});

async function busy(form, fn) {
  const btn = form.querySelector('button[type="submit"]');
  const label = btn.innerHTML;
  btn.disabled = true; btn.textContent = 'Working…';
  err('');
  try { await fn(btn); } catch (e) { err(e.message); }
  if (document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = label; }
}

// Plex: go to Plex's sign-in page; it sends us back here with #…&plex=1.
$('f-plex').onsubmit = (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    const r = await post('plex/start');
    location.href = r.authUrl;
  });
};
async function finishPlex() {
  showTab('plex');
  $('f-plex').hidden = true;
  $('lede').hidden = false;
  $('lede').innerHTML = '<span class="waiting">Finishing the Plex sign-in…</span>';
  for (let i = 0; i < 60; i++) {
    try {
      const r = await post('plex/check');
      if (r.done) return done(r.name);
    } catch (e) { $('lede').hidden = true; err(e.message); return; }
    await sleep(2000);
  }
  $('lede').hidden = true;
  err('Plex didn’t confirm the sign-in. Scan the code on the vehicle again.');
}

// Jellyfin: Quick Connect by default, password if asked or if it's turned off.
let jfPassword = false;
$('jf-mode').onclick = () => {
  jfPassword = !jfPassword;
  $('jf-pass').hidden = !jfPassword;
  $('jf-go').textContent = jfPassword ? 'Connect' : 'Continue';
  $('jf-mode').textContent = jfPassword ? 'Use Quick Connect' : 'Use a password';
};
$('f-jellyfin').onsubmit = (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    const server = $('jf-server').value.trim();
    if (!server) throw new Error('Enter the server address.');
    if (jfPassword) {
      const r = await post('jellyfin/password', { server, username: $('jf-user').value, password: $('jf-pw').value });
      return done(r.name);
    }
    const s = await post('jellyfin/start', { server });
    if (!s.quickConnect) {
      if (!jfPassword) $('jf-mode').click();
      throw new Error(`Quick Connect is off on ${s.server || 'this server'}. Use your password.`);
    }
    $('f-jellyfin').innerHTML = `<p class="ph-step">Jellyfin › Profile › Quick Connect</p>
      <div class="ph-code fade-in" aria-label="Quick Connect code">${esc(String(s.code).replace(/\D/g, ''))}</div><p class="waiting">Waiting for Jellyfin…</p>`;
    for (let i = 0; i < 150; i++) {
      await sleep(2000);
      const r = await post('jellyfin/check');
      if (r.done !== false) return done(r.name);
    }
    throw new Error('That Quick Connect code expired. Reload and try again.');
  });
};

$('f-iptv').onsubmit = (e) => {
  e.preventDefault();
  busy(e.target, async () => {
    const guide = $('guide').value;
    const r = kind === 'xtream'
      ? await post('xtream', { server: $('xt-server').value, username: $('xt-user').value, password: $('xt-pw').value, guide })
      : kind === 'stream' ? await post('stream', { url: $('st-url').value.trim(), name: $('st-name').value })
      : await post('m3u', { url: $('m3u-url').value.trim(), guide });
    done(r.name, r.where);
  });
};

$('f-stremio').onsubmit = (e) => {
  e.preventDefault();
  busy(e.target, async () => { const r = await post('stremio', { url: $('sr-url').value.trim() }); done(r.name, r.where); });
};

// A Stremio add-on asked for on the vehicle: this page is its form alone. (/stremio: the address printed under the code)
if (hash.get('t') === 'stremio' || location.pathname === '/stremio') {
  showTab('stremio');
  $('tabs').hidden = true;
  $('title').textContent = 'Add a Stremio add-on';
  document.title = 'Add a Stremio add-on · TesFlix';
}

// Asked for from Live TV on the vehicle: this page is its form alone, and the three ways in take the tabs' place.
if (hash.get('t') === 'iptv' || location.pathname === '/tv') { // (/tv: the address printed under the vehicle's Live TV code)
  showTab('iptv');
  $('tabs').hidden = true;
  $('title').textContent = 'Add Live TV';
  document.title = 'Add Live TV · TesFlix';
  document.querySelector('.ph-kinds').className = 'ph-tabs';
}

if (hash.get('plex') === '1') finishPlex();
else if (fromQr) {
  // Check the code right away so a stale QR says so before you type a password.
  fetch(`/api/pair/${clean($('code').value)}`).then(async r => {
    if (r.ok) return;
    err((await r.json().catch(() => ({}))).error || '');
    $('code-row').hidden = false; $('code-pill').hidden = true;
  }).catch(() => {});
}
