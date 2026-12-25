// The games a guest may start (a follower at Choose, public/guest.js): what the main screen's person can play on their
// consoles and cloud services, as names and pictures. No PC: its games and its desktop are the owner's own computer, and are
// started from the vehicle (an approved drawing, 2026-12-21). A game asked for is looked up here again, and started by the name
// it has here: nothing outside this list starts, and no words from the guest's device reach the vehicle's screen.
import * as who from './who.js';
import * as ps from './games/ps.js';
import * as xbox from './games/xbox.js';
import * as gfn from './games/gfn.js';

const KEEP_MS = 60e3; // (starting a game asks again what was just listed)
const kept = new Map(); // '<who.acct()>|<service>' -> {at, v}
const friend = () => who.isFriend();
const https = (u) => (/^https:\/\//.test(String(u || '')) ? String(u) : '');
const psName = (c) => (c.name && !/^PS[45]-\d+$/i.test(c.name) ? c.name : c.ps5 === false ? 'PS4' : 'PS5'); // (Sony's "PS5-408" adds nothing: public/games.js)

/** Whether there is anything to list (their session says so: the Games tab), asking no service. */
export const any = () => (!friend() && ps.consoles().length > 0) || ps.psnSignedIn() || xbox.signedIn() || gfn.signedIn();

/** The answer, from what each service said. */
export function shape({ home = [], psn = [], xhome = [], cloud = [], geforce = [] } = {}) {
  return {
    consoles: [
      ...home.map(c => ({ kind: 'ps', id: String(c.id), name: psName(c), sub: 'PlayStation' })),
      ...psn.filter(c => c.remotePlay && !c.home).map(c => ({ kind: 'ps', id: `psn:${c.id}`, name: psName({ ...c, ps5: true }), sub: 'PlayStation' })),
      ...xhome.map(c => ({ kind: 'xhome', id: String(c.id), name: String(c.name || 'Xbox'), sub: 'Xbox' })),
    ],
    rows: [
      { kind: 'xbox', name: 'Xbox Cloud', games: cloud.map(g => ({ id: String(g.id), name: String(g.name || ''), art: https(g.titled || g.art) && `${https(g.titled || g.art)}?w=480` })) },
      { kind: 'gfn', name: 'GeForce NOW', games: geforce.filter(g => g.available && g.playable === 'PLAYABLE' && /^\d{1,12}$/.test(String(g.id))).map(g => ({ id: String(g.id), name: String(g.name || ''), art: https(g.art) })) },
    ].filter(r => r.games.length),
  };
}

/** What each service said, kept a minute once it answered; one that isn't answering is left out, and asked again next time. */
async function said(part, on, fn) {
  if (!on) return [];
  const key = `${who.acct()}|${part}`, k = kept.get(key);
  if (k && Date.now() - k.at < KEEP_MS) return k.v;
  try { const v = await fn(); kept.set(key, { at: Date.now(), v }); return v; } catch { return []; }
}
export async function list() {
  const [psn, xhome, cloud, geforce] = await Promise.all([
    said('psn', ps.psnSignedIn(), async () => (await ps.psnConsoles()).consoles), said('xhome', xbox.signedIn(), () => xbox.consoles()),
    said('xbox', xbox.signedIn(), () => xbox.games()), said('gfn', gfn.signedIn(), () => gfn.games()),
  ]);
  return shape({ home: friend() ? [] : ps.consoles(), psn, xhome, cloud, geforce });
}

/** The command that starts one, from the list alone. Throws 403 (a PC, or anything not on it). */
export async function start({ kind, id } = {}) {
  const l = await list(), row = l.rows.find(r => r.kind === kind);
  const g = (row ? row.games : l.consoles.filter(c => c.kind === kind)).find(x => x.id === String(id));
  if (!g) throw Object.assign(new Error('That game can only be started on the vehicle.'), { status: 403, code: 'NOT_LISTED' });
  return { type: 'game', kind, id: g.id, name: g.name.slice(0, 199), ...(row ? { where: kind === 'xbox' ? 'Xbox Cloud Gaming' : row.name } : {}) };
}
