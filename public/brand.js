// This server's own name, colour and logo, where its owner set them (the admin page's Access → Branding; lib/brand.js
// on the server): the mark at the top of a page, the page's title, and one colour for what a page stresses.
// A page loads this file beside its own; it draws from what it last knew at once, asks the server, and draws again
// if that changed. A page that makes its heading again later (the phone pages do, as a sign-in goes on) is watched
// and marked again; the app's own sign-in screen calls applyBrand() when it is drawn.
const KEY = 'tc-brand', PLAIN = { name: 'TesFlix', custom: false, accent: null, logo: null };
const read = () => { try { const b = JSON.parse(localStorage.getItem(KEY) || 'null'); return b && typeof b.name === 'string' ? b : null; } catch { return null; } };
let brand = read() || PLAIN;
export const brandNow = () => brand;

// Black or white, whichever reads on a colour.
function inkOn(hex) {
  const n = parseInt(String(hex).slice(1), 16), lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255) > 0.4 ? '#050506' : '#ffffff';
}
const safeLogo = (u) => (typeof u === 'string' && /^\/brand\/logo\?v=[0-9a-f]{1,16}$/.test(u) ? u : null);
const firstTitle = document.title;

// A mark: a picture (an <img>, or the app's own drawn one) followed by the name as text.
function mark(el, big, after = '') {
  if (!el) return;
  const logo = safeLogo(brand.logo);
  if (brand.custom) for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) n.textContent = brand.name + after;
  // (The sign-in screen's mark is a picture alone until the server has a name of its own: then the name stands beside it.)
  if (big && brand.custom) { let name = el.querySelector('.sc-name'); if (!name) { name = document.createElement('span'); name.className = 'sc-name'; el.append(name); } name.textContent = brand.name; }
  let pic = el.querySelector('img, svg');
  if (logo) {
    if (!pic || pic.tagName !== 'IMG') { const img = document.createElement('img'); img.alt = ''; if (pic) pic.replaceWith(img); else el.prepend(img); pic = img; }
    if (pic.getAttribute('src') !== logo) pic.setAttribute('src', logo);
    pic.classList.add('brand-img');
    if (big) pic.classList.add('big');
  }
}
/** Mark everything under `root` (the whole page when left out) with the server's name, logo and colour. */
export function applyBrand(root = document) {
  const html = document.documentElement;
  if (brand.accent && /^#[0-9a-f]{6}$/.test(brand.accent)) { html.style.setProperty('--brand', brand.accent); html.style.setProperty('--brand-ink', inkOn(brand.accent)); html.classList.add('branded'); }
  else { html.style.removeProperty('--brand'); html.style.removeProperty('--brand-ink'); html.classList.remove('branded'); }
  if (!brand.custom && !brand.logo) return;
  root.querySelectorAll('.ph-brand, a.brand').forEach(el => mark(el));
  root.querySelectorAll('.rail .brand').forEach(el => mark(el, false, ' admin'));
  root.querySelectorAll('.sc-mark').forEach(el => mark(el, true));
  if (brand.custom) { const t = firstTitle.replace(/TesFlix/g, brand.name); if (document.title !== t && document.title === firstTitle) document.title = t; }
}

applyBrand();
fetch('/api/brand', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).then((b) => {
  if (!b || typeof b.name !== 'string') return;
  const was = JSON.stringify(brand);
  brand = { name: b.name.slice(0, 32), custom: !!b.custom, accent: b.accent || null, logo: safeLogo(b.logo) };
  try { localStorage.setItem(KEY, JSON.stringify(brand)); } catch {}
  if (JSON.stringify(brand) !== was) applyBrand();
}).catch(() => {});
// The phone pages put their heading in again as they go (public/signin.js, invite.js): each time, it is marked again.
const page = document.getElementById('app');
if (page && document.body.classList.contains('ph')) new MutationObserver(() => applyBrand(page)).observe(page, { childList: true });
