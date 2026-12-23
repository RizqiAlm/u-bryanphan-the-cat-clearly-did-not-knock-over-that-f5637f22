// I Was Never Here — an orange tabby sits in perfect, prim
// posture beside a freshly knocked-over coffee mug, wearing the
// widest innocent eyes in the county and pointedly looking at
// anything except the crime scene. The coffee is still steaming.
// A trail of wet paw prints leads from the spill straight to his
// neatly folded front paws, one of which is still brown.
//
// Drawn entirely in code: a small signed-distance rasteriser
// renders the scene at 2x and box-downsamples to the 1024x1024
// PNG the gate asks for, written to /output/entry.png (or
// $MAKEFUN_OUTPUT_DIR/entry.png for local verification).
// Deterministic: every run is byte-identical.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const W = 1024;
const SS = 2;
const SW = W * SS;

type RGB = [number, number, number];
type Dist = (x: number, y: number) => number;
type Paint = RGB | ((x: number, y: number) => RGB);

interface Shape {
  d: Dist;
  paint: Paint;
  bbox: [number, number, number, number];
  alpha?: (x: number, y: number) => number;
}

const shapes: Shape[] = [];

function hex(s: string): RGB {
  return [
    parseInt(s.slice(1, 3), 16),
    parseInt(s.slice(3, 5), 16),
    parseInt(s.slice(5, 7), 16),
  ];
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function vgrad(top: string, bottom: string, y0: number, y1: number): Paint {
  const a = hex(top);
  const b = hex(bottom);
  return (_x, y) => mix(a, b, clamp01((y - y0) / (y1 - y0)));
}

function add(
  d: Dist,
  paint: Paint | string,
  bbox: [number, number, number, number],
  alpha?: (x: number, y: number) => number,
): void {
  shapes.push({
    d,
    paint: typeof paint === 'string' ? hex(paint) : paint,
    bbox,
    alpha,
  });
}

// ---- signed-distance primitives (design space: 1024x1024) ----

function ellipseD(cx: number, cy: number, rx: number, ry: number): Dist {
  const m = Math.min(rx, ry);
  return (x, y) => {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    return (Math.sqrt(dx * dx + dy * dy) - 1) * m;
  };
}

function ellipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  paint: Paint | string,
  alpha?: (x: number, y: number) => number,
): void {
  add(ellipseD(cx, cy, rx, ry), paint, [
    cx - rx - 2,
    cy - ry - 2,
    cx + rx + 2,
    cy + ry + 2,
  ], alpha);
}

function circle(
  cx: number,
  cy: number,
  r: number,
  paint: Paint | string,
  alpha?: (x: number, y: number) => number,
): void {
  ellipse(cx, cy, r, r, paint, alpha);
}

function glow(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  strength: number,
): void {
  ellipse(cx, cy, rx, ry, color, (x, y) => {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    const k = Math.sqrt(dx * dx + dy * dy);
    return strength * clamp01(1 - k) * clamp01(1 - k);
  });
}

function rrectD(cx: number, cy: number, hw: number, hh: number, r: number): Dist {
  return (x, y) => {
    const qx = Math.abs(x - cx) - (hw - r);
    const qy = Math.abs(y - cy) - (hh - r);
    const ax = Math.max(qx, 0);
    const ay = Math.max(qy, 0);
    return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
  };
}

function rrect(
  cx: number,
  cy: number,
  hw: number,
  hh: number,
  r: number,
  paint: Paint | string,
  alpha?: (x: number, y: number) => number,
): void {
  add(rrectD(cx, cy, hw, hh, r), paint, [
    cx - hw - 2,
    cy - hh - 2,
    cx + hw + 2,
    cy + hh + 2,
  ], alpha);
}

function capsuleD(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: number,
): Dist {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  return (x, y) => {
    const t = clamp01(((x - x1) * vx + (y - y1) * vy) / len2);
    const dx = x - (x1 + vx * t);
    const dy = y - (y1 + vy * t);
    return Math.sqrt(dx * dx + dy * dy) - r;
  };
}

