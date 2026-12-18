// Paints the seven house-like buildings of the village (farmhouse, barn,
// coop, library, workshop, cottage and greenhouse) and writes them as PNG
// files in src/art/pictures/.
//
//   node scripts/make-buildings.mjs
//
// They are painted at four picture pixels to each village pixel and lit
// from above and to the left, like the trees, plants and props.
//
// Each building keeps the layout of the old one-to-one art, four times as
// large: the app lights the window panes at night and lets smoke rise from
// the farmhouse chimney, so those stay exactly where they were. Numbers in
// the painters are picture pixels; a village pixel is four of them.
//
// To change a building, change its painter and run the script again. A
// painter builds its house from materials (roof tiles, clapboard, masonry,
// upright boards, glass) and fittings (windows, shutters, doors, lanterns),
// drawn from the back forward.

import { canvas, clamp, mix, noise, outline, patch, pick, writePictures } from "./lib/paint.mjs";

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (r, g, b) => "#" + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");

/**
 * Tones of one colour from dark to light, with the colour itself in the
 * middle. The dark ones lean a little blue and the light ones a little warm,
 * as things do out of doors.
 */
function ramp(base, n = 7, depth = 0.55, lift = 0.6) {
  const [r, g, b] = rgb(base);
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * 2 - 1;
    if (t < 0) {
      const k = -t * depth;
      return hex(r * (1 - k * 1.02), g * (1 - k * 1.1), b * (1 - k * 0.9));
    }
    const k = t * lift;
    return hex(mix(r, 255, k), mix(g, 250, k), mix(b, 228, k * 0.9));
  });
}

const EDGE = "#2b2630";
const TRIM = ramp("#e4dac2", 7, 0.5, 0.8); // white-painted wood
const STONE = ramp("#96928b", 7, 0.5, 0.55);
const BRICK = ramp("#a8674c", 7, 0.5, 0.5);
const GUTTER = ramp("#a9aeb4", 7, 0.55, 0.6);
const WOOD = ["#4a2d1a", "#633d23", "#7d502e", "#98663b", "#b27e4b", "#c9975f", "#dcb078"];
const DARK_WOOD = ["#2c1a10", "#402616", "#55331e", "#6b4227", "#825332", "#9a6740", "#b07d52"];
const IRON = ["#17171f", "#25252f", "#353541", "#484856", "#5f5f70", "#7c7c90", "#a3a3b4"];
const BRASS = ["#6b4d12", "#b8923f", "#e6c85a", "#f6e27a", "#fff8c8"];
const GLASS = ["#27507c", "#3a73a8", "#5fa9d6", "#7cc4ea", "#a9defa", "#d9f2ff", "#f6fdff"];
const GLOW = ["#c9862a", "#f0b94a", "#ffe08a", "#fff6cf"];
const LEAF = ["#1c4a2e", "#2f7a44", "#439a4d", "#62b659", "#8ad06a", "#b4e58c"];
const MOSS = ["#34502f", "#48683a", "#5f8244", "#7c9c52"];
const STRAW = ["#a8842a", "#c49e34", "#dbb844", "#ecd05a", "#f7e27a", "#fdf0a4"];
// Flowers: [lit petal, shaded petal, heart].
const PINK = ["#f4a6c0", "#e0709a", "#fff0a8"];
const YELLOW = ["#fbe98a", "#e0b84a", "#fffbe0"];
const WHITE = ["#ffffff", "#d9d3e8", "#f6e27a"];
const RED = ["#f0685a", "#b53136", "#f6e27a"];
const VIOLET = ["#b9a0ec", "#9480bd", "#fff0a8"];

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

/** Fill a rectangle. `shade` is a colour, or gives one for each pixel from (x, y, across 0-1, down 0-1). */
function rect(c, x, y, w, h, shade) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const colour = typeof shade === "string" ? shade : shade(px, py, (px - x) / Math.max(1, w - 1), (py - y) / Math.max(1, h - 1));
      if (colour) c.set(px, py, colour);
    }
  }
}

/** Fill an ellipse. `shade` is a colour, or gives one from (x, y, across -1 to 1, down -1 to 1). */
function ellipse(c, cx, cy, rx, ry, shade) {
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const nx = dx / rx;
      const ny = dy / ry;
      if (nx * nx + ny * ny > 1) continue;
      const colour = typeof shade === "string" ? shade : shade(cx + dx, cy + dy, nx, ny);
      if (colour) c.set(Math.round(cx + dx), Math.round(cy + dy), colour);
    }
  }
}

/** A thick line from (x0, y0) to (x1, y1). `shade` is a colour, or gives one from (how far along 0-1, dx, dy across it). */
function line(c, x0, y0, x1, y1, wide, shade) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2) || 1;
  const r = wide / 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mx = mix(x0, x1, t);
    const my = mix(y0, y1, t);
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
        if (dx * dx + dy * dy > r * r + 0.3) continue;
        c.set(Math.round(mx + dx), Math.round(my + dy), typeof shade === "string" ? shade : shade(t, dx, dy));
      }
    }
  }
}

/** Darken what is already painted in a rectangle, as a shadow falling on it. */
function shadow(c, x, y, w, h, by = 0.8) {
  rect(c, x, y, w, h, (px, py) => {
    const under = c.get(px, py);
    if (!under) return null;
    return hex(...rgb(under).map((v) => v * by));
  });
}

/** Mix a colour into what is already painted in a rectangle: haze, or a reflection on glass. */
function wash(c, x, y, w, h, colour, amount) {
  const over = rgb(colour);
  rect(c, x, y, w, h, (px, py, u, v) => {
    const under = c.get(px, py);
    if (!under) return null;
    const a = typeof amount === "number" ? amount : amount(px, py, u, v);
    if (a <= 0) return null;
    // In a few strengths, and rounded, so a wash does not make hundreds of colours.
    const strength = Math.round(clamp(a, 0, 1) * 6) / 6;
    return hex(...rgb(under).map((value, i) => Math.round(mix(value, over[i], strength) / 12) * 12));
  });
}

/** Noise that changes smoothly, for stains, moss and the uneven tops of hedges. */
function soft(x, y, scale, seed) {
  const fx = x / scale;
  const fy = y / scale;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const sx = (fx - ix) * (fx - ix) * (3 - 2 * (fx - ix));
  const sy = (fy - iy) * (fy - iy) * (3 - 2 * (fy - iy));
  return mix(mix(noise(ix, iy, seed), noise(ix + 1, iy, seed), sx), mix(noise(ix, iy + 1, seed), noise(ix + 1, iy + 1, seed), sx), sy);
}

/**
 * A flat board: the grain runs along it in broken streaks, its upper and
 * left edges catch the light and its lower and right edges are in shade.
 * `dir` is "h" for a board lying sideways, "v" for one standing up.
 */
function plank(c, x, y, w, h, tones, seed, o = {}) {
  const { dir = "h", base = 0.55, bevel = true } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const along = dir === "h" ? px : py;
    const across = dir === "h" ? py : px;
    let value = base - ((dir === "h" ? v : u) - 0.5) * 0.14 + (noise(Math.floor((along + noise(across, 7, seed) * 40) / 9), across, seed) - 0.5) * 0.16;
    if (bevel) {
      if (py === y || px === x) value += 0.16;
      if (py === y + h - 1 || px === x + w - 1) value -= 0.22;
    }
    return pick(tones, value);
  });
}

/** A round post or bar, shaded across its width like a column. `dir` "v" stands up, "h" lies sideways. */
function rod(c, x, y, w, h, tones, seed, o = {}) {
  const { dir = "v", base = 0, grain = 0.08 } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const a = dir === "v" ? u : v;
    const round = a < 0.12 ? 0.55 : a < 0.38 ? 0.88 : a < 0.62 ? 0.66 : a < 0.86 ? 0.42 : 0.24;
    const along = dir === "v" ? py : px;
    const across = dir === "v" ? px : py;
    return pick(tones, round + base + (noise(across, Math.floor((along + noise(across, 3, seed) * 30) / 8), seed) - 0.5) * grain);
  });
}

/** A nail, rivet or bolt head. */
function nail(c, x, y) {
  c.set(x, y, IRON[5]);
  c.set(x + 1, y, IRON[2]);
  c.set(x, y + 1, IRON[2]);
  c.set(x + 1, y + 1, IRON[0]);
}

// ---------------------------------------------------------------------------
// Roofs
// ---------------------------------------------------------------------------

/**
 * Roof tiles laid in courses between the edges `left(y)` and `right(y)`,
 * from `top` down to `bottom`. Courses are counted up from the eave, so the
 * lowest is a whole one. Every tile has a shade of its own, lies in the
 * shadow of the course above along its upper edge, and shows a lit edge and
 * a dark butt along its lower one. The roof as a whole is lighter to the
 * left. `style` is the kind of tile:
 *   "tile": flat clay tiles with rounded corners
 *   "slate": thin crisp slates, a few much lighter or darker than the rest
 *   "shake": split wooden shingles with upright grain and uneven butts
 *   "pantile": rows of rounded clay tiles with channels between
 *   "scale": round-ended shingles lying like the scales of a fish
 */
