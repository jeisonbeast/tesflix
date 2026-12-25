// Fails when the name from before TesFlix is left where a person would read it as the product's name.
// Every spelling of it (joined, hyphenated, spaced, any case) in every tracked text file, and in file
// and folder names, must be a form ALLOW lists, each with its reason: what installs from before the
// rename still read, names that haven't moved yet (`until` says what takes the entry away), history.
// An entry that no longer matches anything fails too, so the list can only shrink.
// Pictures can't be read: the ones README.md and the showcase pages show must be newer than the
// rename, by git history (skipped where there is none, as in the image build).
// Run by npm test, `npm run names` and CI. Reads the files git tracks; without git (the image
// build), this folder as it is. (Files git would add count too: a new file is checked before its commit.)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

/** The old name: joined anywhere (retireTesCast), or split by one character after a word's start (Tes-Cast, Tes Cast, tes(cast|flix)). */
export const OLD = /tescast|\btes[\s\-_.(]cast/gi;
const PC = ['pc/install.go', 'pc/games.go', 'pc/state.go'];
const OLD_INSTALLS = 'installs from before the rename (0.4) still use it';

// Each entry: form (the exact text allowed: it must contain the whole occurrence), files (exact paths
// or * / ** globs), why, and until (what takes it away) where it is meant to go. No form: the whole file.
export const ALLOW = [
  // What installs from before the rename still read or write.
  { form: /\bTESCAST_BUILD\b/, files: ['Dockerfile', 'server.js', 'lib/update.js'],
    why: 'a 0.4 server reads the newest image\'s build from it to tell of an update', until: 'no install on 0.4' },
  { form: /X-TesCast-(?:PC\b|Secret\b|\*)|x-tescast-(?:pc|secret)\b/, files: ['lib/games/pcs.js', 'pc/link.go'],
    why: 'the PC app\'s headers: a server gone back to 0.4 knows the PC by them', until: 'no install on 0.4' },
  { form: /\btescast\.json\b/, files: ['lib/config.js'],
    why: 'the settings file: read at start and written beside tesflix.json, for going back', until: 'no install on 0.4' },
  { form: /\btes\(cast\|flix\)-|\btescast-(?:<day>| log)/, files: ['lib/config.js', 'lib/log.js'],
    why: 'backups and logs written before the rename are still counted and cleared' },
  { form: /\/pc\/TesCastSetup\.exe\b/, files: ['server.js', 'test/phone-test.mjs', 'test/watch-test.mjs'],
    why: 'the address a PC app from before the rename fetches its update from' },
  { form: /^ {2}tescast:\s*$|^ {4}container_name: tescast\s*$/, files: ['docker-compose.yml'],
    why: 'renamed, `docker compose up` on an existing install starts a second container beside the first' },
  { form: /Already running it as TesCast:/, files: ['unraid/tesflix.xml'],
    why: 'tells those who installed under the old name to keep their container and move it to the new image' },
  { form: /"x-tescast"/, files: ['pc/games.go'], why: 'the marker on Sunshine apps added before the rename' },
  { form: /#TESCAST#/, files: ['pc/state.go', 'pc/state_test.go'], why: 'the mark in a setup .exe handed out by a server from before the rename' },
  { form: /\bTesCastPC(?:\.exe)?\b/, files: ['pc/install.go', 'pc/state.go'], why: `the old PC app's .exe and its Settings → Apps entry, removed once replaced (${OLD_INSTALLS})` },
  { form: /Program(?:Data|Files)\\TesCast\b|"Program(?:Data|Files)"\), "TesCast"\)/, files: ['pc/state.go'], why: 'the old PC app\'s folders, moved or removed at its first run' },
  { form: /TesCast\\Sync games/, files: ['pc/install.go'], why: 'the old PC app\'s scheduled task, removed' },
  { form: /"TesCast: Sunshine"/, files: ['pc/sunshine.go'], why: 'the old PC app\'s firewall rule, removed' },
  { form: /oldPairName += "TesCast"|"name":"TesCast"/, files: ['pc/sunshine.go', 'pc/pairup_test.go'], why: 'the pairings the old PC app left in Sunshine, removed when linking again' },
  { form: /\bTesCast for PC\b/, files: PC, why: 'names the old PC app being moved from or removed (comments, a log line, its Start menu shortcut)' },
  { form: /\b(?:moveFromTesCast|retireTesCast)\b/, files: ['pc/install.go', 'pc/games.go', 'pc/main.go', 'pc/ui.go'], why: 'the functions that do the PC app\'s move, named for what they undo' },
  // History and the move itself: the whole file.
  { files: ['public/rename.js', 'pc/rename.go'], why: 'the move itself (the vehicle\'s storage keys, the PC app\'s state)' },
  { files: ['test/rename-test.mjs', 'pc/rename_test.go'], why: 'tests of the move' },
  { files: ['tools/name-check.mjs', 'test/name-check-test.mjs'], why: 'this check and its test, which spell the old name to find it' },
];