function capsule(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: number,
  paint: Paint | string,
  alpha?: (x: number, y: number) => number,
): void {
  add(
    capsuleD(x1, y1, x2, y2, r),
    paint,
    [
      Math.min(x1, x2) - r - 2,
      Math.min(y1, y2) - r - 2,
      Math.max(x1, x2) + r + 2,
      Math.max(y1, y2) + r + 2,
    ],
    alpha,
  );
}

type Pt = [number, number];

function polyD(pts: Pt[]): Dist {
  return (x, y) => {
    let d = Infinity;
    let sign = 1;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      const ex = xj - xi;
      const ey = yj - yi;
      const wx = x - xi;
      const wy = y - yi;
      const t = clamp01((wx * ex + wy * ey) / (ex * ex + ey * ey));
      const dx = wx - ex * t;
      const dy = wy - ey * t;
      d = Math.min(d, dx * dx + dy * dy);
      const crosses =
        yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (crosses) sign = -sign;
    }
    return sign * Math.sqrt(d);
  };
}

function poly(pts: Pt[], paint: Paint | string): void {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  add(polyD(pts), paint, [
    Math.min(...xs) - 2,
    Math.min(...ys) - 2,
    Math.max(...xs) + 2,
    Math.max(...ys) + 2,
  ]);
}

// Rotate a distance field about (cx, cy) by deg degrees.
function rot(base: Dist, cx: number, cy: number, deg: number): Dist {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return base(cx + dx * cos + dy * sin, cy - dx * sin + dy * cos);
  };
}

function union(...ds: Dist[]): Dist {
  return (x, y) => Math.min(...ds.map((d) => d(x, y)));
}

// Outline ring around any distance field.
function ring(
  base: Dist,
  width: number,
  paint: Paint | string,
  bbox: [number, number, number, number],
): void {
  add((x, y) => Math.abs(base(x, y)) - width / 2, paint, bbox);
}

// ---- palette: warm morning kitchen ----

const INK = '#33200f';
const FUR = '#f08c2e';
const FUR_DARK = '#cf6f1a';
const FUR_DEEP = '#a8540f';
const CREAM = '#fff4e0';
const TEAL = '#0e7c86';
const TEAL_DARK = '#0a5a63';
const COFFEE = '#4a2a16';
const COFFEE_LT = '#7a4a26';

// ---- room: cream wall, morning window, wooden table ----

rrect(512, 512, 512, 512, 0, vgrad('#f9e7c8', '#f2d5a8', 0, 640));

// window, top left, with the sun just up
glow(240, 250, 430, 340, '#ffe9b0', 0.35);
rrect(245, 255, 165, 185, 14, '#fff8ea');
rrect(245, 255, 145, 165, 8, vgrad('#bfe3f2', '#ffe9b8', 90, 420));
circle(160, 175, 46, '#ffd94d');
glow(160, 175, 110, 110, '#ffd94d', 0.5);
ellipse(300, 165, 62, 24, '#ffffff', () => 0.9);
ellipse(335, 150, 42, 20, '#ffffff', () => 0.9);
ellipse(150, 300, 55, 20, '#ffffff', () => 0.75);
// rolling hill through the glass, kept inside the frame
ellipse(245, 430, 140, 38, '#a8c686');
rrect(245, 255, 8, 165, 4, '#fff8ea');
rrect(245, 255, 145, 8, 4, '#fff8ea');
rrect(245, 452, 185, 16, 6, '#e8cf9f');