function tiles(c, o) {
  const { top, bottom, left, right, tones, rowH = 12, tileW = 18, seed = 1, style = "tile", slope } = o;
  const half = tileW / 2;
  for (let y = top; y < bottom; y++) {
    const xl = Math.round(left(y));
    const xr = Math.round(right(y));
    for (let x = xl; x <= xr; x++) {
      const row0 = Math.floor((bottom - 1 - y) / rowH);
      const drop = style === "shake" ? Math.floor(noise(Math.floor(x / half), row0 >> 1, seed + 9) * 4) : 0;
      const d = bottom - 1 - y + drop;
      let row = Math.floor(d / rowH);
      const v = rowH - 1 - (d % rowH); // 0 along the top of a course
      const shift = (r) => (style === "pantile" ? 0 : style === "slate" ? Math.floor(noise(r, 5, seed) * tileW) : (r % 2) * half);
      let ti = Math.floor((x + shift(row)) / tileW);
      let u = x + shift(row) - ti * tileW;
      let value = 0.6 - ((x - xl) / Math.max(1, xr - xl)) * 0.13 + (slope ? slope(y) : 0);
      if (style === "scale") {
        // Outside the round end of this scale the one below shows, in its shadow.
        const e = ((u - half + 0.5) / half) ** 2 + ((v + 0.5) / rowH) ** 2;
        if (e > 1) {
          row -= 1;
          ti = Math.floor((x + shift(row)) / tileW);
          value -= e < 1.35 ? 0.24 : 0.1;
        } else if (e > 0.72) value -= 0.1;
        else if (v < 2) value += 0.06;
        if (e <= 0.72 && u < half - 2 && e > 0.45) value += 0.07;
      }
      const rand = noise(ti, row, seed);
      value += (rand - 0.5) * { tile: 0.17, slate: 0.22, shake: 0.18, scale: 0.15, pantile: 0.1 }[style];
      if (rand > 0.95) value += 0.09; // a newer tile
      else if (rand < 0.05 && style !== "scale") value -= 0.09; // a stained one
      if (style === "tile") {
        if (v === 0) value -= 0.2;
        else if (v === 1) value -= 0.07;
        if (v === rowH - 1) value -= u <= 1 || u >= tileW - 2 ? 0.3 : 0.13;
        else if (v === rowH - 2) value += 0.11;
        if (u === 0 && v < rowH - 1) value -= 0.22;
        else if (u === 1) value += 0.07;
      } else if (style === "slate") {
        if (v === 0) value -= 0.24;
        else if (v === 1) value -= 0.08;
        if (v === rowH - 1) value += 0.13;
        if (u === 0) value -= 0.26;
        else if (u === 1) value += 0.06;
      } else if (style === "shake") {
        value += (noise(x, Math.floor(y / 6), seed + 4) - 0.5) * 0.13;
        if (v === 0) value -= 0.26;
        else if (v === 1) value -= 0.1;
        if (v === rowH - 1) value -= 0.08;
        else if (v === rowH - 2) value += 0.07;
        if (u === 0) value -= 0.3;
        else if (u === 1) value += 0.06;
        else if (u === Math.floor(tileW * 0.6) && noise(ti, row, seed + 6) > 0.72) value -= 0.14; // a split
      } else if (style === "pantile") {
        // Each tile is a roll with a channel beside it; the roll's lower end is rounded.
        const roll = Math.round(tileW * 0.62);
        if (u < roll) {
          const nx = ((u + 0.5) / roll) * 2 - 1;
          value += nx < -0.6 ? 0.04 : nx < -0.1 ? 0.15 : nx < 0.4 ? 0.02 : -0.1;
          const corner = (u === 0 || u === roll - 1) && v === rowH - 1;
          if (v === rowH - 1 || corner) value -= 0.22;
          else if (v === rowH - 2) value += 0.08;
          else if (v === 0) value -= 0.14;
          else if (v === 1) value -= 0.05;
        } else {
          value -= u === roll ? 0.3 : 0.2;
          if (v === rowH - 1) value -= 0.08;
        }
      }
      c.set(x, y, pick(tones, value));
    }
  }
}

/** Cushions of moss on what is painted in a rectangle: `count` small clumps, each lit on top and dark underneath. */
function moss(c, x, y, w, h, seed, count = 8) {
  for (let i = 0; i < count; i++) {
    // Clumps gather in twos and threes.
    const home = Math.floor(i / 3);
    const cx = x + Math.floor(noise(home, 1, seed) * w) + Math.round((noise(i, 2, seed) - 0.5) * 22);
    const cy = y + Math.floor(noise(home, 3, seed) * h) + Math.round((noise(i, 4, seed) - 0.5) * 10);
    const rx = 2 + Math.floor(noise(i, 5, seed) * 5);
    const ry = 1 + Math.floor(noise(i, 6, seed) * 2.4);
    for (let dy = -ry; dy <= ry; dy++) {
      for (let dx = -rx; dx <= rx; dx++) {
        if ((dx / (rx + 0.5)) ** 2 + (dy / (ry + 0.5)) ** 2 > 0.75 + noise(cx + dx, cy + dy, seed + 7) * 0.4) continue;
        if (!c.get(cx + dx, cy + dy)) continue;
        c.set(cx + dx, cy + dy, MOSS[clamp(Math.round(1.6 - (dy / (ry + 0.5)) * 1.6 - (dx / (rx + 0.5)) * 0.5 + (noise(cx + dx, cy + dy, seed + 8) - 0.5) * 1.2), 0, 3)]);
      }
    }
  }
}

/** The gutter along the foot of a roof: the dark ends of the last tiles, then a zinc trough on brackets. */
function eave(c, x0, x1, y, tones, seed, tileW = 18) {
  const w = x1 - x0 + 1;
  rect(c, x0, y, w, 3, (px, py, u) => pick(tones, (py === y ? 0.4 : py === y + 1 ? 0.28 : 0.16) - u * 0.08 - ((px + 5) % tileW === 0 ? 0.12 : 0)));
  rod(c, x0, y + 3, w, 5, GUTTER, seed, { dir: "h", grain: 0.04 });
  for (let x = x0 + 22; x < x1 - 8; x += 56) rect(c, x, y + 3, 2, 5, (px, py) => pick(GUTTER, py === y + 3 ? 0.5 : 0.22));
  rect(c, x0, y + 3, 2, 5, pick(GUTTER, 0.8));
  rect(c, x1 - 1, y + 3, 2, 5, pick(GUTTER, 0.2));
}

/**
 * A whole roof: tiles between two edges, a ridge of capping tiles along the
 * top, boards down the two slanting edges (the left lit, the right in
 * shade) and a gutter along the foot. `tl`, `tr`, `bl`, `br` are where the
 * edges stand at the top and the bottom; or give `left` and `right` as
 * functions of y for a roof that changes slope.
 */
function roof(c, o) {
  const { y0, y1, tl, tr, bl, br, tones, seed = 1, ridgeH = 7 } = o;
  const left = o.left ?? ((y) => mix(tl, bl, (y - y0) / (y1 - 1 - y0)));
  const right = o.right ?? ((y) => mix(tr, br, (y - y0) / (y1 - 1 - y0)));
  tiles(c, { ...o, top: y0 + ridgeH, bottom: y1, left, right });
  // The ridge: half-round capping tiles end to end.
  const rx0 = Math.round(left(y0));
  const rx1 = Math.round(right(y0 + ridgeH - 1));
  rect(c, rx0, y0, rx1 - rx0 + 1, ridgeH, (px, py, u, v) => {
    if (px < Math.round(left(py)) || px > Math.round(right(py))) return null;
    const along = (px - rx0) % 24;
    let value = (v < 0.2 ? 0.86 : v < 0.5 ? 0.7 : v < 0.8 ? 0.5 : 0.28) + (noise(Math.floor((px - rx0) / 24), 0, seed + 20) - 0.5) * 0.12 - u * 0.12;
    if (along === 0) value -= 0.25;
    else if (along === 1) value += 0.08;
    return pick(tones, value);
  });
  shadow(c, rx0, y0 + ridgeH, rx1 - rx0 + 1, 2, 0.8);
  // The slanting edges.
  for (let y = y0; y < y1; y++) {
    const xl = Math.round(left(y));
    const xr = Math.round(right(y));
    for (let k = 0; k < 4; k++) {
      c.set(xl + k, y, pick(tones, k === 0 ? 0.92 : k === 3 ? 0.5 : 0.78));
      c.set(xr - k, y, pick(tones, k === 0 ? 0.1 : k === 3 ? 0.32 : 0.2));
    }
  }
  eave(c, 1, c.w - 2, y1, tones, seed, o.tileW);
}

// ---------------------------------------------------------------------------
// Walls
// ---------------------------------------------------------------------------

/** Clapboard: boards lying sideways, each lapping over the one below and shading it, with grain, butt joints and stains. */
function clapboard(c, x, y, w, h, tones, o = {}) {
  const { board = 8, seed = 1, base = 0.58 } = o;
  rect(c, x, y, w, h, (px, py) => {
    const row = Math.floor((py - y) / board);
    const v = (py - y) % board;
    let value = base + (noise(row, 1, seed) - 0.5) * 0.08;
    value += (noise(Math.floor((px + noise(row, 7, seed) * 60) / 13), py, seed) - 0.5) * 0.07;
    if (v === 0) value += 0.14;
    else if (v === board - 1) value -= 0.32;
    else if (v === board - 2) value -= 0.1;
    const joint = (px + Math.floor(noise(row, 3, seed) * 131)) % 131;
    if (joint === 0 && v < board - 1) value -= 0.22;
    else if (joint === 1 && v < board - 1) value += 0.05;
    value -= Math.max(0, soft(px, py, 26, seed + 5) - 0.68) * 0.36; // weather stains
    return pick(tones, value);
  });
}

/**
 * Stones or bricks in courses with mortar between. `course` is the height
 * of a course and `len` the length of a stone; `vary` lets the lengths
 * differ (0 for bricks, which also step half a brick each course).
 * Every stone has a shade of its own, a lit upper and left edge, a shaded
 * lower and right one, and a rough face.
 */
function masonry(c, x, y, w, h, tones, o = {}) {
  const { course = 16, len = 40, vary = 0.6, mortar = 0.2, seed = 1, base = 0.58, spread = 0.26, joint = 2, rough = 0.08 } = o;
  const grout = typeof mortar === "string" ? mortar : pick(tones, mortar);
  for (let row = 0; row * course < h; row++) {
    const cuts = [];
    let at = x - (vary ? Math.floor(noise(row, 0, seed) * len) : (row % 2) * Math.floor(len / 2));
    while (at < x + w) {
      cuts.push(at);
      at += Math.round(len * (1 - vary / 2 + noise(row, cuts.length, seed + 1) * vary));
    }
    cuts.push(at);
    const sy = y + row * course;
    for (let i = 0; i < cuts.length - 1; i++) {
      const sx = cuts[i];
      const ex = cuts[i + 1];
      const rand = noise(row, i, seed + 2);
      for (let py = sy; py < Math.min(sy + course, y + h); py++) {
        for (let px = Math.max(sx, x); px < Math.min(ex, x + w); px++) {
          const lx = px - sx;
          const ly = py - sy;
          if (lx < joint || ly < joint) {
            c.set(px, py, grout);
            continue;
          }
          let value = base + (rand - 0.5) * spread + (noise(px, py, seed + 3) - 0.5) * rough + (soft(px, py, 9, seed + 4) - 0.5) * rough;
          if (ly === joint || lx === joint) value += 0.12;
          if (py === sy + course - 1 || px === ex - 1) value -= 0.15;
          c.set(px, py, pick(tones, value));
        }
      }
    }
  }
}

