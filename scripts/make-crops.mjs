// Paints the crops of the farm plots (cabbage, tomato, corn, pumpkin and
// carrot) and writes them as PNG files in src/art/pictures/.
//
//   node scripts/make-crops.mjs
//
// They are painted at four picture pixels to each village pixel, like the
// trees and plants, and lit the same way: from above and to the left. Each
// crop has four frames, its four stages of growth in order: a seedling, a
// young plant, a grown plant, and the crop ripe for harvest. Every stage
// stands on a small heap of tilled earth at the same spot, near the bottom
// of the frame.
//
// To change a crop, change its painter and run the script again.

import { SHADOW, canvas, clamp, lit, mix, noise, outline, pick, writePictures } from "./lib/paint.mjs";

const W = 64;
const H = 96;
/** Where every crop comes out of the ground. */
const FOOT = [32, 89];

const SOIL = ["#3a2114", "#4a2b1a", "#5c3823", "#7a4d30", "#96643f", "#b07b50", "#cfa070"];
/** Leaf green, from deep shade to a sunlit edge. */
const LEAF = ["#1c5231", "#256a3b", "#2f7a44", "#3a8c49", "#439a4d", "#52a853", "#62b659", "#76c462", "#8ad06a", "#aae284"];
const WOOD = ["#5a3d20", "#75532c", "#8a6a3c", "#a87f4f", "#c49a62", "#dcb880"];
/** The thin dark line round a plant, so it reads against grass as well as soil. */
const RIM = "#173a26";

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

/** A low heap of crumbly tilled earth, `half` pixels to each side of (cx, cy), with its shadow. */
function soil(c, cx, cy, half, seed) {
  for (let dx = -half - 3; dx <= half + 4; dx++) for (let dy = 1; dy <= 3; dy++) if ((dx - 2) ** 2 / (half + 2) ** 2 + (dy - 1) ** 2 / 6 <= 1) c.set(cx + dx, cy + dy, SHADOW);
  for (let dx = -half; dx <= half; dx++) {
    const rise = Math.round(3.4 * Math.sqrt(1 - (dx / half) ** 2) + (noise(cx + dx, 0, seed) - 0.5) * 1.6);
    for (let k = 0; k <= rise + 1; k++) {
      const y = cy + 1 - k;
      // Lit clods on top and to the left, dark earth below and to the right.
      let value = 0.34 + (k / (rise + 1)) * 0.3 - (dx / half) * 0.16 + (noise(cx + dx, y, seed + 1) - 0.5) * 0.34;
      if (k === rise + 1) value += 0.1;
      if (k === 0) value -= 0.2;
      c.set(cx + dx, y, pick(SOIL, value));
    }
  }
}

/** A point on the curve from p0 to p2 that bends towards p1, and the way the curve runs there. */
function curve(p0, p1, p2, t) {
  const x = (1 - t) * (1 - t) * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0];
  const y = (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1];
  const dx = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0]);
  const dy = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1]);
  const length = Math.hypot(dx, dy) || 1;
  return [x, y, dx / length, dy / length];
}

/** How wide a leaf is along its length (0 at the stalk to 1 at the tip), as a share of its full width. */
const OUTLINES = {
  // An ordinary leaf: widest before the middle, drawn to a point.
  leaf: (t) => Math.pow(Math.sin(Math.PI * (0.08 + 0.92 * Math.pow(t, 0.85))), 0.7),
  // A strap, like a corn leaf: full width near the stalk, tapering slowly to a long point.
  strap: (t) => Math.min(1, 0.6 + t * 3) * Math.pow(1 - t, 0.6),
  // A seed leaf: a plain oval.
  oval: (t) => Math.pow(Math.sin(Math.PI * clamp(t, 0.02, 0.98)), 0.5),
  // A broad leaf with a rounded end, like a cabbage's.
  broad: (t) => Math.pow(Math.sin(Math.PI * (0.06 + 0.9 * Math.pow(t, 0.7))), 0.45),
  // A stem: the same width all along, a little narrower at the top.
  stem: (t) => 1 - t * 0.35,
};

/**
 * A leaf (or a stem) along the curve from p0 to p2, bent towards p1, `wide`
 * pixels across. The side turned to the light is brighter, the other edge
 * is in shade; a pale rib runs down its middle and, with `veins`, darker
 * veins leave the rib every `veins` pixels.
 *   shape: one of OUTLINES
 *   shade: makes the whole leaf lighter or darker
 *   rib: the tone added along the midrib (0 for none)
 *   round: how strongly it is shaded across its width
 *   wave: how much its edge ripples
 *   edge: darkens both edges, so leaves lying over each other stay apart
 */
function leaf(c, p0, p1, p2, wide, tones, o = {}) {
  const { shape = "leaf", shade = 0, rib = 0.14, veins = 0, round = 0.2, wave = 0, seed = 0, tip = 0.12, edge = 0 } = o;
  const length = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const steps = Math.ceil(length * 2.5);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [x, y, tx, ty] = curve(p0, p1, p2, t);
    const nx = -ty;
    const ny = tx;
    const facing = -(nx * 0.5 + ny * 0.86);
    for (const side of [-1, 1]) {
      const half = (wide / 2) * OUTLINES[shape](t) * (1 + wave * Math.sin(t * length * 0.9 + seed + side * 1.7));
      for (let s = 0; s <= half; s += 0.5) {
        const across = half > 0.6 ? (s * side) / half : 0;
        let value = 0.52 + shade + facing * across * round + t * tip;
        if (rib && s < 0.6 && half > 1.3) value += rib;
        else if (veins && half > 2 && (((t * length - s * 1.2) % veins) + veins) % veins < 0.9) value -= 0.07;
        if (half > 1.6 && s > half - 0.8) value -= facing * across < 0 ? Math.max(0.1, edge) : edge;
        c.set(Math.round(x + nx * s * side), Math.round(y + ny * s * side), pick(tones, value));
      }
    }
  }
}

