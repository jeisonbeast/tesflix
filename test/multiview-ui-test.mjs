// Checks for a multi-view on the vehicle's screen (public/mvview.js, and where the app hands Play to it): a tile's own time
// from its anchors, which packing a frame belongs to, where each layout shows its tiles and this screen's own order, what a
// touch lands on, adding tiles from the app's pages (the server stood in), and that every way of starting something
// asks the multi-view first. Usage: node test/multiview-ui-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pack } from '../public/mvlayout.js';
import { W, H, CORNER, FULL_SAY, KEEP, TAP_SLOP, anchorAt, applyTiles, arrange, cellOf, clampRect, clockOf, contain, dropOf, ease, epochAt, fracAt, heldUntil, hitTile, isTap, keepAnchor, keepClear, largeOf, lerpRect, makeAdding, mergeEpochs, normState, overBin, overlaps, ownOrder, pausable, seekable, seekTime, swapOrder, tileSay, tileTime, toSheet } from '../public/mvview.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) failed++; };
const rect = (r) => r ? `${r.x},${r.y} ${r.w}×${r.h}` : 'none';
const of = (rects, slot) => rects.find(r => r.slot === slot);

// ---- A tile's own time --------------------------------------------------------------------------------------------------
{
  let a = keepAnchor([], { s: 10, t: 100, playing: true });
  check(tileTime(a, 12.5) === 102.5, `tileTime: playing, 2.5 s of the sheet after its anchor (${tileTime(a, 12.5)})`);
  a = keepAnchor(a, { s: 20, t: 300, playing: false }); // (a seek to 300 and a pause, made at sheet second 20)
  check(tileTime(a, 15) === 105, `…a newer anchor not yet reached by the picture: the older one still holds (${tileTime(a, 15)})`);
  check(tileTime(a, 25) === 300, `…once reached, paused: its second stays (${tileTime(a, 25)})`);
  a = keepAnchor(a, { s: 20, t: 301, playing: false });
  check(a.length === 2 && anchorAt(a, 30).t === 301, 'keepAnchor: the same moment told again replaces it');
  check(tileTime(a, 5) === 100, `…before every anchor kept: the oldest, not a time before it (${tileTime(a, 5)})`);
  check(tileTime([], 5) === null && tileTime(null, 5) === null, 'no anchor: no time');
  let many = [];
  for (let i = 0; i < 10; i++) many = keepAnchor(many, { s: i, t: i, playing: true });
  check(many.length === 6 && many[0].s === 4, 'keepAnchor: the last six kept');
  check(tileTime(keepAnchor([], { s: 10, t: 0, playing: true }), 9) === 0, 'tileTime never goes below the start');
}

// ---- Which packing a frame belongs to ---------------------------------------------------------------------------------------
{
  const e = [{ s: 0, cells: pack('grid', null, [0, 1]).cells }, { s: 30, cells: pack('side', 1, [0, 1]).cells }, { s: 31.5, cells: pack('over', 0, [0, 1]).cells }];
  check(epochAt(e, 29.99).s === 0 && epochAt(e, 30).s === 30 && epochAt(e, 31.4).s === 30 && epochAt(e, 99).s === 31.5, 'epochAt: the greatest s at or before the frame');
  check(epochAt([{ s: 5, cells: [] }, { s: 9, cells: [] }], 1).s === 5, 'epochAt: a frame older than every packing kept takes the oldest');
  check(epochAt([], 3) === null, 'epochAt: none');
  check(rect(cellOf(epochAt(e, 30.2), 1)) === '0,0 1280×720' && rect(cellOf(epochAt(e, 29), 1)) === '960,0 960×540', 'cellOf: tile 1 cut large from the new packing, as a grid corner from the old');
  const m = mergeEpochs(e, [{ s: 31.5, cells: [] }, { s: 40, cells: [] }]);
  check(m.map(x => x.s).join() === '0,30,31.5,40' && m[2].cells.length === 0, 'mergeEpochs: the server’s newer ones in, the same moment replaced, newest last');
  check(mergeEpochs([], Array.from({ length: 9 }, (_, i) => ({ s: i, cells: [] }))).length === 6, 'mergeEpochs: six kept');
}

