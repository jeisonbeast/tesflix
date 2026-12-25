// The old-name check (tools/name-check.mjs) on made-up files: a stray is caught in any spelling, each allowed form
// passes only where it is allowed, near-misses are strays, an allow entry nothing needs is reported, and pictures
// made before the rename fail only where a page shows them.
// Usage: node test/name-check-test.mjs   (part of npm test)
import { check, oldPictures, ALLOW } from '../tools/name-check.mjs';
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const strays = (path, text) => check([{ path, text }], { complete: false }).strays;

// Any spelling, any case, is caught; words that only end in "tes" are not.
for (const s of ['Install TesCast', 'tEsCaSt', 'TES-CAST', 'Tes Cast', 'tes_cast', 'tes.cast', '/^tes(cast|flix)-/', 'retireTesCast'])
  ok(strays('lib/new.js', `x ${s} y`).length === 1, `caught: ${s}`);
ok(strays('lib/new.js', 'bytes cast, notes-cast, votes.cast, TesFlix').length === 0, 'not caught: bytes cast, notes-cast, votes.cast, TesFlix');
const two = strays('lib/config.js', "line one\nconst OLD_FILE = 'tescast.json'; then open TesCast.");
ok(two.length === 1 && two[0].line === 2 && two[0].text.endsWith('open TesCast.'), 'a stray beside an allowed form on the same line is still caught, with its line');

// Each allowed form passes where it is allowed, and is a stray anywhere else.
const SAMPLES = [
  ['ENV TESCAST_BUILD=$GIT_SHA', 'Dockerfile'],
  ["req.get('x-tescast-pc') || req.get('x-tescast-secret') // X-TesCast-*", 'lib/games/pcs.js'],
  ['req.Header.Set("X-TesCast-PC", s.PCID); req.Header.Set("X-TesCast-Secret", s.Secret)', 'pc/link.go'],
  ["const OLD_FILE = 'tescast.json';", 'lib/config.js'],
  ['/^tes(cast|flix)-\\d{4}\\.jsonl$/ // a tescast- log', 'lib/log.js'],
  ["app.get(['/pc/TesFlixSetup.exe', '/pc/TesCastSetup.exe'])", 'server.js'],
  ['  tescast:', 'docker-compose.yml'],
  ['    container_name: tescast', 'docker-compose.yml'],
  ['Already running it as TesCast: keep that container', 'unraid/tesflix.xml'],
  ['oldMarker = "x-tescast"', 'pc/games.go'],
  ['[]byte("#TESCAST#")', 'pc/state.go'],
  ['oldExeName = "TesCastPC.exe" // Uninstall\\TesCastPC', 'pc/state.go'],
  ['filepath.Join(os.Getenv("ProgramData"), "TesCast") // ProgramData\\TesCast', 'pc/state.go'],
  ['taskName = `TesCast\\Sync games`', 'pc/install.go'],
  ['oldFirewallRule = "TesCast: Sunshine"', 'pc/sunshine.go'],
  ['oldPairName    = "TesCast"', 'pc/sunshine.go'],
  ['os.Remove(startMenuEntry("TesCast for PC.lnk"))', 'pc/install.go'],
  ['moveFromTesCast(); retireTesCast(apps)', 'pc/ui.go'],
];
for (const [text, file] of SAMPLES) {
  ok(strays(file, text).length === 0 && strays('lib/elsewhere.js', text).length > 0, `allowed only in its place: ${text} (${file})`);
}
ok(ALLOW.every(a => !a.form || SAMPLES.some(([t, f]) => a.files.includes(f) && new RegExp(a.form.source, a.form.flags).test(t))), 'every allowed form has a sample here');
ok(ALLOW.every(a => a.why && a.files.length), 'every allow entry says why and where');

// Near-misses are strays: the allowed form must hold the whole occurrence.
for (const [text, file] of [['X-TesCastle', 'lib/games/pcs.js'], ['tescast.jsonx', 'lib/config.js'], ['TESCAST_BUILDS', 'Dockerfile'], ['  tescast2:', 'docker-compose.yml']])
  ok(strays(file, text).length === 1, `near-miss caught: ${text}`);

// A whole-file allowance covers that file only; names of files and folders are checked, each once.
ok(strays('public/rename.js', 'TesCast became TesFlix').length === 0 && strays('public/rename2.js', 'TesCast').length === 1, 'a whole-file allowance covers only its file');
const named = check([{ path: 'docs/TesCast/guide.md', text: 'fine' }, { path: 'docs/TesCast/more.md', text: 'fine' }, { path: 'docs/tes-cast.png', text: null }], { complete: false }).strays;
ok(named.length === 2 && named.every(s => s.line === 0) && named.some(s => s.path === 'docs/TesCast') && named.some(s => s.path === 'docs/tes-cast.png'), 'file and folder names are checked, a folder once');

// An allow entry nothing needs is stale; with only part of the files (no git), only those seen count.
const allow = [{ form: /X-TesCast-PC\b/, files: ['a.js', 'b.js'], why: 't' }, { files: ['h.md'], why: 't' }];
const s1 = check([{ path: 'a.js', text: 'X-TesCast-PC' }, { path: 'b.js', text: 'gone' }, { path: 'h.md', text: 'no old name' }], { allow }).stale;
ok(s1.length === 2 && s1.some(s => s.includes('in b.js')) && s1.some(s => s.includes('in h.md')), `stale: a file that no longer has the form, a whole-file allowance nothing needs (${s1.join('; ')})`);
ok(check([{ path: 'a.js', text: 'X-TesCast-PC' }], { allow }).stale.length === 2 && check([{ path: 'a.js', text: 'X-TesCast-PC' }], { allow, complete: false }).stale.length === 0, 'stale: a file that doesn\'t exist, but only when every file was seen');

// Pictures: older than the rename and shown by a page fails; older and shown nowhere is only worth deleting.
const pics = [{ path: 'docs/screenshots/home.gif', time: 200 }, { path: 'docs/screenshots/home.jpg', time: 100 }, { path: 'showcase/img/title.jpg', time: 100 }, { path: 'showcase/clips/play.mp4', time: 300 }];
const pages = [{ path: 'README.md', text: '![](docs/screenshots/home.gif)' }, { path: 'showcase/index.html', text: '<img src="img/title.jpg"><video src="clips/play.mp4">' }];
const old = oldPictures(pics, 150, pages);
ok(old.shown.join() === 'showcase/img/title.jpg' && old.unused.join() === 'docs/screenshots/home.jpg', `pictures: an old one a page shows fails, an old unused one is a warning (${JSON.stringify(old)})`);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
