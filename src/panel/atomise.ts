// The atomise animation: the logo tile tips into a 3D slab and spins, lifts apart into three fanned
// layers, closes again and spins back to the logo. That is "layers", the quick loop. "lattice" goes
// one step further before it closes: each layer breaks into nine. "spin" is for a moment too short
// for either: the tipped tile turning on its axis, and nothing else. Drawn on one canvas with its
// own projection, so it needs no library and no image. Layers and lattice start and end each loop
// on the exact logo; spin starts from it and keeps turning.

const TAU = Math.PI * 2;

type Rgb = [number, number, number];
type Point = [number, number];
interface LayerColours {
  top: string;
  rim: string;
  sideA: Rgb;
  sideB: Rgb;
}

const ACCENT = '#a5a3ff';
const DOT_OFF = '#5a605a';
/** Bottom, middle, top. The top one is the logo tile; the two under it are the accent, deeper each step. */
const LAYERS: LayerColours[] = [
  { top: '#4b48c2', rim: '#6c69e4', sideA: [67, 64, 180], sideB: [39, 37, 119] },
  { top: '#7b78ee', rim: '#a5a3ff', sideA: [106, 103, 222], sideB: [66, 63, 166] },
  { top: '#1b1f1b', rim: '#2c312c', sideA: [51, 57, 51], sideB: [15, 18, 15] },
];
/** Sizes in tile widths, measured from the logo. */
const THICK = [0.062, 0.062, 0.082];
const RADIUS = 0.28;
const RIM = 0.03;
const DOT_R = 0.07;
const DOT_PITCH = 0.2305;
export type AtomiseKind = 'spin' | 'layers' | 'lattice';
/** The tile's share of the canvas: room for the turning corners, and for the open stack where there is one. */
export const TILE_SHARE: Record<AtomiseKind, number> = { spin: 0.8, layers: 0.6, lattice: 0.6 };
/** One loop, in milliseconds: the lengths picked for layers and lattice, and one full turn for spin. */
export const LOOP_MS: Record<AtomiseKind, number> = { spin: 2400, layers: 4800, lattice: 6400 };
/** How the flat logo is drawn, in tile widths, so the animation can start and end exactly on a logo already on screen. */
export interface LogoLook {
  /** The tile's width in pixels. Without it the tile takes its loop's share of the canvas. */
  tile?: number;
  rim: number;
  dotR: number;
  dotPitch: number;
  /** The colour of the four dots that aren't violet. */
  dotOff: string;
}
/** The toolbar icon's proportions: what every loop draws unless told otherwise. */
export const ICON_LOGO: LogoLook = { rim: RIM, dotR: DOT_R, dotPitch: DOT_PITCH, dotOff: DOT_OFF };
/** The panel's own small logo, top left: 32 px with a 1 px border, 4 px dots 7 px apart, darker idle dots. */
export const PANEL_LOGO: LogoLook = { tile: 32, rim: 1 / 32, dotR: 2 / 32, dotPitch: 7 / 32, dotOff: '#3a3f3a' };
/** How long spin takes to tip up from the flat logo when it starts, in milliseconds. */
export const SPIN_ENTER_MS = 320;

const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const seg = (t: number, a: number, b: number) => clamp((t - a) / (b - a), 0, 1);
const inOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const outBack = (x: number) => 1 + 2.4 * Math.pow(x - 1, 3) + 1.4 * Math.pow(x - 1, 2);
const mix = (a: Rgb, b: Rgb, t: number) => `rgb(${Math.round(lerp(a[0], b[0], t))},${Math.round(lerp(a[1], b[1], t))},${Math.round(lerp(a[2], b[2], t))})`;

