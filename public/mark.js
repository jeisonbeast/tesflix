// The logo of the service something plays from. In the player it leads the line over the title; in a multi-view each tile
// wears its own. The full logo, as on the shelves (icons.js LOGOS), each sized so all look as big as one another: squeezed
// into a small tile, the long ones (Crunchyroll, Disney+, HBO Max, Hulu) couldn't be read in the vehicle (2026-12-16). A Live
// TV provider has no logo: its tile from Settings. '' where there is nothing to show.
import { ICONS, LOGOS } from './icons.js';
import { esc } from './util.js';
import { sources } from './core.js';
import { SERVICES } from './services.js';
import { kindTile, svcTile } from './settings.js'; // (each imports the other's kin: none is used until something plays)

const kindOf = (sk) => (sources().find(x => x.id === sk) || { kind: sk }).kind;
/** A logo `size` px in its lettering (LOGOS f), no taller than 1.6 times that, its width kept to its own shape. */
export function logoAt(id, size) {
  const l = LOGOS[id]; if (!l) return '';
  const h = Math.min(l.f, 1.6) * size, [, w0, h0] = /width="([\d.]+)" height="([\d.]+)"/.exec(l.svg), px = (n) => Math.round(n * 10) / 10;
  // (Its gradients by names of its own: the shelf's copy of the same logo can be in a part of the page that isn't drawn.)
  return l.svg.replace(/width="[\d.]+" height="[\d.]+"/, `width="${px(h * w0 / h0)}" height="${px(h)}"`).replace(/(id="|url\(#|href="#)tc-/g, '$1tm-');
}
export function markOf(sk, size = 17) {
  if (!sk || sk === 'multi' || sk === 'test') return '';
  if (sk === 'xfile') sk = 'xcom'; // (an X video played from its own file: X's mark, lib/xfiles.js)
  const l = logoAt(kindOf(sk), size); if (l) return l;
  const s = sources().find(x => x.id === sk); if (s) return kindTile(s);
  const v = SERVICES.find(x => x.id === sk);
  return v ? svcTile(v) : '';
}
/** A service's full logo standing for its name (Settings), its lettering `size` px; '' where it has none (a Live TV provider, a
 *  device). Plex Channels wears Plex's logo, so "Channels" is written after it. */
export function nameLogo(id, size) {
  if (id === 'browser') { const px = Math.round(size * 1.45); return `<span class="svc-lg own">${ICONS.globe.replace('width="22" height="22"', `width="${px}" height="${px}"`)}<b>Browser</b></span>`; } // (TesFlix's own, drawn as the logos beside it are: a mark, then its name)
  const l = logoAt(id, size), v = l && SERVICES.find(x => x.id === id);
  return v ? `<span class="svc-lg" role="img" aria-label="${esc(v.name)}">${l}${id === 'plexlive' ? '<b aria-hidden="true">Channels</b>' : ''}</span>` : '';
}
/** Is `name` only what the logo already says ("Plex" beside Plex's)? A server's own name isn't. */
export const markSays = (sk, name) => { const k = kindOf(sk), v = SERVICES.find(x => x.id === k); return !!(LOGOS[k] && v && name && v.name.toLowerCase() === String(name).toLowerCase()); };
