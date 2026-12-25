// Runs every test (npm test): three at a time where the machine has the cores for it, then those that measure time or
// open Chrome themselves one by one, with the machine to themselves. Each has its own ports and folders. A test's output is
// printed whole when it ends, and the ones that failed are named at the end.
// Usage: node tools/run-tests.mjs [part of a test's name …]     TEST_LANES=<n>: that many at a time.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// (the slowest first, so none is left running by itself at the end)
const TOGETHER = ['run-friends', 'run-access', 'phone-test', 'watch-test', 'games-test', 'moonlight-test', 'pagevideo-test', 'game-delay-test', 'mirror-test', 'multiview-follow-test', 'follow-sound-test',
  'relay-check', 'relay-live-check', 'demux-test', 'devbrowse-test', 'routes-test', 'parsers-test', 'playlist-test', 'plex-lookup-test', 'remote-test', 'follow-test', 'takeover-test', 'browsers-test',
  'multiview-ui-test', 'profiles-test', 'touchpad-test', 'notices-test', 'signins-test', 'tickets-test', 'sessions-test', 'warm-test', 'browsermem-test', 'rollup-test', 'live-test', 'rename-test', 'name-check-test'];
const ALONE = ['multiview-test', 'devices-test', 'devices-home-test', 'devices-title-test'];
const NOT_RUN = ['friends-test', 'access-test']; // (run-friends and run-access run them)

const known = new Set([...TOGETHER, ...ALONE, ...NOT_RUN]);
const missing = fs.readdirSync(path.join(root, 'test')).filter(f => f.endsWith('-test.mjs')).map(f => f.slice(0, -4)).filter(t => !known.has(t));
if (missing.length) { console.error(`Not in tools/run-tests.mjs, so never run: ${missing.join(', ')}`); process.exit(1); }

const asked = process.argv.slice(2), want = (t) => !asked.length || asked.some(a => t.includes(a));
const cores = os.availableParallelism(), lanes = Math.max(1, Number(process.env.TEST_LANES) || (cores >= 4 ? 3 : cores >= 2 ? 2 : 1));
const times = [], failed = [], t0 = Date.now();
function run(name, file = `test/${name}.mjs`) {
  return new Promise((done) => {
    const at = Date.now(), out = [];
    const p = spawn(process.execPath, [file], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => out.push(d));
    p.on('error', (err) => out.push(Buffer.from(`${err.message}\n`)));
    p.on('close', (code, signal) => {
      const s = (Date.now() - at) / 1000;
      times.push([name, s]);
      if (code !== 0) failed.push(name);
      process.stdout.write(`\n---- ${name}: ${code === 0 ? 'passed' : `FAILED (${signal || code})`}, ${s.toFixed(1)} s\n`);
      process.stdout.write(Buffer.concat(out));
      done();
    });
  });
}
const queue = [...TOGETHER.filter(want).map(t => [t]), ...(want('name-check') ? [['name-check', 'tools/name-check.mjs']] : [])];
await Promise.all(Array.from({ length: lanes }, async () => { while (queue.length) await run(...queue.shift()); }));
for (const t of ALONE.filter(want)) await run(t);

console.log(`\nslowest: ${times.sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, s]) => `${n} ${s.toFixed(0)} s`).join(', ')}`);
console.log(`${times.length} tests, ${lanes} at a time, ${((Date.now() - t0) / 1000).toFixed(0)} s: ${failed.length ? `FAILED: ${failed.join(', ')}` : 'all passed'}`);
if (!times.length) { console.error('No test has that name.'); process.exit(1); }
process.exit(failed.length ? 1 : 0);
