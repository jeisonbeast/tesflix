// An invite, opened from its link (invite.html#i=<token>): the person accepts it with their Plex account, which ties
// the invite to that account (lib/invites.js). From then on that account signs their vehicles in.
import { $, esc, sleep } from './util.js';

const hash = new URLSearchParams(location.hash.slice(1));
const token = String(hash.get('i') || '');
history.replaceState(null, '', location.pathname); // (the token stays out of history)

const HEAD = '<header class="ph-head"><span class="ph-brand"><img src="favicon.svg" alt="">TesFlix</span></header>';
const TICK = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';
const fail = (msg) => { $('err').textContent = msg; };

async function post(path = '') {
  const r = await fetch(`/api/invite${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'TesFlix didn’t answer. Try again.');
  return j;
}

// Accepted: what to do next, in the vehicle.
function accepted(d, fresh) {
  const as = d.label || d.account;
  $('app').innerHTML = `${HEAD}
    <div class="ph-done inv-done fade-in" role="status"><span class="tick" aria-hidden="true">${TICK}</span>
    <h1>${fresh ? 'You’re in' : 'Already accepted'}</h1>
    <p>${as ? `This invite belongs to <b>${esc(as)}</b>.` : 'This invite is accepted.'}</p>
    <ol class="inv-steps">
      <li><span class="inv-n">1</span><span>In your vehicle’s browser, open <b class="inv-host">${esc(d.host)}</b></span></li>
      <li><span class="inv-n">2</span><span>Scan the code on its screen with your phone</span></li>
      <li><span class="inv-n">3</span><span>Sign in with ${as ? `<b>${esc(as)}</b>` : 'the same Plex account'}</span></li>
    </ol>
    <a class="btn ghost ph-btn press" href="/">Open TesFlix here</a></div>`;
}
// The owner's own account: it needs no invite, and the invite stays for whoever it was sent to.
function ownerHere(d) {
  $('app').innerHTML = `${HEAD}
    <div class="ph-done fade-in" role="status"><span class="tick wait" aria-hidden="true">${TICK}</span>
    <h1>That’s the owner’s account</h1>
    <p><b>${esc(d.label || '')}</b> already owns this TesFlix and needs no invite. The invite is still good for the person it was sent to.</p>
    <a class="btn ghost ph-btn press" href="/">Open TesFlix</a></div>`;
}

async function finishPlex() {
  $('title').textContent = 'Almost there';
  $('lede').textContent = 'Finishing the Plex sign-in…';
  for (let i = 0; i < 60; i++) {
    try {
      const r = await post('/plex/check');
      if (r.done) return r.ownerAccount ? ownerHere(r) : accepted(r, true);
    } catch (e) { $('lede').textContent = ''; $('title').textContent = 'Your invite'; return fail(e.message); }
    await sleep(2000);
  }
  $('lede').textContent = '';
  fail('Plex didn’t confirm the sign-in. Open the invite’s link again.');
}

(async () => {
  if (token.length < 20) { $('title').textContent = 'This link isn’t complete'; return fail('Open the link from your invite email again, or ask for a new invite.'); }
  if (hash.get('p') === 'plex') return finishPlex();
  let d;
  try { d = await post(); } catch (e) { $('title').textContent = 'This invite has ended'; return fail(e.message); }
  if (d.accepted) return accepted(d, false);
  $('eyebrow').hidden = false;
  $('title').textContent = d.owner ? `${d.owner} invited you` : 'You’re invited';
  $('lede').textContent = `${d.name ? `${d.name}, your` : 'Your'} place on this TesFlix is ready: films, shows, live TV and music on your vehicle’s screen.`;
  $('buttons').hidden = false;
  $('plex').onclick = async () => {
    $('plex').disabled = true; fail('');
    try { location.href = (await post('/plex/start')).authUrl; }
    catch (e) { fail(e.message); $('plex').disabled = false; }
  };
})();