/** Upright boards with a batten over each gap: grain, knots, faded patches, and damp along the foot. */
function boards(c, x, y, w, h, tones, o = {}) {
  const { bw = 20, batten = 4, seed = 1, base = 0.56 } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const i = Math.floor((px - x) / bw);
    const a = (px - x) % bw;
    let value = base + (noise(i, 0, seed) - 0.5) * 0.14;
    value += (noise(px, Math.floor((py + noise(px, 3, seed) * 50) / 14), seed + 1) - 0.5) * 0.1;
    value -= Math.max(0, soft(px, py, 30, seed + 2) - 0.64) * 0.55; // faded and stained patches
    if (v > 0.86) value -= (v - 0.86) * 0.9; // damp near the ground
    if (a < batten) value += a === 0 ? 0.2 : a === batten - 1 ? 0.02 : 0.12;
    else if (a === batten) value -= 0.26;
    else if (a === batten + 1) value -= 0.08;
    else if (a === bw - 1) value -= 0.12;
    // Where one board ends and the next begins.
    const end = y + Math.floor(h * (0.3 + noise(i, 4, seed) * 0.5));
    if (a >= batten && py === end && noise(i, 5, seed) > 0.5) value -= 0.2;
    // A knot.
    const kx = x + i * bw + batten + 5 + Math.floor(noise(i, 6, seed) * (bw - batten - 9));
    const ky = y + 10 + Math.floor(noise(i, 7, seed) * (h - 20));
    if (noise(i, 8, seed) > 0.55 && Math.abs(px - kx) <= 1 && Math.abs(py - ky) <= 2) value -= Math.abs(px - kx) + Math.abs(py - ky) < 2 ? 0.3 : 0.14;
    return pick(tones, value);
  });
}

/** The shadow the eaves throw on the top of a wall. */
function eaveShadow(c, x, y, w) {
  shadow(c, x, y, w, 5, 0.7);
  shadow(c, x, y + 5, w, 4, 0.84);
  shadow(c, x, y + 9, w, 3, 0.93);
}

/** The white board along the top of a wall, under the eaves. */
function frieze(c, x, y, w, h = 8) {
  rect(c, x, y, w, h, (px, py) => pick(TRIM, py === y + h - 1 ? 0.3 : py === y + h - 2 ? 0.5 : py - y < 3 ? 0.62 : 0.8));
}

/** A foundation of rough stones along the foot of a wall. */
function foundation(c, x, y, w, h, seed) {
  masonry(c, x, y, w, h, STONE, { course: 8, len: 22, vary: 0.7, mortar: 0.1, seed, base: 0.5, spread: 0.34, joint: 1, rough: 0.12 });
  rect(c, x, y, w, 1, pick(STONE, 0.8)); // the ledge on top
  shadow(c, x, y + h - 3, w, 3, 0.8);
}

/** A stone or wooden step: lit on top, darker down its face. */
function step(c, x, y, w, h, tones, seed) {
  rect(c, x, y, w, h, (px, py, u, v) => {
    let value = py - y < 2 ? 0.9 : 0.62 - v * 0.2;
    value += (noise(px >> 1, py, seed) - 0.5) * 0.08 - u * 0.08;
    if (py === y + h - 1) value -= 0.2;
    if (px === x) value += 0.1;
    if (px === x + w - 1) value -= 0.14;
    return pick(tones, value);
  });
}

// ---------------------------------------------------------------------------
// Windows and doors
// ---------------------------------------------------------------------------

/** How much brighter the glass is at a place, where it mirrors the sky in slanting bands. */
function glint(dx, dy, seed) {
  const band = (((dx + dy * 0.9 + seed * 13) % 46) + 46) % 46;
  return band < 7 ? 0.2 : band >= 11 && band < 14 ? 0.12 : 0;
}

/** A sheet of glass: sky-blue, deeper lower down, mirroring the sky in bands, shaded under its frame. */
function glass(c, x, y, w, h, seed = 0, tones = GLASS) {
  rect(c, x, y, w, h, (px, py, u, v) => {
    let value = 0.7 - v * 0.32 - u * 0.1 + glint(px - x, py - y, seed);
    if (py - y < 2) value -= 0.22;
    if (px === x) value -= 0.12;
    return pick(tones, value);
  });
}

/**
 * A window whose glass is at (gx, gy), `gw` by `gh`: a moulded white frame,
 * glass, glazing bars in a cross, a drip board over it and a sill under it
 * that shades the wall. `curtain` gives tones for curtains tied back at the
 * sides; `inside` paints what shows through the glass, from (c, gx, gy, gw, gh).
 */
function windowAt(c, gx, gy, o = {}) {
  const { gw = 40, gh = 48, trim = TRIM, f = 5, sill = true, head = true, curtain, inside, seed = 1 } = o;
  rect(c, gx - f - 1, gy - f - 1, gw + 2 * f + 2, gh + 2 * f + 2, pick(trim, 0.2));
  rect(c, gx - f, gy - f, gw + 2 * f, gh + 2 * f, (px, py) => {
    const l = px - (gx - f);
    const t = py - (gy - f);
    const r = gx + gw + f - 1 - px;
    const b = gy + gh + f - 1 - py;
    if (t === 0 || l === 0) return pick(trim, 0.96);
    if (b === 0 || r === 0) return pick(trim, 0.42);
    if (l === f - 1 || t === f - 1) return pick(trim, 0.5); // the reveal, in shade
    if (r === f - 1 || b === f - 1) return pick(trim, 0.9);
    return pick(trim, r < f || b < f ? 0.66 : 0.78);
  });
  glass(c, gx, gy, gw, gh, seed);
  if (inside) inside(c, gx, gy, gw, gh);
  if (curtain) {
    // Curtains hang from the top and are tied back to the sides.
    for (let py = gy; py < gy + Math.round(gh * 0.86); py++) {
      const v = (py - gy) / gh;
      const wide = Math.round(gw * (0.44 - 0.33 * Math.sin(Math.min(1, v / 0.62) * Math.PI * 0.5) + (v > 0.62 ? (v - 0.62) * 0.3 : 0)));
      for (let k = 0; k < wide; k++) {
        const fold = Math.sin((k + v * 9) * 1.25) * 0.13;
        const value = 0.66 + fold - (k >= wide - 1 ? 0.3 : 0) - (py - gy < 2 ? 0.2 : 0) - v * 0.12;
        c.set(gx + k, py, pick(curtain, value + 0.06));
        c.set(gx + gw - 1 - k, py, pick(curtain, value - 0.06));
      }
    }
  }
  // Glazing bars, each throwing a thin shadow on the glass.
  const bx = gx + Math.floor(gw / 2) - 2;
  const by = gy + Math.round(gh * 0.46) - 2;
  shadow(c, bx + 4, gy, 1, gh, 0.78);
  shadow(c, gx, by + 4, gw, 1, 0.78);
  rect(c, bx, gy, 4, gh, (px) => pick(trim, px === bx ? 0.95 : px === bx + 3 ? 0.5 : 0.78));
  rect(c, gx, by, gw, 4, (px, py) => pick(trim, py === by ? 0.95 : py === by + 3 ? 0.5 : 0.78));
  if (head) rect(c, gx - f - 3, gy - f - 4, gw + 2 * f + 6, 3, (px, py) => pick(trim, py === gy - f - 4 ? 0.96 : py === gy - f - 2 ? 0.5 : 0.76));
  if (sill) {
    const sx = gx - f - 4;
    const sy = gy + gh + f;
    const sw = gw + 2 * f + 8;
    rect(c, sx, sy, sw, 3, (px, py) => pick(trim, py === sy ? 0.98 : 0.84));
    rect(c, sx, sy + 3, sw, 3, (px, py) => pick(trim, py === sy + 5 ? 0.3 : 0.56));
    shadow(c, sx + 2, sy + 6, sw, 2, 0.72);
    shadow(c, sx + 3, sy + 8, sw - 2, 2, 0.87);
  }
}

/** A louvred shutter: a frame with a rail across the middle, slats each lit above and dark below, and two hinges. */
function shutter(c, x, y, w, h, tones, hingeLeft) {
  rect(c, x, y, w, h, (px, py) => {
    const l = px - x;
    const t = py - y;
    const r = x + w - 1 - px;
    const b = y + h - 1 - py;
    if (l < 3 || r < 3 || t < 3 || b < 3 || Math.abs(t - Math.floor(h / 2)) < 2) {
      return pick(tones, l === 0 || t === 0 ? 0.78 : r === 0 || b === 0 ? 0.28 : 0.58);
    }
    const slat = (t - 3) % 4;
    return pick(tones, (slat === 0 ? 0.74 : slat === 3 ? 0.12 : slat === 1 ? 0.52 : 0.4) - (l === 3 ? 0.14 : 0));
  });
  for (const hy of [y + 7, y + h - 11]) rect(c, hingeLeft ? x : x + w - 4, hy, 4, 3, (px, py) => (py === hy ? IRON[4] : IRON[1]));
}

/** The frame round a doorway `w` by `h` at (x, y): two jambs and a head with a small cornice, and a dark reveal inside. */
function doorway(c, x, y, w, h, trim = TRIM, f = 7) {
  rect(c, x - f - 1, y - f - 3, w + 2 * f + 2, h + f + 3, pick(trim, 0.2));
  rect(c, x - f, y - f, w + 2 * f, h + f, (px, py) => {
    const l = px - (x - f);
    const r = x + w + f - 1 - px;
    const t = py - (y - f);
    if (l === 0 || t === 0) return pick(trim, 0.96);
    if (r === 0) return pick(trim, 0.42);
    if (l === f - 1 || t === f - 1) return pick(trim, 0.5);
    if (r === f - 1) return pick(trim, 0.9);
    return pick(trim, px > x + w ? 0.64 : 0.78);
  });
  rect(c, x - f - 2, y - f - 2, w + 2 * f + 4, 3, (px, py) => pick(trim, py === y - f - 2 ? 0.98 : py === y - f ? 0.46 : 0.8));
}

/**
 * A panelled door filling (x, y, w, h). `panels` are [x, y, w, h] within
 * the door: each is sunk into the door with a raised field in its middle.
 * `lite` is a pane of glass, the same way. The knob sits at `knob`.
 */