/** A straight leaf from (x, y), `long` pixels in the direction `turn`, drooping sideways by `droop`. */
function sprig(c, x, y, turn, long, wide, tones, o = {}) {
  const ax = Math.cos(turn);
  const ay = Math.sin(turn);
  const droop = o.droop ?? 0;
  leaf(c, [x, y], [x + ax * long * 0.5 - ay * droop, y + ay * long * 0.5 + ax * droop], [x + ax * long, y + ay * long], wide, tones, o);
}

/** A ball or a dome, rx by ry, lit from above-left. */
function ball(c, cx, cy, rx, ry, tones, shade = 0) {
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const nx = dx / rx;
      const ny = dy / ry;
      if (nx * nx + ny * ny > 1) continue;
      c.set(Math.round(cx + dx), Math.round(cy + dy), pick(tones, 0.14 + lit(nx * 0.92, ny * 0.92) * 0.92 + shade));
    }
  }
}

/** A thin line from (x0, y0) to (x1, y1), bowed sideways by `bend`, in one colour. */
function line(c, x0, y0, x1, y1, colour, bend = 0, wide = 1) {
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const steps = Math.ceil(length * 2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const arc = Math.sin(t * Math.PI) * bend;
    const x = Math.round(mix(x0, x1, t) - ((y1 - y0) / length) * arc);
    const y = Math.round(mix(y0, y1, t) + ((x1 - x0) / length) * arc);
    for (let k = 0; k < wide; k++) c.set(x + k, y, colour);
  }
}

/**
 * Finish a stage: draw the thin dark line round the plant, then set it on
 * its heap of earth (the earth is not outlined, it belongs to the ground).
 */
function planted(plant, heap, seed) {
  outline(plant, RIM);
  const c = canvas(W, H);
  soil(c, FOOT[0], FOOT[1], heap, seed);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (plant.get(x, y)) c.set(x, y, plant.get(x, y));
  return c;
}

// ---------------------------------------------------------------------------
// Cabbage
// ---------------------------------------------------------------------------

/** Outer cabbage leaves: blue-green, with pale ribs. */
const CABBAGE = ["#1f5a3a", "#2a6e42", "#2f7a44", "#3a8a4a", "#439a4d", "#55aa56", "#62b659", "#7cc468", "#8ad06a", "#b9eaae"];
/** The head: paler and yellower, almost white where the light falls. */
const HEAD = ["#3f8f4c", "#4f9f55", "#5fae5a", "#6fbf68", "#7fca78", "#8fd487", "#a6e09a", "#b9eaae", "#cdf2c2", "#dcf7d2"];

/** One loose outer leaf of a cabbage, from its base at (x, y): broad, wavy-edged and veined. */
function cabbageLeaf(c, x, y, turn, long, wide, shade, seed, droop = 0) {
  sprig(c, x, y, turn, long, wide, CABBAGE, { shape: "broad", shade, rib: 0.2, veins: 3.4, round: 0.22, wave: 0.07, seed, droop, tip: 0.14, edge: 0.12 });
}

/** The tight head: a pale ball wrapped in leaves, whose edges and veins show on its surface. */
function cabbageHead(c, cx, cy, r) {
  const ry = r * 0.9;
  // Each wrapping leaf ends in an edge that crosses the ball as an arc.
  const wraps = [[-r * 0.9, -r * 0.25, r * 1.25], [r * 0.95, -r * 0.5, r * 1.3], [r * 0.1, r * 1.15, r * 1.2]];
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const nx = dx / r;
      const ny = dy / ry;
      if (nx * nx + ny * ny > 1) continue;
      let value = 0.2 + lit(nx * 0.9, ny * 0.9) * 0.86;
      // Veins fan out over the head from its foot.
      const fan = Math.atan2(dx, ry * 1.5 - dy) * 7.5;
      const out = Math.hypot(dx, ry * 1.5 - dy);
      if (Math.abs(fan - Math.round(fan)) < 0.5 / Math.max(3, out * 0.42) * 3 && out > r * 0.5) value += 0.09;
      for (const [ox, oy, reach] of wraps) {
        const d = Math.hypot(dx - ox, dy - oy) - reach;
        if (Math.abs(d) < 0.7) value -= 0.2; // the shadow under a leaf's edge
        else if (d < 0 && d > -2.2) value += 0.08; // the edge itself, curling up
      }
      c.set(cx + dx, cy + dy, pick(HEAD, value));
    }
  }
}

