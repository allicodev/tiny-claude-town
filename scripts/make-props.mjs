// Paints the things people made (benches, fences, barrels, the campfire,
// street lamps and the rest) and writes them as PNG files in
// src/art/pictures/.
//
//   node scripts/make-props.mjs
//
// They are painted at four picture pixels to each village pixel and lit
// from above and to the left, like the trees and plants.
//
// To change one, change its painter and run the script again. Each painter
// builds its prop from a few parts: planks and rods of wood or iron, balls,
// and cloth, drawn from the back forward.

import { canvas, clamp, groundShadow, lit, mix, noise, outline, pick, writePictures } from "./lib/paint.mjs";

const WOOD = ["#4a2d1a", "#633d23", "#7d502e", "#98663b", "#b27e4b", "#c9975f", "#dcb078"];
const DARK_WOOD = ["#2c1a10", "#402616", "#55331e", "#6b4227", "#825332", "#9a6740", "#b07d52"];
const PALE_WOOD = ["#7a5530", "#946b3d", "#ad824c", "#c4995e", "#d6ae74", "#e5c48e", "#f0d8a8"];
const IRON = ["#17171f", "#25252f", "#353541", "#484856", "#5f5f70", "#7c7c90", "#a3a3b4"];
const STRAW = ["#a8842a", "#c49e34", "#dbb844", "#ecd05a", "#f7e27a", "#fdf0a4"];
const STONE = ["#2c2d38", "#42434d", "#595a62", "#727378", "#8c8d8e", "#a6a6a2", "#c0bfb6", "#dbd8c9"];
const RED = ["#7d1420", "#a81f28", "#cf3232", "#ea5548", "#f98a72"];
const EDGE = "#24150d";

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

/** Darken what is already painted in a rectangle, as a shadow falling on it. */
function shadow(c, x, y, w, h, by = 0.8) {
  rect(c, x, y, w, h, (px, py) => {
    const under = c.get(px, py);
    if (!under) return null;
    return "#" + [1, 3, 5].map((i) => Math.round(parseInt(under.slice(i, i + 2), 16) * by).toString(16).padStart(2, "0")).join("") + under.slice(7);
  });
}

/** A ball or dome lit from above-left. */
const ball = (c, cx, cy, rx, ry, tones, shift = 0) => ellipse(c, cx, cy, rx, ry, (x, y, nx, ny) => pick(tones, 0.12 + lit(nx * 0.92, ny * 0.92) * 0.95 + shift));

/** A thick line from (x0, y0) to (x1, y1). `shade` is a colour, or gives one from how far along the line (0-1). */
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

/**
 * A flat board: the grain runs along it in broken streaks, its upper and
 * left edges catch the light and its lower and right edges are in shade.
 * `dir` is "h" for a board lying sideways, "v" for one standing up; `base`
 * is how bright it is as a whole.
 */
function plank(c, x, y, w, h, tones, seed, o = {}) {
  const { dir = "h", base = 0.55, bevel = true } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const along = dir === "h" ? px : py;
    const across = dir === "h" ? py : px;
    let value = base - ((dir === "h" ? v : u) - 0.5) * 0.2 + (noise(Math.floor((along + noise(across, 7, seed) * 40) / 9), across, seed) - 0.5) * 0.22;
    if (bevel) {
      if (py === y || px === x) value += 0.14;
      if (py === y + h - 1 || px === x + w - 1) value -= 0.2;
    }
    return pick(tones, value);
  });
}

/** A round post or bar, shaded across its width like a column. `dir` "v" stands up, "h" lies sideways. */
function rod(c, x, y, w, h, tones, seed, o = {}) {
  const { dir = "v", base = 0, grain = 0.12 } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const a = dir === "v" ? u : v;
    const round = a < 0.12 ? 0.5 : a < 0.38 ? 0.85 : a < 0.62 ? 0.62 : a < 0.86 ? 0.38 : 0.2;
    const along = dir === "v" ? py : px;
    const across = dir === "v" ? px : py;
    return pick(tones, round + base + (noise(across, Math.floor((along + noise(across, 3, seed) * 30) / 8), seed) - 0.5) * grain);
  });
}

/** A nail or rivet head. */
function nail(c, x, y) {
  c.set(x, y, IRON[5]);
  c.set(x + 1, y, IRON[2]);
  c.set(x, y + 1, IRON[2]);
  c.set(x + 1, y + 1, IRON[0]);
}

/** A woven basket body, narrower at the foot, filling the box given. */
function weave(c, x, y, w, h, tones, taper = 4) {
  for (let py = y; py < y + h; py++) {
    const v = (py - y) / (h - 1);
    const inset = Math.round(taper * v);
    for (let px = x + inset; px < x + w - inset; px++) {
      const u = (px - x) / (w - 1);
      // Canes go over and under: blocks three wide, stepping along every two rows.
      const row = Math.floor((py - y) / 2);
      const over = Math.floor((px - x + row * 3) / 3) % 2 === 0;
      c.set(px, py, pick(tones, (over ? 0.72 : 0.36) - (u - 0.4) * 0.3 - v * 0.14 + ((py - y) % 2 ? -0.08 : 0)));
    }
  }
}

// ---------------------------------------------------------------------------
// Furniture and stores
// ---------------------------------------------------------------------------

