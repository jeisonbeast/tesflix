// Starts the Plex stand-in, a mail server that keeps what it is sent, a Live TV list and a server against them, runs
// access-test.mjs, stops them all.
// Usage: node test/run-access.mjs   (part of npm test)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-access-'));
const PORT = '18197', MOCK_PORT = '32699', MAIL_PORT = '32701', TV_PORT = '32702', MOCK = `http://127.0.0.1:${MOCK_PORT}`; // its own ports, so a dev server and the friends test can stay up
fs.writeFileSync(path.join(dir, 'tesflix.json'), JSON.stringify({
  plex: { token: 'mock-token', user: 'mock' }, plexLibs: { shown: ['1'], chosen: true },
  owner: { provider: 'plex', id: 'uuid-mockowner', label: 'mockowner' },
  // The owner's own Live TV: a list the test serves, with the login in its address (what a friend must never be shown).
  // Someone who has already used 60 GB this month (a record from before: their sign-in below keeps it), for the data limit.
  friends: { 'uuid-heavy': { uid: 'uuid-heavy', uuid: 'uuid-heavy', username: 'heavy', title: 'heavy', on: false, usage: { month: new Date().toISOString().slice(0, 7), bytes: 60e9, total: 60e9, sessions: 3 } } },
  sources: [{ id: 'tvmine01', kind: 'm3u', name: 'Home TV', url: `http://127.0.0.1:${TV_PORT}/list.m3u?username=secretuser&password=secretpass`, librariesChosen: true, shownSections: [], addedAt: 1 }],
}));
const procs = [];
const start = (file, env = {}, args = []) => {
  const p = spawn(process.execPath, [path.join(here, file), ...args], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', all = '';
  p.stdout.on('data', d => { out = (out + d).slice(-4000); all += d; });
  p.stderr.on('data', d => { out = (out + d).slice(-4000); all += d; });
  p.log = () => out; p.all = () => all;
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
  const mock = start('mock-plex.mjs', {}, [MOCK_PORT]);
  await up(`${MOCK}/identity`, 'the Plex stand-in', mock);
  const server = start('../server.js', { CONFIG_DIR: dir, PLEX_URL: MOCK, PLEX_TV_URL: `${MOCK}/tv`, PLEX_DISCOVER_URL: `${MOCK}/discover`, PLEX_EPG_URL: `${MOCK}/epg`, PORT, ACCESS_CODE: '', UPDATE_CHECK: '0', YTDLP_AUTOUPDATE: '0', PUBLIC_URL: '', SERVER_OWNERS: '', ALLOWED_USERS: '', NETGUARD_TEST_ALLOW: `127.0.0.1:${MOCK_PORT}` });
  await up(`http://127.0.0.1:${PORT}/healthz`, 'the server', server);
  const test = spawn(process.execPath, [path.join(here, 'access-test.mjs')], { stdio: 'inherit', env: { ...process.env, BASE: `http://127.0.0.1:${PORT}`, MOCK, MAIL_PORT, TV_PORT, SEERR_PORT: '32703', CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'tesflix-access-unit-')) } }); // (CONFIG_DIR: the test's own, for what it tries in its own process)
  code = await new Promise(r => test.on('close', r));
  if (!code) {
    await new Promise(r => setTimeout(r, 1500)); // (the config is saved a moment after a change)
    const text = fs.readFileSync(path.join(dir, 'tesflix.json'), 'utf8'), cfg = JSON.parse(text);
    const stopped = server.exitCode !== null || await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(1500) }).then(() => false, () => true);
    console.log(`${stopped ? 'ok  ' : 'FAIL'} restored, the server stopped to start again`);
    if (!stopped) code = 1;
    const hashed = (cfg.invites || []).length > 0 && (cfg.invites || []).every(i => !('token' in i)) && !/invite\.html#i=/.test(text);
    console.log(`${hashed ? 'ok  ' : 'FAIL'} the config keeps no invite’s link, only its hash`);
    const quiet = !/mailpass-1|secretpass|seerr-key-1/.test(server.all());
    console.log(`${quiet ? 'ok  ' : 'FAIL'} the server’s log never carries the mail password, the Live TV login or Overseerr’s key`);
    if (!hashed || !quiet) code = 1;
  }
  if (code) console.error(`\nserver log:\n${server.log()}`);
} catch (err) { console.error(err.message); }
stop();
process.exit(code || 0);