function cabbage(stage) {
  const c = canvas(W, H);
  const [x, y] = FOOT;
  if (stage === 0) {
    // A seedling: a short stem, two round seed leaves and the first true leaf.
    leaf(c, [x, y], [x, y - 3], [x, y - 6], 2, LEAF, { shape: "stem" });
    sprig(c, x, y - 6, -2.6, 7, 5.5, CABBAGE, { shape: "oval", shade: 0.1 });
    sprig(c, x, y - 6, -0.5, 7, 5.5, CABBAGE, { shape: "oval", shade: 0.02 });
    sprig(c, x, y - 6, -1.5, 5, 4, CABBAGE, { shape: "oval", shade: 0.2 });
    return planted(c, 9, 1);
  }
  if (stage === 1) {
    // A young plant: a small open rosette of rounded leaves.
    cabbageLeaf(c, x, y - 4, -2.0, 16, 12, -0.2, 1);
    cabbageLeaf(c, x, y - 4, -1.05, 16, 12, -0.24, 2);
    cabbageLeaf(c, x, y - 4, -2.85, 15, 10, -0.02, 3, -1);
    cabbageLeaf(c, x, y - 4, -0.3, 15, 10, -0.1, 4, 1);
    cabbageLeaf(c, x, y - 2, -1.55, 10, 9, 0.14, 5);
    return planted(c, 11, 2);
  }
  if (stage === 2) {
    // Grown: a wide rosette whose inner leaves have begun to cup round a small heart.
    cabbageLeaf(c, x - 2, y - 6, -2.0, 24, 18, -0.14, 1);
    cabbageLeaf(c, x + 2, y - 6, -1.15, 24, 18, -0.18, 2);
    cabbageLeaf(c, x - 2, y - 7, -2.65, 22, 15, -0.04, 3, -2);
    cabbageLeaf(c, x + 2, y - 7, -0.5, 22, 15, -0.1, 4, 2);
    cabbageHead(c, x, y - 13, 9);
    cabbageLeaf(c, x - 3, y - 5, -3.0, 19, 11, 0.06, 5, -1);
    cabbageLeaf(c, x + 3, y - 5, -0.15, 19, 11, -0.02, 6, 1);
    cabbageLeaf(c, x - 1, y - 2, -2.2, 10, 10, 0.1, 7, -2);
    cabbageLeaf(c, x + 2, y - 2, -0.95, 10, 10, 0.04, 8, 2);
    return planted(c, 14, 3);
  }
  // Ripe: a tight, heavy head sitting in a ruff of loose outer leaves.
  cabbageLeaf(c, x - 4, y - 12, -2.1, 27, 20, -0.18, 1);
  cabbageLeaf(c, x + 4, y - 12, -1.05, 27, 20, -0.22, 2);
  cabbageLeaf(c, x - 4, y - 9, -2.75, 23, 18, -0.08, 3, -2);
  cabbageLeaf(c, x + 4, y - 9, -0.4, 23, 18, -0.14, 4, 2);
  cabbageHead(c, x, y - 20, 15);
  cabbageLeaf(c, x - 5, y - 6, -3.05, 21, 12, 0.06, 5, -1);
  cabbageLeaf(c, x + 5, y - 6, -0.1, 21, 12, -0.02, 6, 1);
  cabbageLeaf(c, x - 3, y - 2, -2.35, 13, 12, 0.1, 7, -2);
  cabbageLeaf(c, x + 4, y - 2, -0.8, 13, 12, 0.02, 8, 2);
  return planted(c, 16, 4);
}

// ---------------------------------------------------------------------------
// Tomato
// ---------------------------------------------------------------------------

/** Tomato leaves: a darker, bluer green than the other crops. */
const VINE = ["#184a2c", "#205a34", "#27693b", "#2f7a44", "#3a8c49", "#48a050", "#5ab258", "#70c464", "#8ad06a"];
const RED = ["#7a1420", "#a3252f", "#c5303a", "#e23d44", "#f05a52", "#f8807a", "#ffb0a8"];
const UNRIPE = ["#3f7a2c", "#5c983a", "#7cb44a", "#9ccb5e", "#bfe07e", "#dcf0a4"];
const TURNING = ["#a8581c", "#cc7424", "#e8922e", "#f5ac48", "#fcc870", "#ffe0a0"];

/**
 * A tomato leaf: a stalk from (x, y) running `long` pixels along `turn` and
 * drooping, with pairs of pointed leaflets along it and one at the end.
 */
function tomatoLeaf(c, x, y, turn, long, shade, seed) {
  const ax = Math.cos(turn);
  const ay = Math.sin(turn);
  const p0 = [x, y];
  const p1 = [x + ax * long * 0.55, y + ay * long * 0.55 - long * 0.12];
  const p2 = [x + ax * long, y + ay * long + long * 0.28];
  const pairs = long > 14 ? 3 : 2;
  for (let i = 0; i < pairs; i++) {
    const t = 0.3 + (i / pairs) * 0.62;
    const [px, py, tx, ty] = curve(p0, p1, p2, t);
    const run = Math.atan2(ty, tx);
    const size = long * (0.42 - i * 0.05);
    for (const side of [-1, 1]) {
      const out = run + side * (1.05 + noise(i, side, seed) * 0.3);
      sprig(c, px, py, out, size, size * 0.56, VINE, { shade: shade + (Math.sin(out) < 0 ? 0.1 : -0.04), rib: 0.14, veins: 2.6, tip: 0.14, edge: 0.16 });
    }
  }
  line(c, p0[0], p0[1], p2[0], p2[1], VINE[3], (ax > 0 ? -1 : 1) * long * 0.08);
  const [ex, ey, tx, ty] = curve(p0, p1, p2, 0.96);
  sprig(c, ex, ey, Math.atan2(ty, tx), long * 0.46, long * 0.28, VINE, { shade: shade + 0.06, rib: 0.14, veins: 2.6, tip: 0.14, edge: 0.16 });
}