// a small framed picture, hanging very slightly crooked
add(
  rot(rrectD(830, 215, 105, 80, 8), 830, 215, -4),
  '#8a5a33',
  [700, 110, 960, 320],
);
add(
  rot(rrectD(830, 215, 88, 63, 6), 830, 215, -4),
  '#fdf3e0',
  [720, 130, 940, 300],
);
add(
  rot(ellipseD(830, 225, 40, 34), 830, 215, -4),
  '#f2a03d',
  [770, 170, 890, 280],
);
add(
  rot(polyD([[798, 200], [812, 168], [828, 196]]), 830, 215, -4),
  '#f2a03d',
  [770, 150, 850, 220],
);
add(
  rot(polyD([[836, 196], [852, 168], [864, 202]]), 830, 215, -4),
  '#f2a03d',
  [820, 150, 880, 220],
);

// tabletop
rrect(512, 822, 512, 202, 0, vgrad('#c08a52', '#9c6a38', 620, 1024));
rrect(512, 626, 512, 8, 0, '#d9a868');
for (const py of [700, 790, 885, 975]) {
  rrect(512, py, 512, 3, 0, '#8a5a2e', () => 0.45);
}
// warm pool of window light across the table
glow(360, 800, 520, 240, '#ffe2a8', 0.22);

// soft shadows under the actors
ellipse(700, 912, 230, 42, '#6e451c', () => 0.35);
ellipse(320, 880, 220, 40, '#6e451c', () => 0.3);

// ---- the crime scene: tipped mug, steaming spill ----

// coffee pool: overlapping blobs, glossy rim light
const pool = union(
  ellipseD(265, 878, 205, 56),
  ellipseD(150, 905, 110, 40),
  ellipseD(395, 900, 105, 38),
  ellipseD(300, 845, 130, 40),
);
add(pool, vgrad(COFFEE_LT, COFFEE, 820, 940), [30, 800, 520, 955]);
add(
  union(ellipseD(210, 862, 95, 16), ellipseD(360, 885, 60, 11)),
  '#c98d54',
  [100, 835, 430, 905],
  () => 0.55,
);
// stray droplets flung clear of the pool
circle(95, 845, 13, COFFEE);
circle(505, 845, 10, COFFEE);
circle(465, 935, 12, COFFEE);
circle(70, 935, 9, COFFEE);
circle(545, 895, 7, COFFEE);

// the mug itself, on its side, mouth toward the pool
const mugCx = 345;
const mugCy = 782;
add(
  rot(rrectD(mugCx, mugCy, 98, 72, 26), mugCx, mugCy, -14),
  vgrad('#14a0ad', TEAL_DARK, 700, 865),
  [225, 680, 465, 885],
);
// cream band around the mug body
add(
  rot(rrectD(mugCx + 34, mugCy, 20, 70, 8), mugCx, mugCy, -14),
  CREAM,
  [330, 690, 440, 875],
);
// handle, sticking up in the air where it landed
ring(
  rot(ellipseD(mugCx + 96, mugCy - 42, 40, 52), mugCx, mugCy, -14),
  22,
  TEAL,
  [395, 655, 520, 800],
);
// open mouth: dark coffee still inside, rim catching light
add(
  rot(ellipseD(mugCx - 92, mugCy + 2, 30, 66), mugCx, mugCy, -14),
  '#2e1a0c',
  [205, 695, 300, 870],
);
ring(
  rot(ellipseD(mugCx - 92, mugCy + 2, 30, 66), mugCx, mugCy, -14),
  9,
  '#7fd4dc',
  [205, 695, 300, 870],
);
// last drip sliding off the rim into the pool
capsule(238, 838, 232, 872, 7, COFFEE);

// steam: it happened seconds ago. Short soft wisps, fading up.
for (const [sx, sy, bend] of [
  [215, 812, -20],
  [300, 798, 17],
  [385, 812, -14],
] as const) {
  capsule(sx, sy, sx + bend * 0.5, sy - 34, 8, '#ffffff', () => 0.42);
  capsule(sx + bend * 0.5, sy - 34, sx + bend, sy - 66, 7, '#ffffff', () => 0.3);
  capsule(sx + bend, sy - 66, sx + bend * 0.4, sy - 96, 6, '#ffffff', () => 0.18);
}

// ---- the evidence: wet paw prints, spill to suspect ----