function bench() {
  const c = canvas(128, 80);
  groundShadow(c, 66, 73, 57, 5, 1);
  for (const x of [18, 102]) plank(c, x, 52, 8, 20, DARK_WOOD, x, { dir: "v", base: 0.3 }); // the far legs
  for (const x of [10, 110]) plank(c, x, 4, 8, 50, WOOD, x, { dir: "v" });
  plank(c, 60, 10, 8, 30, WOOD, 3, { dir: "v", base: 0.45 });
  plank(c, 6, 10, 116, 9, WOOD, 4);
  plank(c, 6, 23, 116, 9, WOOD, 5, { base: 0.5 });
  for (const x of [2, 116]) {
    plank(c, x + 2, 34, 6, 8, WOOD, 8, { dir: "v", base: 0.42 });
    plank(c, x, 29, 10, 6, WOOD, 7, { base: 0.68 });
  }
  // The seat: three slats seen from above, then its front edge.
  plank(c, 4, 38, 120, 5, WOOD, 9, { base: 0.74 });
  plank(c, 4, 43, 120, 5, WOOD, 10, { base: 0.68 });
  plank(c, 4, 48, 120, 4, WOOD, 11, { base: 0.62 });
  plank(c, 4, 52, 120, 6, WOOD, 12, { base: 0.4 });
  for (const x of [12, 106]) plank(c, x, 58, 10, 18, WOOD, 13 + x, { dir: "v", base: 0.5 });
  for (const x of [8, 62, 116]) for (const y of [13, 26]) nail(c, x + 2, y);
  outline(c, EDGE);
  return c;
}

function hammock() {
  const c = canvas(192, 120);
  groundShadow(c, 98, 112, 86, 5, 2);
  for (const x of [8, 172]) {
    rod(c, x, 6, 12, 106, DARK_WOOD, x);
    rect(c, x - 3, 108, 18, 6, (px, py, u, v) => pick(DARK_WOOD, 0.5 - u * 0.3 - v * 0.2));
    ellipse(c, x + 5.5, 6, 6, 2.5, (px, py, nx, ny) => pick(DARK_WOOD, 0.8 - nx * 0.2));
  }
  // The cloth hangs in a curve between the posts, widest in the middle.
  const top = (t) => 24 + 50 * Math.pow(Math.sin(t * Math.PI), 0.85);
  for (let x = 26; x <= 166; x++) {
    const t = (x - 26) / 140;
    const deep = 5 + 15 * Math.sin(t * Math.PI);
    for (let k = 0; k < deep; k++) {
      const v = k / deep;
      const stripe = Math.floor((x - 26 + k * 0.4) / 10) % 2 === 0;
      // Lit along its upper edge, in shade underneath, with soft folds across it.
      const value = 0.78 - v * 0.5 + Math.sin(x * 0.45 + k * 0.3) * 0.06 - (t > 0.5 ? (t - 0.5) * 0.25 : 0);
      c.set(x, Math.round(top(t) + k), pick(stripe ? ["#a9383a", "#c8474a", "#e25c5c", "#f27b74"] : ["#c9bfb0", "#e2dbcd", "#f3eee2", "#fffaf0"], value));
    }
    // A fringe hangs from the lower edge.
    if (x % 4 < 2 && t > 0.12 && t < 0.88) for (let k = 0; k < 3; k++) c.set(x, Math.round(top(t) + deep + k), k === 2 ? "#d8cfbe" : "#f3eee2");
  }
  for (const [px, ex] of [[19, 26], [172, 166]]) {
    line(c, px, 14, ex, top(0) + 1, 1.6, "#c9b48a");
    line(c, px, 16, ex, top(0) + 5, 1.6, "#a8946c");
  }
  outline(c, EDGE);
  return c;
}

/** The storage chest: a heavy lid with iron straps and a lock, over a body of upright boards. */
function chest() {
  const c = canvas(128, 104);
  groundShadow(c, 66, 97, 58, 5, 3);
  rect(c, 8, 92, 112, 6, (px, py, u, v) => pick(DARK_WOOD, 0.3 - v * 0.2)); // the plinth
  for (let i = 0; i < 6; i++) plank(c, 8 + i * 19, 32, i === 5 ? 17 : 19, 60, DARK_WOOD, 20 + i, { dir: "v", base: 0.5 - i * 0.03 });
  rect(c, 8, 32, 112, 4, (px, py, u, v) => pick(DARK_WOOD, 0.12)); // shade under the lid
  // The lid: its top, seen from above, then its front edge.
  plank(c, 4, 6, 120, 10, WOOD, 30, { base: 0.72 });
  plank(c, 4, 16, 120, 14, WOOD, 31, { base: 0.5 });
  for (const x of [22, 96]) {
    rod(c, x, 4, 10, 28, IRON, x, { grain: 0.05 });
    rod(c, x, 32, 10, 60, IRON, x + 1, { grain: 0.05, base: -0.12 });
    for (const y of [9, 24, 44, 82]) nail(c, x + 4, y);
  }
  // Corner irons, and the lock.
  for (const x of [8, 112]) rect(c, x, 84, 8, 8, (px, py, u, v) => pick(IRON, 0.5 - v * 0.3));
  rect(c, 58, 24, 14, 16, (px, py, u, v) => pick(IRON, 0.7 - u * 0.25 - v * 0.3));
  rect(c, 63, 30, 4, 6, IRON[0]);
  outline(c, EDGE);
  return c;
}

