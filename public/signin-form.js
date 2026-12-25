// TesFlix's own sign-in form: the one way a password is typed for a service played in a Chrome on the server (Netflix,
// Disney+, HBO Max, Paramount+, Hulu, Apple TV). It asks for whatever the service's sign-in page is asking for just now
// and shows the service's own buttons; what is typed is entered into that page by the TesFlix server (lib/netflix.js,
// lib/webvideo.js, lib/appletv.js) and kept nowhere. Being our own boxes, they read at the phone's own size, zoom, take
// a paste and a saved password, and a code from a text message.
// Used on the phone a vehicle's QR code opens (netflix-phone.js, web-phone.js), and in the sign-in card itself on a
// screen with a keyboard of its own (netflix.js, web.js, appletv.js). The code in the address is what lets it do that;
// it ends when the sign-in is done or after ten minutes.
import { esc } from './util.js';

/** How each kind of box the service asks for is made: the keyboard a phone offers, and what it fills in by itself. */
export const KIND = {
  email: { type: 'email', inputmode: 'email', autocomplete: 'username' },
  password: { type: 'password', autocomplete: 'current-password' },
  code: { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code' },
  text: { type: 'text', autocomplete: 'off' },
};
/** A box's attributes. A code the service's box says may hold letters (`num` false) gets a keyboard with letters. */
export const kindAttrs = (k, num = true) => Object.entries({ ...(KIND[k] || KIND.text), ...(k === 'code' && !num ? { inputmode: 'text' } : {}) }).map(([a, v]) => `${a}="${v}"`).join(' ');
const NAMED = { email: 'Email', password: 'Password', code: 'Code' }; // (a box the service gives no words of its own)

/** The live picture's see-through typing box (netflix-view.js), made like the service's box that was touched (the
 *  server's `k`: lib/netflix.js BOXES), so a phone offers that box's keyboard and fills it as it would. */
export const BOX = {
  email: { type: 'email', inputMode: 'email', autocomplete: 'username' },
  password: { type: 'password', inputMode: 'text', autocomplete: 'current-password' },
  number: { type: 'text', inputMode: 'numeric', autocomplete: 'one-time-code' },
  search: { type: 'search', inputMode: 'search', autocomplete: 'off' },
  text: { type: 'text', inputMode: 'text', autocomplete: 'off' },
};
export const boxOf = (k) => BOX[k] || BOX.text;

/** Where a service's sign-in code is used. */
export const signinUrl = (svc, code) => (svc === 'netflix' ? `/api/netflix/signin/${encodeURIComponent(code)}`
  : svc === 'appletv' ? `/api/appletv/signin/${encodeURIComponent(code)}`
  : `/api/web/${encodeURIComponent(svc)}/signin/${encodeURIComponent(code)}`);

/** A code as typed, pasted or filled from a message ("123 456", "123-456"): its digits alone, or with a box that takes
 *  letters everything but spaces and dashes; then cut to the box's length. The length is applied here, after the
 *  cleaning, never by the box itself (a box's own limit would cut "123 456" to "123 45"). */
export const cleanCode = (v, num = true, max = 0) => { const s = String(v || '').replace(num ? /\D+/g : /[\s\-.]+/g, ''); return max > 0 ? s.slice(0, max) : s; };
/** The keyboard's Enter for box `i` of `n`: Next moves on to the next box, Go on the last one sends the step. */
export const enterKey = (i, n) => (i < n - 1 ? 'next' : 'go');
/** The line under the heading: the service's heading for this step, left out when it only says the heading again
 *  ("Sign in" under "Sign in to Netflix"). */
export function stepLine(head, title) {
  const plain = (s) => String(s || '').toLowerCase().replace(/[ \s]+/g, ' ').replace(/[^\p{L}\p{N} +]/gu, '').trim();
  const h = plain(head), t = plain(title);
  if (!h || /^(sign|log) ?in$/.test(h) || (t && (t === h || t.startsWith(h)))) return '';
  return String(head).trim();
}
/** When the vehicle's QR code is made again: a minute before its code's ten minutes run out (half a minute at least). */
export const renewIn = (expiresIn) => { const s = Number(expiresIn); return s > 0 ? Math.max(30, s - 60) * 1000 : 9 * 60e3; };

/** The line under the form of a service that plays in standard definition only here (services.js `sd`): said there, once. */
export const SD_LINE = 'Plays in standard definition.';
/** The one line under the form: what the person needs to know (the service sees the server, a new device to it). */
export const newDevice = (name) => `${name} may ask if it’s you.`;
/** The form's place in a sign-in card of the app (ids from `p`), and its parts for ownForm(). */
export const formHtml = (p) => `<p class="nfp-step" id="${p}-step" aria-live="polite"></p><div id="${p}-notes"></div><form class="nfp-form" id="${p}-form" novalidate></form><p class="err" id="${p}-err" role="alert"></p>`;
export const formParts = (p) => ({ step: document.getElementById(`${p}-step`), notes: document.getElementById(`${p}-notes`), form: document.getElementById(`${p}-form`), err: document.getElementById(`${p}-err`) });

// What comes into view fades in (0.18 s; at once with reduced motion: style.css .nfp-in).
const fade = (el) => { if (!el) return; el.classList.remove('nfp-in'); void el.offsetWidth; el.classList.add('nfp-in'); };
// The eye on a password box (the app's line icons): open to show what is typed, struck through to hide it again.
const EYE = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"></path><circle cx="12" cy="12" r="2.8"></circle></svg>';
const EYE_OFF = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"></path><circle cx="12" cy="12" r="2.8"></circle><path d="M4 4l16 16"></path></svg>';
// The service's own words on a step: its errors always; its other lines only on a step that isn't the email or password
// (a code: where it was sent; a choice: what is being chosen), two at most. Under an email or a password box they say what
// the account is or who owns the service, and are left out.
const quiet = (form) => {
  const all = (Array.isArray(form.notes) ? form.notes : []).map(lineOf).filter(Boolean), fields = form.fields || [];
  const need = !fields.some(f => f.kind === 'email' || f.kind === 'password');
  return [...all.filter(x => x.error), ...(need ? all.filter(x => !x.error).slice(0, 2) : [])];
};
const lineOf = (x) => (typeof x === 'string' ? { text: x, error: false, near: 0 } : x && typeof x === 'object' && x.text ? x : null);
let forms = 0;

/** Keep a vehicle's QR code (`box`, the card's .qr) fresh: `ask()` makes a new code ({qr, expiresIn}), and the new code
 *  fades in over the old one before its ten minutes run out. Stops when the card is gone or `alive()` says so. */
export function renewQr(box, expiresIn, ask, alive = () => true) {
  let t = 0;
  const later = (s) => { clearTimeout(t); t = setTimeout(go, renewIn(s)); };
  async function go() {
    if (!box.isConnected || !alive()) return;
    let r = null; try { r = await ask(); } catch {}
    if (!box.isConnected || !alive()) return;
    if (!r || !r.qr) { t = setTimeout(go, 30e3); return; } // (not made just now: asked again in half a minute, the old code still good for a minute)
    const next = document.createElement('div');
    next.className = 'qr-next nfp-in';
    next.innerHTML = r.qr;
    box.appendChild(next);
    setTimeout(() => { if (box.isConnected && next.isConnected) box.innerHTML = r.qr; }, 400); // (faded in: the old one under it goes)
    later(r.expiresIn);
  }
  later(expiresIn);
  return { stop: () => clearTimeout(t) };
}

/** Run the form in `el` ({step, notes, form, err}) against `url` (signinUrl) for the service named `name`, under the
 *  heading `title`. done(): signed in. stuck: said when the service's page didn't move on and said nothing. again:
 *  offered when the code has ended (the card's own, which makes a new one); with none, the server's words are said.
 *  Answers {stop}. */
export function ownForm({ el, url, name, title = '', done, stuck, again }) {
  let finished = false, timer = null, shown = '', headNow = '', linesNow = '', busy = false, over = 0;
  const uid = `nfp${++forms}`;
  const err = (t) => { if (el.err.textContent === (t || '')) return; el.err.textContent = t || ''; if (t) fade(el.err); };
  const alive = () => !finished && el.form.isConnected;
  const stop = () => { finished = true; clearTimeout(timer); };
  // The service's lines: its own words under the heading, and its errors in the app's error colour, under the box they
  // are about (else the last box; with no box, with the rest). Each is put in only when it changes, so it is said once.
  function lines(list) {
    const all = (Array.isArray(list) ? list : []).map(lineOf).filter(Boolean);
    const boxes = [...el.form.querySelectorAll('.nfp-field')];
    const sig = JSON.stringify([all, boxes.length]);
    if (sig === linesNow) return;
    linesNow = sig;
    const loose = all.filter(x => !x.error || !boxes.length);
    el.notes.innerHTML = loose.map(x => `<p class="nfp-note${x.error ? ' nfp-err' : ''}"${x.error ? ' role="alert"' : ''}>${esc(x.text)}</p>`).join('');
    if (loose.length) fade(el.notes);
    for (const p of el.form.querySelectorAll('.nfp-err')) p.remove();
    for (const box of el.form.querySelectorAll('input[aria-invalid]')) { box.removeAttribute('aria-invalid'); box.removeAttribute('aria-describedby'); }
    all.filter(x => x.error && boxes.length).forEach((x, k) => {
      const field = el.form.querySelector(`.nfp-field[data-f="${Number(x.near) || 0}"]`) || boxes[boxes.length - 1];
      const p = document.createElement('p');
      p.className = 'nfp-err nfp-in'; p.id = `${uid}-e${k}`; p.setAttribute('role', 'alert'); p.textContent = x.text;
      field.appendChild(p);
      const box = field.querySelector('input');
      if (box) { box.setAttribute('aria-invalid', 'true'); box.setAttribute('aria-describedby', [box.getAttribute('aria-describedby'), p.id].filter(Boolean).join(' ')); }
    });
  }
  function render(form) {
    // Drawn again only when the service's page has moved on: what is being typed is left alone.
    const sig = JSON.stringify([form.head, form.fields.map(f => [f.label, f.kind]), form.buttons.map(b => b.text)]);
    if (sig !== shown) {
      shown = sig;
      const empty = !form.fields.length && !form.buttons.length, n = form.fields.length;
      el.step.textContent = headNow = empty ? `Starting ${name}…` : stepLine(form.head, title);
      el.form.innerHTML = form.fields.map((f, k) => {
        const code = f.kind === 'code', num = f.num !== false, id = `${uid}-${f.i}`;
        return `<div class="nfp-field" data-f="${f.i}"><label for="${id}">${esc(f.label || NAMED[f.kind] || '')}</label><span class="nfp-box">
          <input class="field${f.kind === 'password' ? ' nfp-pw' : ''}" id="${id}" data-i="${f.i}" ${kindAttrs(f.kind, num)} enterkeyhint="${enterKey(k, n)}" ${code ? `data-code="${num ? 1 : 0}" data-max="${f.max || 0}"` : f.max ? `maxlength="${f.max}"` : ''} autocapitalize="off" autocorrect="off" spellcheck="false">
          ${f.kind === 'password' ? `<button class="nfp-eye" type="button" data-eye aria-label="Show password" aria-pressed="false">${EYE}</button>` : ''}</span></div>`;
      }).join('')
        // (A code step with no button of its own goes on when the last digit is typed, as the service's does. Ours has a button too.)
        + `<div class="nfp-btns">${form.fields.length && !form.buttons.some(b => b.main) ? '<button class="btn" type="submit" data-press="0">Continue</button>' : ''}${form.buttons.map(b => `<button class="btn${b.main ? '' : ' ghost'}" type="${b.main ? 'submit' : 'button'}" data-press="${b.i}">${esc(b.text)}</button>`).join('')}</div>`;
      linesNow = '';
      fade(el.form);
      const first = el.form.querySelector('input');
      if (first) first.focus({ preventScroll: true });
    }
    lines(quiet(form));
  }
  // While the server types into the service's page and waits for its answer: the button pressed turns into the app's
  // small spinner, and nothing in the form can be changed or pressed (the boxes keep the keyboard up).
  function hold(on, pressed) {
    el.form.setAttribute('aria-busy', on ? 'true' : 'false');
    for (const b of el.form.querySelectorAll('button')) { b.disabled = on; b.classList.toggle('nfp-busy', on && b === pressed); }
    for (const box of el.form.querySelectorAll('input')) box.readOnly = on;
  }
  // Another of the person's screens plays one of the services played in their server's Chrome: this service's page coming
  // up for the sign-in would stop it, so it is asked here first (lib/players.js). "Sign in now" asks again naming what it
  // was asked about (`over`); Not now stops here. A following screen below Choose can't take it: said, nothing more.
  function askFirst(u) {
    shown = '';
    el.step.textContent = u.signin ? `${u.screen} is signing in to ${u.svc}` : `${u.svc} is playing on ${u.screen}`;
    el.form.innerHTML = u.locked ? '' : `<div class="nfp-btns"><button class="btn" type="button" data-go="${Number(u.n) || 0}">Sign in now</button><button class="btn ghost" type="button" data-go="0">Not now</button></div>`;
    lines(u.locked ? [`${u.screen} has the controls`] : u.title ? [u.title] : []);
    fade(el.form);
    if (u.locked) stop();
  }
  function take(j) {
    if (!j) return;
    if (j.state === 'busy' && j.inUse) { if (!finished) askFirst(j.inUse); return; }
    if (j.state === 'done') { stop(); if (done) done(); return; }
    if (j.state === 'error') {
      stop();
      el.step.textContent = headNow = ''; // (no "Starting…" left over the error)
      err(again ? 'That sign-in ended.' : j.error || 'That code expired. Scan the code on the vehicle again.');
      el.form.innerHTML = again ? '<div class="nfp-btns"><button class="btn ghost" type="button" data-again>Start again</button></div>' : '';
      return;
    }
    err('');
    if (j.form) render(j.form);
  }
  async function poll() {
    if (!alive()) return stop();
    if (!busy) { try { take(await (await fetch(over ? `${url}?over=${over}` : url, { headers: { accept: 'application/json' } })).json()); } catch { /* a dropped network: the next tick tries again */ } }
    clearTimeout(timer);
    if (alive() && !el.form.querySelector('[data-go]')) timer = setTimeout(poll, 2500); // (asked: it waits for the answer)
  }
  // A button: everything typed goes with it, and the service's next step is shown.
  async function press(i) {
    if (busy || !alive()) return;
    busy = true;
    const fields = {};
    for (const box of el.form.querySelectorAll('input[data-i]')) if (box.value) fields[box.dataset.i] = box.value;
    hold(true, el.form.querySelector(`button[data-press="${Number(i) || 0}"]`) || el.form.querySelector('button[type="submit"]'));
    const was = shown;
    shown = '';
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ fields, press: Number(i), ...(over ? { over } : {}) }) });
      const j = await r.json();
      take(j);
      // The same step again with nothing said: the service didn't take it (a wrong password it says nothing about, a check it wants on its own page).
      if (j && j.form && shown === was && !j.form.notes.length && stuck) err(stuck);
      if (!(j && (j.form || ['busy', 'error', 'done'].includes(j.state)))) { shown = was; el.step.textContent = headNow; } // (no answer of the form's: the step stays as it was)
    } catch { err('Couldn’t reach TesFlix. Try again.'); shown = was; el.step.textContent = headNow; }
    hold(false);
    busy = false;
  }
  el.form.addEventListener('submit', (e) => { e.preventDefault(); const b = el.form.querySelector('button[type="submit"]') || el.form.querySelector('button[data-press]'); if (b) press(b.dataset.press); });
  // A code is cleaned as it comes in (typed, pasted or filled from a message), and sent when it is whole.
  el.form.addEventListener('input', (e) => {
    const box = e.target;
    if (!box.matches || !box.matches('input[data-code]')) return;
    const max = Number(box.dataset.max) || 0, v = cleanCode(box.value, box.dataset.code === '1', max);
    if (v !== box.value) box.value = v;
    if (max && v.length >= max) press(0);
  });
  // Enter (the keyboard's Next) in any box but the last goes on to the next box; in the last one (Go) it sends the step.
  el.form.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches || !e.target.matches('input[data-i]')) return;
    const boxes = [...el.form.querySelectorAll('input[data-i]')], k = boxes.indexOf(e.target);
    if (enterKey(k, boxes.length) === 'next') { e.preventDefault(); boxes[k + 1].focus(); }
  });
  el.form.addEventListener('pointerdown', (e) => { if (e.target.closest('button[data-eye]')) e.preventDefault(); }); // (the eye leaves the keyboard where it is)
  el.form.addEventListener('click', (e) => {
    const eye = e.target.closest('button[data-eye]');
    if (eye) {
      const box = eye.parentElement.querySelector('input'), show = box.type === 'password';
      box.type = show ? 'text' : 'password'; // (its autocomplete stays current-password)
      eye.innerHTML = show ? EYE_OFF : EYE; eye.setAttribute('aria-pressed', String(show)); eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      return;
    }
    if (e.target.closest('button[data-again]')) { if (again) again(); return; }
    const go = e.target.closest('button[data-go]');
    if (go) { el.form.innerHTML = ''; if (Number(go.dataset.go)) { over = Number(go.dataset.go); el.step.textContent = `Starting ${name}…`; lines([]); poll(); } else stop(); return; }
    const b = e.target.closest('button[data-press]'); if (b && b.type !== 'submit') press(b.dataset.press);
  });
  el.step.textContent = `Starting ${name}…`;
  poll();
  return { stop };
}