function door(c, x, y, w, h, tones, o = {}) {
  const { seed = 1, panels = [[6, 6, 15, 34], [w - 21, 6, 15, 34], [6, 47, 15, h - 56], [w - 21, 47, 15, h - 56]], lite, knob = [w - 9, Math.round(h * 0.54)], hinges = true } = o;
  rect(c, x, y, w, h, (px, py, u) => {
    let value = 0.58 - (u - 0.5) * 0.1 + (noise(px, Math.floor((py + noise(px, 3, seed) * 40) / 11), seed) - 0.5) * 0.12;
    if (px === x) value += 0.16;
    if (px === x + w - 1) value -= 0.2;
    if (py < y + 3) value -= 0.22; // the shade of the frame
    return pick(tones, value);
  });
  for (const [qx, qy, qw, qh] of panels) {
    rect(c, x + qx, y + qy, qw, qh, (px, py) => {
      const l = px - x - qx;
      const t = py - y - qy;
      const r = qw - 1 - l;
      const b = qh - 1 - t;
      const ring = Math.min(l, t, r, b);
      if (ring === 0) return pick(tones, l === 0 || t === 0 ? 0.16 : 0.8); // the sunk edge
      if (ring === 1) return pick(tones, 0.4);
      if (ring === 2) return pick(tones, l === 2 || t === 2 ? 0.8 : 0.26); // the raised field
      return pick(tones, 0.56 + (noise(px, Math.floor((py + noise(px, 3, seed + 1) * 40) / 11), seed + 1) - 0.5) * 0.14);
    });
  }
  if (lite) {
    const [qx, qy, qw, qh] = lite;
    rect(c, x + qx - 1, y + qy - 1, qw + 2, qh + 2, pick(tones, 0.14));
    glass(c, x + qx, y + qy, qw, qh, seed);
    rect(c, x + qx + Math.floor(qw / 2) - 1, y + qy, 2, qh, pick(tones, 0.5));
  }
  if (hinges) for (const hy of [y + 10, y + h - 18]) rect(c, x, hy, 3, 7, (px, py) => (py === hy ? IRON[5] : px === x + 2 ? IRON[1] : IRON[3]));
  if (knob) handle(c, x + knob[0], y + knob[1]);
}

/** A brass door knob on a back plate. */
function handle(c, x, y) {
  rect(c, x - 2, y - 5, 5, 12, (px, py) => (px === x - 2 || py === y - 5 ? BRASS[2] : px === x + 2 || py === y + 6 ? BRASS[0] : BRASS[1]));
  ellipse(c, x, y, 2.6, 2.6, (px, py, nx, ny) => BRASS[nx + ny < -0.5 ? 4 : nx + ny < 0.3 ? 3 : nx + ny < 1 ? 2 : 0]);
  c.set(x, y + 4, BRASS[0]); // the keyhole
}

/** A big iron strap hinge reaching `len` across a door from its edge. */
function strap(c, x, y, len, toRight = true) {
  for (let k = 0; k < len; k++) {
    const px = toRight ? x + k : x - k;
    const tall = k < 4 ? 3 : k > len - 4 ? 1 : 2;
    for (let j = -tall; j <= tall; j++) c.set(px, y + j, j === -tall ? IRON[4] : j === tall ? IRON[0] : IRON[2]);
  }
  for (const k of [2, Math.floor(len / 2), len - 5]) c.set(toRight ? x + k : x - k, y, IRON[6]);
}

/** A lantern on an iron bracket, its top-left at (x, y): 11 wide and 22 tall, with a warm flame behind glass. */
function lantern(c, x, y) {
  rect(c, x + 4, y, 3, 3, IRON[3]);
  rect(c, x + 2, y + 3, 7, 2, (px, py) => (py === y + 3 ? IRON[5] : IRON[2]));
  rect(c, x, y + 5, 11, 2, (px, py) => (py === y + 5 ? IRON[4] : IRON[1]));
  rect(c, x + 1, y + 7, 9, 10, (px, py, u, v) => pick(GLOW, 0.95 - Math.abs(u - 0.45) * 1.1 - Math.abs(v - 0.55) * 0.5));
  for (const px of [x + 1, x + 9]) rect(c, px, y + 7, 1, 10, IRON[1]);
  rect(c, x + 5, y + 7, 1, 10, IRON[3]);
  rect(c, x, y + 17, 11, 2, (px, py) => (py === y + 17 ? IRON[3] : IRON[0]));
  rect(c, x + 4, y + 19, 3, 2, IRON[1]);
}

// ---------------------------------------------------------------------------
// Growing things
// ---------------------------------------------------------------------------

/** Scatter small flowers over the leaves painted in a rectangle. `blooms` are [lit petal, shaded petal, heart]. */
function flowers(c, x, y, w, h, seed, blooms, every = 60) {
  const count = Math.round((w * h) / every);
  for (let i = 0; i < count; i++) {
    const fx = x + 1 + Math.floor(noise(i, 1, seed) * (w - 2));
    const fy = y + 1 + Math.floor(noise(i, 2, seed) * (h - 2));
    if (!LEAF.includes(c.get(fx, fy))) continue;
    const [light, dark, heart] = blooms[Math.floor(noise(i, 3, seed) * blooms.length)];
    c.set(fx, fy - 1, light);
    c.set(fx - 1, fy, light);
    c.set(fx + 1, fy, dark);
    c.set(fx, fy + 1, dark);
    c.set(fx, fy, heart);
  }
}

/**
 * A bank of leaves from x0 to x1 growing up from `base`, about `height`
 * tall with an uneven, rounded top: leaf by leaf, lighter on top. `trail`
 * lets some of it hang below the base, as from a window box.
 */
function greens(c, x0, x1, base, height, seed, o = {}) {
  const { trail = 0, blooms, every } = o;
  for (let x = x0; x <= x1; x++) {
    const round = Math.sqrt(Math.min(1, (Math.min(x - x0, x1 - x) + 1) / (height * 0.55)));
    const top = base - Math.round(height * (0.4 + 0.6 * soft(x, 0, 6, seed)) * round);
    const hang = trail && noise(x >> 1, 0, seed + 3) > 0.45 ? Math.round(soft(x, 9, 4, seed + 3) * trail) : 0;
    for (let y = top; y <= base + hang; y++) {
      const leaf = patch(x, y, 4, 3, seed + 1);
      let value = 0.62 + (leaf.rand - 0.5) * 0.45 - ((y - top) / Math.max(5, height)) * 0.36 - leaf.dy * 0.12 - ((x - x0) / (x1 - x0)) * 0.1;
      if (leaf.edge < 0.12) value -= 0.14;
      if (y - top < 2) value += 0.16;
      c.set(x, y, pick(LEAF, value));
    }
  }
  if (blooms) flowers(c, x0, base - height, x1 - x0 + 1, height + 2, seed + 4, blooms, every);
}

/** A window box on two brackets, brimming with flowers that trail over its front. */
function flowerBox(c, x, y, w, seed, blooms) {
  for (const bx of [x + 6, x + w - 9]) rect(c, bx, y + 11, 3, 4, DARK_WOOD[1]);
  plank(c, x, y, w, 12, WOOD, seed, { base: 0.5 });
  rect(c, x, y, w, 2, pick(WOOD, 0.8));
  greens(c, x + 1, x + w - 2, y + 2, 13, seed, { trail: 7, blooms, every: 26 });
}

/** Ivy climbing over the wall (pixels in the colours `on`) in a rectangle, thick where `cover(u, v)` (0-1) is high. */
function ivy(c, x, y, w, h, seed, on, cover) {
  rect(c, x, y, w, h, (px, py, u, v) => {
    if (!on.includes(c.get(px, py))) return null;
    const grown = cover(u, v) + (soft(px, py, 13, seed) - 0.5) * 0.9 + (soft(px, py, 5, seed + 1) - 0.5) * 0.4;
    if (grown < 0.5) return null;
    const leaf = patch(px, py, 5, 4, seed + 2);
    if (grown < 0.58 && leaf.rand > 0.5) return null; // ragged at the edges
    let value = 0.56 + (leaf.rand - 0.5) * 0.5 - leaf.dy * 0.14 - leaf.dx * 0.1;
    if (leaf.edge < 0.12) value -= 0.2;
    return pick(LEAF, value);
  });
}

/** A chimney of small bricks, its top at `y`: a dark flue, a stone cap in two steps, and its right side in shade. */
function chimney(c, x, y, w, h, seed) {
  masonry(c, x, y + 12, w, h - 12, BRICK, { course: 6, len: 14, vary: 0, mortar: 0.08, seed, spread: 0.36, joint: 1, rough: 0.1 });
  shadow(c, x + Math.round(w * 0.66), y + 12, w - Math.round(w * 0.66), h - 12, 0.76);
  rect(c, x, y + 12, 1, h - 12, pick(BRICK, 0.8));
  shadow(c, x, y + 12, w, 3, 0.72);
  rect(c, x - 2, y + 8, w + 4, 4, (px, py, u, v) => pick(STONE, 0.56 - u * 0.3 - v * 0.2));
  rect(c, x - 4, y + 3, w + 8, 5, (px, py, u) => pick(STONE, (py === y + 3 ? 0.92 : py === y + 7 ? 0.4 : 0.68) - u * 0.3));
  rect(c, x + 3, y, w - 6, 3, (px, py, u) => (py === y ? pick(BRICK, 0.34 - u * 0.2) : "#241a1c"));
}

// ---------------------------------------------------------------------------
// The buildings
// ---------------------------------------------------------------------------

