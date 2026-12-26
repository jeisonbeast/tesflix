#!/usr/bin/env node
// Publishes this copy's releases on GitHub from docs/releases.md: for every release in the notes that GitHub doesn't
// have yet, a tag, a release with its notes, and a build of its image (ghcr.io/…:<x.y.z-jeison.n>).
//   node tools/publish-releases.mjs            what it would do, nothing changed
//   node tools/publish-releases.mjs --publish  do it (needs gh signed in: the Release workflow runs it this way)
// Which commit a release is: its line in .github/releases.txt ("<tag> <commit>"); a release with no line there is the
// commit this runs on. Releases GitHub already has are left exactly as they are, so running it again is safe.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const publish = process.argv.includes('--publish');
const repo = process.env.GITHUB_REPOSITORY || 'jeisonbeast/tesflix';
const image = `ghcr.io/${repo.toLowerCase()}`;

/** The notes as releases, oldest first: [{n, tag, title, body}]. */
export function releasesIn(text) {
  return text.split(/^## /m).slice(1).map((sec) => {
    const nl = sec.indexOf('\n'), head = sec.slice(0, nl).trim();
    const m = head.match(/^Release (\d+) · (v\d+\.\d+\.\d+-jeison\.(\d+))$/);
    if (!m || m[1] !== m[3]) throw new Error(`docs/releases.md: “${head}” isn’t “Release <n> · v<x.y.z>-jeison.<n>”`);
    const body = sec.slice(nl + 1).trim()
      .replace(/^(New|Changed|Fixed)( \([^)]*\))?$/gm, '### $1$2')
      .replace(/\n {2}(?=\S)/g, ' '); // (a line carried over in the file is one line on GitHub)
    return { n: Number(m[1]), tag: m[2], title: head, body: `${body}\n\n### Image\n\`\`\`\n${image}:${m[2].slice(1)}\n\`\`\`` };
  }).sort((a, b) => a.n - b.n);
}

const pinned = () => { const f = new URL('.github/releases.txt', root); return new Map(existsSync(f) ? readFileSync(f, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.split(/\s+/)) : []); };
const gh = (args, input) => execFileSync('gh', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] }).trim();
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\//, ''))) {
  const all = releasesIn(readFileSync(new URL('docs/releases.md', root), 'utf8'));
  all.forEach((r, i) => { if (r.n !== i + 1) throw new Error(`docs/releases.md: release ${i + 1} is missing (found ${r.n})`); });
  const pins = pinned(), head = git('rev-parse', 'HEAD'), newest = all[all.length - 1];
  const have = publish ? new Set(JSON.parse(gh(['api', `repos/${repo}/releases?per_page=100`, '--jq', '[.[].tag_name]']))) : new Set();
  let made = 0;
  for (const r of all) {
    if (have.has(r.tag)) { console.log(`${r.tag}: already on GitHub`); continue; }
    const sha = pins.has(r.tag) ? git('rev-parse', `${pins.get(r.tag)}^{commit}`) : head;
    console.log(`${r.tag}: ${publish ? 'publishing' : 'would publish'} at ${sha.slice(0, 7)}${pins.has(r.tag) ? '' : ' (this commit)'}${r === newest ? ', marked latest' : ''}`);
    if (!publish) continue;
    gh(['api', `repos/${repo}/releases`, '--method', 'POST', '--input', '-'], JSON.stringify({ tag_name: r.tag, target_commitish: sha, name: r.title, body: r.body, make_latest: r === newest ? 'true' : 'false' }));
    // (A tag made by a workflow starts no other workflow by itself: the image for it is asked for here.)
    try { gh(['workflow', 'run', 'image.yml', '--repo', repo, '--ref', r.tag]); console.log(`${r.tag}: image build started`); }
    catch { console.log(`${r.tag}: the release is out, but its image build couldn’t be started: run the image workflow on the tag ${r.tag}`); }
    made++;
  }
  console.log(publish ? `${made} published, ${all.length - made} already there` : `${all.length} releases in the notes`);
}
