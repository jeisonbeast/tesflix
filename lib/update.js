// Is a newer build out? Once a day the server asks the image registry which build
// `latest` is (`dev` for a server on the dev image) and compares it with the one it's running. Only public information is
// asked for, and nothing about this server is sent. UPDATE_CHECK=0 turns it off;
// UPDATE_IMAGE names another image (default: the published one).
const IMAGE = (process.env.UPDATE_IMAGE || 'ghcr.io/jeisonbeast/tesflix').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const TAG = process.env.TESFLIX_CHANNEL === 'dev' ? 'dev' : 'latest';
const ON = process.env.UPDATE_CHECK !== '0';
const ACCEPT = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json';

const state = { on: ON, running: '', latest: '', checkedAt: 0, error: '' };
export const info = () => ({ ...state, available: !!state.latest && !!state.running && state.latest !== state.running });

async function get(url, token, accept) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: accept || 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`the registry answered ${r.status}`);
  return r.json();
}

// The build (git commit) inside the registry's image under that tag: read from its config,
// where the Dockerfile wrote TESFLIX_BUILD (TESCAST_BUILD in images from before the rename).
export async function latestBuild(image = IMAGE, tag = TAG) {
  const [host, ...rest] = image.split('/');
  const repo = rest.join('/');
  if (!/^[\w.-]+(:\d+)?$/.test(host) || !/^[\w./-]+$/.test(repo)) throw new Error('UPDATE_IMAGE isn’t an image name');
  const base = `https://${host}/v2/${repo}`;
  const t = await fetch(`https://${host}/token?scope=${encodeURIComponent(`repository:${repo}:pull`)}`, { signal: AbortSignal.timeout(15000) });
  if (!t.ok) throw new Error(`the registry answered ${t.status}`);
  const token = (await t.json()).token;
  let m = await get(`${base}/manifests/${tag}`, token, ACCEPT);
  if (Array.isArray(m.manifests)) {
    const pick = m.manifests.find(x => x.platform && x.platform.os === 'linux' && x.platform.architecture === 'amd64') || m.manifests[0];
    m = await get(`${base}/manifests/${pick.digest}`, token, ACCEPT);
  }
  const cfg = await get(`${base}/blobs/${m.config.digest}`, token);
  const line = ((cfg.config || {}).Env || []).find(e => /^TES(FLIX|CAST)_BUILD=/.test(e));
  if (!line) throw new Error('that image doesn’t say which build it is');
  return line.slice(line.indexOf('=') + 1).slice(0, 7);
}

let onNewer = () => {};
export const setOnNewer = (fn) => { onNewer = fn; };

export function start(build) {
  state.running = /^[0-9a-f]{7}$/.test(build) ? build : ''; // a development run has no build to compare
  if (!ON || !state.running) return;
  const go = () => latestBuild()
    .then(b => { const was = state.latest; state.latest = b; state.checkedAt = Date.now(); state.error = ''; if (b !== state.running && b !== was) { console.log(`A newer build is out (${b}); this is ${state.running}`); try { onNewer(b, state.running); } catch {} } })
    .catch(err => { state.error = String(err.message || err).slice(0, 200); state.checkedAt = Date.now(); });
  setTimeout(go, 60e3).unref();
  setInterval(go, 24 * 3600e3).unref();
}