// ---- Where each layout shows its tiles --------------------------------------------------------------------------------------
{
  const all = [0, 1, 2, 3];
  const sameAsSheet = (shape, large, slots) => { const p = pack(shape, large, slots).cells, a = arrange(shape, large, slots, null); return slots.every(s => rect(of(p, s)) === rect(of(a, s))); };
  check(sameAsSheet('grid', null, all),
    'arrange: four in the grid, this screen’s order untouched: every tile is shown where the server packs it (public/mvlayout.js pack)');
  const g = arrange('grid', null, [0, 1, 2], null);
  check(g.length === 3 && rect(of(g, 0)) === '0,0 960×540' && rect(of(g, 2)) === '480,540 960×540' && arrange('grid', null, [1, 3], null).map(rect).join(' | ') === '0,270 960×540 | 960,270 960×540' && rect(arrange('grid', null, [2], null)[0]) === '0,0 1920×1080',
    'grid: three tiles, the third centred under the first two; two side by side at mid height; one fills the screen');
  const s = arrange('side', 2, all, null);
  check(rect(of(s, 2)) === '0,180 1280×720' && s[0].slot === 2 && s[0].big && [0, 1, 3].map(k => rect(of(s, k))).join(' | ') === '1280,0 640×360 | 1280,360 640×360 | 1280,720 640×360' && arrange('side', 0, [0, 1, 2], null).map(rect).join(' | ') === '0,180 1280×720 | 1280,180 640×360 | 1280,540 640×360', 'side: the large one on the left at mid height, the others down the right in order (one or two level with it)');
  const o = arrange('over', 0, all, null);
  check(o[0].slot === 0 && rect(o[0]) === '0,0 1920×1080' && o.slice(1).every(r => r.float && r.w === 480 && r.h === 270 && r.y === 786) && o[1].x === 1416 && o[3].x === 424, 'over: the large one fills the screen, drawn first; the small ones over it in a row along the foot, from the right');
  check(largeOf('side', 7, [1, 3]) === 1 && largeOf('grid', 1, [1, 3]) === null && largeOf('over', 3, [1, 3]) === 3, 'largeOf: a large tile not in use is the lowest in use (as the server packs it); none in the grid');
  // This screen's own order.
  check(ownOrder([2, 2, 9, 0]).join() === '2,0,1,3' && ownOrder(null).join() === '0,1,2,3', 'ownOrder: what was kept, made a whole order of the four');
  const arr = swapOrder(null, 0, 3);
  const gs = arrange('grid', null, all, arr);
  check(rect(of(gs, 0)) === '960,540 960×540' && rect(of(gs, 3)) === '0,0 960×540' && rect(of(gs, 1)) === '960,0 960×540', 'grid, tiles 0 and 3 swapped on this screen: each in the other’s corner, the rest where they were');
  const ss = arrange('side', 1, all, swapOrder(null, 2, 3));
  check(rect(of(ss, 3)) === '1280,360 640×360' && rect(of(ss, 2)) === '1280,720 640×360' && rect(of(ss, 0)) === '1280,0 640×360', 'side, two small ones swapped: they change places down the right');
  const fl = arrange('over', 0, all, null, { 2: { x: 100, y: 700 }, 3: { x: 5000, y: -50 } });
  check(rect(of(fl, 2)) === '100,700 480×270' && rect(of(fl, 3)) === '1440,0 480×270', 'over: a small tile dropped somewhere stays there, kept on the sheet');
  check(rect(clampRect({ x: -20, y: 900, w: 480, h: 270 })) === '0,810 480×270', 'clampRect: inside the sheet');
  check(arrange('nope', null, [0], null).length === 1 && arrange('side', null, [], null).length === 0, 'arrange: an unknown shape is a grid; nothing in use, nothing shown');
}

// ---- Easing --------------------------------------------------------------------------------------------------------------
{
  check(ease(0) === 0 && ease(1) === 1 && ease(-1) === 0 && ease(2) === 1, 'ease: from 0 to 1');
  check(ease(0.25) > 0.6 && ease(0.5) > 0.85 && ease(0.5) < 1, `ease: the app’s curve, quick then settling (${ease(0.25).toFixed(2)} at a quarter, ${ease(0.5).toFixed(2)} at half)`);
  let up = true; for (let k = 0; k < 1; k += 0.05) if (ease(k + 0.05) < ease(k)) up = false;
  check(up, 'ease: never back');
  check(rect(lerpRect({ x: 0, y: 0, w: 960, h: 540 }, { x: 0, y: 0, w: 1280, h: 720 }, 0.5)) === '0,0 1120×630', 'lerpRect: halfway');
}