const globs = new Map();
const fits = (g, p) => { if (!globs.has(g)) globs.set(g, new RegExp('^' + g.split('**').map(s => s.split('*').map(t => t.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$')); return globs.get(g).test(p); };
const label = (a) => a.form ? String(a.form) : 'the whole file';

/** Every occurrence of the old name in these files ([{path, text}]; text null for a binary, whose name still counts)
 *  and in their names: {found, strays: [{path, line, text}] (line 0: the name itself), stale: [message]}.
 *  complete: these are all the files there are, so an entry naming a file not among them is stale too. */
export function check(files, { allow = ALLOW, complete = true } = {}) {
  const forms = allow.map(a => a.form && new RegExp(a.form.source, a.form.flags.replace('g', '') + 'g'));
  const used = new Set(), strays = [], where = new Set();
  let found = 0;
  const entriesFor = (p) => allow.map((a, i) => i).filter(i => allow[i].files.some(g => fits(g, p)));
  const look = (p, n, line, whole, mine) => {
    for (const m of line.matchAll(OLD)) {
      found++; where.add(p);
      const s = m.index, e = s + m[0].length;
      // the first entry (in ALLOW's order) whose form holds the whole occurrence; for a file's text, a whole-file entry
      const i = mine.find(i => forms[i] ? [...line.matchAll(forms[i])].some(f => f.index <= s && e <= f.index + f[0].length) : whole);
      if (i === undefined) strays.push({ path: p, line: n, text: line.trim() });
      else for (const g of allow[i].files) if (fits(g, p)) used.add(`${i}\t${g}`);
    }
  };
  const names = new Set();
  for (const f of files) { const parts = f.path.split('/'); for (let k = 1; k <= parts.length; k++) names.add(parts.slice(0, k).join('/')); }
  for (const p of names) look(p, 0, p.split('/').pop(), false, entriesFor(p));
  for (const f of files) if (f.text != null && /tes.?cast/i.test(f.text)) { const mine = entriesFor(f.path); f.text.split(/\r?\n/).forEach((line, k) => look(f.path, k + 1, line, true, mine)); }
  const stale = [];
  allow.forEach((a, i) => { for (const g of a.files) {
    const there = files.some(f => fits(g, f.path));
    if (there ? !used.has(`${i}\t${g}`) : complete) stale.push(`${label(a)} in ${g}: ${there ? 'nothing there needs it now' : 'no such file'}`);
  } });
  return { found, files: where.size, strays, stale };
}

/** Where a picture may be shown: README.md and the showcase pages. */
export const PAGES = ['README.md', 'showcase/*.html'];
export const PICTURE = /^(?:showcase|docs\/screenshots)\/.+\.(?:jpe?g|png|gif|webp|avif|mp4|webm|mov)$/i;
/** Pictures ([{path, time}]) last changed before the rename: shown by one of the pages ([{path, text}]: fails) or by none (worth deleting). */
export function oldPictures(pictures, renamedAt, pages) {
  const shown = (p) => pages.some(pg => pg.text.includes(path.posix.relative(path.posix.dirname(pg.path), p)));
  const old = pictures.filter(p => p.time < renamedAt);
  return { shown: old.filter(p => shown(p.path)).map(p => p.path), unused: old.filter(p => !shown(p.path)).map(p => p.path) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
  let root = null, list = null;
  try { const top = git(['rev-parse', '--show-toplevel'], here).trim(); list = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], top).split('\0').filter(Boolean).map(p => [p, path.join(top, p)]); root = top; } catch {}
  if (!list) { // no git (the image build): this folder, without what it holds that isn't ours (src/ is other projects' source in the image)
    const skip = new Set(['node_modules', '.git', 'config', 'pc-bin', 'src']);
    const walk = (dir, rel) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? (skip.has(d.name) && (!rel || d.name === 'node_modules') ? [] : walk(path.join(dir, d.name), `${rel}${d.name}/`)) : d.isFile() ? [[`${rel}${d.name}`, path.join(dir, d.name)]] : []);
    list = walk(here, '');
  }
  const files = [];
  for (const [p, abs] of list) { let b; try { b = fs.readFileSync(abs); } catch { continue; } files.push({ path: p, text: b.subarray(0, 8000).includes(0) ? null : b.toString('utf8') }); }
  const complete = !!root;
  const { found, files: inFiles, strays, stale } = check(files, { complete });
  for (const s of strays) console.error(`${s.path}${s.line ? `:${s.line}: ${s.text.slice(0, 200)}` : ': (its name)'}`);
  if (strays.length) console.error(`${strays.length} place${strays.length === 1 ? '' : 's'} above still use${strays.length === 1 ? 's' : ''} the old name: say TesFlix there, or, if an install from before the rename or history needs it as it is, add an entry to ALLOW in tools/name-check.mjs saying why.`);
  for (const s of stale) console.error(`allow entry no longer needed: ${s}. Take it out of ALLOW, or the file out of its list.`);
  console.log(`names: ${found} occurrence${found === 1 ? '' : 's'} of the old name in ${inFiles} file${inFiles === 1 ? '' : 's'} of ${files.length}${complete ? '' : ' (this folder only: no git here)'}, ${strays.length ? `${strays.length} not allowed` : 'all allowed'}; ${ALLOW.length} allow entries${stale.length ? `, ${stale.length} stale` : ''}`);

  let oldShown = [];
  const shallow = complete && (() => { try { return git(['rev-parse', '--is-shallow-repository'], root).trim() === 'true'; } catch { return true; } })();
  // The rename: the commit that gave package.json its new name (the oldest with it).
  let renamed = '';
  try { if (complete && !shallow) renamed = git(['log', '--follow', '--format=%h %ct', '-Stesflix', '--', 'package.json'], root).trim().split('\n').pop(); } catch {}
  if (!renamed) console.log(`pictures: skipped (${!complete ? 'no git history here, as in the image build' : shallow ? 'a shallow clone has no history' : 'the rename commit wasn\'t found'})`);
  else {
    const [sha, at] = renamed.split(' ');
    const when = (p) => { try { return Number(git(['log', '-1', '--format=%ct', '--', p], root).trim()) || Infinity; } catch { return Infinity; } }; // (not committed yet: new)
    const pictures = files.filter(f => PICTURE.test(f.path)).map(f => ({ path: f.path, time: when(f.path) }));
    const pages = files.filter(f => f.text != null && PAGES.some(g => fits(g, f.path)));
    const { shown, unused } = oldPictures(pictures, Number(at), pages);
    oldShown = shown;
    for (const p of shown) console.error(`${p}: shown by a page but made before the rename (${sha}); it may show the old name. Record it again (showcase/tools) or stop showing it.`);
    if (unused.length) console.log(`pictures: warning: ${unused.length} made before the rename and shown nowhere, worth deleting: ${unused.join(', ')}`);
    console.log(`pictures: ${pictures.length - unused.length - shown.length} of ${pictures.length} made since the rename (${sha})${shown.length ? `, ${shown.length} shown from before it` : ''}`);
  }
  process.exit(strays.length || stale.length || oldShown.length ? 1 : 0);
}
