// What the server checks about itself as it starts, each with a reason and what to do: the things that, when wrong,
// used to show only as a service quietly missing (the container running as root with no Chrome fetched was found by
// reading who the server ran as, 2026-12-05). Anything wrong is recorded as a problem (lib/log.js), so it has a
// ticket; the list is given whole by GET /api/diag (`checks`), with what the container's start-up said.
//
// Run at start and again a few minutes on (Chrome is fetched beside the start, and is not there yet the first time).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { settings } from './config.js';
import * as browser from './browser.js';
import * as log from './log.js';

const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' }).status === 0;
const runs = (cmd, args) => { try { return spawnSync(cmd, args, { stdio: 'ignore', timeout: 8000 }).status === 0; } catch { return false; } };
const startFile = () => path.join(settings.configDir, 'startup.txt');
let last = { at: 0, checks: [], startup: [] };
const told = new Set(); // a failing check is recorded once a start, not every time it is looked at

/** What the container's start-up said (docker-entrypoint.sh keeps its own lines): the newest 40. */
export function startup() {
  try { return fs.readFileSync(startFile(), 'utf8').split('\n').map(x => x.trim()).filter(Boolean).slice(-40); } catch { return []; }
}

export function run({ late = false } = {}) {
  const linux = process.platform === 'linux', out = [];
  const add = (id, name, ok, detail, fix) => out.push({ id, name, ok, detail: detail || '', fix: ok ? '' : fix || '' });
  // Who it runs as. Root (when it wasn't asked for) is the start-up having given up on the config folder.
  if (process.getuid) {
    const uid = process.getuid(), asked = process.env.PUID === '0';
    add('user', 'Runs as an ordinary user', uid !== 0 || asked, `user ${uid}:${process.getgid()}`, 'The start-up could not take ownership of the config folder and carried on as root. Its messages below say which file; fix that file’s owner or flags and restart.');
  }
  // The config folder takes writes (sign-ins, settings and these records live there).
  let writable = false;
  try { const p = path.join(settings.configDir, `.check-${process.pid}`); fs.writeFileSync(p, ''); fs.rmSync(p, { force: true }); writable = true; } catch {}
  add('config', 'The config folder can be written', writable, settings.configDir, 'Nothing can be saved: sign-ins, settings and logs are lost at each restart. Check the folder mounted at /config and who owns it.');
  add('ffmpeg', 'ffmpeg runs', runs(settings.ffmpeg, ['-version']), settings.ffmpeg, 'No video or music can be sent. The image carries ffmpeg; FFMPEG_PATH, if set, points somewhere wrong.');
  add('ffprobe', 'ffprobe runs', runs(settings.ffprobe, ['-version']), settings.ffprobe, 'Videos can’t be checked before playing. FFPROBE_PATH, if set, points somewhere wrong.');
  add('ytdlp', 'The YouTube lookup tool runs', runs(settings.ytdlp[0], [...settings.ytdlp.slice(1), '--version']), settings.ytdlp.join(' '), 'YouTube and Twitch past broadcasts won’t play. YTDLP_CMD, if set, points somewhere wrong.');
  if (linux) {
    const wantBrowser = process.env.SPOTIFY !== '0' || process.env.NETFLIX !== '0';
    if (wantBrowser) {
      // Chrome is fetched beside the start: not there yet the first time this runs, which isn't a fault.
      const chrome = browser.available();
      if (chrome || late) add('chrome', 'Google Chrome is installed', chrome, chrome ? '' : 'not found', 'Spotify, Netflix and GeForce NOW’s advertisements need it. The start-up fetches it from dl.google.com; its messages below say why it didn’t. Restart once the server can reach that address.');
      for (const [bin, name] of [['Xvfb', 'The pretend screen (Xvfb)'], ['pulseaudio', 'The sound server (pulseaudio)'], ['parec', 'The sound recorder (parec)']]) add(bin.toLowerCase(), `${name} is in the image`, has(bin), '', 'This image is missing a part every hidden browser needs. Pull the image again.');
    }
    // (Not a fault: most containers start without it, and only Browser needs it.)
    if (process.env.BROWSER !== '0') add('sandbox', 'Browser', true, browser.sandboxed() ? 'offered' : 'not offered: this container doesn’t let its Chrome have a sandbox (docs/settings.md, Browser)');
    if (process.env.SPOTIFY !== '0') add('librespot', 'Spotify’s control player is in the image', has(process.env.SPOTIFY_CTL || 'go-librespot'), '', 'Spotify can’t be added. Pull the image again.');
  }
  // (A complaint about fetching Chrome that was followed by "Google Chrome is in" came right by itself.)
  const said = startup(), chromeIn = said.some(l => /Google Chrome is in/.test(l));
  const bad = said.filter(l => /couldn.t|wouldn.t|isn.t root.s own|running as root/i.test(l) && !(chromeIn && /Chrome/.test(l)));
  if (said.length) add('startup', 'The start-up had nothing to complain of', !bad.length, bad.slice(-3).join(' | '), 'See the start-up’s messages below.');
  for (const c of out) {
    if (c.ok || told.has(c.id)) continue;
    told.add(c.id);
    log.problem({ ref: log.ref(), svc: 'server', op: 'start-up check', who: 'owner', error: `${c.name}: no`, detail: `${c.detail} ${c.fix}`.trim() });
    console.warn(`Start-up check: ${c.name}: NO${c.detail ? ` (${c.detail})` : ''}. ${c.fix}`);
  }
  last = { at: Date.now(), checks: out, startup: said };
  return last;
}
export const latest = () => last;