/** The farmhouse: cream clapboard under red clay tiles, with a dormer, green shutters, window boxes and a tiled porch. */
function farmhouse() {
  const c = canvas(384, 416);
  const ROOF = ramp("#cf5a4e");
  const WALL = ramp("#ecd7a6", 7, 0.42, 0.62);
  const GREEN = ramp("#4f8f6a");
  const DOOR = ramp("#8c5430");
  const CURTAIN = ramp("#e9c9c0", 5, 0.4, 0.7);

  // The wall, its corner boards and its foundation.
  clapboard(c, 4, 176, 376, 224, WALL, { board: 8, seed: 11 });
  plank(c, 4, 176, 14, 224, TRIM, 12, { dir: "v", base: 0.8 });
  plank(c, 366, 176, 14, 224, TRIM, 13, { dir: "v", base: 0.62 });
  shadow(c, 18, 184, 2, 216, 0.82);
  frieze(c, 4, 176, 376);
  eaveShadow(c, 4, 184, 376);
  foundation(c, 4, 400, 376, 16, 14);

  // The roof, the chimney standing on its right slope, and the dormer.
  roof(c, { y0: 2, y1: 168, tl: 98, tr: 285, bl: 2, br: 381, tones: ROOF, seed: 15, style: "tile", rowH: 12, tileW: 14 });
  moss(c, 14, 126, 120, 38, 16, 9);
  shadow(c, 300, 22, 8, 78, 0.8); // the chimney's shadow
  chimney(c, 264, 8, 34, 88, 17);
  rect(c, 262, 92, 38, 4, (px, py) => pick(GUTTER, py === 92 ? 0.7 : 0.3)); // lead flashing round its foot

  // The dormer: a little gabled window standing out of the roof.
  shadow(c, 236, 70, 8, 72, 0.82);
  for (let y = 46; y < 86; y++) {
    const half = Math.round((y - 46) * 1.16);
    rect(c, 196 - half, y, half * 2, 1, (px, py) => pick(WALL, 0.56 + ((py - 46) % 6 === 0 ? 0.12 : (py - 46) % 6 === 5 ? -0.24 : 0) - (py - 46 < half * 0.2 ? 0.2 : 0)));
  }
  clapboard(c, 160, 84, 72, 56, WALL, { board: 6, seed: 18 });
  plank(c, 158, 84, 6, 56, TRIM, 19, { dir: "v", base: 0.8 });
  plank(c, 228, 84, 6, 56, TRIM, 20, { dir: "v", base: 0.6 });
  line(c, 196, 44, 148, 86, 6, (t, dx, dy) => pick(ROOF, dy < -1 ? 0.86 : dy > 1 ? 0.3 : 0.62));
  line(c, 196, 44, 244, 86, 6, (t, dx, dy) => pick(ROOF, dy < -1 ? 0.6 : dy > 1 ? 0.14 : 0.36));
  line(c, 196, 50, 154, 87, 2, pick(TRIM, 0.86));
  line(c, 197, 50, 238, 87, 2, pick(TRIM, 0.56));
  windowAt(c, 176, 92, { gh: 40, seed: 3, curtain: CURTAIN });
  rect(c, 156, 140, 80, 3, (px, py) => pick(GUTTER, py === 140 ? 0.75 : 0.3));
  shadow(c, 158, 143, 80, 4, 0.8);

  // Windows with shutters and flower boxes.
  [56, 288].forEach((gx, i) => {
    shutter(c, gx - 24, 240, 17, 64, GREEN, true);
    shutter(c, gx + 47, 240, 17, 64, GREEN, false);
    shadow(c, gx + 64, 242, 2, 62, 0.84);
    windowAt(c, gx, 248, { seed: i * 2, curtain: CURTAIN });
    flowerBox(c, gx - 16, 309, 72, 21 + i, [PINK, YELLOW, WHITE]);
    shadow(c, gx - 12, 324, 70, 2, 0.8);
  });

  // The porch: two white posts and a small tiled roof over the door.
  doorway(c, 164, 314, 48, 86);
  door(c, 164, 314, 48, 86, DOOR, { seed: 23, knob: [39, 46] });
  const pl = (y) => mix(146, 132, (y - 280) / 20);
  const pr = (y) => mix(237, 251, (y - 280) / 20);
  tiles(c, { top: 280, bottom: 301, left: pl, right: pr, tones: ROOF, rowH: 7, tileW: 14, seed: 24, style: "tile" });
  rect(c, 146, 278, 92, 3, (px, py) => pick(ROOF, py === 278 ? 0.9 : 0.7));
  rect(c, 132, 301, 120, 3, (px, py) => pick(ROOF, py === 301 ? 0.36 : 0.16));
  rect(c, 134, 304, 116, 4, (px, py) => pick(TRIM, py === 304 ? 0.9 : py === 307 ? 0.4 : 0.7));
  shadow(c, 148, 308, 88, 7, 0.72);
  shadow(c, 148, 315, 88, 5, 0.88);
  for (const x of [140, 228]) {
    rod(c, x, 308, 8, 92, TRIM, x, { base: 0.08 });
    rect(c, x - 1, 308, 10, 3, pick(TRIM, 0.6));
    rect(c, x - 1, 394, 10, 6, (px, py) => pick(TRIM, py === 394 ? 0.9 : 0.6));
  }
  lantern(c, 118, 318);
  step(c, 136, 400, 104, 8, WOOD, 25);
  step(c, 130, 408, 116, 8, WOOD, 26);
  shadow(c, 130, 408, 116, 2, 0.8);

  // Shrubs along the foot of the wall, and a drainpipe down the right corner.
  rod(c, 356, 176, 6, 226, GUTTER, 27, { grain: 0.04 });
  for (const y of [230, 330]) rect(c, 355, y, 8, 2, pick(GUTTER, 0.2));
  greens(c, 20, 124, 404, 22, 28, { blooms: [WHITE, YELLOW], every: 110 });
  greens(c, 254, 362, 404, 22, 29, { blooms: [PINK, WHITE], every: 110 });
  outline(c, EDGE);
  return c;
}

/** The barn: red boards and battens under a weathered shingle roof in two slopes, a hayloft and big braced doors. */
function barn() {
  const c = canvas(448, 400);
  const ROOF = ramp("#857169", 7, 0.5, 0.5);
  const WALL = ramp("#c44d41", 7, 0.5, 0.42);
  const HOLE = ["#1c1418", "#2a1e1e", "#3d2a22", "#523a2c"];

  boards(c, 4, 168, 440, 216, WALL, { bw: 20, batten: 4, seed: 31 });
  plank(c, 4, 168, 12, 216, TRIM, 32, { dir: "v", base: 0.8 });
  plank(c, 432, 168, 12, 216, TRIM, 33, { dir: "v", base: 0.62 });
  frieze(c, 4, 168, 440);
  eaveShadow(c, 4, 176, 440);
  foundation(c, 4, 384, 440, 16, 34);

  // The roof: a shallow upper slope that catches the light and a steep lower one.
  const left = (y) => (y < 64 ? mix(116, 36, (y - 2) / 62) : mix(35, 2, (y - 64) / 95));
  roof(c, { y0: 2, y1: 160, left, right: (y) => 447 - left(y), tones: ROOF, seed: 35, style: "shake", rowH: 12, tileW: 16, slope: (y) => (y < 64 ? 0.07 : -0.05) });
  rect(c, 36, 62, 376, 2, (px, py) => (px >= left(py) && px <= 447 - left(py) ? pick(ROOF, 0.82 - ((px - 36) / 376) * 0.2) : null));
  shadow(c, 34, 64, 380, 2, 0.74);
  moss(c, 20, 100, 170, 54, 36, 14);
  moss(c, 280, 90, 130, 60, 37, 8);

  // The hayloft: an opening piled with hay, under the beam and hook of the hoist.
  rect(c, 183, 179, 82, 62, pick(TRIM, 0.2));
  rect(c, 184, 180, 80, 60, (px, py) => pick(TRIM, px === 184 || py === 180 ? 0.96 : px === 263 || py === 239 ? 0.44 : px > 251 || py > 235 ? 0.64 : 0.8));
  rect(c, 196, 188, 56, 48, (px, py, u, v) => pick(HOLE, 0.2 + v * 0.5 + u * 0.2 - (py < 194 ? 0.2 : 0)));
  rect(c, 196, 188, 56, 48, (px, py, u, v) => {
    // Hay: two bales and loose straw heaped between them.
    const heap = 212 + Math.round(6 * Math.sin((px - 196) * 0.13) + noise(px >> 1, 0, 38) * 3);
    if (py < heap) return null;
    return pick(STRAW, 0.62 - (py - heap < 2 ? -0.2 : 0) - u * 0.2 - v * 0.1 + (noise(Math.floor((px + noise(py, 1, 38) * 20) / 5), py, 38) - 0.5) * 0.5);
  });
  for (let i = 0; i < 9; i++) line(c, 200 + i * 6, 236, 198 + i * 6 + noise(i, 1, 39) * 5, 240 + noise(i, 2, 39) * 5, 1, STRAW[3 + (i % 2)]);
  rect(c, 180, 240, 88, 4, (px, py) => pick(TRIM, py === 240 ? 0.98 : py === 243 ? 0.36 : 0.72));
  shadow(c, 182, 244, 88, 3, 0.74);
  plank(c, 208, 156, 32, 10, DARK_WOOD, 40, { base: 0.5 });
  rect(c, 223, 166, 2, 12, IRON[3]);
  for (const [dx, dy] of [[0, 0], [1, 1], [1, 2], [0, 3], [-1, 3], [-2, 2]]) c.set(224 + dx, 178 + dy, IRON[4]);

  // Windows.
  [48, 360].forEach((gx, i) => windowAt(c, gx, 248, { seed: 4 + i }));

  // The big doors: two leaves of red boards in white frames, each braced with a cross.
  rect(c, 151, 253, 146, 147, pick(TRIM, 0.2));
  rect(c, 152, 254, 144, 146, (px, py) => pick(TRIM, px === 152 || py === 254 ? 0.96 : px === 295 ? 0.42 : px > 288 ? 0.66 : 0.8));
  rect(c, 150, 251, 148, 3, (px, py) => pick(TRIM, py === 251 ? 0.98 : 0.6));
  [160, 224].forEach((x, i) => {
    boards(c, x, 262, 64, 138, WALL, { bw: 10, batten: 1, seed: 41 + i, base: 0.5 });
    for (const [x0, x1] of [[x + 6, x + 57], [x + 57, x + 6]]) {
      for (const [y0, y1] of [[268, 326], [336, 394]]) line(c, x0, y0, x1, y1, 6, (t, dx, dy) => pick(TRIM, dy < -1 ? 0.95 : dy > 1 ? 0.5 : 0.8));
    }
    for (const [fx, fy, fw, fh] of [[x, 262, 64, 7], [x, 393, 64, 7], [x, 327, 64, 8], [x, 262, 7, 138], [x + 57, 262, 7, 138]]) {
      rect(c, fx, fy, fw, fh, (px, py) => pick(TRIM, px === fx || py === fy ? 0.96 : px === fx + fw - 1 || py === fy + fh - 1 ? 0.5 : 0.8 - i * 0.05));
    }
    for (const y of [274, 331, 388]) strap(c, i ? x + 63 : x, y, 22, !i);
  });
  rect(c, 223, 262, 2, 138, "#3d2a22"); // the gap between the leaves
  shadow(c, 160, 262, 128, 6, 0.74);
  for (const x of [214, 230]) {
    rect(c, x, 322, 4, 18, (px, py) => (px === x ? IRON[5] : px === x + 3 ? IRON[1] : IRON[3]));
    nail(c, x + 1, 323);
    nail(c, x + 1, 337);
  }
  lantern(c, 306, 282);
  // Faded paint, straw at the door and weeds along the foot.
  greens(c, 18, 70, 388, 12, 44, {});
  greens(c, 388, 430, 388, 14, 45, { blooms: [YELLOW], every: 90 });
  for (let i = 0; i < 22; i++) {
    const x = 150 + noise(i, 1, 46) * 150;
    line(c, x, 399, x + (noise(i, 2, 46) - 0.5) * 16, 394 + noise(i, 3, 46) * 4, 1, STRAW[2 + (i % 3)]);
  }
  outline(c, EDGE);
  return c;
}