/** A tomato r pixels in radius, with its green star of a calyx on top. */
function tomato(c, x, y, r, tones) {
  ball(c, x, y, r, r * 0.96, tones, 0.06);
  c.set(Math.round(x - r * 0.45), Math.round(y - r * 0.45), tones[tones.length - 1]);
  if (r >= 3) c.set(Math.round(x - r * 0.45) + 1, Math.round(y - r * 0.45), tones[tones.length - 1]);
  const top = Math.round(y - r * 0.96);
  for (const [dx, dy] of r >= 4 ? [[0, 0], [-1, 0], [1, 0], [0, -1], [-2, 1], [2, 1]] : [[0, 0], [1, 0], [0, -1]]) c.set(x + dx, top + dy, VINE[2]);
}

/** The stake the vine is tied to: a split wooden cane driven into the earth. */
function stake(c, x, top, bottom) {
  for (let y = top; y <= bottom; y++) {
    const knot = noise(0, y >> 3, 7) > 0.8 && y % 8 < 2;
    c.set(x, y, knot ? WOOD[2] : WOOD[4]);
    c.set(x + 1, y, knot ? WOOD[1] : y % 9 === 4 ? WOOD[2] : WOOD[3]);
    c.set(x + 2, y, WOOD[1]);
  }
  c.set(x, top, WOOD[5]);
  c.set(x + 1, top, WOOD[5]);
  c.set(x + 2, top, WOOD[3]);
}

function tomatoPlant(stage) {
  const c = canvas(W, H);
  const [x, y] = FOOT;
  if (stage === 0) {
    // A seedling: two narrow seed leaves and the first pair of toothed true leaves.
    leaf(c, [x, y], [x, y - 4], [x, y - 8], 2, VINE, { shape: "stem", shade: 0.14 });
    sprig(c, x, y - 7, -2.85, 8, 3.4, VINE, { shade: 0.16, droop: -1 });
    sprig(c, x, y - 7, -0.3, 8, 3.4, VINE, { shade: 0.08, droop: 1 });
    sprig(c, x, y - 8, -2.1, 6, 4.2, VINE, { shade: 0.2 });
    sprig(c, x, y - 8, -1.0, 6, 4.2, VINE, { shade: 0.12 });
    return planted(c, 9, 11);
  }
  // From here the vine climbs a stake, tied to it with twine.
  const top = [0, 54, 22, 14][stage];
  const caneTop = [0, 62, 12, 8][stage];
  const stemAt = (py) => x - 3 + Math.round(Math.sin((y - py) * 0.21) * 1.6);
  // Leaves on the far side, in shade.
  const nodes = [];
  for (let py = y - 9, i = 0; py > top + 4; py -= stage === 1 ? 8 : 9, i++) nodes.push([py, i]);
  for (const [py, i] of nodes) {
    const right = i % 2 === 0;
    const long = (stage === 1 ? 13 : 20) - (py < top + 16 ? 5 : 0) - (i === 0 ? 3 : 0);
    tomatoLeaf(c, stemAt(py), py, right ? 2.75 : 0.4, long * 0.85, -0.26, i + 40);
  }
  stake(c, x + 1, caneTop, y);
  // The stem, hairy and ridged, thicker at the foot.
  for (let py = y; py >= top; py--) {
    const sx = stemAt(py);
    const thick = py > y - 30 && stage > 1 ? 3 : 2;
    for (let k = 0; k < thick; k++) c.set(sx + k, py, VINE[k === 0 ? 6 : k === thick - 1 ? 2 : 4]);
  }
  // Twine round stem and stake.
  for (let py = y - 14; py > top + 6; py -= 19) for (let k = -1; k <= 5; k++) c.set(x - 3 + k, py + (k > 2 ? 1 : 0), k % 2 ? "#e6c898" : "#b89a68");
  // Leaves on the near side.
  for (const [py, i] of nodes) {
    const right = i % 2 === 1;
    const long = (stage === 1 ? 14 : 21) - (py < top + 16 ? 6 : 0) - (i === 0 ? 3 : 0);
    tomatoLeaf(c, stemAt(py), py, right ? -0.3 : -2.85, long, 0, i);
  }
  // The growing tip.
  sprig(c, stemAt(top), top + 2, -2.5, 6, 3.6, VINE, { shade: 0.16, edge: 0.16 });
  sprig(c, stemAt(top), top + 2, -0.6, 6, 3.6, VINE, { shade: 0.08, edge: 0.16 });
  sprig(c, stemAt(top), top + 1, -1.5, 5, 3.4, VINE, { shade: 0.22, edge: 0.16 });
  if (stage === 2) {
    // In flower: small yellow stars, and the first green fruit low down.
    for (const [fx, fy] of [[21, 36], [44, 44], [26, 52]]) {
      for (const [dx, dy] of [[0, -2], [-2, 0], [2, 0], [-1, 2], [1, 2], [-1, -1], [1, -1]]) c.set(fx + dx, fy + dy, "#ffe066");
      c.set(fx, fy, "#f0a020");
      c.set(fx, fy + 1, "#ffd040");
    }
    for (const [fx, fy, r] of [[38, 66, 3.6], [43, 70, 3], [22, 72, 3.4], [26, 77, 2.6]]) tomato(c, fx, fy, r, UNRIPE);
  }
  if (stage === 3) {
    // Ripe: trusses of fruit hang from the stem, the lowest red, the highest still turning.
    const trusses = [
      [[40, 68, 5.2, RED], [46, 74, 4.6, RED], [39, 78, 4.4, RED]],
      [[20, 56, 5, RED], [15, 63, 4.4, RED], [23, 65, 4.2, RED]],
      [[41, 42, 4.6, RED], [46, 49, 4.2, TURNING], [38, 51, 3.8, RED]],
      [[21, 32, 4, TURNING], [17, 38, 3.4, UNRIPE]],
    ];
    for (const truss of trusses) {
      for (const [fx, fy, r] of truss) line(c, stemAt(truss[0][1] - 6), truss[0][1] - 7, fx, Math.round(fy - r), VINE[4]);
      for (const [fx, fy, r, tones] of truss) tomato(c, fx, fy, r, tones);
    }
  }
  return planted(c, stage === 1 ? 11 : 13, 12 + stage);
}

