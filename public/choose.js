// Browse, for a follower at Choose: the vehicle's own pages (public/guest.js: what differs in them for a guest), over this
// page's picture, which plays on underneath (its sound and its place are untouched). They browse as the main screen's
// person and profile, as a phone does (lib/remote.js CHOOSER), and the server checks this follower's level on every request. They come back to the picture by their header's Back to the picture, a pick
// played now, or this follower's level taken back (closeBrowse here too). Used by public/watch.js (`watch`, a device
// joined by code) and public/follow.js (a signed-in following screen, by its own screen's id).
let frame = null, onBack = null;

/** Open (or show again, where it was left) the browsing pages. `as`: 'watch' or the following screen's id. `back(why)`:
 *  called as they hand back to the picture ('picture', 'picked', 'level'). */
export function openBrowse(as, back) {
  onBack = back || null;
  if (frame && frame.dataset.as !== String(as)) closeBrowse();
  if (!frame) {
    frame = document.createElement('iframe');
    frame.className = 'browse-layer';
    frame.title = 'Browse';
    frame.dataset.as = String(as);
    frame.src = `/?choose=${encodeURIComponent(as)}`;
    document.body.appendChild(frame);
  }
  frame.hidden = false;
  document.body.classList.add('browsing');
  try { frame.focus(); } catch {}
}
/** Back to the picture, the pages kept where they were for the next Browse (`drop`: let go of them, as when Choose ends). */
export function closeBrowse(drop = true) {
  if (!frame) return;
  document.body.classList.remove('browsing');
  if (drop) { frame.remove(); frame = null; } else frame.hidden = true;
}
/** Whether the browsing pages are showing now. */
export const browsing = () => !!frame && !frame.hidden;

addEventListener('message', (e) => {
  if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
  const d = e.data && typeof e.data === 'object' ? e.data : {};
  if (d.tc !== 'picture') return;
  closeBrowse(d.why === 'level'); // (Picture or a pick: kept for the next Browse; Choose gone: let go)
  if (onBack) onBack(String(d.why || 'picture'));
});