// ---- What a touch lands on ------------------------------------------------------------------------------------------------
{
  const fit = contain(1280, 800);
  check(Math.abs(fit.k - 1280 / 1920) < 1e-9 && fit.x === 0 && Math.round(fit.y) === 40, `contain: a 1280×800 screen shows the sheet ${fit.w}×${fit.h} at y ${fit.y}`);
  const p = toSheet(fit, 640, 40);
  check(p.x === 960 && p.y === 0, 'toSheet: the screen’s middle at the top of the picture is the sheet’s');
  check(isTap(0, 0) && isTap(TAP_SLOP - 1, 0) && !isTap(TAP_SLOP, 0) && !isTap(8, 8), `isTap: under ${TAP_SLOP} px is a tap, past it a drag`);
  const o = arrange('over', 0, [0, 1, 2], null);
  check(hitTile(o, 1500, 900) === 1 && hitTile(o, 1000, 900) === 2 && hitTile(o, 100, 100) === 0 && hitTile(o, 1500, 400) === 0, 'hitTile: in over, a small tile over the large one is what is under the finger');
  const fl = arrange('over', 0, [0, 1, 2], null, { 1: { x: 200, y: 200 } });
  check(hitTile(fl, 300, 300) === 1 && hitTile(fl, 150, 150) === 0, 'hitTile: …one dropped over the large one, too (and the large one around it)');
  check(hitTile(arrange('side', 0, [0, 1], null), 1500, 900) === null && hitTile(arrange('grid', null, [0, 1], null), 1500, 100) === null, 'hitTile: nothing there');
  check(hitTile(fl, 300, 300, 1) === 0, 'hitTile: the tile being dragged is left out (what it is dropped on)');
  // Drops.
  const g = arrange('grid', null, [0, 1, 2, 3], null);
  check(JSON.stringify(dropOf('grid', null, g, 0, 1500, 800)) === '{"kind":"swap","with":3}', 'drop in the grid onto another tile: they swap');
  check(dropOf('grid', null, g, 0, -50, -50).kind === 'back', 'drop on no tile: back where it was');
  const s = arrange('side', 0, [0, 1, 2], null);
  const big = dropOf('side', 0, s, 2, 300, 300), toBig = dropOf('side', 0, s, 0, 1500, 700);
  check(big.kind === 'large' && big.large === 2 && toBig.kind === 'large' && toBig.large === 2, 'side: a small tile dropped on the large one is made large, and so is one the large one is dropped on (the server’s packing)');
  check(dropOf('side', 0, s, 1, 1500, 700).kind === 'swap', 'side: two small ones swap on this screen alone');
  const ov = dropOf('over', 0, o, 2, 0, 0, { x: -30, y: 50, w: 480, h: 270 });
  check(ov.kind === 'float' && ov.x === 0 && ov.y === 50, 'over: a small tile stays where it is let go, kept on the sheet');
  check(dropOf('over', 0, o, 0, 10, 10, { x: 10, y: 10, w: 1440, h: 810 }).kind === 'back', 'over: the large one isn’t moved');
  // The Remove target at the foot.
  check(overBin(W / 2, H - 60) && overBin(W * 0.3, H * 0.78) && !overBin(W / 2, H / 2) && !overBin(100, H - 60) && !overBin(W - 100, H - 60), 'overBin: the foot’s middle is the Remove target; the middle of the screen and the foot’s corners aren’t');
}

