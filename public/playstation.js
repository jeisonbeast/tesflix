// PlayStation Network: a person's own Sony sign-in, and the consoles it lists (Settings → Sources → Games).
// A console listed here is played through PSN wherever it is, with no code; the panels are on the Games page
// (games.js). The owner's consoles linked at home with the code are their own page (showPsAdd).
import { $, esc } from './util.js';
import { routeNow } from './util.js';
import { HELD, backdrop, chrome } from './app.js';
import { allSections, api, reloadSession, toast } from './core.js';
import { PAD_SVG, glAccount, glDev } from './games.js';
import { pairInto, setupPage, waitLine } from './setup.js';

export async function showPsn() {
  await allSections();
  chrome(false);
  backdrop(HELD);
  const opts = { close: '#/settings/sources' };
  const here = () => routeNow() === '#/games/psn';
  setupPage(`<div class="sc-body sc-center">${waitLine('Checking PlayStation…')}</div>`, { ...opts, narrow: true });
  let st;
  try { st = await api('/api/ps/psn?fresh=1'); } catch (err) { st = { signedIn: false, allowed: true, consoles: [], error: err.message }; }
  if (!here()) return;
  const title = `<div class="sc-title long"><span class="sc-tile ps">${PAD_SVG}</span><h1>PlayStation Network</h1></div>`;
  if (!st.allowed) {
    setupPage(`<div class="sc-body sc-center">${title}<p class="muted">PlayStation is the owner’s on this server.</p><a class="btn" href="#/settings/sources">Back</a></div>`, { ...opts, narrow: true });
    return;
  }
  if (st.signedIn) {
    const list = st.consoles || [];
    // Each console says how it is played: through PSN, at home (the owner's, linked with the code), or what to turn on.
    const row = (c) => !c.remotePlay ? glDev(c.name, 'Turn on Remote Play on the console', 'Not ready', 'off')
      : c.home ? glDev(c.name, 'Linked at home, with the code', 'At home') : glDev(c.name, 'Plays through PlayStation Network, with no code', 'Ready', 'free');
    setupPage(glAccount({
      tile: `<span class="sc-tile ps">${PAD_SVG}</span>`, title: 'PlayStation Network', who: st.account, outId: 'psn-out',
      left: `<h2>Your consoles</h2>${list.length ? list.map(row).join('') : `<p class="gl-how">${st.error ? 'Sony isn’t answering.' : 'No PS5 on this account.'}</p>`}`,
      right: `<h2>Good to know</h2>${list.some(c => c.remotePlay && !c.home) ? '<p class="gl-how">Your PS5 is on the Games page. Starting takes up to a minute: it is reached through PlayStation Network.</p>' : ''}${list.some(c => c.home) ? '<p class="gl-how">Your PS5 at home shows the game you played last.</p>' : ''}<p class="gl-how">A PS5 appears here once it is signed in to this account with Remote Play on.</p>`,
    }), opts);
    $('psn-out').onclick = async () => { await api('/api/ps/signout', { body: {} }).catch(err => toast(err.message)); await reloadSession(); showPsn(); };
    return;
  }
  setupPage(`<div class="sc-qr" id="pair-qr"><div class="qr qr-wait"></div></div>
    <div class="sc-body">
      ${title}
      <p class="sc-lede">Scan with your phone and sign in to your PlayStation account. Your PS5 needs Remote Play on.</p>
      ${waitLine('Waiting for your phone…', 'pair-state')}
    </div>`, opts);
  pairInto(async () => { toast('Signed in to PlayStation'); await reloadSession(); if (here()) showPsn(); }, 'psnme')
    .catch(err => { if ($('pair-qr')) $('pair-qr').innerHTML = `<p class="err">${esc(err.message)}</p>`; });
}