function pawPrint(cx: number, cy: number, s: number, deg: number): void {
  const parts: Dist[] = [ellipseD(cx, cy + 10 * s, 17 * s, 13 * s)];
  for (const [tx, ty] of [
    [-20, -8],
    [-7, -15],
    [7, -15],
    [20, -8],
  ] as const) {
    parts.push(ellipseD(cx + tx * s, cy + ty * s, 7.5 * s, 9.5 * s));
  }
  add(rot(union(...parts), cx, cy, deg), COFFEE, [
    cx - 42 * s,
    cy - 42 * s,
    cx + 42 * s,
    cy + 42 * s,
  ], () => 0.92);
}

// a clear trail across the lit tabletop, pool to paws
pawPrint(478, 940, 1.12, 80);
pawPrint(542, 902, 1.08, 86);
pawPrint(596, 946, 1.04, 76);
pawPrint(642, 938, 1.0, 84);

// ---- the suspect: prim, upright, far too close ----

const catX = 712;

// tail curled neatly around his feet, tip striped
capsule(855, 830, 880, 905, 34, FUR);
capsule(880, 905, 790, 928, 32, FUR);
capsule(790, 928, 700, 922, 30, FUR);
capsule(716, 922, 668, 920, 28, FUR_DARK);
capsule(668, 920, 632, 916, 26, CREAM);

// haunches and body, sitting very properly
ellipse(catX - 118, 828, 82, 88, FUR);
ellipse(catX + 118, 828, 82, 88, FUR);
ellipse(catX, 718, 168, 196, vgrad('#f79c42', FUR, 540, 910));
// cream chest bib
ellipse(catX, 742, 92, 138, CREAM);
// tabby stripes on the flanks
for (const [sx, sy, ex, ey] of [
  [catX - 150, 660, catX - 108, 690],
  [catX - 158, 730, catX - 112, 752],
  [catX + 150, 660, catX + 108, 690],
  [catX + 158, 730, catX + 112, 752],
] as const) {
  capsule(sx, sy, ex, ey, 11, FUR_DARK, () => 0.8);
}

// front legs together, paws side by side like a choirboy
capsule(catX - 46, 770, catX - 46, 888, 30, FUR);
capsule(catX + 46, 770, catX + 46, 888, 30, FUR);
ellipse(catX - 46, 900, 38, 24, CREAM);
ellipse(catX + 46, 900, 38, 24, CREAM);
// toe lines
for (const px of [catX - 46, catX + 46]) {
  capsule(px - 13, 888, px - 13, 906, 3.5, FUR_DEEP, () => 0.7);
  capsule(px + 13, 888, px + 13, 906, 3.5, FUR_DEEP, () => 0.7);
}
// the left paw is still wet with coffee. He has no comment.
ellipse(catX - 52, 902, 30, 19, COFFEE, () => 0.88);
circle(catX - 78, 918, 7, COFFEE);

// ears, tall and alert (he heard nothing, he saw nothing)
poly(
  [
    [catX - 138, 372],
    [catX - 128, 218],
    [catX - 34, 318],
  ],
  FUR,
);
poly(
  [
    [catX + 138, 372],
    [catX + 128, 218],
    [catX + 34, 318],
  ],
  FUR,
);
poly(
  [
    [catX - 118, 350],
    [catX - 112, 258],
    [catX - 58, 322],
  ],
  '#f7b1a1',
);
poly(
  [
    [catX + 118, 350],
    [catX + 112, 258],
    [catX + 58, 322],
  ],
  '#f7b1a1',
);

// head, tilted a fraction — the universal sign of innocence
ellipse(catX, 452, 158, 138, vgrad('#f79c42', FUR, 320, 590));
// forehead tabby M
for (const off of [-52, 0, 52]) {
  capsule(catX + off, 336, catX + off * 0.8, 382, 9, FUR_DARK, () => 0.85);
}
// cream muzzle
ellipse(catX, 522, 86, 56, CREAM);