// ---- Small tiles keep clear of the player's own buttons (full screen layout) ---------------------------------------------
{
  const [close, spk, pill, corner, vol] = KEEP, free = (r, keep = KEEP) => !keep.some(k => overlaps(r, k));
  const inSheet = (r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H;
  check(close.x < 100 && close.y < 100 && spk.x > W - 100 && spk.y < 100 && pill.x > W - 120 && pill.y < H / 2 && pill.y + pill.h > H / 2 && corner.x === 0 && corner.y + corner.h === H && corner.w === CORNER.w,
    'KEEP: the close button at the top left, the large tile’s speaker at the top right, the layout pill at the right edge’s middle, the controls’ corner at the bottom left');
  // (style.css .vbright: 36 px in, 84 wide, 300 high, centred above the 150 px foot; 8 px of air round it)
  check(KEEP.length === 5 && vol.x === 28 && vol.w === 100 && vol.y === 307 && vol.y + vol.h === 623 && !overlaps(vol, close) && !overlaps(vol, corner),
    'KEEP: the volume slider at the left edge, above the middle (clear of the close button and the controls’ corner)');
  check(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }) && !overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 }), 'overlaps: sharing an edge isn’t overlapping');
  const at = { x: 700, y: 300, w: 480, h: 270 };
  check(rect(keepClear(at, KEEP)) === rect(at), 'keepClear: a tile clear of every button stays where it is');
  // Let go on each of the five buttons: it moves the least it can to be clear of all of them, and stays on the sheet.
  const drops = { 'the close button': { x: 10, y: 10 }, 'the large tile’s speaker': { x: 1500, y: 0 }, 'the layout pill': { x: 1500, y: 400 }, 'the controls’ corner': { x: 100, y: 800 }, 'the volume slider': { x: 60, y: 380 } };
  for (const [what, p] of Object.entries(drops)) {
    const r = { ...p, w: 480, h: 270 }, k = keepClear(r, KEEP), d = Math.hypot(k.x - r.x, k.y - r.y);
    // (No clear place nearer: every place within that distance, on a 4 px grid, touches a button or leaves the sheet.)
    let nearer = false;
    for (let x = Math.max(0, r.x - d); x <= Math.min(W - r.w, r.x + d) && !nearer; x += 4) for (let y = Math.max(0, r.y - d); y <= Math.min(H - r.h, r.y + d); y += 4) if (Math.hypot(x - r.x, y - r.y) < d - 6 && free({ x, y, w: r.w, h: r.h })) { nearer = true; break; }
    check(free(k) && inSheet(k) && !nearer && d > 0, `keepClear: let go on ${what} at ${rect(r)}, it slides ${Math.round(d)} px to ${rect(k)}, the nearest clear place`);
  }
  check(rect(keepClear({ x: 1500, y: 0, w: 480, h: 270 }, [])) === '1440,0 480×270', 'keepClear: no buttons, only kept on the sheet');
  // Measured on another screen (sheet px, scaled): fractions are kept clear of, outward.
  const odd = [{ x: 30.4, y: 20.7, w: 90.3, h: 90.3 }];
  const k2 = keepClear({ x: 40, y: 40, w: 480, h: 270 }, odd);
  check(free(k2, odd) && Number.isInteger(k2.x) && Number.isInteger(k2.y), `keepClear: a button measured with fractions is kept clear of, on whole pixels (${rect(k2)})`);
  // The first places, and places kept from before, obey it too.
  const o = arrange('over', 0, [0, 1, 2, 3], null, {}, KEEP);
  check(o.slice(1).every(r => free(r)) && rect(of(o, 1)) === '1416,786 480×270' && rect(of(o, 3)) === '424,786 480×270', 'arrange over: the small tiles’ first places, along the foot, are already clear of every button (unchanged)');
  const kept = arrange('over', 0, [0, 1, 2, 3], null, { 1: { x: 0, y: 0 }, 2: { x: 1440, y: 400 }, 3: { x: 0, y: 810 } }, KEEP);
  check(kept.slice(1).every(r => free(r) && inSheet(r)), `arrange over: places kept from before on a button are moved clear (${kept.slice(1).map(rect).join(' | ')})`);
  check(rect(of(arrange('over', 0, [0, 1], null, { 1: { x: 0, y: 0 } }, []), 1)) === '0,0 480×270', 'arrange over: with no buttons given, a kept place is kept as it was');
  const g = arrange('grid', null, [0, 1, 2, 3], null, {}, KEEP);
  check(rect(of(g, 0)) === '0,0 960×540', 'arrange: the grid and beside aren’t moved for the buttons (their tiles fill the screen)');
  // A drop.
  const o3 = arrange('over', 0, [0, 1, 2], null, {}, KEEP);
  const onPill = dropOf('over', 0, o3, 1, 0, 0, { x: 1500, y: 400, w: 480, h: 270 }, KEEP), clear = dropOf('over', 0, o3, 1, 0, 0, { x: 700, y: 300, w: 480, h: 270 }, KEEP);
  check(onPill.kind === 'float' && onPill.moved && free({ ...onPill, w: 480, h: 270 }) && clear.kind === 'float' && !clear.moved && clear.x === 700, 'dropOf over: let go on the layout pill, it goes to the nearest clear place (moved, so it slides); let go clear, it stays');
  const both = arrange('over', 0, [0, 1, 2], null, { 1: { x: 700, y: 300 }, 2: { x: 800, y: 350 } }, KEEP);
  check(rect(of(both, 1)) === '700,300 480×270' && rect(of(both, 2)) === '800,350 480×270', 'small tiles may lie over each other: only the buttons are kept clear of');
}

// ---- The server's state as read here ---------------------------------------------------------------------------------------
{
  const old = normState({ id: 'v1', shape: 'grid', w: 1920, h: 1080, at: 12, cells: pack('grid', null, [0, 1]).cells, tiles: [{ slot: 0, title: 'A', status: 'playing' }, { slot: 1, title: 'B', status: 'starting' }] });
  check(old.s === 12 && old.epochs.length === 1 && old.epochs[0].cells.length === 2 && old.sheet.w === 1920, 'normState: the first server’s answer (at, w, h, cells) read as one packing');
  const st = normState({ id: 'v2', s: 40.5, shape: 'side', large: 1, sheet: { w: 1920, h: 1080 }, epochs: [{ s: 0, shape: 'grid', large: null, cells: [] }, { s: 40, shape: 'side', large: 1, cells: [] }], tiles: [{ slot: 1, sk: 'plex', id: 9, title: 'Film', duration: 5400, status: 'paused', anchor: { s: 40, t: 600, playing: false } }] });
  check(st.s === 40.5 && st.large === 1 && st.epochs.length === 2 && st.tiles[0].id === '9' && st.tiles[0].duration === 5400 && st.tiles[0].anchor.t === 600, 'normState: the contract’s state as it is');
  check(normState(null) === null && normState({ shape: 'odd', tiles: 'x' }).shape === 'grid', 'normState: nothing, or nonsense, read safely');
  check(tileSay({ status: 'starting' }) === 'Starting…' && tileSay({ status: 'error', message: 'Not signed in.' }) === 'Not signed in.' && tileSay({ status: 'ended' }) === 'Ended' && tileSay({ status: 'playing' }) === null && tileSay({ status: 'paused' }) === null,
    'tileSay: a tile that isn’t playing says why, in its cell');
  check(pausable({ sk: 'netflix', live: false }) && pausable({ sk: 'prime', live: false }) && pausable({ sk: 'plex', live: true }) && !pausable({ sk: 'ytv', live: true }) && !pausable({ sk: 'prime', live: true }),
    'pausable: every tile but a live one its service plays only at live (YouTube TV, a Prime Video channel or event): no pause there');
}