/** The chicken coop: a small cream hut under teal fish-scale shingles, with a hen looking out of the hatch. */
function coop() {
  const c = canvas(256, 224);
  const ROOF = ramp("#4f9d92");
  const WALL = ramp("#ecd7a6", 7, 0.42, 0.62);
  const DOOR = ramp("#8c5430");

  clapboard(c, 4, 88, 248, 120, WALL, { board: 8, seed: 51 });
  plank(c, 4, 88, 12, 120, TRIM, 52, { dir: "v", base: 0.8 });
  plank(c, 240, 88, 12, 120, TRIM, 53, { dir: "v", base: 0.62 });
  frieze(c, 4, 88, 248);
  eaveShadow(c, 4, 96, 248);
  foundation(c, 4, 208, 248, 16, 54);
  roof(c, { y0: 2, y1: 80, tl: 52, tr: 203, bl: 2, br: 253, tones: ROOF, seed: 55, style: "scale", rowH: 9, tileW: 14 });
  moss(c, 160, 50, 70, 26, 56, 6);

  // The hatch under the eaves, with a hen looking out and a perch below it.
  rect(c, 107, 101, 34, 28, pick(TRIM, 0.2));
  rect(c, 108, 102, 32, 26, (px, py) => pick(TRIM, px === 108 || py === 102 ? 0.96 : px === 139 || py === 127 ? 0.44 : 0.78));
  rect(c, 113, 107, 22, 17, (px, py, u, v) => pick(["#1c1418", "#2a1e1e", "#3d2a22"], 0.15 + v * 0.6 + u * 0.2));
  ellipse(c, 123, 119, 6, 5.5, (px, py, nx, ny) => (nx + ny < -0.3 ? "#ffffff" : nx + ny < 0.6 ? "#ebe5d8" : "#c9c1b4"));
  rect(c, 121, 111, 5, 3, (px, py) => (py === 111 ? "#f0685a" : "#cf3b3b"));
  rect(c, 128, 118, 3, 2, "#f0a030");
  c.set(125, 117, "#1c1418");
  rect(c, 127, 120, 2, 3, "#cf3b3b");
  for (let i = 0; i < 6; i++) line(c, 114 + i * 4, 124, 113 + i * 4 + noise(i, 1, 57) * 3, 127, 1, STRAW[3 + (i % 2)]);
  plank(c, 104, 129, 40, 4, WOOD, 58, { base: 0.6 });
  shadow(c, 106, 133, 40, 2, 0.76);

  [32, 184].forEach((gx, i) => windowAt(c, gx, 120, { seed: 6 + i }));

  // A ledged and braced plank door, with a wooden step.
  doorway(c, 100, 152, 48, 56);
  boards(c, 100, 152, 48, 56, DOOR, { bw: 12, batten: 1, seed: 59, base: 0.56 });
  line(c, 104, 194, 143, 166, 5, (t, dx, dy) => pick(DOOR, dy < -1 ? 0.8 : dy > 1 ? 0.3 : 0.6));
  for (const y of [158, 194]) plank(c, 100, y, 48, 8, DOOR, 60 + y, { base: 0.62 });
  for (const y of [162, 198]) strap(c, 100, y, 18);
  shadow(c, 100, 152, 48, 4, 0.72);
  handle(c, 139, 180);
  step(c, 92, 212, 64, 12, WOOD, 61);
  lantern(c, 78, 150);

  // Straw and a few weeds along the foot.
  for (let i = 0; i < 26; i++) {
    const x = 20 + noise(i, 1, 62) * 216;
    if (x > 86 && x < 162) continue;
    line(c, x, 222, x + (noise(i, 2, 62) - 0.5) * 14, 212 + noise(i, 3, 62) * 6, 1, STRAW[2 + (i % 3)]);
  }
  greens(c, 204, 238, 212, 12, 63, { blooms: [WHITE], every: 70 });
  outline(c, EDGE);
  return c;
}

/** The library: pale dressed stone under blue slates, with blue shutters, a hanging book sign and ivy up one corner. */
function library() {
  const c = canvas(320, 368);
  const ROOF = ramp("#5d7dbd");
  const WALL = ramp("#d3ccbc", 7, 0.42, 0.6);
  const BLUE = ramp("#47619c");
  const DOOR = ["#2e1c12", "#3d2618", "#4a2f1e", "#5d3b25", "#744a2e", "#8c5c3a", "#a67248"];

  // The chimney stands behind the roof, at the left.
  chimney(c, 48, 8, 32, 80, 71);

  masonry(c, 4, 152, 312, 200, WALL, { course: 16, len: 42, vary: 0.5, mortar: "#a19c92", seed: 72, base: 0.62, spread: 0.24 });
  // Corner stones, long and short by turns; the right corner is in shade.
  for (let i = 0; i * 16 < 200; i++) {
    const wide = i % 2 ? 22 : 32;
    for (const x of [4, 316 - wide]) {
      rect(c, x, 152 + i * 16, wide, 16, (px, py) => {
        if (py === 152 + i * 16 || px === x || px === x + wide - 1) return "#8f8a80";
        let value = (x === 4 ? 0.74 : 0.5) + (noise(i, x, 73) - 0.5) * 0.12 + (noise(px, py, 74) - 0.5) * 0.08;
        if (py === 153 + i * 16 || px === x + 1) value += 0.12;
        if (py === 167 + i * 16 || px === x + wide - 2) value -= 0.14;
        return pick(WALL, value);
      });
    }
  }
  frieze(c, 4, 152, 312);
  eaveShadow(c, 4, 160, 312);
  foundation(c, 4, 352, 312, 16, 75);
  roof(c, { y0: 2, y1: 144, tl: 80, tr: 239, bl: 2, br: 317, tones: ROOF, seed: 76, style: "slate", rowH: 10, tileW: 20 });

  // Windows: bookshelves show through the glass.
  const shelves = (c2, gx, gy, gw, gh) => {
    rect(c2, gx + 1, gy + 2, gw - 1, gh - 2, (px, py) => {
      if (glint(px - gx, py - gy, 0) > 0.1) return null;
      const t = (py - gy - 2) % 15;
      if (t >= 12) return t === 12 ? "#6a4a36" : "#4a3228"; // a shelf
      const book = Math.floor((px - gx) / 3);
      if ((px - gx) % 3 === 2 || t < 3 - Math.floor(noise(book, Math.floor((py - gy) / 15), 77) * 4)) return "#2c3550";
      return ["#7a3b3b", "#3f6a58", "#8a6a34", "#4a5a8c", "#6b4a78"][Math.floor(noise(book, Math.floor((py - gy) / 15), 78) * 5)];
    });
  };
  [40, 240].forEach((gx, i) => {
    shutter(c, gx - 24, 224, 17, 64, BLUE, true);
    shutter(c, gx + 47, 224, 17, 64, BLUE, false);
    shadow(c, gx + 64, 226, 2, 62, 0.84);
    windowAt(c, gx, 232, { seed: 8 + i, inside: shelves });
  });

  // The sign: an open book on a board hung from an iron bracket by two chains.
  rect(c, 106, 166, 108, 3, (px, py) => (py === 166 ? IRON[5] : IRON[2]));
  for (const x of [136, 180]) for (let y = 169; y < 180; y++) rect(c, x + (y % 4 < 2 ? 0 : 1), y, 2, 1, y % 4 < 2 ? IRON[5] : IRON[2]);
  shadow(c, 116, 184, 92, 48, 0.86);
  plank(c, 112, 180, 96, 48, DOOR, 79, { base: 0.5 });
  rect(c, 116, 184, 88, 40, (px, py) => pick(WOOD, 0.62 + (noise(px >> 3, py, 80) - 0.5) * 0.16 - (py === 184 || px === 116 ? 0.3 : 0)));
  for (const s of [-1, 1]) {
    // One page: it rises from the spine and curls down to its outer edge.
    for (let k = 0; k < 30; k++) {
      const px = 160 + s * (k + 1) - (s < 0 ? 0 : 1);
      const lift = Math.round(Math.sin((k / 29) * Math.PI) * 3);
      rect(c, px, 191 - lift, 1, 24, (qx, qy) => {
        const row = qy - (191 - lift);
        if (row >= 22) return row === 22 ? "#5574bb" : "#354975"; // the cover under the pages
        if (k > 3 && k < 27 && row > 3 && row < 20 && row % 4 === 0 && noise(k >> 3, row, 81 + s) > 0.2) return "#9a9690";
        return k < 2 ? "#cfc8b8" : s < 0 ? "#fffaf0" : "#efe9dc";
      });
    }
  }
  rect(c, 159, 190, 2, 25, "#435a88");

  // The door, in a stone surround under a keystone.
  rect(c, 122, 250, 76, 102, "#8f8a80");
  rect(c, 123, 251, 74, 101, (px, py) => pick(WALL, 0.78 - ((px - 123) / 74) * 0.2 + (noise(px, py, 82) - 0.5) * 0.08 - ((py - 251) % 17 === 0 && (px < 132 || px > 187) ? 0.3 : 0) - (py > 262 && (px === 131 || px === 188) ? 0.2 : 0)));
  rect(c, 152, 248, 16, 15, (px, py, u, v) => (Math.abs(u - 0.5) > 0.5 - v * 0.14 + 0.02 ? null : pick(WALL, (py === 248 ? 0.95 : 0.8) - u * 0.2)));
  rect(c, 131, 263, 58, 89, "#241a1c");
  door(c, 132, 264, 56, 88, DOOR, { seed: 83, knob: [46, 48], panels: [[7, 7, 18, 34], [31, 7, 18, 34], [7, 48, 18, 33], [31, 48, 18, 33]] });
  step(c, 120, 352, 80, 8, WALL, 84);
  step(c, 114, 360, 92, 8, WALL, 85);
  lantern(c, 202, 268);
  lantern(c, 108, 268);

  // Ivy up the right corner and along under the eaves; ferns at the foot.
  const stone = [...WALL, "#a19c92", "#8f8a80"];
  ivy(c, 226, 160, 90, 196, 86, stone, (u, v) => 0.02 + u * 0.66 + (v < 0.14 ? 0.3 - v * 2 : 0) + (v > 0.8 ? (v - 0.8) * 0.6 : 0));
  ivy(c, 4, 290, 44, 66, 87, stone, (u, v) => 0.5 - u * 0.6 + v * 0.3);
  greens(c, 46, 104, 356, 14, 88, { blooms: [VIOLET, WHITE], every: 80 });
  greens(c, 214, 262, 356, 14, 89, { blooms: [VIOLET], every: 80 });
  outline(c, EDGE);
  return c;
}