// ---------------------------------------------------------------------------
// Corn
// ---------------------------------------------------------------------------

const HUSK = ["#3c7a36", "#55963e", "#70ae4a", "#8cc45c", "#a8d674", "#c6e694", "#e0f2b8"];
const KERNEL = ["#b07a14", "#d09a20", "#e6b62e", "#f0c040", "#f7d860", "#fbe38a", "#fff4c0"];
const TASSEL = ["#a8862c", "#c8a63c", "#e6c85a", "#f2dc80", "#f7e7a0"];

/** A corn leaf from the stalk at (x, y): it arches up and out to `side` (-1 left, 1 right), then droops to a point. */
function cornLeaf(c, x, y, side, long, wide, shade, lift = 0.55) {
  leaf(c, [x, y], [x + side * long * 0.45, y - long * lift], [x + side * long * 0.92, y + long * (0.62 - lift)], wide, LEAF, { shape: "strap", shade, rib: 0.16, round: 0.26, tip: 0.1 });
}

/**
 * An ear of corn growing from the stalk at (x, y), leaning out to `side`.
 * Young, it is all green husk with pale silk; `ripe`, the husk has split
 * to show rows of yellow kernels and the silk has dried brown.
 */
function ear(c, x, y, side, long, wide, ripe) {
  const turn = -Math.PI / 2 + side * 0.42;
  const ax = Math.cos(turn);
  const ay = Math.sin(turn);
  for (let dy = -long - 2; dy <= 2; dy++) {
    for (let dx = -long; dx <= long; dx++) {
      const along = dx * ax + dy * ay;
      const off = -dx * ay + dy * ax;
      if (along < 0 || along > long) continue;
      const a = along / long;
      const half = (wide / 2) * Math.pow(Math.sin(Math.PI * (0.2 + 0.74 * a)), 0.6);
      if (Math.abs(off) > half) continue;
      const across = off / Math.max(1, half);
      // The husk: long leaves wrapped round the ear, striped along their length.
      let colour = pick(HUSK, 0.5 - across * side * 0.02 - across * 0.24 + (Math.floor(off + 50) % 2 ? 0.05 : -0.03) - (1 - a) * 0.1);
      // Where the husk has peeled back, rows of kernels, each a bright bead.
      if (ripe && a > 0.22 && a < 0.9 && across * side > -0.5 && across * side < 0.62 - (a - 0.5) ** 2 * 1.6) {
        const bead = (Math.floor(along / 2.4) + Math.floor((off + 50) / 2.4)) % 2;
        const within = ((along % 2.4) + 2.4) % 2.4 < 1.2 && (((off + 50) % 2.4) + 2.4) % 2.4 < 1.2;
        colour = pick(KERNEL, 0.5 - across * 0.22 + (within ? 0.2 : bead ? -0.06 : -0.2));
      }
      c.set(Math.round(x + dx), Math.round(y + dy), colour);
    }
  }
  // The silk: a tuft of threads spilling from the tip.
  const tx = x + ax * long;
  const ty = y + ay * long;
  const silk = ripe ? ["#6a3a1c", "#8a5226", "#a86a30"] : ["#e8e4a0", "#f4f0c0", "#d8d488"];
  for (let i = 0; i < 5; i++) line(c, tx, ty, tx + side * (1 + i * 1.5), ty - 4 + i * 2.2, silk[i % 3], side * 1.5);
}