// ---- A film's time bar --------------------------------------------------------------------------------------------------------
{
  check(seekable({ sk: 'test', duration: 120 }) && seekable({ sk: 'prime', duration: 5400, live: false }) && !seekable({ sk: 'test', duration: 0 }) && !seekable({ sk: 'plex', duration: 0, live: true }) && !seekable({ sk: 'ytv', duration: 3600 }) && !seekable({ sk: 'prime', duration: 3600, live: true }) && !seekable(null),
    'seekable: a film with a length has a time bar; a live channel, one not yet known to have a length, and a service played only at live have none');
  check(clockOf(0) === '0:00' && clockOf(65.9) === '1:05' && clockOf(3725) === '1:02:05' && clockOf(65, 5400) === '0:01:05' && clockOf(5400, 5400) === '1:30:00' && clockOf(-3) === '0:00' && clockOf(NaN) === '0:00',
    'clockOf: m:ss, or h:mm:ss when the film runs an hour or more (so the two times line up); never below nothing');
  check(fracAt(100, 100, 200) === 0 && fracAt(200, 100, 200) === 0.5 && fracAt(300, 100, 200) === 1 && fracAt(50, 100, 200) === 0 && fracAt(999, 100, 200) === 1 && fracAt(150, 100, 0) === 0,
    'fracAt: the share of the bar under the finger, held to the bar past either end');
  check(seekTime(0.5, 120) === 60 && seekTime(0, 120) === 0 && seekTime(1, 120) === 119 && seekTime(0.3333, 120) === 40 && seekTime(0.5, 0) === 0,
    'seekTime: the second that share is (a tenth at most), short of the very end');
  // On a small tile (480×270 on a 1920×1080 screen) and the large one: the bar, inside its pill, is where the finger is.
  for (const [what, w] of [['a small tile', 480], ['the large one', 1920]]) {
    const pillW = Math.min(w - 20, 400), barW = pillW - 32 - 2 * (12 + 40), left = 10 + 16 + 40 + 12;
    check(barW > 120 && seekTime(fracAt(left + barW * 0.25, left, barW), 120) === 30, `${what}: the bar is ${barW} px long, a quarter of the way along is 0:30 of a 2:00 film`);
  }
}

