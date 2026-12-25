// Xbox: signing in, how the account stands with Cloud Gaming, and the consoles it lists
// (Settings → Sources → Games). The games and the consoles are on the Games page (games.js).
import { $, esc } from './util.js';
import { routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles } from './app.js';
import { allSections, api, reloadSession, toast } from './core.js';
import { PAD_SVG, glAccount, glDev, glRows } from './games.js';
import { setupPage, waitLine } from './setup.js';

export let xbTimer = null;
export async function showXbox() {
  await allSections();
  chrome(false);
  backdrop(HELD);
  clearTimeout(xbTimer);
  const opts = { close: '#/settings/sources' };
  setupPage(`<div class="sc-body sc-center">${waitLine('Checking Xbox…')}</div>`, { ...opts, narrow: true });
  let st;
  try { st = await api('/api/xbox/status'); } catch (err) { st = { signedIn: false, error: err.message }; }
  if (routeNow() !== '#/games/xbox') return;
  if (st.signedIn) {
    // Cloud Gaming's facts at the left; the account's consoles at the right, each saying whether it can be played or what to turn on.
    const facts = st.ok
      ? [['Service', st.service], ['Region', st.region || '—'], ['Games you can play', st.titles != null ? String(st.titles) : `couldn’t be listed (${st.titlesError || 'no answer'})`]]
      : [['Stopped at', st.step], ['Xbox said', [st.error, st.detail].filter(Boolean).join(' · ')]];
    const list = st.consoles || [];
    setupPage(glAccount({
      tile: `<span class="ob-ico iptv">${PAD_SVG}</span>`, title: 'Xbox', who: st.account, outId: 'xb-out', open: !!st.ok,
      left: `<h2>Cloud Gaming</h2>${glRows(facts)}`,
      right: `<h2>Your consoles</h2>${list.length ? list.map(c => c.remote ? glDev(c.name, c.type, 'Ready', 'free') : glDev(c.name, 'Turn on Remote features on the console', 'Not ready', 'off')).join('') : '<p class="gl-how">No console on this account.</p>'}`,
      note: st.ok ? 'Without Game Pass Ultimate, Xbox shows its advertisements before a cloud game starts.' : 'Signed in, but the service didn’t let this account in.',
    }), opts);
    $('xb-out').onclick = async () => { await api('/api/xbox/signout', { body: {} }).catch(err => toast(err.message)); await reloadSession(); showXbox(); };
    return;
  }
  let r;
  try { r = await api('/api/xbox/signin', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p><a class="btn" href="#/settings/sources">Back</a></div>`, { ...opts, narrow: true }); return; }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico iptv">${PAD_SVG}</span><h1>Sign in to Xbox</h1></div>
      <ol class="sc-steps">
        <li><span>1</span><span class="st-say">Scan the code, or open <b>microsoft.com/link</b></span></li>
        <li><span>2</span>${codeTiles(r.code)}</li>
        <li><span>3</span>Sign in with your Microsoft account</li>
      </ol>
      ${waitLine('Waiting for Microsoft…', 'xb-state')}
    </div>`, opts);
  const poll = async () => {
    if (routeNow() !== '#/games/xbox') return;
    try {
      const s = await api('/api/xbox/signin');
      if (s.state === 'done') { toast('Signed in to Xbox'); await reloadSession(); return showXbox(); } // (the Games tab appears for a friend)
      if (s.state === 'error') { $('xb-state').className = 'err'; $('xb-state').textContent = s.message || 'Microsoft didn’t accept the sign-in.'; return; }
      if (s.state === 'none') return showXbox();
    } catch {}
    xbTimer = setTimeout(poll, 3000);
  };
  xbTimer = setTimeout(poll, 3000);
}
