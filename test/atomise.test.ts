import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawAtomise, LOOP_MS, PANEL_LOGO, poseAt, roundedRect, TILE_SHARE, type AtomiseKind } from '../src/panel/atomise.ts';

/** A canvas that only counts what was drawn. */
function fakeCanvas() {
  const calls = { ellipse: 0, fill: 0, glow: 0, alpha: [] as number[], dots: [] as number[][], xs: [] as number[] };
  const ctx = {
    lineJoin: '', lineWidth: 0, fillStyle: '', strokeStyle: '', shadowColor: '', shadowBlur: 0,
    set globalAlpha(v: number) { if (v !== 1) calls.alpha.push(v); },
    clearRect() {}, beginPath() {}, moveTo(x: number) { calls.xs.push(x); }, lineTo(x: number) { calls.xs.push(x); }, closePath() {}, stroke() {}, save() {}, restore() {},
    translate() {}, scale() {}, fillRect() { calls.glow++; },
    fill() { calls.fill++; },
    ellipse(x: number, y: number, rx: number, ry: number) { calls.ellipse++; calls.dots.push([x, y, rx, ry]); },
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const KINDS: AtomiseKind[] = ['layers', 'lattice'];

test('layers and lattice start and end each loop on the logo, face on and closed', () => {
  for (const kind of KINDS) {
    for (const t of [0, 0.03, 0.97, 0.9999]) {
      const p = poseAt(t, kind);
      const where = `${kind} at ${t}`;
      assert.equal(p.pitch, 0, `pitch, ${where}`);
      assert.equal(p.yaw, 0, `yaw, ${where}`);
      assert.equal(p.zoom, 1, `zoom, ${where}`);
      assert.equal(p.layer, 0, `layers, ${where}`);
      assert.equal(p.fan, 0, `fan, ${where}`);
      assert.deepEqual(p.cells, [0, 0, 0], `cells, ${where}`);
    }
  }
});

test('the loops run at the lengths picked: layers 4.8 s, lattice 6.4 s, and spin turns once in 2.4 s', () => {
  assert.deepEqual(LOOP_MS, { spin: 2400, layers: 4800, lattice: 6400 });
});

test('spin: the tipped tile turns once a loop, never stops and never opens', () => {
  const step = 1 / 144;
  for (let t = 0; t < 1; t += step) {
    const a = poseAt(t, 'spin');
    const b = poseAt(t + step, 'spin');
    assert.ok(Math.abs(a.pitch - (56 * Math.PI) / 180) < 1e-9 && a.zoom === 1);
    assert.ok(a.layer === 0 && a.fan === 0 && a.cells.every((g) => g === 0));
    assert.ok(b.yaw - a.yaw > 0.02, `nearly still at ${t.toFixed(3)}`);
  }
  // One loop is one full turn, so the next loop carries straight on.
  assert.ok(Math.abs(poseAt(1, 'spin').yaw - Math.PI * 2) < 1e-9 && poseAt(0, 'spin').yaw === 0);
});

test('spin: it tips up from the flat logo as it starts', () => {
  assert.equal(poseAt(0, 'spin', 28, 0).pitch, 0);
  assert.ok(poseAt(0, 'spin', 28, 0.5).pitch > 0.4 && poseAt(0, 'spin', 28, 0.5).pitch < 0.6);
  assert.equal(poseAt(0, 'spin', 28, 3).pitch, poseAt(0, 'spin').pitch);
  const { ctx, calls } = fakeCanvas();
  drawAtomise(ctx, 26, 0, { kind: 'spin', enter: 0, glow: false });
  assert.equal(calls.fill, 2 + 9); // the logo, flat
});

test('spin fills more of its square, the others leave room to open', () => {
  assert.ok(TILE_SHARE.spin > TILE_SHARE.layers && TILE_SHARE.layers === TILE_SHARE.lattice);
  // The corners of the turning tile still fit: its widest is the rounded square's diagonal.
  const widest = Math.max(...roundedRect(-0.5, -0.5, 0.5, 0.5, [0.28, 0.28, 0.28, 0.28], Math.PI / 4).map((q) => Math.abs(q[0]))) * 2;
  assert.ok(widest * TILE_SHARE.spin < 1);
});

test('layers: the stack lifts and fans, and no layer ever breaks up', () => {
  const p = poseAt(0.55, 'layers');
  assert.ok(p.pitch > 0.9 && p.pitch < 1.0);
  assert.ok(p.yaw > Math.PI * 2);
  assert.ok(Math.abs(p.layer - 1) < 1e-9 && Math.abs(p.fan - 1) < 1e-9);
  for (let t = 0; t <= 1; t += 0.005) assert.deepEqual(poseAt(t, 'layers').cells, [0, 0, 0]);
});

test('lattice: first the layers lift and fan, with every layer still whole', () => {
  const p = poseAt(0.38, 'lattice');
  assert.ok(p.pitch > 0.9 && p.pitch < 1.0);
  assert.ok(p.yaw > Math.PI * 2);
  assert.ok(Math.abs(p.layer - 1) < 1e-9);
  assert.ok(p.fan > 0.99);
  assert.deepEqual(p.cells, [0, 0, 0]);
});

test('lattice: then each layer is nine cells apart, square to each other again', () => {
  const p = poseAt(0.54, 'lattice');
  assert.ok(Math.abs(p.layer - 1) < 1e-9);
  assert.ok(Math.abs(p.fan) < 1e-9);
  for (const g of p.cells) assert.ok(Math.abs(g - 1) < 1e-9);
});

test('everything is closed before the tile lies flat again', () => {
  for (const kind of KINDS) {
    for (let t = 0; t <= 1; t += 0.0025) {
      const p = poseAt(t, kind);
      const where = `${kind} at ${t.toFixed(4)}`;
      if (p.cells.some((g) => g > 0.001)) assert.ok(p.layer > 0.3, `cells apart with the layers shut, ${where}`);
      if (Math.abs(p.layer) > 0.001) assert.ok(p.pitch > 0.5, `layers apart with the tile nearly flat, ${where}`);
      if (Math.abs(p.fan) > 0.001) assert.ok(p.layer > 0.001, `layers fanned while closed, ${where}`);
      for (const g of p.cells) assert.ok(g >= 0, `a cell pushed into its neighbour, ${where}`);
    }
  }
});

test('lattice: the rebuild is one movement, with no stop between its steps', () => {
  // From the cells starting back until the tile is nearly flat, something is always moving at a fair pace.
  const step = 1 / 384; // one frame at 60 a second
  for (let t = 0.6; t < 0.92; t += step) {
    const a = poseAt(t, 'lattice');
    const b = poseAt(t + step, 'lattice');
    const moved = Math.abs(b.yaw - a.yaw) + Math.abs(b.pitch - a.pitch) + Math.abs(b.layer - a.layer) + Math.abs(b.cells[2] - a.cells[2]) + Math.abs(b.cells[0] - a.cells[0]);
    assert.ok(moved > 0.008, `nearly still at ${t.toFixed(3)} (${moved.toFixed(4)})`);
  }
});

test('the rounded rectangle stays inside its bounds and runs counter-clockwise', () => {
  for (const radii of [[0.28, 0.28, 0.28, 0.28], [0.28, 0, 0, 0], [0, 0, 0, 0], [9, 9, 9, 9]]) {
    const pts = roundedRect(-0.5, -0.25, 0.5, 0.25, radii);
    let area = 0;
    pts.forEach((a, k) => {
      const b = pts[(k + 1) % pts.length]!;
      area += a[0] * b[1] - b[0] * a[1];
      assert.ok(Math.abs(a[0]) <= 0.5 + 1e-9 && Math.abs(a[1]) <= 0.25 + 1e-9);
    });
    assert.ok(area > 0 && area / 2 <= 0.5 + 1e-9);
  }
});

test('a corner cell keeps the whole tile’s corner, so nine joined cells trace the tile', () => {
  // The tile's corner is wider than half a cell. It must not be cut down to fit, or the outline jumps when the cells join.
  const cell = roundedRect(1 / 6, 1 / 6, 0.5, 0.5, [0.28, 0, 0, 0]);
  const tile = roundedRect(-0.5, -0.5, 0.5, 0.5, [0.28, 0.28, 0.28, 0.28]);
  const onTile = (q: number[]) => tile.some((r) => Math.hypot(r[0] - q[0]!, r[1] - q[1]!) < 0.03);
  for (const q of cell) if (q[0] > 0.2 && q[1] > 0.2) assert.ok(onTile(q), `off the tile's outline at ${q}`);
  assert.ok(cell.every((q) => Math.hypot(q[0] - 0.5, q[1] - 0.5) > 0.1), 'the outer corner is rounded');
});

test('at rest it draws the logo only: one tile, nine dots, no light under it', () => {
  for (const kind of KINDS) {
    const { ctx, calls } = fakeCanvas();
    drawAtomise(ctx, 100, 0, { kind });
    assert.equal(calls.ellipse, 9);
    assert.equal(calls.fill, 2 + 9); // border, face, dots
    assert.equal(calls.glow, 0);
  }
});

test('fanned, it draws three whole layers with their edges and the light', () => {
  for (const [kind, t] of [['layers', 0.55], ['lattice', 0.38]] as const) {
    const { ctx, calls } = fakeCanvas();
    drawAtomise(ctx, 100, t, { kind });
    assert.equal(calls.ellipse, 9);
    assert.ok(calls.fill > 3 * 3 + 9 + 20 && calls.fill < 200);
    assert.equal(calls.glow, 1);
  }
});

test('atomised, it draws 27 cells, and the five violet dots lift off theirs', () => {
  const { ctx, calls } = fakeCanvas();
  drawAtomise(ctx, 100, 0.54, { kind: 'lattice' });
  assert.equal(calls.ellipse, 9 + 5); // each lifted dot leaves a shadow on its cell
  assert.ok(calls.fill > 27 * 3 + 14);
  assert.equal(calls.glow, 1);
});

test('reduced motion fades the five violet dots and moves nothing', () => {
  const { ctx, calls } = fakeCanvas();
  drawAtomise(ctx, 100, 0, { pulse: 0.3 });
  assert.equal(calls.alpha.length, 5);
  assert.ok(calls.alpha.every((a) => a >= 0.4 && a <= 1));
  assert.equal(calls.fill, 2 + 9);
});

test("drawn as the panel's own logo, it rests exactly on it: a 32 px tile in the middle, 4 px dots 7 px apart", () => {
  for (const t of [0, 0.03, 0.97]) {
    const { ctx, calls } = fakeCanvas();
    drawAtomise(ctx, 54, t, { kind: 'layers', glow: false, look: PANEL_LOGO });
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    assert.equal(calls.dots.length, 9);
    const key = (x: number, y: number) => `${Math.round(x * 1e6) / 1e6},${Math.round(y * 1e6) / 1e6}`;
    const want = Array.from({ length: 9 }, (_, i) => key(27 + ((i % 3) - 1) * 7, 27 + (Math.floor(i / 3) - 1) * 7));
    assert.deepEqual(calls.dots.map(([x, y]) => key(x!, y!)).sort(), want.sort());
    assert.ok(calls.dots.every(([, , rx, ry]) => near(rx!, 2) && near(ry!, 2)), 'each dot is 4 px wide');
    assert.ok(near(Math.min(...calls.xs), 11) && near(Math.max(...calls.xs), 43), 'the tile spans 11 to 43');
  }
});