export interface Pose {
  /** How far the tile is tipped back, in radians. 0 is the logo seen face on. */
  pitch: number;
  /** The turn about the tile's own axis, in radians. */
  yaw: number;
  zoom: number;
  /** 0 with the layers closed, 1 with them apart (it overshoots a little on the way out). */
  layer: number;
  /** 0 with the layers square to each other, 1 with the lower two turned out like a fanned deck. */
  fan: number;
  /** How far each layer's nine cells are apart, 0 to 1: [the centre cell, the four edge cells, the four corners]. */
  cells: [number, number, number];
}

/** Where everything is at time t, 0 to 1 round the loop.
 *  Spin: one full turn, quicker through the middle of each half and never still. `enter` (0 to 1)
 *  tips it up from the flat logo as it starts.
 *  Layers: logo, spin, the layers lift and fan, close, spin back.
 *  Lattice: logo, spin, layers, then each layer into nine, and back to the logo. Going out, each step
 *  snaps into place before the next. Coming back the steps overlap (the layers start to close while
 *  the cells are still drawing in, the spin starts while the layers close), so the rebuild is one
 *  movement with no stop in it. */
export function poseAt(t: number, kind: AtomiseKind = 'lattice', angle = 28, enter = 1): Pose {
  if (kind === 'spin') {
    const half = (t * 2) % 1;
    const turned = Math.floor(t * 2) + 0.5 * half + 0.5 * inOut(half);
    return { pitch: (inOut(clamp(enter, 0, 1)) * 56 * Math.PI) / 180, yaw: Math.PI * turned, zoom: 1, layer: 0, fan: 0, cells: [0, 0, 0] };
  }
  if (kind === 'layers') {
    const turn = inOut(seg(t, 0.07, 0.33)) - inOut(seg(t, 0.74, 0.95));
    const layer = outBack(seg(t, 0.33, 0.44)) - inOut(seg(t, 0.64, 0.75));
    return {
      pitch: (turn * 56 * Math.PI) / 180,
      yaw: turn * (TAU + (angle * Math.PI) / 180 + Math.sin(seg(t, 0.07, 0.95) * Math.PI) * 0.16),
      zoom: lerp(1, 0.86, inOut(seg(t, 0.2, 0.42)) - inOut(seg(t, 0.66, 0.86))),
      layer,
      fan: layer,
      cells: [0, 0, 0],
    };
  }
  const turn = inOut(seg(t, 0.05, 0.27)) - inOut(seg(t, 0.65, 0.96));
  const drift = Math.sin(seg(t, 0.05, 0.96) * Math.PI) * 0.16;
  // The corners leave first and the centre last; coming back, the centre leads.
  const cell = (ring: number) => outBack(seg(t, 0.4 + (2 - ring) * 0.018, 0.5 + (2 - ring) * 0.018)) - inOut(seg(t, 0.565 - (2 - ring) * 0.012, 0.7 - (2 - ring) * 0.012));
  return {
    pitch: (turn * 56 * Math.PI) / 180,
    yaw: turn * (TAU + (angle * Math.PI) / 180 + drift),
    zoom: lerp(1, 0.8, inOut(seg(t, 0.16, 0.44)) - inOut(seg(t, 0.6, 0.88))),
    layer: outBack(seg(t, 0.27, 0.37)) - inOut(seg(t, 0.625, 0.765)),
    fan: inOut(seg(t, 0.27, 0.36)) - inOut(seg(t, 0.39, 0.47)),
    cells: [cell(0), cell(1), cell(2)],
  };
}

/** A rounded rectangle as a polygon, counter-clockwise, turned by `turn` radians about the origin.
 *  Radii by corner: [+x +y, -x +y, -x -y, +x -y]. One corner may take more than half a side (a
 *  corner cell keeps the whole tile's corner); radii shrink together only when two meet on a side. */