/** The workshop: tan upright boards under brown shakes, with tools on a rack, an anvil on a stump and double doors. */
function workshop() {
  const c = canvas(256, 240);
  const ROOF = ramp("#8f6548");
  const WALL = ramp("#cdaa7d", 7, 0.45, 0.55);
  const POST = ramp("#e6d2a6", 7, 0.45, 0.7);
  const DOOR = ["#2e1c12", "#412918", "#573620", "#6d4428", "#885532", "#a36a40", "#bd8554"];

  boards(c, 4, 96, 248, 128, WALL, { bw: 20, batten: 3, seed: 91 });
  plank(c, 4, 96, 12, 128, POST, 92, { dir: "v", base: 0.76 });
  plank(c, 240, 96, 12, 128, POST, 93, { dir: "v", base: 0.56 });
  rect(c, 4, 96, 248, 8, (px, py) => pick(POST, py === 103 ? 0.3 : py === 102 ? 0.5 : py < 99 ? 0.6 : 0.78));
  eaveShadow(c, 4, 104, 248);
  foundation(c, 4, 224, 248, 16, 94);
  roof(c, { y0: 2, y1: 88, tl: 52, tr: 203, bl: 2, br: 253, tones: ROOF, seed: 95, style: "shake", rowH: 11, tileW: 14 });
  moss(c, 14, 58, 70, 26, 96, 7);

  // The sign over the door: a hammer and a saw.
  rect(c, 103, 103, 42, 26, "#3a2416");
  plank(c, 104, 104, 40, 24, DOOR, 97, { base: 0.5 });
  rect(c, 107, 107, 34, 18, (px, py) => pick(POST, 0.66 + (noise(px >> 2, py, 98) - 0.5) * 0.12 - (py === 107 || px === 107 ? 0.3 : 0)));
  line(c, 112, 121, 120, 112, 2, WOOD[2]);
  rect(c, 117, 109, 7, 4, IRON[3]);
  for (let k = 0; k < 13; k++) rect(c, 124 + k, 117 - Math.round(k * 0.3), 1, 4 + (k % 2), k % 2 ? IRON[4] : IRON[5]);
  rect(c, 136, 111, 4, 7, WOOD[2]);

  // The tool rack: a rail with pegs, and a hammer, a saw and a chisel hanging from it.
  shadow(c, 22, 124, 50, 44, 0.9);
  plank(c, 18, 118, 54, 5, DARK_WOOD, 99, { base: 0.6 });
  for (const x of [26, 44, 62]) rect(c, x, 119, 2, 3, WOOD[5]);
  rod(c, 25, 126, 4, 38, WOOD, 100); // the hammer
  rect(c, 20, 123, 14, 7, (px, py, u, v) => pick(IRON, 0.8 - v * 0.5 - u * 0.2));
  rect(c, 20, 123, 3, 7, IRON[3]);
  for (let k = 0; k < 34; k++) {
    // The saw: a blade tapering to its tip, with teeth down one side.
    const wide = Math.round(mix(11, 4, k / 33));
    rect(c, 41, 134 + k, wide, 1, (px) => (px === 41 ? IRON[6] : px === 41 + wide - 1 ? (k % 3 === 0 ? IRON[2] : IRON[4]) : IRON[5]));
    if (k % 3 === 0) c.set(41 + wide, 134 + k, IRON[4]);
  }
  rect(c, 39, 122, 15, 13, (px, py, u, v) => (px > 43 && px < 50 && py > 125 && py < 131 ? pick(WALL, 0.3) : pick(WOOD, 0.75 - u * 0.25 - v * 0.2)));
  rod(c, 61, 122, 5, 14, WOOD, 101); // the chisel
  rod(c, 62, 136, 3, 24, IRON, 102, { base: 0.15, grain: 0.03 });
  rect(c, 62, 158, 3, 2, IRON[6]);

  // The double doors, of dark planks on strap hinges.
  doorway(c, 84, 144, 64, 80, POST);
  [84, 116].forEach((x, i) => {
    boards(c, x, 144, 32, 80, DOOR, { bw: 8, batten: 1, seed: 103 + i, base: 0.5 - i * 0.04 });
    for (const [fx, fy, fw, fh] of [[x, 144, 32, 6], [x, 218, 32, 6], [x, 180, 32, 6]]) plank(c, fx, fy, fw, fh, DOOR, 105 + fy, { base: 0.62 - i * 0.04 });
    for (const y of [150, 216]) strap(c, i ? x + 31 : x, y, 16, !i);
  });
  rect(c, 115, 144, 2, 80, "#1c1210");
  shadow(c, 84, 144, 64, 5, 0.72);
  handle(c, 123, 188);
  rect(c, 108, 182, 4, 12, (px, py) => (px === 108 ? IRON[5] : px === 111 ? IRON[1] : IRON[3]));

  // The window, with a workbench lamp glowing faintly inside.
  windowAt(c, 184, 136, { seed: 10 });

  // The anvil on its stump.
  shadow(c, 20, 212, 48, 12, 0.84);
  rod(c, 24, 208, 32, 32, WOOD, 106, { grain: 0.2 });
  ellipse(c, 39.5, 208, 16, 3.5, (px, py, nx, ny) => pick(WOOD, 0.8 - Math.abs(nx) * 0.2 + (Math.round(Math.hypot(nx * 5, ny * 5)) % 2 ? -0.1 : 0)));
  rect(c, 28, 202, 26, 6, (px, py, u, v) => pick(IRON, 0.6 - v * 0.3 - u * 0.2)); // the foot
  rect(c, 34, 192, 14, 10, (px, py, u) => pick(IRON, 0.62 - u * 0.4)); // the waist
  for (let k = 0; k < 12; k++) {
    // The body, with the horn tapering away to the left.
    const x0 = k < 7 ? 10 + Math.round((k < 3 ? 3 - k : k - 3) * 2.5) : 24 + (k - 7);
    rect(c, x0, 180 + k, 62 - x0 - (k > 8 ? (k - 8) * 2 : 0), 1, (px, py, u) => pick(IRON, (k < 2 ? 0.98 : k < 4 ? 0.74 : 0.5) - u * 0.22));
  }
  c.set(56, 181, IRON[1]);

  // Planks leaning against the wall under the window, and sawdust on the ground.
  for (let i = 0; i < 4; i++) {
    const x = 196 + i * 9;
    line(c, x + 3, 238, x + 12 - i, 176 + i * 5, 6, (t, dx) => pick(WOOD, 0.74 - i * 0.07 + dx * -0.06 + (noise(Math.floor(t * 30), i, 107) - 0.5) * 0.1));
  }
  for (let i = 0; i < 50; i++) c.set(Math.round(150 + noise(i, 1, 108) * 90), Math.round(232 + noise(i, 2, 108) * 7), STRAW[3 + (i % 3)]);
  lantern(c, 160, 148);
  outline(c, EDGE);
  return c;
}

/** The cottage: white boards under orange pantiles, with a brick chimney, red shutters, a blue door and flower beds. */
function cottage() {
  const c = canvas(256, 224);
  const ROOF = ramp("#c9783f");
  const WALL = ramp("#e8dfc8", 7, 0.36, 0.75);
  const SHUT = ramp("#a8533a");
  const DOOR = ramp("#5d7dbd");
  const CURTAIN = ramp("#f0e2a8", 5, 0.4, 0.7);

  clapboard(c, 4, 88, 248, 120, WALL, { board: 10, seed: 111, base: 0.6 });
  plank(c, 4, 88, 12, 120, TRIM, 112, { dir: "v", base: 0.84 });
  plank(c, 240, 88, 12, 120, TRIM, 113, { dir: "v", base: 0.66 });
  frieze(c, 4, 88, 248);
  eaveShadow(c, 4, 96, 248);
  foundation(c, 4, 208, 248, 16, 114);
  roof(c, { y0: 2, y1: 80, tl: 52, tr: 203, bl: 2, br: 253, tones: ROOF, seed: 115, style: "pantile", rowH: 13, tileW: 11 });
  shadow(c, 168, 16, 7, 48, 0.8);
  chimney(c, 138, 8, 30, 50, 116);
  rect(c, 136, 56, 34, 4, (px, py) => pick(GUTTER, py === 56 ? 0.7 : 0.3));

  [32, 184].forEach((gx, i) => {
    shutter(c, gx - 24, 112, 17, 64, SHUT, true);
    shutter(c, gx + 47, 112, 17, 64, SHUT, false);
    shadow(c, gx + 64, 114, 2, 62, 0.84);
    windowAt(c, gx, 120, { seed: 12 + i, curtain: CURTAIN });
  });

  // The blue door, with a little window in it, under a lantern.
  doorway(c, 100, 152, 48, 60);
  door(c, 100, 152, 48, 60, DOOR, { seed: 117, knob: [39, 34], lite: [14, 7, 20, 14], panels: [[6, 28, 15, 26], [27, 28, 15, 26]] });
  step(c, 90, 212, 68, 12, ramp("#c9c4b8"), 118);
  lantern(c, 119, 118);

  // Flower beds under the windows.
  greens(c, 8, 86, 212, 20, 121, { blooms: [PINK, RED, YELLOW, WHITE], every: 34 });
  greens(c, 164, 246, 212, 20, 122, { blooms: [PINK, VIOLET, YELLOW, WHITE], every: 34 });
  outline(c, EDGE);
  return c;
}

