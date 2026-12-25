// Starts the Plex stand-in and a server against it, runs friends-test.mjs, stops both.
// Usage: node test/run-friends.mjs   (part of npm test)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-friends-'));
fs.writeFileSync(path.join(dir, 'tesflix.json'), JSON.stringify({
  plex: { token: 'mock-token', user: 'mock' }, plexLibs: { shown: ['1'], chosen: true },
  owner: { provider: 'plex', id: 'uuid-mockowner', label: 'mockowner' },
  // Sign-ins as the friend the test switches off (Jamie, uuid-friend1) and as someone else would have left them:
  // switched off, every one of Jamie's goes and nobody else's (checked below, after the test).
  twitch: { accounts: { 'f:uuid-friend1|zz': { access: 'x', refresh: 'x' }, 'f:uuid-friend10': { access: 'keep' } } }, // (kept under a name of Jamie's that isn't the sign-in itself, so the test's own lists are as before)
  stremio: { accounts: { 'f:uuid-friend1|zz': { authKey: 'x' }, 'f:uuid-friend10': { authKey: 'keep' } }, own: { 'f:uuid-friend1|zz': [{ id: 'a', base: 'https://a.test/secret', name: 'A' }], 'f:uuid-friend10': [{ id: 'b', base: 'https://b.test/secret', name: 'B' }] } },
  xbox: { accounts: { 'f:uuid-friend1': { refresh: 'x' }, 'f:uuid-friend10': { refresh: 'keep' } } },
  ps: { accountId: '', consoles: [], accounts: { 'f:uuid-friend1': { psn: { refresh: 'x' } }, 'f:uuid-friend10': { psn: { refresh: 'keep' } } } },
}));
for (const who of ['uuid-friend1', 'uuid-friend10']) { fs.mkdirSync(path.join(dir, 'browser', who, 'chrome'), { recursive: true }); fs.writeFileSync(path.join(dir, 'browser', who, 'chrome', 'Cookies'), 'x'); }
const PORT = '18097', MOCK_PORT = '32599', MOCK = `http://127.0.0.1:${MOCK_PORT}`; // its own ports, so a dev server can stay up
const procs = [];
const start = (file, env = {}, args = []) => {
  const p = spawn(process.execPath, [path.join(here, file), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', all = '';
  p.stdout.on('data', d => { out = (out + d).slice(-4000); all += d; });
  p.stderr.on('data', d => { out = (out + d).slice(-4000); all += d; });
  p.log = () => out;
  p.all = () => all;
  procs.push(p);
  return p;
};
const stop = () => { for (const p of procs) { try { p.kill(); } catch {} } try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
async function up(url, name, proc) {
  for (let i = 0; i < 120; i++) {
    if (proc.exitCode !== null) throw new Error(`${name} stopped:\n${proc.log()}`);
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (r.status < 500) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`${name} didn’t start:\n${proc.log()}`);
}

let code = 1;
try {
  const mock = start('mock-plex.mjs', { MOCK_SHARED: '1' }, [MOCK_PORT]);
  await up(`${MOCK}/identity`, 'the Plex stand-in', mock);
  const server = start('../server.js', { CONFIG_DIR: dir, PLEX_URL: MOCK, PLEX_TV_URL: `${MOCK}/tv`, PLEX_DISCOVER_URL: `${MOCK}/discover`, PLEX_EPG_URL: `${MOCK}/epg`, PORT, ACCESS_CODE: 'DEV', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', NETGUARD_TEST_ALLOW: `127.0.0.1:${MOCK_PORT}` });
  await up(`http://127.0.0.1:${PORT}/healthz`, 'the server', server);
  const test = spawn(process.execPath, [path.join(here, 'friends-test.mjs')], { stdio: 'inherit', env: { ...process.env, BASE: `http://127.0.0.1:${PORT}`, MOCK } });
  code = await new Promise(r => test.on('close', r));
  if (!code) {
    await new Promise(r => setTimeout(r, 4500)); // (the config is saved a moment after a change, and a profile folder is removed twice)
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8'));
    const left = ['twitch', 'stremio', 'xbox', 'ps'].map(k => `${k}: ${Object.keys(cfg[k].accounts).join(' ')}`).join('; ');
    const gone = ['twitch', 'stremio', 'xbox', 'ps'].every(k => Object.keys(cfg[k].accounts).join() === 'f:uuid-friend10') && Object.keys(cfg.stremio.own).join() === 'f:uuid-friend10';
    const profile = !fs.existsSync(path.join(dir, 'browser', 'uuid-friend1')) && fs.existsSync(path.join(dir, 'browser', 'uuid-friend10', 'chrome', 'Cookies'));
    console.log(`${gone ? 'ok  ' : 'FAIL'} switched off, Jamie’s service sign-ins are gone and another person’s stay (${left})`);
    console.log(`${profile ? 'ok  ' : 'FAIL'} …and their Chrome profile on the server`);
    const tv = Object.keys((cfg.plexLive || {}).people || {}).join(' '), tvGone = tv === 'owner';
    console.log(`${tvGone ? 'ok  ' : 'FAIL'} …and what Plex Channels kept for them, the owner’s staying (${tv})`);
    const tokens = ['mock-token', 'tok-friend1'].filter(t => server.all().includes(t)); // (the owner's Plex token and Jamie's)
    console.log(`${tokens.length ? 'FAIL' : 'ok  '} the server’s log never carries a Plex token${tokens.length ? ` (${tokens.join(', ')})` : ''}`);
    if (!gone || !profile || !tvGone || tokens.length) code = 1;
  }
  if (code) console.error(`\nserver log:\n${server.log()}`);
} catch (err) { console.error(err.message); }
stop();
process.exit(code || 0);