export function roundedRect(x0: number, y0: number, x1: number, y1: number, radii: number[], turn = 0, steps = 8): Point[] {
  const pts: Point[] = [];
  const r4 = [0, 1, 2, 3].map((k) => Math.max(radii[k] ?? 0, 0));
  const w = x1 - x0;
  const h = y1 - y0;
  const side = (length: number, a: number, b: number) => (a + b > length ? length / (a + b) : 1);
  const fit = Math.min(side(w, r4[0]!, r4[1]!), side(w, r4[2]!, r4[3]!), side(h, r4[1]!, r4[2]!), side(h, r4[3]!, r4[0]!));
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const push = (x: number, y: number) => pts.push([x * c - y * s, x * s + y * c]);
  for (let k = 0; k < 4; k++) {
    const r = r4[k]! * fit;
    const right = k === 0 || k === 3;
    const upper = k < 2;
    const cornerX = right ? x1 : x0;
    const cornerY = upper ? y1 : y0;
    if (r < 1e-4) {
      push(cornerX, cornerY);
      continue;
    }
    const cx = cornerX - (right ? r : -r);
    const cy = cornerY - (upper ? r : -r);
    for (let i = 0; i <= steps; i++) {
      const a = (k + i / steps) * (Math.PI / 2);
      push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  }
  return pts;
}

export interface DrawOptions {
  /** Which loop. Lattice unless told otherwise. */
  kind?: AtomiseKind;
  /** The angle the tile rests at while it is open, in degrees. */
  angle?: number;
  /** A soft light under the stack. Off for small sizes, where it only muddies the edge. */
  glow?: boolean;
  /** Reduced motion: 0 to 1, and the logo's violet dots fade in turn while nothing moves. */
  pulse?: number;
  /** Spin only: 0 to 1 as it tips up from the flat logo. 1 once it is up. */
  enter?: number;
  /** Which logo to draw. The toolbar icon's unless told otherwise. */
  look?: LogoLook;
}

/** Draws the frame at time t (0 to 1) on a square canvas `size` CSS pixels wide. */
export function drawAtomise(ctx: CanvasRenderingContext2D, size: number, t: number, o: DrawOptions = {}): void {
  const kind = o.kind ?? 'lattice';
  const p = poseAt(t, kind, o.angle, o.enter);
  const look = o.look ?? ICON_LOGO;
  const RIM = look.rim;
  const DOT_R = look.dotR;
  const DOT_PITCH = look.dotPitch;
  const S = (look.tile ?? size * TILE_SHARE[kind]) * p.zoom;
  const ox = size / 2;
  const oy = size / 2;
  const cosYaw = Math.cos(p.yaw);
  const sinYaw = Math.sin(p.yaw);
  const cosP = Math.cos(p.pitch);
  const sinP = Math.sin(p.pitch);
  const tipped = sinP > 0.01;
  const gap = 0.17 * p.layer;
  const mid = tipped ? (THICK[0]! + THICK[1]! + THICK[2]! + 2 * gap) / 2 : 0;
  // Turn about the tile's axis, then tip back. Seen from the front and above, with no perspective.
  const at = (x: number, y: number, z: number): Point => {
    const x1 = x * cosYaw - y * sinYaw;
    const y1 = x * sinYaw + y * cosYaw;
    return [ox + x1 * S, oy + (-y1 * cosP - (z - mid) * sinP) * S];
  };
  const path = (pts: Point[], z: number) => {
    ctx.beginPath();
    pts.forEach((q, k) => {
      const a = at(q[0], q[1], z);
      if (k) ctx.lineTo(a[0], a[1]);
      else ctx.moveTo(a[0], a[1]);
    });
    ctx.closePath();
  };
  /** A slab: the edges that face us, lit from the left, then its top with the lighter border. */
  const slab = (outer: Point[], inner: Point[], z: number, h: number, c: LayerColours) => {
    if (tipped) {
      path(outer, z);
      ctx.fillStyle = mix(c.sideA, c.sideB, 0.6);
      ctx.fill();
      for (let k = 0; k < outer.length; k++) {
        const a = outer[k]!;
        const b = outer[(k + 1) % outer.length]!;
        const ex = b[0] - a[0];
        const ey = b[1] - a[1];
        const len = Math.hypot(ex, ey);
        if (len < 1e-6) continue;
        const nx = (ey / len) * cosYaw + (ex / len) * sinYaw;
        const ny = (ey / len) * sinYaw - (ex / len) * cosYaw;
        if (ny > 0.02) continue;
        const t0 = at(a[0], a[1], z + h);
        const t1 = at(b[0], b[1], z + h);
        const b1 = at(b[0], b[1], z);
        const b0 = at(a[0], a[1], z);
        ctx.beginPath();
        ctx.moveTo(t0[0], t0[1]);
        ctx.lineTo(t1[0], t1[1]);
        ctx.lineTo(b1[0], b1[1]);
        ctx.lineTo(b0[0], b0[1]);
        ctx.closePath();
        ctx.fillStyle = ctx.strokeStyle = mix(c.sideB, c.sideA, clamp(0.5 - nx * 0.55 - ny * 0.15, 0, 1));
        ctx.lineWidth = 0.75;
        ctx.fill();
        ctx.stroke();
      }
    }
    path(outer, z + h);
    ctx.fillStyle = c.rim;
    ctx.fill();
    path(inner, z + h);
    ctx.fillStyle = c.top;
    ctx.fill();
  };
  const disc = (x: number, y: number, z: number, fill: string) => {
    const a = at(x, y, z);
    ctx.beginPath();
    ctx.ellipse(a[0], a[1], DOT_R * S, Math.max(DOT_R * S * cosP, 0.01), 0, 0, TAU);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  /** One of the logo's nine dots. `g` is how far its cell has moved out: the dot follows it, and a violet one lifts and glows. */
  const dot = (n: number, z: number, g: number, bob: number) => {
    const i = n % 3;
    const j = (n / 3) | 0;
    const on = n % 2 === 0;
    const out = clamp(g, 0, 1);
    const reach = lerp(DOT_PITCH, 1 / 3 + 0.105 * g, out);
    const x = (i - 1) * reach;
    const y = (j - 1) * reach;
    const lift = on ? Math.max(g, 0) * 0.07 : 0;
    // The shadow it leaves on its cell comes and goes with the lift, so nothing appears at once.
    if (lift > 0) disc(x, y, z + bob, `rgba(0,0,0,${(0.38 * clamp(lift / 0.03, 0, 1)).toFixed(3)})`);
    // A violet dot glows as its cell comes free; in the layers loop, all five shimmer while the stack is open.
    const lit = o.kind === 'layers' ? clamp(p.layer, 0, 1) * (0.55 + 0.45 * Math.sin(TAU * (t * 5 + i * 0.21 + j * 0.13))) : out;
    if (on && lit > 0.01) {
      ctx.shadowColor = ACCENT;
      ctx.shadowBlur = S * 0.09 * lit;
    }
    if (on && o.pulse != null) ctx.globalAlpha = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(TAU * (o.pulse - n * 0.055)));
    disc(x, y, z + bob + lift, on ? ACCENT : look.dotOff);
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  };

  ctx.clearRect(0, 0, size, size);
  ctx.lineJoin = 'round';

  const split = p.cells.some((g) => g > 0);
  const open = clamp(p.layer, 0, 1) + clamp(p.cells[2], 0, 1);
  const up = clamp(sinP / 0.83, 0, 1);
  if (o.glow !== false && up > 0.02) {
    const g = at(0, 0, -0.1);
    const r = S * (0.62 + 0.14 * open);
    const light = ctx.createRadialGradient(g[0], g[1], 0, g[0], g[1], r);
    light.addColorStop(0, `rgba(120,117,240,${(0.2 * up + 0.1 * open).toFixed(3)})`);
    light.addColorStop(1, 'rgba(120,117,240,0)');
    ctx.save();
    ctx.translate(g[0], g[1]);
    ctx.scale(1, Math.max(cosP, 0.3));
    ctx.translate(-g[0], -g[1]);
    ctx.fillStyle = light;
    ctx.fillRect(g[0] - r, g[1] - r, r * 2, r * 2);
    ctx.restore();
  }

  // Lower layers first, and in a layer the far cells first: seen from above, a higher or nearer piece
  // can cover a lower or farther one and never the other way.
  let z = 0;
  for (let l = 0; l < 3; l++) {
    const c = LAYERS[l]!;
    const h = THICK[l]!;
    const fan = (l - 2) * 0.2 * p.fan;
    if (!split) {
      if (tipped || l === 2) {
        const r = [RADIUS, RADIUS, RADIUS, RADIUS];
        const ri = r.map((x) => x - RIM);
        slab(roundedRect(-0.5, -0.5, 0.5, 0.5, r, fan, 10), roundedRect(-0.5 + RIM, -0.5 + RIM, 0.5 - RIM, 0.5 - RIM, ri, fan, 10), z, h, c);
      }
      if (l === 2) for (let n = 0; n < 9; n++) dot(n, z + h, 0, 0);
    } else {
      const cosFan = Math.cos(fan + p.yaw);
      const sinFan = Math.sin(fan + p.yaw);
      const cells = Array.from({ length: 9 }, (_, n) => {
        const i = n % 3;
        const j = (n / 3) | 0;
        const g = p.cells[(i === 1 ? 0 : 1) + (j === 1 ? 0 : 1)]!;
        const reach = 1 / 3 + 0.105 * g;
        const cx = (i - 1) * reach;
        const cy = (j - 1) * reach;
        return { n, i, j, g, cx, cy, depth: cx * sinFan + cy * cosFan };
      }).sort((a, b) => b.depth - a.depth);
      const dots: (() => void)[] = [];
      for (const q of cells) {
        const out = clamp(q.g, 0, 1);
        // Corners inside the tile start square and round off as the cell comes free; the tile's own corners tighten.
        const rad = [0.075 * out, 0.075 * out, 0.075 * out, 0.075 * out];
        const corner = q.i === 2 && q.j === 2 ? 0 : q.i === 0 && q.j === 2 ? 1 : q.i === 0 && q.j === 0 ? 2 : q.i === 2 && q.j === 0 ? 3 : -1;
        if (corner >= 0) rad[corner] = lerp(RADIUS, 0.11, out);
        const rim = (edge: boolean) => (edge ? RIM : RIM * 0.8 * out);
        // While the cells still touch, each runs a little under its neighbours, so no hairline shows
        // between them and the join to the whole tile can't be seen.
        const under = (0.75 / S) * (1 - clamp(out * 12, 0, 1));
        const x0 = q.cx - 1 / 6 - (q.i > 0 ? under : 0);
        const x1 = q.cx + 1 / 6 + (q.i < 2 ? under : 0);
        const y0 = q.cy - 1 / 6 - (q.j > 0 ? under : 0);
        const y1 = q.cy + 1 / 6 + (q.j < 2 ? under : 0);
        const bob = Math.sin(TAU * (t * 3 + q.i * 0.23 + q.j * 0.41 + l * 0.17)) * 0.012 * out;
        slab(
          roundedRect(x0, y0, x1, y1, rad, fan, 6),
          roundedRect(x0 + rim(q.i === 0), y0 + rim(q.j === 0), x1 - rim(q.i === 2), y1 - rim(q.j === 2), rad.map((r) => Math.max(r - RIM, 0)), fan, 6),
          z + bob,
          h,
          c,
        );
        // The dots go on once the layer's cells are down: a dot still at its logo place sits a hair over its neighbour.
        if (l === 2) dots.push(() => dot(q.n, z + h, q.g, bob));
      }
      for (const draw of dots) draw();
    }
    z += h + gap;
  }
}