function corn(stage) {
  const c = canvas(W, H);
  const [x, y] = FOOT;
  const stalk = (top, wide) => {
    leaf(c, [x, y], [x + 0.5, (y + top) / 2], [x, top], wide, LEAF, { shape: "stem", rib: 0, round: 0.34, shade: 0.02 });
    // The joints of the stalk, each a darker ring.
    for (let py = y - 9; py > top + 6; py -= 13) for (let k = -Math.ceil(wide / 2); k <= Math.ceil(wide / 2); k++) if (c.get(x + k, py)) c.set(x + k, py, LEAF[1]);
  };
  if (stage === 0) {
    // A shoot: a rolled spike and two first leaves.
    cornLeaf(c, x, y - 2, -1, 12, 3.4, 0.06, 0.9);
    cornLeaf(c, x, y - 2, 1, 14, 3.6, -0.04, 1.0);
    leaf(c, [x, y], [x, y - 6], [x + 1, y - 13], 2.4, LEAF, { shape: "leaf", shade: 0.16 });
    return planted(c, 9, 21);
  }
  if (stage === 1) {
    // Knee-high: a short stalk and a fountain of young leaves.
    cornLeaf(c, x, y - 14, 1, 24, 5, -0.14, 0.75);
    cornLeaf(c, x, y - 10, -1, 22, 5, -0.1, 0.7);
    stalk(y - 22, 3.4);
    cornLeaf(c, x, y - 6, 1, 19, 5, 0, 0.5);
    cornLeaf(c, x, y - 16, -1, 25, 5.4, 0.04, 0.8);
    cornLeaf(c, x, y - 20, 1, 22, 4.6, 0.08, 0.95);
    leaf(c, [x, y - 20], [x - 1, y - 30], [x - 2, y - 40], 3, LEAF, { shape: "leaf", shade: 0.18 });
    return planted(c, 11, 22);
  }
  const top = stage === 2 ? 26 : 20;
  // Leaves on the far side of the stalk.
  cornLeaf(c, x, y - 30, 1, 28, 6.4, -0.16, 0.5);
  cornLeaf(c, x, y - 44, -1, 27, 6.4, -0.14, 0.55);
  cornLeaf(c, x, top + 8, 1, 22, 5.4, -0.12, 0.6);
  // The tassel at the top: thin spikes, green at first, golden with pollen when ripe.
  const gold = stage === 3;
  for (const [dx, tall, bend] of [[-9, 11, -2], [-5, 16, -1], [0, 19, 0], [5, 15, 1], [9, 10, 2], [-13, 6, -3], [12, 6, 3]]) {
    if (!gold && Math.abs(dx) > 9) continue;
    const reach = gold ? tall : tall * 0.6;
    for (let k = 0; k <= reach; k++) {
      const px = Math.round(x + (dx * k) / reach + (bend * k * k) / (reach * reach));
      const tone = gold ? TASSEL[(k + Math.abs(dx)) % 3 === 0 ? 1 : 2 + ((k + dx + 40) % 2) * 2] : HUSK[2 + (k % 3)];
      c.set(px, top + 2 - k, tone);
      if (k > 2 && k % 2 === 0) c.set(px + (dx < 0 ? -1 : 1), top + 2 - k, gold ? TASSEL[3] : HUSK[4]);
    }
  }
  stalk(top, stage === 2 ? 4.4 : 5);
  if (stage === 2) {
    // The first ear, small and green, its silk still pale.
    ear(c, x + 2, y - 36, 1, 13, 6, false);
  } else {
    // Two fat ears, husks split, kernels showing.
    ear(c, x - 2, y - 26, -1, 20, 10, true);
    ear(c, x + 2, y - 40, 1, 21, 10.5, true);
  }
  // Leaves on the near side.
  cornLeaf(c, x, y - 8, -1, 22, 6, -0.02, 0.35);
  cornLeaf(c, x, y - 16, 1, 27, 6.6, 0.04, 0.5);
  cornLeaf(c, x, y - 36, -1, 29, 6.8, 0.06, 0.55);
  cornLeaf(c, x, y - 52, 1, 26, 6, 0.08, 0.6);
  cornLeaf(c, x, top + 4, -1, 21, 5, 0.12, 0.7);
  return planted(c, 12, 22 + stage);
}

// ---------------------------------------------------------------------------
// Pumpkin
// ---------------------------------------------------------------------------

const ORANGE = ["#7a3410", "#9c4716", "#b85a1c", "#d06a22", "#e07a2c", "#f08a36", "#f59a45", "#ffb25e", "#ffc27a", "#ffdca8"];
const GOURD = ["#34521a", "#4a6a22", "#5f7d2a", "#7fa03a", "#9cba4c", "#b8d266"];
/** Pumpkin leaves: big, dull and a little yellow. */
const PAD = ["#1f5230", "#2a6638", "#2f7a44", "#3f8c46", "#4f9c4a", "#62b659", "#78c060", "#8ad06a", "#a6dc80"];

/**
 * A pumpkin leaf seen from a little above: five blunt lobes round a centre
 * at (cx, cy), `r` pixels across, pale veins running out to each lobe.
 */
function pumpkinLeaf(c, cx, cy, r, turn, shade = 0) {
  const ry = r * 0.72;
  for (let dy = -Math.ceil(ry) - 1; dy <= Math.ceil(ry) + 1; dy++) {
    for (let dx = -r - 1; dx <= r + 1; dx++) {
      const round = Math.atan2(dy / ry, dx / r) - turn;
      const d = Math.hypot(dx / r, dy / ry);
      // Five lobes, and a notch where the stalk joins.
      const lobe = Math.abs(Math.cos(round * 2.5));
      let reach = 0.7 + 0.3 * Math.pow(lobe, 0.7);
      const back = Math.abs(Math.atan2(Math.sin(round - Math.PI), Math.cos(round - Math.PI)));
      if (back < 0.5) reach *= 0.25 + back * 1.5;
      if (d > reach) continue;
      let value = 0.52 + shade - (dx / r) * 0.14 - (dy / ry) * 0.2;
      // Between the veins the leaf puckers: lit on one side of each vein, shaded on the other.
      value += Math.sin(round * 5 + 0.6) * 0.07 * d;
      if (lobe > 0.985 - 0.02 / Math.max(0.2, d) && d > 0.1 && back > 0.5) value += 0.17; // a vein
      if (d > reach - 0.12) value -= 0.09;
      c.set(cx + dx, cy + dy, pick(PAD, value));
    }
  }
}