/** The greenhouse: white glazing bars and panes of glass, with plants in pots showing through, on a low brick wall. */
function greenhouse() {
  const c = canvas(320, 304);
  const PANE = ["#5fae9f", "#7cc4b8", "#96d6cb", "#aee2d8", "#c6eee6", "#def7f2", "#f6fffc"];
  const POT = ramp("#c4704a");
  const BAR = ramp("#e9efe9", 7, 0.5, 0.8);

  /** A pane of greenhouse glass: pale and misty, mirroring the sky in slanting bands. */
  const pane = (px, py, u, v, seed) => pick(PANE, 0.5 - v * 0.18 - u * 0.06 + glint(px, py, seed) * 1.2 + (soft(px, py, 40, 131) - 0.5) * 0.2);

  // The glass roof: panes between bars that fan out towards the eaves.
  const left = (y) => mix(88, 2, (y - 2) / 101);
  const right = (y) => 319 - left(y);
  for (let y = 2; y < 104; y++) {
    const xl = Math.round(left(y));
    const xr = Math.round(right(y));
    for (let x = xl; x <= xr; x++) {
      const a = ((x - xl) / (xr - xl)) * 6;
      const bay = Math.floor(a);
      const tier = Math.floor((y - 10) / 24);
      const inTier = (y - 10) % 24;
      let colour = pane(x, y, a / 6, (y - 2) / 102, bay + tier);
      if (y < 10) colour = pick(BAR, y < 4 ? 0.95 : y < 8 ? 0.78 : 0.45); // the ridge
      else if (x - xl < 4 || xr - x < 4) colour = pick(BAR, x - xl < 2 ? 0.95 : xr - x < 2 ? 0.4 : 0.7);
      else if (inTier >= 20) colour = pick(BAR, inTier === 20 ? 0.95 : inTier === 23 ? 0.45 : 0.76);
      else {
        const near = Math.abs(a - Math.round(a)) * ((xr - xl) / 6); // pixels from the nearest bar
        if (Math.round(a) > 0 && Math.round(a) < 6 && near < 2.2) colour = pick(BAR, a < Math.round(a) ? 0.92 : 0.56);
        else if (inTier < 2) colour = pick(PANE, 0.2); // the shade under a bar
      }
      c.set(x, y, colour);
    }
  }
  // The beam along the top of the wall.
  rect(c, 1, 104, 318, 12, (px, py) => pick(BAR, py < 106 ? 0.95 : py < 112 ? 0.78 : py === 115 ? 0.3 : 0.5));

  // The front: misty glass with the plants behind it, then the bars and the door over them.
  rect(c, 4, 116, 312, 160, (px, py, u, v) => pick(PANE, 0.52 - v * 0.2 + (soft(px, py, 40, 132) - 0.5) * 0.2));
  // Staging at the back, and plants: tall vines tied to canes, bushes in pots, a hanging basket.
  rect(c, 4, 236, 312, 4, pick(PANE, 0.05));
  const pots = [[32, 20, 46, RED, 0], [84, 16, 30, YELLOW, 1], [104, 12, 20, PINK, 0], [214, 14, 24, PINK, 1], [238, 20, 50, VIOLET, 0], [284, 18, 34, YELLOW, 1]];
  for (const [x, half, tall, bloom, vine] of pots) {
    if (vine) {
      // A vine on a cane, reaching up into the upper panes.
      rect(c, x, 150, 2, 110, WOOD[4]);
      for (let k = 0; k < 9; k++) {
        const ly = 158 + k * 11;
        greens(c, x - 9 + (k % 2) * 6, x + 5 + (k % 2) * 6, ly + 8, 12, 133 + x + k, {});
        if (k % 3 === 1) ellipse(c, x + (k % 2 ? 8 : -6), ly + 6, 3, 3, (px, py, nx, ny) => (nx + ny < -0.4 ? bloom[0] : bloom[1]));
      }
    }
    greens(c, x - half, x + half, 258, tall, 134 + x, { blooms: [bloom], every: 40 });
    // The pot: a rolled rim over a tapering body.
    for (let k = 0; k < 18; k++) {
      const wide = k < 4 ? 13 : 12 - Math.round((k - 4) * 0.22);
      rect(c, x - wide, 258 + k, wide * 2, 1, (px, py, u) => pick(POT, (k === 0 ? 0.9 : k < 4 ? 0.7 : k === 4 ? 0.3 : 0.6) - u * 0.4 + (u > 0.15 && u < 0.3 ? 0.14 : 0)));
    }
  }
  // Hanging baskets, in the upper panes.
  for (const [x, bloom, seed] of [[84, PINK, 135], [156, YELLOW, 140], [270, RED, 136]]) {
    line(c, x, 116, x - 9, 142, 1, IRON[4]);
    line(c, x, 116, x + 9, 142, 1, IRON[4]);
    ellipse(c, x, 146, 11, 7, (px, py, nx, ny) => (ny < 0 ? null : pick(WOOD, 0.7 - nx * 0.25 - ny * 0.3 + ((px + py) % 3 === 0 ? -0.15 : 0))));
    greens(c, x - 12, x + 12, 146, 12, seed, { trail: 12, blooms: [bloom], every: 22 });
  }
  // The glass in front of them: it mists the plants and mirrors the sky.
  wash(c, 4, 116, 312, 160, "#c6eee6", (px, py) => 0.2 + glint(px, py, 3) * 1.6 + (soft(px, py, 40, 132) - 0.5) * 0.16);

  // The frame: posts, a rail across, and the shade each throws on the glass behind.
  shadow(c, 4, 116, 312, 3, 0.8);
  shadow(c, 4, 204, 312, 2, 0.84);
  rect(c, 4, 192, 312, 12, (px, py) => pick(BAR, py === 192 ? 0.96 : py === 203 ? 0.36 : py > 199 ? 0.56 : 0.8));
  for (const x of [4, 58, 112, 188, 246, 304]) {
    shadow(c, x + 12, 116, 2, 160, 0.84);
    rect(c, x, 116, 12, 160, (px, py) => pick(BAR, (px === x ? 0.96 : px - x < 8 ? 0.82 : px === x + 11 ? 0.34 : 0.56) - (py < 119 ? 0.2 : 0)));
  }
  // Thin glazing bars halve each bay.
  for (const x of [36, 90, 216, 274]) for (const [y, h] of [[116, 76], [204, 72]]) rect(c, x, y, 3, h, (px) => pick(BAR, px === x ? 0.95 : px === x + 2 ? 0.45 : 0.76));

  // The low brick wall the glass stands on.
  masonry(c, 4, 276, 312, 28, BRICK, { course: 7, len: 18, vary: 0, mortar: 0.1, seed: 137, spread: 0.34, joint: 1, rough: 0.1 });
  rect(c, 2, 272, 316, 5, (px, py) => pick(STONE, py === 272 ? 0.95 : py === 276 ? 0.4 : 0.72));
  shadow(c, 4, 277, 312, 2, 0.76);

  // The door: a white frame, six panes, a brass handle and a kick board.
  rect(c, 123, 195, 66, 109, pick(BAR, 0.16));
  rect(c, 124, 196, 64, 108, (px, py) => pick(BAR, px === 124 || py === 196 ? 0.96 : px === 187 ? 0.36 : px > 181 ? 0.6 : 0.82));
  rect(c, 131, 203, 50, 101, pick(BAR, 0.3));
  rect(c, 132, 204, 48, 100, (px, py) => pick(BAR, px === 132 || py === 204 ? 0.96 : px === 179 ? 0.42 : 0.8));
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 3; j++) {
      const [x, y] = [138 + i * 20, 210 + j * 22];
      rect(c, x - 1, y - 1, 18, 20, pick(BAR, 0.4));
      rect(c, x, y, 16, 18, (px, py, u, v) => pick(PANE, 0.42 - v * 0.2 + glint(px - x + i * 20, py - y + j * 22, 5) * 1.3 - (py === y ? 0.2 : 0)));
    }
  }
  rect(c, 138, 280, 36, 18, (px, py) => pick(BAR, px === 138 || py === 280 ? 0.4 : px === 173 || py === 297 ? 0.96 : 0.74));
  handle(c, 175, 256);
  greens(c, 190, 214, 302, 10, 138, {});
  greens(c, 100, 122, 302, 9, 139, { blooms: [WHITE], every: 50 });
  outline(c, EDGE);
  return c;
}

/**
 * Keep a picture within the 255 colours a PNG's colour table holds: the
 * rarest colours are painted over with the nearest of the common ones.
 */
function limit(c, most = 250) {
  const uses = new Map();
  for (const row of c.cells) for (const colour of row) if (colour) uses.set(colour, (uses.get(colour) ?? 0) + 1);
  if (uses.size <= most) return c;
  const ranked = [...uses.keys()].sort((p, q) => uses.get(q) - uses.get(p));
  const keep = ranked.slice(0, most).filter((colour) => colour.length === 7).map((colour) => [colour, rgb(colour)]);
  const swap = new Map();
  for (const colour of ranked.slice(most)) {
    const [r, g, b] = rgb(colour);
    let best = keep[0];
    let least = Infinity;
    for (const k of keep) {
      const far = (k[1][0] - r) ** 2 + (k[1][1] - g) ** 2 + (k[1][2] - b) ** 2;
      if (far < least) [least, best] = [far, k];
    }
    swap.set(colour, best[0]);
  }
  for (const row of c.cells) for (let x = 0; x < row.length; x++) if (swap.has(row[x])) row[x] = swap.get(row[x]);
  return c;
}

const pictures = { farmhouse: farmhouse(), barn: barn(), coop: coop(), library: library(), workshop: workshop(), cottage: cottage(), greenhouse: greenhouse() };
for (const [key, c] of Object.entries(pictures)) {
  const before = new Set(c.cells.flat()).size - 1;
  limit(c);
  console.log(key, `${c.w}x${c.h}`, before, "colours", before > 250 ? "(cut to 250)" : "");
}
writePictures(Object.fromEntries(Object.entries(pictures).map(([key, c]) => [key, { frames: [c] }])));