// enormous innocent eyes, gazing up and away from the evidence
for (const ex of [catX - 64, catX + 64]) {
  ellipse(ex, 452, 40, 47, '#ffffff');
  circle(ex - 13, 436, 25, '#3f7d3a');
  circle(ex - 15, 436, 13, INK);
  circle(ex - 22, 426, 8, '#ffffff');
  circle(ex - 4, 446, 4, '#ffffff', () => 0.9);
  // raised brows: who, me?
  capsule(ex - 34, 394, ex + 30, 384, 7, FUR_DEEP, () => 0.85);
}
// pink nose and the tiniest, most blameless mouth
poly(
  [
    [catX - 17, 500],
    [catX + 17, 500],
    [catX, 520],
  ],
  '#e86a7a',
);
capsule(catX, 520, catX, 532, 4, INK);
capsule(catX, 532, catX - 20, 542, 4.5, INK);
capsule(catX, 532, catX + 20, 542, 4.5, INK);
// blush of pure conscience
ellipse(catX - 112, 512, 30, 17, '#f7a08b', () => 0.55);
ellipse(catX + 112, 512, 30, 17, '#f7a08b', () => 0.55);
// whiskers, immaculate
for (const [x1, y1, x2, y2] of [
  [catX - 70, 505, catX - 185, 488],
  [catX - 72, 522, catX - 188, 524],
  [catX - 68, 538, catX - 178, 558],
  [catX + 70, 505, catX + 185, 488],
  [catX + 72, 522, catX + 188, 524],
  [catX + 68, 538, catX + 178, 558],
] as const) {
  capsule(x1, y1, x2, y2, 3.5, '#fff8ea', () => 0.95);
}

// ---- render: 2x supersample, box downsample ----

function render(): Uint8Array {
  const buf = new Float32Array(SW * SW * 3);
  for (const shape of shapes) {
    const [bx0, by0, bx1, by1] = shape.bbox;
    const sx0 = Math.max(0, Math.floor(bx0 * SS));
    const sy0 = Math.max(0, Math.floor(by0 * SS));
    const sx1 = Math.min(SW - 1, Math.ceil(bx1 * SS));
    const sy1 = Math.min(SW - 1, Math.ceil(by1 * SS));
    for (let sy = sy0; sy <= sy1; sy++) {
      const y = (sy + 0.5) / SS;
      for (let sx = sx0; sx <= sx1; sx++) {
        const x = (sx + 0.5) / SS;
        const d = shape.d(x, y) * SS;
        let a = clamp01(0.5 - d);
        if (a <= 0) continue;
        if (shape.alpha) a *= shape.alpha(x, y);
        if (a <= 0) continue;
        const c =
          typeof shape.paint === 'function'
            ? shape.paint(x, y)
            : shape.paint;
        const i = (sy * SW + sx) * 3;
        buf[i] = buf[i] * (1 - a) + c[0] * a;
        buf[i + 1] = buf[i + 1] * (1 - a) + c[1] * a;
        buf[i + 2] = buf[i + 2] * (1 - a) + c[2] * a;
      }
    }
  }
  const out = new Uint8Array(W * W * 3);
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        for (let dy = 0; dy < SS; dy++) {
          for (let dx = 0; dx < SS; dx++) {
            sum += buf[((y * SS + dy) * SW + x * SS + dx) * 3 + ch];
          }
        }
        out[(y * W + x) * 3 + ch] = Math.round(sum / (SS * SS));
      }
    }
  }
  return out;
}

// ---- minimal PNG encoder (8-bit RGB, no filter, zlib deflate) ----

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(pixels: Uint8Array): Uint8Array {
  const raw = new Uint8Array(W * (1 + W * 3));
  for (let y = 0; y < W; y++) {
    raw[y * (1 + W * 3)] = 0;
    raw.set(pixels.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, W);
  view.setUint32(4, W);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'entry.png'), encodePng(render()));
