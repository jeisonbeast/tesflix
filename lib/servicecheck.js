// "Is it working?" for the services a person signs in to that have no source of their own (the `flag` services of
// public/services.js: Netflix, Xbox, GeForce NOW, PlayStation Network). Settings → Diagnostics lists every service the
// person has: the ones with a source are asked through lib/sources.js, a PC and a console through their own status,
// and these here. Each entry: `on()` is it connected for this person; `check()` answers a few words when it works and
// throws what is wrong when it doesn't.
//
// A new flag service needs an entry here. test/parsers-test.mjs fails while one has none, so a service can't be left
// out of Diagnostics by forgetting.
import * as browser from './browser.js';
import * as devbrowse from './devbrowse.js';
import * as who from './who.js';
import * as netflix from './netflix.js';
import { WEB } from './webservices.js';
import * as ytv from './youtubetv.js';
import * as prime from './prime.js';
import * as appletv from './appletv.js';
import * as xbox from './games/xbox.js';
import * as gfn from './games/gfn.js';
import * as ps from './games/ps.js';

const said = (c, again) => { if (!c.signedIn) throw new Error(again); if (!c.ok) throw new Error(c.error || 'not answering'); return c.account ? `signed in as ${c.account}` : ''; };
export const CHECKS = {
  browser: { on: () => devbrowse.has(who.ctx().role === 'friend' ? who.ctx().uid : 'owner'), check: async () => { if (!browser.available()) throw new Error('Google Chrome isn’t on the server yet'); return ''; } },
  netflix: { on: () => netflix.enabled() && netflix.kept(), check: async () => { const st = await netflix.status(); if (!st.available) throw new Error(st.error || 'Netflix isn’t available on this server'); if (st.signedIn === false) throw new Error('Netflix needs signing in again'); return st.as ? `signed in as ${st.as}` : ''; } },
  ytv: { on: () => ytv.enabled(), check: () => ytv.check() },
  prime: { on: () => prime.on() && prime.signedIn(), check: () => prime.check() },
  appletv: { on: () => appletv.on() && appletv.kept(), check: async () => { const st = await appletv.status(); /* (starts nothing: the person's screen and sound stay with what they are playing) */ if (!st.available) throw new Error(st.error || 'Apple TV isn’t available on this server'); if (st.signedIn === false) throw new Error('Apple TV needs signing in again'); return st.signedIn ? 'signed in' : ''; } },
  xbox: { on: () => xbox.signedIn(), check: async () => said(await xbox.check(), 'Xbox needs signing in again') },
  gfn: { on: () => gfn.signedIn(), check: async () => said(await gfn.check(), 'GeForce NOW needs signing in again') },
  psn: { on: () => ps.psnSignedIn(), check: async () => { await ps.psnToken(); const n = ps.psnAccount(); return n ? `signed in as ${n}` : ''; } },
  ...Object.fromEntries([...WEB.values()].map(s => [s.id, { on: () => s.enabled() && s.kept(), check: async () => { const st = await s.status(); if (!st.available) throw new Error(st.error || `${s.name} isn’t available on this server`); if (st.signedIn === false) throw new Error(`${s.name} needs signing in again`); return st.as ? `signed in as ${st.as}` : ''; } }])),
};