// ---- Adding tiles from the app's pages (the server and the player stood in) -----------------------------------------------
{
  const log = [], toasts = [];
  let nextId = 0, views = new Map();
  const state = (id) => ({ id, tiles: views.get(id).map((t, i) => ({ slot: t.slot ?? i, sk: t.sk, id: t.id, title: `${t.sk}:${t.id}`, status: 'starting' })) });
  const io = {
    async create(tiles) { const id = `v${++nextId}`; views.set(id, tiles.map((t, slot) => ({ ...t, slot }))); log.push(`create ${tiles.map(t => `${t.sk}:${t.id}${t.t != null ? `@${t.t}` : ''}`).join(',')}`); return state(id); },
    async add(id, tile) { const v = views.get(id); if (v.length >= 4) throw Object.assign(new Error('Full'), { status: 409 }); const used = v.map(t => t.slot); let slot = 0; while (used.includes(slot)) slot++; v.push({ ...tile, slot }); log.push(`add ${tile.sk}:${tile.id}`); return state(id); },
    async remove(id, slot) { const v = views.get(id).filter(t => t.slot !== slot); views.set(id, v); log.push(`remove ${slot}`); return v.length ? state(id) : null; },
    async openSmall(id) { log.push(`small ${id}`); },
    closeBase() { log.push('close base'); },
    toView(id) { log.push(`view ${id}`); },
    toOrdinary(t) { log.push(`ordinary ${t.sk}:${t.id}`); },
    toBase(b) { log.push(`base ${b.sk}:${b.id}`); },
    toast(t) { toasts.push(t); },
    changed() {},
  };
  const A = makeAdding(io);
  check(!A.take({ sk: 'plex', id: '1' }), 'adding off: Play plays');
  A.start({ base: { sk: 'plex', id: '10', title: 'Film', t: () => 61.5 } });
  check(A.on && A.count() === 1 && A.shown()[0].id === '10', 'on, from one title playing: it is the first place');
  check(A.take({ sk: 'youtube', id: 'abc', title: 'Clip' }) === true, 'Play on something else: taken (not played)');
  check(A.count() === 2 && A.shown()[1].pending, '…shown at once, waiting for the server');
  await A.chain;
  check(log.join(' / ') === 'create plex:10@61.5,youtube:abc / small v1', `…the first addition makes a view of both, the first at its own second, and its picture goes small (${log.join(' / ')})`);
  check(A.view === 'v1' && A.base === null && A.count() === 2 && !A.shown().some(t => t.pending), '…the view’s tiles are the bar’s from then on');
  check(A.take({ sk: 'youtube', id: 'abc' }) === true && A.count() === 2, 'the same one again: nothing more');
  A.take({ sk: 'livetv', id: 'c1' }); A.take({ sk: 'twitch', id: 'x' }); // (two at once: one after the other)
  await A.chain;
  check(A.count() === 4 && log.slice(-2).join(' / ') === 'add livetv:c1 / add twitch:x', 'two more pressed quickly: added in turn, four in all');
  check(A.take({ sk: 'plex', id: '99' }) === true && toasts.pop() === FULL_SAY && A.count() === 4, `a fifth: refused with “${FULL_SAY}”, still taken (it doesn’t play)`);
  await A.remove(2);
  check(A.count() === 3 && !A.shown().some(t => t.sk === 'livetv'), 'its ×: removed from the view');
  A.done();
  await A.chain;
  check(!A.on && log[log.length - 1] === 'view v1', 'Done with three: back to the view');
  // Down to one, then Done: ordinary playback of that one.
  A.start({ view: 'v1', tiles: state('v1').tiles });
  await A.remove(0); await A.remove(1);
  check(A.count() === 1, 'a view down to one tile, while adding');
  A.done(); await A.chain;
  check(log[log.length - 1] === 'ordinary twitch:x', 'Done with one tile: it plays the ordinary way');
  // Done without adding anything: what played, again.
  A.start({ base: { sk: 'plex', id: '5', live: false, t: () => 3 } });
  A.done(); await A.chain;
  check(log[log.length - 1] === 'base plex:5', 'Done with nothing added: what played comes back as it was');
  // A live channel first: no time asked for. Its × before a view exists: what plays stops, the mode stays.
  A.start({ base: { sk: 'livetv', id: 'news', live: true } });
  A.take({ sk: 'livetv', id: 'sport' }); await A.chain;
  check(log[log.length - 2] === 'create livetv:news,livetv:sport', 'a live channel first: made a tile with no time of its own');
  A.start({ base: { sk: 'plex', id: '7', t: () => 0 } });
  await A.remove(0);
  check(A.on && A.count() === 0 && log[log.length - 1] === 'close base', 'the first place removed before a view exists: what played stops, still adding');
  A.take({ sk: 'plex', id: '8' }); await A.chain;
  check(log.slice(-2).join(' / ') === 'create plex:8 / small v3', '…the next one added starts a view of its own');
  // A view whose last tile is removed has ended.
  await A.remove(0);
  check(A.view === null && A.count() === 0 && log.slice(-2).join(' / ') === 'remove 0 / close base', 'the last tile of a view removed: the view has ended, its small picture goes');
  // The server refusing: said, and the place freed.
  const bad = makeAdding({ ...io, create: async () => { throw new Error('A multi-view is already playing on this server.'); } });
  bad.start({ base: { sk: 'plex', id: '1', t: () => 0 } });
  bad.take({ sk: 'plex', id: '2' }); await bad.chain;
  check(toasts.pop() === 'A multi-view is already playing on this server.' && bad.count() === 1 && !bad.view, 'the server refuses: its words said, the place freed, nothing made');
  bad.stop();
  check(!bad.on && !bad.take({ sk: 'plex', id: '3' }), 'stopped: Play plays again');
  check(!A.take({ sk: 'multi', id: 'v9' }) || !A.on, 'a view itself is never a tile');
}

