// How good a picture the vehicle's connection carries right now, decided from how
// much of the game is waiting to be sent to it (lib/games/relay.js acts on it).
//
// Level 0 is the picture as it comes from the console or PC; each level after it is
// a smaller one. The connection to a vehicle is TCP, so nothing is lost on it: what
// it can't carry waits in the socket, and the wait is what the player feels as delay.
//  - Down: what is waiting takes more than a quarter of a second to leave, three
//    checks running (they come ten times a second). The rate the socket emptied at
//    meanwhile is what the connection carries: the level chosen fits in seven tenths
//    of that (and is at least one lower). What was already
//    waiting when the picture changed is let out before the wait is judged again.
//  - Up: little waiting for a while (10 s after a step down, 6 s after a step up that
//    held) tries one level better. A step up that is undone within 20 s doubles the
//    wait (to 5 minutes at most); one that lasts a minute puts it back.

/** The smaller pictures a re-encode offers under a source {height, fps, kbps}: never below 720p at 30, whose last steps are lower rates alone. */
export function rungsUnder(src) {
  const low = [{ height: 720, fps: 30, kbps: 3200 }, { height: 720, fps: 30, kbps: 2000 }, { height: 720, fps: 30, kbps: 1200 }];
  const all = src.fps <= 30 ? [{ height: 1080, fps: 30, kbps: 6000 }, ...low] : [{ height: 1080, fps: 60, kbps: 9000 }, { height: 720, fps: 60, kbps: 5500 }, ...low];
  return all.filter(r => r.kbps <= src.kbps * 0.75 && r.height <= (src.height || 1080)).map(r => ({ ...r, fps: Math.min(r.fps, src.fps || 60) }));
}
/** The lower rates asked of a service that sets the picture itself (Xbox), under `kbps`. */
export function ratesUnder(kbps) {
  return [0.7, 0.5, 0.35, 0.24, 0.15].map(f => ({ kbps: Math.round(kbps * f) })).filter(r => r.kbps >= 1200);
}

/**
 * levels: [{kbps}, …], best first (level 0 is the source). Returns check(buffered, sent, now)
 * -> the level to go to, or null. `buffered`: bytes waiting in the socket; `sent`: bytes
 * given to it since the last check. changed(now) is told when a change has taken effect.
 */
export function adaptWatch(levels, now = Date.now()) {
  let level = 0, prev = 0, lastAt = now, over = 0, clearSince = now, cap = 0, upWait = 10000, quick = false, upAt = 0, settleUntil = now + 3000, busy = false, draining = 0;
  const check = (buffered, sent, at = Date.now()) => {
    const dt = Math.max(1, at - lastAt);
    // What left the socket since the last check: with picture still waiting, that is all the connection carries.
    const outKbps = Math.max(0, sent - (buffered - prev)) * 8 / dt;
    if (buffered > 0 && prev > 0) cap = cap ? cap * 0.75 + outKbps * 0.25 : outKbps; else cap = 0;
    // How long what is waiting takes to leave: at the rate it is leaving, when that is slower than the picture's own.
    const kbps = levels[level].kbps, waitMs = buffered * 8 / Math.max(200, Math.min(kbps, cap || kbps));
    prev = buffered; lastAt = at;
    if (waitMs > 150) clearSince = at;
    // (the larger picture's last pieces, still waiting after a step down, are not the smaller one falling behind)
    // …unless the smaller one is itself more than the connection carries.
    if (draining && (waitMs < 250 || at > draining)) draining = 0;
    over = (draining ? cap && kbps > cap * 0.8 : waitMs > 250) ? over + 1 : 0;
    if (busy || at < settleUntil) return null;
    if (upAt && at - upAt > 60000) { upAt = 0; upWait = 10000; }
    if (over >= (draining ? 8 : 3) && level < levels.length - 1) {
      let to = level + 1;
      while (to < levels.length - 1 && cap && levels[to].kbps > cap * 0.7) to++;
      // A step up that didn't hold: back to the level it came from (that one did), and a longer wait before the next try.
      if (upAt && at - upAt < 20000) { upWait = Math.min(upWait * 2, 300000); to = level + 1; }
      upAt = 0; quick = false; busy = true; over = 0;
      return to;
    }
    if (level > 0 && at - clearSince > (quick && upWait <= 10000 ? 6000 : upWait)) { busy = true; return level - 1; }
    return null;
  };
  check.changed = (to, at = Date.now()) => {
    if (to < level) { upAt = at; quick = true; } else if (to > level) draining = at + 8000;
    level = to; busy = false; over = 0; clearSince = at; settleUntil = at + 1500; cap = 0;
  };
  check.failed = (at = Date.now()) => { busy = false; clearSince = at; settleUntil = at + 5000; };
  check.level = () => level;
  check.cap = () => Math.round(cap);
  return check;
}