function barrel() {
  const c = canvas(64, 72);
  groundShadow(c, 34, 66, 26, 4, 4);
  const [cx, top, foot] = [32, 8, 66];
  const halfAt = (t) => 19 + 6 * Math.sin(t * Math.PI);
  for (let y = top; y <= foot; y++) {
    const t = (y - top) / (foot - top);
    const half = halfAt(t);
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      if (Math.abs(dx) > half) continue;
      const u = dx / half; // -1 to 1 round the barrel
      // Staves: seven show, narrowing towards the sides as the barrel turns away.
      const turn = Math.asin(clamp(u, -1, 1)) / Math.PI + 0.5;
      const stave = turn * 7;
      const seam = stave - Math.floor(stave) < 0.09;
      let value = 0.2 + lit(u * 0.95, (t - 0.5) * 0.5) * 0.85 + (noise(Math.floor(stave), Math.floor(y / 7), 5) - 0.5) * 0.14 + (noise(cx + dx, y >> 2, 6) - 0.5) * 0.08;
      if (seam) value -= 0.22;
      c.set(cx + dx, y, pick(WOOD, value));
    }
  }
  // Iron hoops follow the curve of the barrel.
  for (const t of [0.13, 0.5, 0.87]) {
    const half = halfAt(t);
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      if (Math.abs(dx) > half) continue;
      const y = Math.round(top + t * (foot - top) + 2.5 * (1 - (dx / half) ** 2) - 1.5);
      for (let k = 0; k < 4; k++) c.set(cx + dx, y + k, pick(IRON, 0.18 + lit((dx / half) * 0.95, 0) * 0.9 - (k === 3 ? 0.25 : k === 0 ? -0.12 : 0)));
    }
    nail(c, cx - 6, Math.round(top + t * (foot - top) + 1));
  }
  // The head: its boards, and the rim standing a little proud of them.
  ellipse(c, cx, top + 1, 19, 5, (px, py, nx, ny) => (nx * nx + ny * ny > 0.74 ? pick(WOOD, 0.75 - nx * 0.25) : pick(WOOD, 0.5 - nx * 0.12 + (Math.abs(((px - 14) % 9) - 4) > 3.5 ? -0.2 : 0))));
  outline(c, EDGE);
  return c;
}

function crate() {
  const c = canvas(64, 64);
  groundShadow(c, 34, 59, 27, 4, 5);
  plank(c, 6, 8, 52, 7, PALE_WOOD, 40, { base: 0.8 }); // the top, seen from above
  for (let i = 0; i < 5; i++) plank(c, 8 + Math.round(i * 9.6), 16, 10, 40, PALE_WOOD, 41 + i, { dir: "v", base: 0.44 });
  // A brace from corner to corner, then the frame over it.
  for (let i = 0; i <= 80; i++) {
    const t = i / 80;
    for (let k = -3; k <= 3; k++) c.set(Math.round(12 + t * 40), Math.round(19 + t * 34 + k), pick(PALE_WOOD, 0.62 - k * 0.07 + (noise(i >> 2, k, 46) - 0.5) * 0.14));
  }
  plank(c, 6, 15, 52, 7, PALE_WOOD, 47, { base: 0.6 });
  plank(c, 6, 51, 52, 7, PALE_WOOD, 48, { base: 0.5 });
  plank(c, 6, 22, 7, 29, PALE_WOOD, 49, { dir: "v", base: 0.6 });
  plank(c, 51, 22, 7, 29, PALE_WOOD, 50, { dir: "v", base: 0.48 });
  for (const [x, y] of [[9, 18], [53, 18], [9, 54], [53, 54]]) nail(c, x, y);
  outline(c, EDGE);
  return c;
}

function basket() {
  const c = canvas(64, 56);
  groundShadow(c, 34, 51, 24, 3, 6);
  const CANE = ["#7a5a34", "#967346", "#b18c58", "#c9a56e", "#dcbd88", "#ecd4a4"];
  // Berries heaped above the rim, those behind first.
  for (const [x, y, r] of [[18, 20, 5], [30, 17, 5], [42, 19, 5], [50, 22, 4], [24, 13, 5], [37, 12, 5], [14, 23, 4], [31, 9, 4], [45, 14, 4], [22, 21, 4], [36, 20, 5], [46, 23, 4]]) {
    ball(c, x, y, r, r, ["#6a0f2a", "#a51a3c", "#d22f52", "#f0577a", "#ffb9c8"]);
    c.set(x - 2, y - 2, "#ffd9e2");
  }
  weave(c, 9, 26, 46, 24, CANE, 5);
  rod(c, 7, 22, 50, 6, CANE, 7, { dir: "h", base: 0.1 });
  outline(c, EDGE);
  return c;
}

function hay() {
  const c = canvas(64, 64);
  groundShadow(c, 34, 59, 28, 4, 7);
  const straw = (bright) => (px, py) => pick(STRAW, bright + (noise(Math.floor((px + noise(py, 1, 8) * 30) / 6), py, 8) - 0.5) * 0.5);
  rect(c, 6, 20, 52, 38, straw(0.42)); // the face of the bale
  rect(c, 6, 10, 52, 10, straw(0.76)); // its top, in the light
  rect(c, 6, 52, 52, 6, (px, py) => pick(STRAW, 0.2 + (noise(px >> 2, py, 9) - 0.5) * 0.3));
  // Two cords bind it, running over the top and down the face.
  for (const x of [20, 42]) {
    rect(c, x, 10, 2, 48, (px, py) => (py < 20 ? "#8a6a1e" : "#6e5216"));
    rect(c, x + 2, 20, 1, 38, STRAW[5]);
  }
  // Loose straws stick out round the edges.
  for (let i = 0; i < 26; i++) {
    const side = i % 3;
    const at = noise(i, 1, 10);
    if (side === 0) line(c, 8 + at * 48, 10, 8 + at * 48 + (noise(i, 2, 10) - 0.5) * 6, 6 - noise(i, 3, 10) * 3, 1, STRAW[4]);
    else line(c, side === 1 ? 6 : 57, 14 + at * 40, side === 1 ? 2 + noise(i, 2, 10) * 2 : 61 - noise(i, 2, 10) * 2, 12 + at * 40, 1, STRAW[side === 1 ? 4 : 2]);
  }
  outline(c, "#4a3610");
  return c;
}