// ---- Every way something starts playing asks the multi-view first ------------------------------------------------------------
{
  const src = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');
  const files = fs.readdirSync(path.join(root, 'public')).filter(f => f.endsWith('.js'));
  // The player itself: its first words.
  const pb = src('playback.js'), body = pb.slice(pb.indexOf('export async function openPlayer('));
  const first = body.split('\n').slice(1).find(l => l.trim() && !l.trim().startsWith('//'));
  check(/takeTile\(sk, id\)/.test(first) && body.indexOf('takeTile(') < body.indexOf('playNetflix('), 'openPlayer asks first, before handing a title to its service (every #/play/ address, Up Next, a phone, search, Continue Watching, Live TV, YouTube, Twitch come through it)');
  // Each service that asks the server to open a title: its function asks before the open.
  const opens = [];
  for (const f of files) {
    const lines = src(f).split('\n');
    lines.forEach((l, i) => {
      if (!/api\(.*\/open[`'"]/.test(l)) return;
      let j = i; while (j >= 0 && !/^(export )?(async )?function \w+|^(export )?const \w+ = (async )?\(/.test(lines[j])) j--;
      const fn = (/function (\w+)|const (\w+)/.exec(lines[j]) || [])[1] || (/const (\w+)/.exec(lines[j]) || [])[1];
      opens.push({ f, fn, asked: lines.slice(j, i).some(x => x.includes('takeTile(')) });
    });
  }
  check(opens.length >= 5 && opens.every(o => o.asked), `every service “open” asks first: ${opens.map(o => `${o.f} ${o.fn}${o.asked ? '' : ' (NOT ASKED)'}`).join(', ')}`);
  check(['netflix.js', 'web.js', 'prime.js', 'appletv.js', 'youtubetv.js'].every(f => opens.some(o => o.f === f)), '…Netflix, the web services (Disney+, HBO Max, Paramount+, Hulu, Crunchyroll), Prime Video, Apple TV and YouTube TV among them');
  // Every other call of the player: the view itself, or a title a service has already opened (asked before its open), or what played coming back.
  const calls = [];
  for (const f of files) src(f).split('\n').forEach((l, i) => { for (const m of l.matchAll(/openPlayer\(([^)]*)\)/g)) if (!/function openPlayer|import /.test(l)) calls.push({ f, line: i + 1, args: m[1] }); });
  // ('xfile': an X video from its own file, opened as a library's video is: openPlayer's own first step, takeTile, asks for it. public/web.js playFile)
  const fine = (c) => c.f === 'playback.js' || /^'multi'/.test(c.args) || /'film'/.test(c.args) || /^'xfile'/.test(c.args) || /, (false|true), true$/.test(c.args.trim()) || c.f === 'app.js';
  check(calls.every(fine), `every call of openPlayer is one that has been asked about already: ${calls.filter(c => !fine(c)).map(c => `${c.f}:${c.line} ${c.args}`).join('; ') || 'yes'} (${calls.length} calls)`);
  // A link that plays something is taken before the page moves.
  const add = src('mvadd.js');
  check(/document\.addEventListener\('click'[\s\S]*a\[href\^="#\/play\/"\][\s\S]*takeTile\([\s\S]*\}, true\);/.test(add), 'a link to #/play/… is taken in the capture phase, before the app’s own link handling (util.js) moves the page');
  check(/case 'play':[\s\S]{0,120}goTo\(hash\)/.test(src('phones.js')), 'a phone’s Play goes by #/play/… (so through openPlayer)');
  check(!/openPlayer\(/.test(src('livetv.js')) && /goTo\(playHref/.test(src('livetv.js')), 'Live TV plays by #/play/… too');
  // The cards' marks come from the shared stylesheet, by what a card plays: no page draws its cards differently.
  const css = fs.readFileSync(path.join(root, 'public', 'style.css'), 'utf8');
  check(/body\.mv-adding :is\(\.card, \.ep\):is\(\[href\^="#\/play\/"\], \[data-play\], \[data-nf-play\], \[data-w-play\]\) > \.art::after/.test(css), 'cards that play something wear the “+” while adding (style.css), whichever page drew them');
  check(!/createElement\('style'\)/.test(add) && /adoptedStyleSheets/.test(add), 'the added cards’ ticks are rules made through the page’s script (the page’s rules allow no <style> of its own)');
  // The phone remote and the vehicle's buttons act on the tile heard.
  check(/current\.sk === 'multi'[^\n]*multiCommand\(c\)/.test(src('phones.js')) && /multiNow\(\)/.test(src('phones.js')), 'a phone’s play, pause and skips, and what it is told, are the tile heard’s');
  check(/mediaButtons\(multi \? multiMedia\(\)/.test(pb), 'the steering wheel’s play and pause act on the tile heard');
  // The 2D context of the player's canvas is asked for once, by the player (its settings stick for good).
  const mine = ['multiplayer.js', 'multiview.js', 'mvadd.js', 'mvview.js', 'playback.js'].flatMap(f => (src(f).match(/\w+\.getContext\(/g) || []).map(x => `${f} ${x}`));
  check(!files.some(f => /\$\('screen'\)\.getContext/.test(src(f))) && mine.join() === 'multiplayer.js m.getContext(,playback.js mirror.getContext(', `the screen’s canvas: its 2D context is the player’s own; the multi-view draws only through it (others: ${mine.join(', ')}, the small player's copy)`);
}

// ---- A screen's record of the view's state (applyTiles: the view's own screen and a screen following it) ----------------
{
  const m = { st: null, who: new Map(), anchors: new Map(), gone: new Set(), hold: 0, shape: 'grid', large: null };
  const tile = (slot, id, a) => ({ slot, sk: 'test', id, anchor: a });
  const st = (tiles, extra = {}) => normState({ id: 'v1', s: 30, shape: 'side', large: 1, heard: 1, epochs: [], tiles, ...extra });
  let shown = applyTiles(m, st([tile(0, '1', { s: 1, t: 1, playing: true }), tile(1, 'film-120', { s: 2, t: 30, playing: true })]));
  check(shown.length === 2 && m.st.heard === 1 && m.shape === 'side' && m.large === 1 && m.anchors.get(1).length === 1, 'applyTiles: the tiles, the tile heard (normState keeps it), the shape and large tile, each tile’s anchor');
  check(normState({ tiles: [] }).heard === null && normState({ tiles: [], heard: 'x' }).heard === null, '…a state that names no tile heard: none (the screen hears its lowest)');
  m.gone.add(0);
  shown = applyTiles(m, st([tile(0, '1', { s: 1, t: 1, playing: true }), tile(1, 'film-120', { s: 9, t: 60, playing: false })]));
  check(shown.map(t => t.slot).join() === '1' && m.gone.has(0) && m.anchors.get(1).length === 2, '…a tile taken away here isn’t shown while the server still has it; anchors kept, newest last');
  applyTiles(m, st([tile(1, 'film-120', { s: 9, t: 60, playing: false })]));
  check(!m.gone.size, '…and is forgotten once the server has it gone too');
  m.hold = 1;
  applyTiles(m, st([tile(1, 'film-120', { s: 9, t: 60, playing: false })], { shape: 'grid', large: null }));
  check(m.shape === 'side' && m.large === 1, '…a shape asked for here and not yet answered is held: the server’s isn’t taken meanwhile');
  m.hold = 0;
  applyTiles(m, st([tile(1, 'film-60', { s: 12, t: 0, playing: false })]));
  check(m.anchors.get(1).length === 1 && m.anchors.get(1)[0].s === 12 && m.shape === 'side', '…another title in a slot: its own anchors from then on');
}
// ---- A follower holds still a tile its main screen changed, until the picture reaches the change (heldUntil) ----------
{
  const l = [{ s: 10, t: 100, playing: true }], S = 15;
  check(heldUntil(l, { s: 20, t: 110, playing: false }, 'playing', 'paused', S) === 20, 'heldUntil: paused there, heard before the picture shows it: held until its second');
  check(heldUntil(l, { s: 20, t: 110, playing: false }, 'playing', 'paused', 21) === null, '…the picture already past it: nothing to hold');
  check(heldUntil(l, { s: 20, t: 110, playing: false }, 'playing', 'playing', S) === null, '…held where it ran dry (no press): shown as the picture has it');
  check(heldUntil(l, { s: 20, t: 110, playing: false }, 'paused', 'paused', S) === null, '…paused already: not again');
  const held = [...l, { s: 20, t: 110, playing: false }];
  check(heldUntil(held, { s: 21, t: 60, playing: true }, 'playing', 'playing', S) === 21, '…moved in its film (not where the one before would have it): held until there');
  check(heldUntil(held, { s: 21, t: 110.03, playing: true }, 'playing', 'playing', S) === null, '…going on from where it ran dry: not held');
  check(heldUntil(l, { s: 20, t: 109.7, playing: true }, 'playing', 'playing', S) === null, '…a little behind where it would be (it ran short and caught up): not held');
  check(heldUntil([{ s: 10, t: 10, playing: true }, { s: 20, t: 20, playing: false }], { s: 40, t: 40, playing: true }, 'paused', 'playing', S) === 40, '…a live channel taken back to live: held until there');
  check(heldUntil([], { s: 20, t: 0, playing: false }, 'starting', 'paused', S) === null && heldUntil(l, { s: 10, t: 100, playing: true }, 'playing', 'playing', 5) === null, '…the first heard of a tile, and an anchor already kept: nothing held');
}

// ---- Every view with a playing picture skips by a double tap on its sides, as its skip buttons do (public/dtap.js) ------
{
  const src = (f) => fs.readFileSync(path.join(root, 'public', f), 'utf8');
  for (const f of ['playback.js', 'follow.js', 'watch.js']) {
    const s = src(f);
    check(/wireDoubleTap\(/.test(s) && /go: skipBy,/.test(s) && /const skip = skipTally\(skipBy\);/.test(s), `${f}: a double tap on the picture's side skips, the way its own skip buttons do`);
  }
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