/** A pumpkin: a squashed ball in deep ribs that run from the stem round to the base. */
function pumpkin(c, cx, cy, rx, ry, tones, ribs = 7) {
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const ny = dy / ry;
      // The outline dips a little at the top, where the stem sits, and between the ribs.
      const nx = dx / rx;
      if (nx * nx + ny * ny > 1) continue;
      // How far round the pumpkin this pixel is, as on a globe.
      const girth = Math.sqrt(Math.max(0.02, 1 - ny * ny * 0.82));
      const round = Math.asin(clamp(nx / girth, -1, 1));
      const rib = (round / Math.PI + 0.5) * ribs;
      const f = rib - Math.floor(rib);
      // Each rib is a small roll of its own, lit on its left.
      let value = 0.14 + lit(nx * 0.9, ny * 0.9) * 0.78 + Math.cos((f - 0.36) * Math.PI * 2) * 0.1;
      if (f < 0.1 || f > 0.93) value -= 0.14; // the groove between two ribs
      if (ny < -0.86) value -= 0.12; // the hollow round the stem
      c.set(Math.round(cx + dx), Math.round(cy + dy), pick(tones, value));
    }
  }
}

/** A curly tendril from (x, y), winding off to `side`. */
function tendril(c, x, y, side, size, colour) {
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    const turn = t * Math.PI * 3.2;
    const r = size * (1 - t * 0.75);
    c.set(Math.round(x + side * (t * size * 2.2 + Math.sin(turn) * r * 0.5)), Math.round(y - t * size * 0.8 - (1 - Math.cos(turn)) * r * 0.5), colour);
  }
}

function pumpkinPlant(stage) {
  const c = canvas(W, H);
  const [x, y] = FOOT;
  if (stage === 0) {
    // A seedling: two thick oval seed leaves on a short stem.
    leaf(c, [x, y], [x, y - 3], [x, y - 6], 2.4, PAD, { shape: "stem", shade: 0.1 });
    sprig(c, x, y - 6, -2.7, 9, 6.5, PAD, { shape: "oval", shade: 0.12, rib: 0.12 });
    sprig(c, x, y - 6, -0.45, 9, 6.5, PAD, { shape: "oval", shade: 0.02, rib: 0.12 });
    return planted(c, 9, 31);
  }
  const stalkTo = (lx, ly) => line(c, x, y - 1, lx, ly, PAD[3], lx < x ? 2 : -2, 2);
  if (stage === 1) {
    // A young vine: a few lobed leaves on hairy stalks.
    stalkTo(20, 76);
    stalkTo(44, 77);
    stalkTo(32, 70);
    pumpkinLeaf(c, 32, 68, 9, Math.PI / 2, -0.1);
    pumpkinLeaf(c, 19, 76, 10, 0.3, 0.02);
    pumpkinLeaf(c, 45, 78, 10, 2.7, -0.04);
    pumpkinLeaf(c, 31, 83, 7, -1.4, 0.1);
    return planted(c, 11, 32);
  }
  if (stage === 2) {
    // Grown: the vine sprawls, a yellow flower opens and a small green fruit sets.
    for (const [lx, ly] of [[14, 72], [50, 70], [30, 62], [42, 60]]) stalkTo(lx, ly);
    pumpkinLeaf(c, 42, 60, 10, 2.2, -0.16);
    pumpkinLeaf(c, 22, 63, 11, 0.9, -0.12);
    pumpkinLeaf(c, 12, 75, 12, 0.3, 0);
    pumpkinLeaf(c, 52, 73, 12, 2.8, -0.06);
    tendril(c, 50, 62, 1, 4, PAD[5]);
    // The flower: a deep yellow trumpet with five pointed petals.
    const [fx, fy] = [32, 56];
    line(c, x, y - 4, fx, fy + 4, PAD[4], 0, 2);
    for (let i = 0; i < 5; i++) sprig(c, fx, fy, -Math.PI / 2 + (i - 2) * 1.2, 8, 6, ["#c8861c", "#e6a428", "#f6c93e", "#f6e27a", "#fff2a8"], { rib: 0.1, round: 0.3, shade: i === 2 ? 0.14 : 0 });
    ball(c, fx, fy, 2.2, 2, ["#b86a14", "#e08a1c", "#f0a82c"]);
    pumpkin(c, 39, 82, 8, 6.5, GOURD, 5);
    pumpkinLeaf(c, 24, 82, 11, -0.6, 0.08);
    return planted(c, 14, 33);
  }
  // Ripe: one great orange pumpkin among its leaves.
  for (const [lx, ly] of [[10, 70], [54, 68]]) stalkTo(lx, ly);
  pumpkinLeaf(c, 14, 62, 12, 0.7, -0.16);
  pumpkinLeaf(c, 49, 60, 12, 2.3, -0.18);
  pumpkin(c, 32, 69, 23, 18.5, ORANGE);
  // The stem: a stout, ridged, twisted stub.
  leaf(c, [32, 53], [33, 47], [37, 43], 5, GOURD, { shape: "stem", rib: 0.1, round: 0.34 });
  c.set(37, 42, GOURD[4]);
  c.set(38, 42, GOURD[3]);
  tendril(c, 38, 46, 1, 4.5, PAD[6]);
  pumpkinLeaf(c, 12, 80, 10, 0.2, 0.06);
  pumpkinLeaf(c, 52, 81, 10, 2.9, -0.02);
  pumpkinLeaf(c, 22, 87, 7, -0.9, 0.12);
  return planted(c, 15, 34);
}

