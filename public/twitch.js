// Twitch: following, what's live, categories, a channel's page, search, and signing in.
// It works signed out, except Following, which is the person's own Twitch follows: those show
// once they sign in like a TV (a code at twitch.tv/activate), and streams then play as them.
import { $, esc, enc } from './util.js';
import { goTo, routeNow } from './util.js';
import { HELD, backdrop, chrome, codeTiles } from './app.js';
import { allSections, api, reloadSession, sized, toast, view } from './core.js';
import { BRAND, ICONS } from './icons.js';
import { setupPage, waitLine } from './setup.js';
import { card, liveCard, skeletonVideos } from './cards.js';

const chanTile = (c) => `<a class="card chan tw-chan" href="#/twitch/ch/${enc(c.login)}"><div class="art">${c.avatar ? `<img loading="lazy" src="${esc(c.avatar)}" alt="">` : `<span class="noart">${esc(c.name)}</span>`}</div>
  <div class="t">${esc(c.name)}</div><div class="s">${c.live ? 'Live' : 'Offline'}</div></a>`;
const grid = (items, empty = 'Nothing is live here right now.') => items.length ? `<div class="vgrid">${items.map(liveCard).join('')}</div>` : `<p class="muted">${empty}</p>`;
const channelsRow = (list) => list.length ? `<h2>Channels</h2><div class="row">${list.map(chanTile).join('')}</div>` : '';

export async function showTwitch(tab = '', arg = '') {
  await allSections();
  chrome(true, 'twitch');
  backdrop(HELD);
  const here = routeNow();
  const still = () => routeNow() === here && !!$('tw-body');
  const on = tab === 'cat' ? 'categories' : ['following', 'live', 'categories'].includes(tab) ? tab : '';
  const chips = [['following', 'Following'], ['live', '<i class="yl-dot"></i>Live'], ['categories', 'Categories']]
    .map(([k, l]) => `<a class="chip${k === on ? ' on' : ''}" href="#/twitch/${k}">${l}</a>`).join('');
  const st = await api('/api/twitch/status').catch(() => ({ signedIn: true }));
  if (routeNow() !== here) return;
  const signinCard = st.signedIn ? '' : `<div class="yt-signin glass"><div><b>Sign in to Twitch</b><span>See the channels you follow on Twitch, and watch with your subscriptions. Everything else works without signing in.</span></div><a class="btn" href="#/twitch-signin">Sign in</a></div>`;
  view.innerHTML = `<div class="lib-head"><h1>Twitch</h1><nav class="chips lib-tabs" aria-label="Twitch">${chips}</nav></div>${on === 'following' || !tab ? signinCard : ''}<div id="tw-body">${skeletonVideos()}</div>`;
  const body = $('tw-body');
  try {
    if (tab === 'search' && arg) {
      const { channels } = await api(`/api/twitch/search?q=${enc(arg)}`);
      if (!still()) return;
      body.innerHTML = `<h2>Channels for “${esc(arg)}”</h2>${grid(channels.filter(c => c.live).map(c => c.live), 'None of them is live right now.')}${channelsRow(channels)}`;
    } else if (tab === 'ch' && arg) {
      const c = await api(`/api/twitch/channel/${enc(arg)}`);
      if (!still()) return;
      body.innerHTML = `<div class="tw-head">${c.avatar ? `<img src="${esc(c.avatar)}" alt="">` : ''}<div><h2>${esc(c.name)}</h2>${c.about ? `<p class="muted">${esc(c.about)}</p>` : ''}</div></div>
        ${c.live ? `<h2>Live now</h2>${grid([c.live])}` : '<p class="muted">Offline right now.</p>'}
        ${c.videos.length ? `<h2>Past broadcasts</h2><div class="vgrid">${c.videos.map(v => card(v, true)).join('')}</div>` : ''}`;
    } else if (tab === 'categories') {
      const { items } = await api('/api/twitch/categories');
      if (!still()) return;
      body.innerHTML = `<div class="grid">${items.map(g => `<a class="card" href="#/twitch/cat/${enc(g.name)}"><div class="art">${g.art ? `<img loading="lazy" src="${sized(g.art, 285, 380)}" alt="">` : `<span class="noart">${esc(g.title)}</span>`}</div><div class="t">${esc(g.title)}</div><div class="s">${esc(g.watching)} watching</div></a>`).join('')}</div>`;
    } else if (tab === 'cat' && arg) {
      const r = await api(`/api/twitch/category/${enc(arg)}`);
      if (!still()) return;
      body.innerHTML = `<h2 class="tw-cat">${esc(r.title)}</h2>${grid(r.items)}`;
    } else if (tab === 'live') {
      const { items } = await api('/api/twitch/top');
      if (!still()) return;
      body.innerHTML = grid(items);
    } else {
      // Following: the person's own Twitch follows. Signed out, or following nobody: what's live, so the page is never empty.
      const { channels } = await api('/api/twitch/following');
      if (!channels.length) {
        const { items } = await api('/api/twitch/top');
        if (!still()) return;
        body.innerHTML = `${st.signedIn ? '<p class="muted tw-hint">You don’t follow anyone on Twitch yet.</p>' : ''}<h2>Live now</h2>${grid(items)}`;
        return;
      }
      if (!still()) return;
      body.innerHTML = `${grid(channels.filter(c => c.live).map(c => c.live), 'Nobody you follow is live right now.')}${channelsRow(channels)}`;
    }
  } catch (err) {
    if (still()) body.innerHTML = `<p class="err">${esc(err.message)}</p>`;
  }
}

// Signing in like a TV: a code you approve at twitch.tv/activate on your phone.
export let twTimer = null;
export async function showTwitchSignin() {
  await allSections();
  chrome(false);
  clearTimeout(twTimer);
  const opts = { close: '#/twitch' };
  setupPage(`<div class="sc-body sc-center">${waitLine('Getting a code from Twitch…')}</div>`, { ...opts, narrow: true });
  let r;
  try { r = await api('/api/twitch/signin', { body: {} }); }
  catch (err) { setupPage(`<div class="sc-body sc-center"><h1>Couldn’t start the sign-in</h1><p class="err">${esc(err.message)}</p><a class="btn" href="#/twitch">Back</a></div>`, { ...opts, narrow: true }); return; }
  setupPage(`<div class="sc-qr"><div class="qr">${r.qr}</div></div>
    <div class="sc-body">
      <div class="sc-title"><span class="ob-ico twitch">${BRAND.twitch}</span><h1>Sign in to Twitch</h1></div>
      <ol class="sc-steps">
        <li><span>1</span><span class="st-say">Scan the code, or open <b>twitch.tv/activate</b></span></li>
        <li><span>2</span>${codeTiles(r.code)}</li>
        <li><span>3</span>Tap <b>Authorize</b></li>
      </ol>
      ${waitLine('Waiting for Twitch…', 'tw-state')}
    </div>`, opts);
  const poll = async () => {
    if (routeNow() !== '#/twitch-signin') return;
    try {
      const s = await api('/api/twitch/signin');
      if (s.state === 'done') { toast('Signed in to Twitch'); await reloadSession(); goTo('#/twitch'); return; }
      if (s.state === 'error') { $('tw-state').className = 'err'; $('tw-state').textContent = s.message || 'Twitch didn’t accept the sign-in.'; return; }
      if (s.state === 'none') return showTwitchSignin();
    } catch {}
    twTimer = setTimeout(poll, 3000);
  };
  twTimer = setTimeout(poll, 3000);
}