function trough() {
  const c = canvas(128, 56);
  groundShadow(c, 66, 51, 58, 4, 8);
  for (const x of [12, 104]) plank(c, x, 42, 12, 10, DARK_WOOD, x, { dir: "v", base: 0.36 });
  // The far side and the feed lying in it, then the near side.
  plank(c, 6, 8, 116, 6, WOOD, 60, { base: 0.4 });
  rect(c, 8, 11, 112, 9, (px, py) => pick(STRAW, 0.6 - (py - 11) * 0.03 + (noise(Math.floor((px + noise(py, 1, 61) * 30) / 5), py, 61) - 0.5) * 0.55));
  for (let i = 0; i < 3; i++) plank(c, 4 + i * 40, 20, 40, 22, WOOD, 62 + i, { base: 0.52 });
  plank(c, 4, 18, 120, 5, WOOD, 66, { base: 0.76 });
  for (const x of [8, 44, 84, 118]) for (const y of [26, 36]) nail(c, x, y);
  outline(c, EDGE);
  return c;
}

function beehive() {
  const c = canvas(64, 96);
  groundShadow(c, 34, 90, 26, 4, 9);
  const PAINT = ["#b8860f", "#d6a016", "#eab826", "#f7cf42", "#fde070", "#fff0a8"];
  for (const x of [14, 42]) plank(c, x, 78, 8, 14, DARK_WOOD, x, { dir: "v", base: 0.4 });
  // Three boxes stacked, each with boards across it and shade under the one above.
  [[60, 20], [44, 16], [28, 16]].forEach(([y, h], i) => {
    plank(c, 10, y, 44, h, PAINT, 70 + i, { base: 0.6 });
    rect(c, 10, y + Math.floor(h / 2), 44, 1, PAINT[1]);
    rect(c, 10, y, 44, 2, (px, py) => (py === y ? PAINT[0] : PAINT[2]));
  });
  // The way in, with its landing board, and the handholds cut in the boxes.
  rect(c, 22, 71, 20, 5, "#2a1a08");
  plank(c, 18, 76, 28, 4, WOOD, 74, { base: 0.7 });
  for (const y of [34, 50]) rect(c, 26, y, 12, 3, PAINT[1]);
  // The roof: a lid with a ridge.
  plank(c, 6, 18, 52, 10, DARK_WOOD, 75, { base: 0.5 });
  for (let k = 0; k < 6; k++) rect(c, 8 + k * 3, 17 - k, 48 - k * 6, 1, pick(DARK_WOOD, 0.62 + k * 0.05));
  // Bees coming and going.
  for (const [x, y] of [[57, 52], [4, 64], [50, 68], [16, 12]]) {
    rect(c, x, y, 3, 2, (px) => (px === x + 1 ? "#f7cf42" : "#2a1a08"));
    c.set(x + 1, y - 1, "#ffffffc0");
    c.set(x + 2, y - 1, "#ffffff80");
  }
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// Fences
// ---------------------------------------------------------------------------

/** A fence post with a pointed cap. */
function post(c, seed) {
  rod(c, 26, 8, 12, 54, PALE_WOOD, seed, { grain: 0.16 });
  for (let k = 0; k < 6; k++) rect(c, 26 + k, 8 - k, 12 - k * 2, 1, (px, py, u) => pick(PALE_WOOD, 0.8 - u * 0.4));
  rect(c, 24, 58, 16, 5, (px, py, u, v) => pick(PALE_WOOD, 0.4 - u * 0.25 - v * 0.15));
}

/** A fence post with two rails running through it to both edges, so that pieces side by side join up. */
function fenceAcross() {
  const c = canvas(64, 64);
  groundShadow(c, 34, 62, 12, 2, 11);
  for (const y of [16, 36]) {
    plank(c, 0, y, 64, 9, PALE_WOOD, y, { base: 0.6, bevel: false });
    rect(c, 0, y, 64, 1, PALE_WOOD[6]);
    rect(c, 0, y + 8, 64, 1, PALE_WOOD[0]);
    rect(c, 0, y + 9, 64, 1, "#00000030"); // the rail's shadow
  }
  post(c, 12);
  for (const y of [19, 39]) nail(c, 31, y);
  outline(c, EDGE);
  return c;
}

/** A fence post alone, for a fence running up and down the map. */
function fencePost() {
  const c = canvas(64, 64);
  groundShadow(c, 34, 62, 12, 2, 13);
  post(c, 14);
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// Signs and landmarks
// ---------------------------------------------------------------------------

function mailbox() {
  const c = canvas(64, 96);
  const BLUE = ["#1f3a78", "#2b4f9c", "#3a66bd", "#4f80d6", "#6f9ee8", "#9cc0f5"];
  groundShadow(c, 34, 91, 16, 3, 15);
  rod(c, 28, 44, 8, 46, DARK_WOOD, 16);
  rect(c, 24, 88, 16, 4, (px, py, u) => pick(DARK_WOOD, 0.4 - u * 0.2));
  // The flag, up.
  rect(c, 50, 8, 3, 30, (px, py, u) => pick(IRON, 0.6 - u * 0.3));
  rect(c, 53, 8, 9, 10, (px, py, u, v) => pick(RED, 0.75 - u * 0.2 - v * 0.3));
  // The box: a round-topped tunnel, lit along its top.
  for (let y = 14; y < 46; y++) {
    for (let x = 8; x < 50; x++) {
      const arch = y < 28 ? Math.hypot((x - 29) / 21, (y - 28) / 14) : Math.abs(x - 29) / 21;
      if (arch > 1) continue;
      const v = (y - 14) / 32;
      c.set(x, y, pick(BLUE, 0.92 - v * 0.75 + (x < 12 ? -0.1 : 0)));
    }
  }
  rect(c, 8, 43, 42, 3, BLUE[0]);
  // The door at the near end, with its slot and catch.
  rect(c, 14, 30, 22, 4, "#101a36");
  rect(c, 14, 34, 22, 1, BLUE[5]);
  nail(c, 40, 24);
  nail(c, 40, 38);
  outline(c, "#101a36");
  return c;
}

function scarecrow() {
  const c = canvas(64, 128);
  const SACK = ["#9c7a4c", "#b8935e", "#d0ac74", "#e4c68e", "#f2dca8"];
  const SHIRT = ["#7a1d22", "#9c2a2c", "#bd3b38", "#d95548", "#ea7a64"];
  groundShadow(c, 34, 122, 16, 3, 17);
  rod(c, 29, 56, 7, 66, DARK_WOOD, 18);
  rod(c, 4, 52, 56, 6, DARK_WOOD, 19, { dir: "h" });
  // Straw pokes out of the cuffs and the hem.
  const tuft = (x, y, way, count) => {
    for (let i = 0; i < count; i++) {
      const turn = way + (noise(i, x, 20) - 0.5) * 1.3;
      line(c, x, y, x + Math.cos(turn) * (6 + noise(i, y, 20) * 5), y + Math.sin(turn) * (6 + noise(i, y, 20) * 5), 1, STRAW[2 + (i % 3)]);
    }
  };
  tuft(6, 55, Math.PI, 7);
  tuft(58, 55, 0, 7);
  for (let x = 18; x <= 46; x += 4) tuft(x, 88, Math.PI / 2, 3);
  // The shirt: sleeves along the crossbar, a body hanging from it.
  rect(c, 8, 48, 48, 13, (px, py, u, v) => pick(SHIRT, 0.72 - v * 0.4 - Math.abs(u - 0.5) * 0.2 + Math.sin(px * 0.8) * 0.05));
  for (let y = 54; y < 88; y++) {
    const v = (y - 54) / 34;
    const half = 12 + v * 4;
    for (let x = Math.round(32 - half); x < 32 + half; x++) {
      const u = (x - (32 - half)) / (half * 2);
      c.set(x, y, pick(SHIRT, 0.78 - u * 0.5 - v * 0.12 + Math.sin(x * 0.7 + y * 0.15) * 0.06));
    }
  }
  rect(c, 20, 74, 24, 2, "#6e5216"); // a rope belt
  rect(c, 36, 60, 8, 8, (px, py, u, v) => pick(["#2b4f9c", "#3a66bd", "#4f80d6"], 0.8 - u * 0.4 - v * 0.3));
  rect(c, 22, 78, 6, 6, (px, py, u, v) => pick(STRAW, 0.8 - u * 0.3 - v * 0.3));
  for (const [x, y] of [[35, 59], [44, 59], [35, 68], [44, 68], [21, 77], [28, 84]]) c.set(x, y, "#f3eee2"); // stitches
  // The head: a stuffed sack with a stitched face, tied at the neck.
  ball(c, 32, 36, 11, 12, SACK);
  rect(c, 26, 47, 12, 3, "#6e5216");
  for (const x of [27, 35]) {
    line(c, x, 32, x + 3, 35, 1, "#3a2414");
    line(c, x + 3, 32, x, 35, 1, "#3a2414");
  }
  for (let x = 26; x <= 38; x += 2) c.set(x, 41 + (x % 4 ? 0 : 1), "#3a2414");
  rect(c, 31, 37, 2, 2, "#c96a3a");
  // The straw hat: a wide brim, a crown and a band.
  ellipse(c, 32, 25, 22, 5, (px, py, nx, ny) => pick(STRAW, 0.6 - nx * 0.25 - ny * 0.3 + (noise(px >> 1, py, 21) - 0.5) * 0.25));
  for (let y = 8; y < 24; y++) {
    const half = 11 - Math.max(0, 12 - y) * 0.8;
    for (let x = Math.round(32 - half); x < 32 + half; x++) c.set(x, y, pick(STRAW, 0.85 - ((x - 32 + half) / (half * 2)) * 0.5 + (noise(x >> 1, y, 22) - 0.5) * 0.25));
  }
  rect(c, 21, 19, 22, 3, (px, py, u) => pick(RED, 0.7 - u * 0.4));
  outline(c, EDGE);
  return c;
}

/** The notice board: a cork board under a little roof, with notes pinned to it. */
function board() {
  const c = canvas(128, 128);
  groundShadow(c, 66, 122, 54, 4, 23);
  for (const x of [16, 100]) plank(c, x, 88, 12, 34, DARK_WOOD, x, { dir: "v", base: 0.45 });
  rect(c, 10, 22, 108, 68, (px, py) => pick(["#a8783e", "#bd8c4e", "#cfa062", "#ddb478"], 0.55 + (noise(px, py, 24) - 0.5) * 0.9 - (py < 28 ? 0.3 : 0)));
  // Notes, each with lines of writing, a curl of shadow and a pin.
  const note = (x, y, w, h, paper, pin) => {
    shadow(c, x + 2, y + 2, w, h);
    rect(c, x, y, w, h, (px, py, u, v) => pick(paper, 0.85 - u * 0.25 - v * 0.3));
    for (let ly = y + 8; ly < y + h - 4; ly += 5) rect(c, x + 4, ly, w - 8 - ((ly * 7) % 9), 2, "#6b5a5a");
    ball(c, x + w / 2, y + 3, 2.5, 2.5, pin);
  };
  note(20, 30, 26, 36, ["#d8d2c2", "#ece7da", "#fffdf5"], ["#7d1420", "#cf3232", "#f98a72"]);
  note(52, 36, 26, 28, ["#d9c14e", "#ecd768", "#fbea8c"], ["#1f3a78", "#3a66bd", "#9cc0f5"]);
  note(84, 28, 24, 34, ["#d98aa8", "#f0a8c0", "#fbc8d8"], ["#24552e", "#418240", "#8ec663"]);
  note(50, 68, 30, 16, ["#9fc4d9", "#bcdcec", "#dceff8"], ["#7a5a14", "#eab826", "#fff0a8"]);
  // The frame, then the roof over it.
  plank(c, 6, 18, 116, 7, WOOD, 25, { base: 0.5 });
  plank(c, 6, 86, 116, 7, WOOD, 26, { base: 0.5 });
  plank(c, 6, 25, 7, 61, WOOD, 27, { dir: "v", base: 0.62 });
  plank(c, 115, 25, 7, 61, WOOD, 28, { dir: "v", base: 0.46 });
  plank(c, 2, 6, 124, 6, DARK_WOOD, 29, { base: 0.8 });
  plank(c, 2, 12, 124, 7, DARK_WOOD, 30, { base: 0.48 });
  outline(c, EDGE);
  return c;
}

function bell() {
  const c = canvas(64, 128);
  const BRASS = ["#6e4a10", "#94681a", "#b98824", "#d9a932", "#f0c84e", "#fde488", "#fff6c8"];
  groundShadow(c, 28, 122, 18, 3, 31);
  rod(c, 12, 10, 10, 112, DARK_WOOD, 32);
  rect(c, 8, 118, 18, 5, (px, py, u) => pick(DARK_WOOD, 0.45 - u * 0.25));
  // A brace under the arm, then the arm.
  line(c, 21, 40, 38, 18, 4, (t, dx, dy) => pick(DARK_WOOD, 0.45 - (dx + dy) * 0.08));
  rod(c, 10, 8, 44, 9, DARK_WOOD, 33, { dir: "h" });
  line(c, 42, 17, 42, 30, 1.6, "#c9b48a");
  // The bell: narrow at the crown, flaring to the lip.
  for (let y = 30; y < 62; y++) {
    const t = (y - 30) / 32;
    const half = 5 + 9 * Math.pow(t, 0.55) + (t > 0.86 ? (t - 0.86) * 28 : 0);
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      if (Math.abs(dx) > half) continue;
      c.set(42 + dx, y, pick(BRASS, 0.12 + lit((dx / half) * 0.95, (t - 0.6) * 0.6) * 0.9 + (t > 0.86 ? 0.08 : 0) - (Math.abs(t - 0.42) < 0.03 ? 0.12 : 0)));
    }
  }
  rect(c, 38, 26, 8, 5, (px, py, u) => pick(BRASS, 0.6 - u * 0.4));
  ball(c, 42, 65, 3, 3, IRON); // the clapper
  line(c, 42, 68, 42, 82, 1.6, "#c9b48a"); // the pull
  rect(c, 40, 82, 5, 5, "#a8946c");
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// Camp and water
// ---------------------------------------------------------------------------

const FLAME = ["#b3261a", "#dc3f1c", "#f2661f", "#fb8f28", "#ffb938", "#ffdc5c", "#fff3a6", "#fffbe0"];

/** The campfire: a ring of stones, crossed logs and a fire that moves over three frames. */
function campfire(r, frame) {
  const c = canvas(64, 80);
  groundShadow(c, 33, 68, 28, 7, 34);
  const stones = Array.from({ length: 9 }, (_, i) => {
    const turn = (i / 9) * Math.PI * 2 + 0.3;
    return [32 + Math.cos(turn) * 23, 64 + Math.sin(turn) * 8, 6 + noise(i, 1, 35) * 2.5, 4.5 + noise(i, 2, 35) * 1.5, i];
  });
  const stone = ([x, y, rx, ry, i]) => ball(c, x, y, rx, ry, STONE, (noise(i, 3, 35) - 0.5) * 0.2 + (x > 26 && x < 38 ? 0.12 : 0));
  stones.filter((s) => s[1] < 64).forEach(stone);
  ellipse(c, 32, 64, 18, 6, (px, py, nx, ny) => pick(["#1c1210", "#2e1c14", "#45261a"], 0.5 - ny * 0.3 + (noise(px, py, 36) - 0.5) * 0.5)); // ash and embers
  for (const [x0, y0, x1, y1] of [[14, 66, 44, 54], [50, 66, 20, 54]]) line(c, x0, y0, x1, y1, 6, (t, dx, dy) => pick(DARK_WOOD, 0.5 - (dx * 0.4 + dy) * 0.12 + (t > 0.5 ? 0.15 : 0)));
  for (const [x, y] of [[30, 62], [36, 60], [26, 60]]) c.set(x, y, FLAME[3]);
  // Tongues of flame, each swaying its own way from frame to frame.
  const tongues = [[32, 44, 12, 0], [24, 30, 8, 2.1], [40, 32, 8, 4.2], [31, 26, 6, 1.2]];
  for (let y = 8; y <= 64; y++) {
    for (let x = 8; x < 56; x++) {
      let heat = 0;
      for (const [tx, tall, wide, phase] of tongues) {
        const up = (64 - y) / (tall * (0.86 + 0.16 * Math.sin(frame * 2.1 + phase)));
        if (up < 0 || up > 1) continue;
        const mid = tx + Math.sin(up * 3.2 + frame * 2.1 + phase) * 4 * up;
        const half = wide * Math.pow(1 - up, 0.75) * (0.55 + 0.45 * Math.sin(up * Math.PI * 0.9 + 0.3));
        const off = Math.abs(x - mid) / Math.max(0.5, half);
        if (off < 1) heat = Math.max(heat, (1 - off * off) * (1 - up * 0.55));
      }
      if (heat > 0.06) c.set(x, y, pick(FLAME, heat * 1.05));
    }
  }
  // Sparks rise and drift.
  for (let i = 0; i < 6; i++) {
    const rise = (noise(i, 4, 37) + frame * 0.31) % 1;
    const x = Math.round(32 + (noise(i, 5, 37) - 0.5) * 34 + Math.sin(rise * 5 + i) * 3);
    const y = Math.round(34 - rise * 30);
    c.set(x, y, rise > 0.6 ? FLAME[2] : FLAME[5]);
    if (rise < 0.5) c.set(x + 1, y, FLAME[3]);
  }
  stones.filter((s) => s[1] >= 64).forEach(stone);
  return c;
}

/** The picnic: a checked cloth on the grass with a basket and a few things to eat. */
function blanket() {
  const c = canvas(128, 128);
  for (let y = 8; y < 118; y++) {
    for (let x = 6; x < 122; x++) {
      // Gingham: red where two stripes cross, pink where one runs, white between.
      const count = (Math.floor(x / 8) % 2) + (Math.floor(y / 8) % 2);
      const crease = Math.sin(x * 0.11 + y * 0.05) * 0.1 + Math.sin(y * 0.13 - x * 0.03) * 0.08;
      const edge = Math.min(x - 6, 121 - x, y - 8, 117 - y) < 2 ? -0.14 : 0;
      const tones = count === 2 ? ["#b82f33", "#d2403f", "#e4514d"] : count === 1 ? ["#e89492", "#f4aaa6", "#fbbdb8"] : ["#e6ddd0", "#f6f0e6", "#fffaf2"];
      // The weave shows as fine lines.
      c.set(x, y, pick(tones, 0.6 + crease + edge + ((x + y) % 2 ? 0.06 : -0.06)));
    }
  }
  for (let x = 8; x < 122; x += 4) rect(c, x, 118, 2, 4, (px, py, u, v) => (v > 0.6 ? "#d8cfbe" : "#f6f0e6")); // the fringe
  // The basket, casting a little shade on the cloth.
  const CANE = ["#7a5a34", "#967346", "#b18c58", "#c9a56e", "#dcbd88", "#ecd4a4"];
  shadow(c, 78, 50, 38, 6, 0.75);
  for (let t = 0; t <= 1; t += 0.01) {
    const x = Math.round(78 + t * 30);
    const y = Math.round(28 - Math.sin(t * Math.PI) * 12);
    rect(c, x, y, 3, 3, (px, py, u, v) => pick(CANE, 0.75 - v * 0.4));
  }
  weave(c, 74, 28, 38, 24, CANE, 3);
  rod(c, 72, 25, 42, 5, CANE, 38, { dir: "h", base: 0.1 });
  // A plate with a sandwich, a wedge of cheese, an apple and a bottle.
  ellipse(c, 34, 40, 15, 10, (px, py, nx, ny) => pick(["#c9c4bc", "#e4e0d8", "#fbf9f4"], nx * nx + ny * ny > 0.72 ? 0.9 - nx * 0.3 - ny * 0.3 : 0.55 - nx * 0.15));
  rect(c, 26, 34, 16, 4, (px, py, u) => pick(["#c99a5a", "#e0b878", "#f2d49c"], 0.8 - u * 0.4));
  rect(c, 26, 38, 16, 2, "#6fae4a");
  rect(c, 26, 40, 16, 2, "#e8b0a0");
  rect(c, 26, 42, 16, 4, (px, py, u, v) => pick(["#c99a5a", "#e0b878", "#f2d49c"], 0.6 - u * 0.4 - v * 0.2));
  for (let k = 0; k < 14; k++) rect(c, 24 + k, 84 - Math.floor(k / 2), 1, 8 + Math.floor(k / 2), (px, py, u, v) => pick(["#c9951a", "#e8b82a", "#f9d648", "#fdea8a"], v < 0.2 ? 0.95 : 0.55 - k * 0.02));
  for (const [x, y] of [[30, 86], [34, 82]]) rect(c, x, y, 2, 2, "#c9951a");
  ball(c, 60, 82, 7, 7, RED);
  rect(c, 60, 72, 1, 4, "#5b3a1a");
  rect(c, 61, 72, 3, 2, "#6fae4a");
  rect(c, 92, 78, 9, 24, (px, py, u, v) => pick(["#1f4d2b", "#2c6a33", "#3d873d", "#7dbd5c"], u < 0.25 ? 0.9 : 0.6 - u * 0.5));
  rect(c, 94, 68, 5, 10, (px, py, u) => pick(["#1f4d2b", "#2c6a33", "#3d873d", "#7dbd5c"], u < 0.3 ? 0.9 : 0.5 - u * 0.4));
  rect(c, 94, 65, 5, 3, "#b18c58");
  rect(c, 92, 86, 9, 8, (px, py, u) => (u < 0.9 ? "#f3eee2" : "#d8cfbe"));
  return c;
}

/** The rowing boat, seen from the side, sitting in the water. */
function boat() {
  const c = canvas(128, 64);
  // How deep the hull is at each place along it: shallow at the stern, a raised bow on the right.
  for (let x = 4; x < 124; x++) {
    const t = (x - 4) / 120;
    const top = t > 0.84 ? 20 - (t - 0.84) * 60 : 20;
    const keel = 52 - Math.pow(Math.abs(t - 0.45) / 0.55, 2.6) * 26;
    for (let y = Math.round(top); y <= Math.round(keel); y++) {
      const v = (y - top) / Math.max(1, keel - top);
      // Three strakes, each lit on its upper edge and overlapping the one below.
      const strake = Math.floor(v * 3);
      const within = v * 3 - strake;
      let value = 0.66 - strake * 0.13 - within * 0.1 + (noise(Math.floor((x + strake * 17) / 9), y, 39) - 0.5) * 0.16;
      if (within < 0.1) value += 0.12;
      if (within > 0.9) value -= 0.22;
      c.set(x, y, pick(WOOD, value));
    }
  }
  // The gunwale, the far side seen over it, the seats, and the rowlock.
  rect(c, 8, 12, 96, 6, (px, py, u, v) => pick(DARK_WOOD, 0.35 - v * 0.2));
  for (const x of [30, 62, 90]) plank(c, x, 12, 12, 6, PALE_WOOD, x, { base: 0.7 });
  rect(c, 4, 18, 112, 4, (px, py, u, v) => pick(PALE_WOOD, 0.85 - v * 0.4));
  rect(c, 56, 12, 3, 6, IRON[4]);
  // An oar lying across the seats.
  line(c, 20, 10, 84, 15, 2.4, (t) => pick(PALE_WOOD, 0.75 - t * 0.2));
  rect(c, 8, 7, 14, 5, (px, py, u, v) => pick(PALE_WOOD, 0.8 - v * 0.4));
  outline(c, EDGE);
  // The water laps along the hull.
  for (let x = 10; x < 118; x++) {
    const wave = Math.sin(x * 0.35) * 1.2;
    if (noise(x >> 2, 1, 40) > 0.3) c.set(x, Math.round(56 + wave), "#ffffff90");
    if (noise(x >> 3, 2, 40) > 0.55) c.set(x, Math.round(59 + wave), "#c8e8ff70");
  }
  return c;
}

// ---------------------------------------------------------------------------
// Street lamps
// ---------------------------------------------------------------------------

/** The lamp's pane of glass: cool and reflecting when off, glowing round a flame when lit. */
function glass(c, lit_) {
  for (let y = 22; y < 46; y++) {
    for (let x = 18; x < 46; x++) {
      if (lit_) {
        const d = Math.hypot((x - 32) / 15, (y - 36) / 13);
        c.set(x, y, pick(["#f29a1f", "#f9b233", "#ffc94d", "#ffdd72", "#ffeea0", "#fffbe0"], 1 - d * 0.85));
      } else {
        // A streak of sky reflected across the pane.
        const streak = Math.abs(x - y * 0.6 - 12) < 2.5 || Math.abs(x - y * 0.6 - 19) < 1;
        c.set(x, y, pick(["#4a5a70", "#5f7088", "#778aa2", "#93a5ba", "#b8c6d6", "#dde6ef"], 0.45 - (y - 22) / 60 + (streak ? 0.4 : 0)));
      }
    }
  }
  if (lit_) {
    // The flame.
    for (let y = 30; y < 44; y++) {
      const half = 3.2 * Math.sin(((y - 30) / 14) * Math.PI * 0.85 + 0.25);
      for (let x = Math.round(32 - half); x < 32 + half; x++) c.set(x, y, y > 38 ? "#fffbe0" : "#fff3a6");
    }
  }
}

function lamp(r, frame) {
  const c = canvas(64, 160);
  const metal = (base = 0) => (px, py, u) => pick(IRON, (u < 0.12 ? 0.45 : u < 0.36 ? 0.85 : u < 0.6 ? 0.6 : u < 0.86 ? 0.36 : 0.18) + base);
  groundShadow(c, 35, 155, 20, 3, 41);
  // The foot: three steps.
  rect(c, 14, 148, 36, 8, metal(-0.08));
  rect(c, 19, 141, 26, 7, metal());
  rect(c, 23, 132, 18, 9, metal(0.04));
  // The column, with collars.
  rect(c, 27, 52, 10, 80, metal());
  for (const y of [58, 104, 126]) {
    rect(c, 24, y, 16, 5, metal(0.08));
    rect(c, 24, y + 4, 16, 1, IRON[0]);
  }
  // The lantern: a plate, the glass in its frame, a roof and a finial.
  rect(c, 12, 46, 40, 6, metal(0.05));
  glass(c, frame === 1);
  for (const x of [14, 30, 46]) rect(c, x, 22, 4, 24, metal(x === 30 ? -0.1 : 0));
  rect(c, 14, 20, 36, 3, metal(0.1));
  for (let k = 0; k < 9; k++) rect(c, 10 + k * 2, 19 - k, 44 - k * 4, 1, (px, py, u) => pick(IRON, 0.85 - u * 0.6 - k * 0.02));
  rect(c, 29, 5, 6, 6, metal(0.1));
  ball(c, 32, 4, 3, 3, IRON, 0.1);
  outline(c, "#0b0b10");
  return c;
}

/** The lit pane alone: drawn over the lamp after dark, so that it stays bright when the village dims. */
function lampGlow() {
  const c = canvas(64, 64);
  glass(c, true);
  // The bars of the frame stay dark.
  for (const x of [14, 30, 46]) for (let y = 22; y < 46; y++) for (let k = 0; k < 4; k++) c.cells[y][x + k] = "";
  return c;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

const THINGS = {
  bench: { paint: bench },
  hammock: { paint: hammock },
  campfire: { paint: campfire, frames: 3 },
  blanket: { paint: blanket },
  mailbox: { paint: mailbox },
  bin: { paint: chest },
  scarecrow: { paint: scarecrow },
  board: { paint: board },
  bell: { paint: bell },
  "fence-h": { paint: fenceAcross },
  "fence-v": { paint: fencePost },
  hay: { paint: hay },
  trough: { paint: trough },
  beehive: { paint: beehive },
  barrel: { paint: barrel },
  crate: { paint: crate },
  boat: { paint: boat },
  basket: { paint: basket },
  lamp: { paint: lamp, frames: 2 },
  "lamp-glow": { paint: lampGlow },
};

const out = {};
for (const [key, recipe] of Object.entries(THINGS)) {
  out[key] = { frames: Array.from({ length: recipe.frames ?? 1 }, (_, frame) => recipe.paint(recipe, frame)) };
}
writePictures(out);