// ---------------------------------------------------------------------------
// Carrot
// ---------------------------------------------------------------------------

const FROND = ["#1f5a34", "#2f7a44", "#3a8c49", "#439a4d", "#55aa56", "#62b659", "#7cc468", "#8ad06a", "#b9e58a"];
const CARROT = ["#8a3d10", "#b85a1c", "#d86e24", "#f08a3c", "#f8a458", "#ffc27a"];

/**
 * A carrot leaf: a thin stalk from (x, y) curving up to (tx, ty), feathered
 * along its upper part with side branches that are themselves feathered.
 */
function frond(c, x, y, tx, ty, bend, shade, seed) {
  const p0 = [x, y];
  const p1 = [(x + tx) / 2 + bend, (y + ty) / 2 - Math.abs(bend) * 0.4];
  const p2 = [tx, ty];
  const length = Math.hypot(tx - x, ty - y);
  const steps = Math.ceil(length * 2);
  let since = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const [px, py, ax, ay] = curve(p0, p1, p2, t);
    c.set(Math.round(px), Math.round(py), pick(FROND, 0.42 + shade + t * 0.3));
    since += length / steps;
    if (t < 0.3 || since < 2.6) continue;
    since = 0;
    // A pair of side branches, shorter towards the tip, each with its own tiny leaflets.
    const size = Math.max(1.5, length * 0.24 * (1.15 - t));
    const run = Math.atan2(ay, ax);
    for (const side of [-1, 1]) {
      const out = run + side * 0.95;
      for (let k = 1; k <= size; k++) {
        const bx = px + Math.cos(out) * k;
        const by = py + Math.sin(out) * k;
        const value = 0.5 + shade + (Math.sin(out) < 0 ? 0.14 : -0.08) + (k / size) * 0.22 + (noise(i, k, seed) - 0.5) * 0.12;
        c.set(Math.round(bx), Math.round(by), pick(FROND, value));
        if (k % 2 === 0 && size > 2.5) {
          c.set(Math.round(bx + Math.cos(out - side * 1.1)), Math.round(by + Math.sin(out - side * 1.1)), pick(FROND, value + 0.1));
          c.set(Math.round(bx + Math.cos(out + side * 1.1)), Math.round(by + Math.sin(out + side * 1.1)), pick(FROND, value - 0.08));
        }
      }
    }
  }
}

/** Fill the small gaps inside the feathery top with deep shade, so it reads as one soft mass, not a net. */
function shadeGaps(c, colour, passes) {
  for (let pass = 0; pass < passes; pass++) {
    const fill = [];
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        if (c.get(x, y)) continue;
        let near = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (c.get(x + dx, y + dy)) near++;
        if (near >= 3) fill.push([x, y]);
      }
    }
    for (const [x, y] of fill) c.set(x, y, colour);
  }
}

function carrot(stage) {
  const c = canvas(W, H);
  const [x, y] = FOOT;
  if (stage === 0) {
    // A seedling: two grass-thin seed leaves and the first feathery leaf between them.
    sprig(c, x, y, -2.2, 10, 2, FROND, { shade: 0.14, droop: -2, rib: 0 });
    sprig(c, x, y, -0.95, 10, 2, FROND, { shade: 0.04, droop: 2, rib: 0 });
    frond(c, x, y, x + 1, y - 11, 0, 0.1, 1);
    return planted(c, 8, 41);
  }
  // The leaves fan out from the crown: [tip x, tip y, bend], those behind first.
  const fans = [
    [],
    [[-9, -17, -3], [8, -19, 3], [-2, -24, -1], [3, -15, 1]],
    [[-17, -22, -5], [15, -24, 5], [-9, -33, -3], [8, -35, 3], [0, -38, 0], [-13, -12, -4], [13, -13, 4], [-4, -26, -2], [5, -24, 2]],
    [[-22, -26, -6], [20, -28, 6], [-14, -40, -4], [12, -43, 4], [-4, -48, -1], [4, -46, 2], [-20, -13, -5], [20, -14, 5], [-9, -33, -3], [9, -31, 3], [0, -37, 0], [-14, -22, -4], [14, -21, 4]],
  ][stage];
  fans.forEach(([dx, dy, bend], i) => frond(c, x + Math.sign(dx) * Math.min(2, i % 3), y - 2, x + dx, y + dy, bend, i < fans.length / 2 ? -0.12 : 0.04, i));
  shadeGaps(c, FROND[0], 3);
  if (stage >= 2) {
    // The shoulder of the root shows at the soil: orange, ringed, the stalks gathered into its crown.
    const r = stage === 2 ? 4 : 6.5;
    ball(c, x, y - 1, r, r * 0.75, CARROT, 0.06);
    for (let dx = -Math.floor(r) + 1; dx < r - 1; dx++) if ((dx + 20) % 3 === 0) c.set(x + dx, y + 1, CARROT[1]);
    for (let dx = -2; dx <= 2; dx++) c.set(x + dx, Math.round(y - 1 - r * 0.75), FROND[dx < 0 ? 5 : 2]);
  }
  return planted(c, stage === 3 ? 11 : 9, 41 + stage);
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

const CROPS = { "crop-cabbage": cabbage, "crop-tomato": tomatoPlant, "crop-corn": corn, "crop-pumpkin": pumpkinPlant, "crop-carrot": carrot };

const out = {};
for (const [key, paint] of Object.entries(CROPS)) out[key] = { frames: [0, 1, 2, 3].map(paint) };
writePictures(out);
