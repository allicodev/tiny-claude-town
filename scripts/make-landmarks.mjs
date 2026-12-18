// Paints the village's landmarks (the windmill and its sails, the silo, the
// four market stalls, the tent, the fountain and the well) and writes them
// as PNG files in src/art/pictures/.
//
//   node scripts/make-landmarks.mjs
//
// They are painted at four picture pixels to each village pixel and lit
// from above and to the left, like the trees, plants and props.
//
// To change one, change its painter and run the script again. Each painter
// builds its landmark from the back forward: the ground shadow, the walls,
// then whatever stands in front of them. The app counts on a few places
// staying where they are; each is marked "KEEP" where it is painted.

import { canvas, clamp, groundShadow, lit, mix, noise, outline, pick, writePictures } from "./lib/paint.mjs";

const WOOD = ["#4a2d1a", "#5f3d23", "#7d5433", "#9a6d42", "#b98a58", "#cfa56c", "#e2bd84"];
const DARK_WOOD = ["#2c1a10", "#402616", "#55331e", "#6b4227", "#825332", "#9a6740", "#b07d52"];
const PALE_WOOD = ["#7a5230", "#946b3d", "#a6753f", "#c99a5b", "#d6ae74", "#e2bd84", "#f0d8a8"];
const IRON = ["#17171f", "#25252f", "#353541", "#484856", "#5f5f70", "#7c7c90", "#a3a3b4"];
const STONE = ["#45423f", "#5e5a57", "#6f6b66", "#84807a", "#96928b", "#a9a59d", "#b9b5ad", "#c9c5bc", "#d6d2ca", "#e6e3dc"];
const PLASTER = ["#8f7f62", "#a39373", "#b8a888", "#c9b996", "#d2c3a3", "#d9ccb0", "#e4d7ba", "#ecdfc4", "#f3e8cf", "#fbf3e0"];
const ROOF = ["#5a1c1c", "#7a2c28", "#8f342f", "#ab423a", "#bd4d43", "#cf5a4e", "#e57a6c", "#f4a090"];
const METAL = ["#565a64", "#6b6f7a", "#7c818a", "#8e939c", "#9ea3ac", "#aeb3bc", "#bec2ca", "#cdd1d8", "#e0e3e8", "#f1f3f6"];
const SAIL = ["#a39373", "#b8a888", "#cdbf9f", "#dcd0b2", "#e9e0c8", "#f2ebd8", "#f9f4e6"];
const WATER = ["#2f6aa3", "#3f7fb8", "#4690cb", "#4c9fde", "#6fb3e6", "#9cc6e8", "#bfe4fa", "#d6f1ff"];
const CANE = ["#7a5a34", "#967346", "#b18c58", "#c9a56e", "#dcbd88", "#ecd4a4"];
const CREAM = ["#b2aa9d", "#c4bbac", "#d1c7b8", "#e8decd", "#fff3e0", "#fffffb"];
const LEAF = ["#1f5a30", "#2f7a3c", "#3f8f4a", "#5cab58", "#86d063"];
const EDGE = "#2b2630";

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

/** A colour made darker (by < 1) or lighter (by > 1). */
function toned(colour, by) {
  return "#" + [1, 3, 5].map((i) => clamp(Math.round(parseInt(colour.slice(i, i + 2), 16) * by), 0, 255).toString(16).padStart(2, "0")).join("") + colour.slice(7);
}

/** Darken what is already painted in a rectangle, as a shadow falling on it. */
function shadow(c, x, y, w, h, by = 0.8) {
  rect(c, x, y, w, h, (px, py) => {
    const under = c.get(px, py);
    return under ? toned(under, by) : null;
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
  const { dir = "h", base = 0.55, bevel = true, grain = 0.22 } = o;
  rect(c, x, y, w, h, (px, py, u, v) => {
    const along = dir === "h" ? px : py;
    const across = dir === "h" ? py : px;
    let value = base - ((dir === "h" ? v : u) - 0.5) * 0.2 + (noise(Math.floor((along + noise(across, 7, seed) * 40) / 9), across, seed) - 0.5) * grain;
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
      const row = Math.floor((py - y) / 2);
      const over = Math.floor((px - x + row * 3) / 3) % 2 === 0;
      c.set(px, py, pick(tones, (over ? 0.72 : 0.36) - (u - 0.4) * 0.3 - v * 0.14 + ((py - y) % 2 ? -0.08 : 0)));
    }
  }
}

/**
 * How bright a round tower or pillar is at `u` across it (-1 at its left
 * edge, 1 at its right): brightest left of the middle, dark towards the
 * right, with a little light thrown back onto the far edge.
 */
const column = (u) => 0.2 + lit(u * 0.97, -0.1) * 1.05 + (u > 0.8 ? (u - 0.8) * 0.7 : 0);

/** How far round a pillar a place `u` across it lies, 0 to 1: what is evenly spaced round it bunches up at the sides. */
const around = (u) => Math.asin(clamp(u, -1, 1)) / Math.PI + 0.5;

const frac = (v) => v - Math.floor(v);

/**
 * The side of a round wall seen from a little above: `top` is the height
 * of the middle of its upper rim, `rx` and `ry` the size of that rim, and
 * it stands `height` tall. `shade` gives a colour from (u across -1 to 1,
 * how far round 0-1, how far down the wall in pixels, x, y).
 */
function drum(c, cx, top, height, rx, ry, shade) {
  for (let dx = -rx; dx <= rx; dx++) {
    const u = dx / rx;
    const bulge = ry * Math.sqrt(1 - u * u);
    for (let y = top; y <= Math.round(top + height + bulge); y++) {
      const colour = shade(u, around(u), y - bulge - top, cx + dx, y);
      if (colour) c.set(cx + dx, y, colour);
    }
  }
}

/** The flat top of a round wall: a ring between an outer and an inner ellipse. `shade` gives a colour from (angle round it, x, y, nx, ny). */
function ring(c, cx, cy, rx, ry, irx, iry, shade) {
  ellipse(c, cx, cy, rx, ry, (x, y, nx, ny) => {
    const ix = (x - cx) / irx;
    const iy = (y - cy) / iry;
    if (ix * ix + iy * iy < 1) return null;
    return shade(Math.atan2(ny, nx), x, y, nx, ny);
  });
}

// ---------------------------------------------------------------------------
// The windmill
// ---------------------------------------------------------------------------

/**
 * The tower: whitewashed stone under a shingled cap. The sails are a
 * picture of their own (see `blades`), drawn over this one.
 * KEEP: the sails turn about (96, 96), on the front of the cap; and the
 * big window's glass begins at (76, 192), where its light is put at night.
 */
function windmill() {
  const c = canvas(192, 352);
  const cx = 96;
  groundShadow(c, 100, 341, 86, 8, 1);
  const halfAt = (y) => mix(43, 77, (y - 112) / 224);

  // The wall: courses of stone that sag towards the middle, as rings round a tower do seen from above.
  for (let y = 112; y <= 338; y++) {
    const half = halfAt(y) + (y >= 158 && y < 165 ? 3 : 0) + (y >= 322 ? 3 : 0);
    for (let dx = -Math.floor(half); dx <= Math.floor(half); dx++) {
      const u = dx / half;
      const yy = y - 5 * (1 - u * u);
      let value = column(u) * 0.8 + 0.08;
      if (y >= 322) {
        // The footing: big grey stones.
        const row = Math.floor((yy - 318) / 9);
        const s = around(u) * 11 + (row % 2) * 0.5;
        value = value * 0.75 + (noise(Math.floor(s), row, 3) - 0.5) * 0.2 + (frac(s) < 0.08 || frac((yy - 318) / 9) < 0.12 ? -0.2 : 0);
        c.set(cx + dx, y, pick(STONE, value));
        continue;
      }
      if (y >= 158 && y < 165) {
        // A band of stone runs round the tower under the cap.
        c.set(cx + dx, y, pick(PLASTER, value + (y === 158 ? 0.12 : y >= 163 ? -0.16 : 0.04)));
        continue;
      }
      const row = Math.floor(yy / 11);
      const fy = frac(yy / 11);
      const s = around(u) * 10 + (row % 2) * 0.5 + noise(row, 1, 2) * 0.3;
      const fs = frac(s);
      const stone = noise(Math.floor(s), row, 4);
      value += (stone - 0.5) * 0.13 + (noise(cx + dx, y, 5) - 0.5) * 0.03;
      if (stone > 0.86) value -= 0.07; // a stone the whitewash has worn off
      if (fy < 0.1 || fs < 0.07) value -= 0.11; // mortar
      else if (fy < 0.2) value += 0.04;
      if (y < 126) value -= (126 - y) * 0.022; // the shade of the cap
      if (y >= 165 && y < 172) value -= (172 - y) * 0.02;
      if (y > 300) value -= (y - 300) * 0.003; // damp near the ground
      c.set(cx + dx, y, pick(PLASTER, value));
    }
  }

  // The cap: a dome of shingles in rows that crowd together towards the top.
  ellipse(c, cx, 104, 58, 62, (x, y, nx, ny) => {
    if (ny > 0) return null;
    const lat = Math.asin(-ny);
    const down = (1 - lat / (Math.PI / 2)) * 8;
    const row = Math.floor(down);
    const fv = frac(down);
    const count = Math.max(3, Math.round(15 * Math.cos((1 - (row + 0.5) / 8) * (Math.PI / 2))));
    const wide = Math.max(1e-3, Math.sqrt(1 - ny * ny));
    const s = around(nx / wide) * count + (row % 2) * 0.5;
    const fu = frac(s);
    let value = 0.14 + lit(nx * 0.95, ny * 0.95) * 0.8 + (noise(Math.floor(s), row, 6) - 0.5) * 0.2;
    if (fv > 0.8) value -= 0.24; // the shingle's lower edge, turned from the light
    else if (fv < 0.14) value -= 0.1; // and the shade it throws on the next
    if (fu < 0.09) value -= 0.14;
    else if (fu < 0.24) value += 0.05;
    return pick(ROOF, value);
  });
  // Its rim, and the shade under the rim.
  for (let y = 102; y < 116; y++) {
    for (let dx = -60; dx <= 60; dx++) {
      const u = dx / 60;
      const lift = Math.round(3 * (1 - u * u));
      c.set(cx + dx, y + lift - 2, pick(ROOF, column(u) * 0.62 + (y < 104 ? 0.16 : y > 112 ? -0.14 : 0) + (noise(dx >> 3, 1, 7) - 0.5) * 0.06));
    }
  }
  // Where the sails' shaft comes out through the cap.
  ellipse(c, cx, 96, 15, 15, (x, y, nx, ny) => pick(DARK_WOOD, 0.3 + lit(nx, ny) * 0.5 - (nx * nx + ny * ny > 0.7 ? 0.15 : 0)));

  // A little shuttered opening high up.
  plank(c, 82, 130, 28, 28, WOOD, 8, { base: 0.42 });
  rect(c, 86, 134, 20, 20, (px, py) => ((py - 134) % 5 === 4 ? DARK_WOOD[3] : (py - 134) % 5 === 0 ? "#1d1210" : "#3d2a22"));
  plank(c, 80, 157, 32, 4, WOOD, 9, { base: 0.66 });
  shadow(c, 82, 161, 30, 3, 0.86);

  // The big window: a stone lintel, a wooden frame, four panes and a sill.
  rect(c, 62, 174, 68, 8, (px, py, u, v) => pick(STONE, 0.78 - u * 0.2 - v * 0.2 + ((px - 62) % 17 === 0 ? -0.25 : 0)));
  plank(c, 66, 182, 60, 64, WOOD, 10, { base: 0.4 });
  plank(c, 70, 186, 52, 56, WOOD, 11, { base: 0.56 });
  const GLASS = ["#4f95c8", "#63aee0", "#7cc4ea", "#93d2f4", "#a9defa", "#d3f0ff"];
  rect(c, 76, 192, 40, 48, (px, py, u, v) => {
    const glint = frac((px + py) / 34) < 0.16 ? 0.26 : frac((px + py) / 34) < 0.24 ? 0.1 : 0;
    return pick(GLASS, 0.58 - v * 0.34 + glint - (py < 195 || px < 78 ? 0.3 : 0));
  });
  rect(c, 94, 192, 4, 48, (px) => (px === 94 ? WOOD[5] : px === 97 ? WOOD[1] : WOOD[3]));
  rect(c, 76, 214, 40, 4, (px, py) => (py === 214 ? WOOD[5] : py === 217 ? WOOD[1] : WOOD[3]));
  shadow(c, 98, 192, 2, 48, 0.78); // the bars' shade on the glass
  shadow(c, 76, 218, 40, 2, 0.78);
  plank(c, 60, 246, 72, 7, WOOD, 12, { base: 0.7 });
  shadow(c, 62, 253, 70, 4, 0.84);

  // The door: stone jambs and lintel, upright boards, strap hinges and a brass knob.
  rect(c, 62, 264, 68, 8, (px, py, u, v) => pick(STONE, 0.8 - u * 0.2 - v * 0.2 + ((px - 62) % 17 === 0 ? -0.25 : 0)));
  rect(c, 62, 272, 8, 66, (px, py, u) => pick(STONE, 0.72 - u * 0.15 + ((py - 272) % 13 === 0 ? -0.25 : 0)));
  rect(c, 122, 272, 8, 66, (px, py, u) => pick(STONE, 0.56 - u * 0.15 + ((py - 272) % 13 === 0 ? -0.25 : 0)));
  for (let i = 0; i < 4; i++) plank(c, 70 + i * 13, 272, 13, 66, WOOD, 13 + i, { dir: "v", base: 0.52 - i * 0.03 });
  shadow(c, 70, 272, 52, 5, 0.66); // the lintel's shade
  shadow(c, 70, 277, 4, 61, 0.8);
  for (const y of [286, 322]) {
    rect(c, 70, y, 34, 4, (px, py) => (py === y ? IRON[5] : py === y + 3 ? IRON[1] : IRON[3]));
    for (const x of [74, 86, 98]) c.set(x, y + 1, IRON[6]);
  }
  ball(c, 112, 308, 3.5, 3.5, ["#8a6a14", "#c49a22", "#f6e27a", "#fff6b8"]);
  // The doorstep.
  rect(c, 56, 336, 80, 7, (px, py, u, v) => pick(STONE, 0.86 - u * 0.25 - (py > 339 ? 0.3 : 0) + (noise(px >> 2, py, 17) - 0.5) * 0.08));
  outline(c, EDGE);
  return c;
}

/**
 * The windmill's four sails at one step of their turning. Eight steps make
 * a quarter turn, and as the four sails are alike the ninth would be the
 * first again.
 * KEEP: they turn about the middle of the picture, (144, 144).
 */
function blades(step) {
  const c = canvas(288, 288);
  const turn = (step / 8) * (Math.PI / 2);
  const LIGHT = [-0.5, -0.86];
  for (let y = 0; y < 288; y++) {
    for (let x = 0; x < 288; x++) {
      const dx = x + 0.5 - 144;
      const dy = y + 0.5 - 144;
      if (dx * dx + dy * dy > 143 * 143) continue;
      for (let k = 0; k < 4; k++) {
        const a = turn + (k * Math.PI) / 2;
        // `u` runs out along the arm from the hub, `v` across it, towards the side the sail is on.
        const u = dx * Math.sin(a) - dy * Math.cos(a);
        const v = dx * Math.cos(a) + dy * Math.sin(a);
        if (u < 0 || u > 141) continue;
        const facing = Math.cos(a) * LIGHT[0] + Math.sin(a) * LIGHT[1]; // how far the sail's side of the arm faces the light
        const along = Math.sin(a) * LIGHT[0] - Math.cos(a) * LIGHT[1];
        if (Math.abs(v) <= 4) {
          // The arm: a squared beam, one edge lit, with iron bands.
          let value = 0.5 + (v / 4) * facing * 0.34 + (noise(Math.floor(u / 7), Math.round(v), 20) - 0.5) * 0.14;
          if (u > 138) value -= 0.2;
          const band = u > 24 && u < 28;
          c.set(x, y, band ? pick(IRON, 0.5 + (v / 4) * facing * 0.3) : pick(WOOD, value));
        } else if (u >= 30 && u <= 136 && v > 4 && v <= 42) {
          const fu = frac(((u - 32) / 102) * 7);
          const fv = frac(((v - 4) / 36) * 3);
          if (u < 32.5 || u > 133.5 || v > 39.5) {
            // The frame round the sail.
            c.set(x, y, pick(WOOD, 0.56 + (u < 32.5 ? -along : u > 133.5 ? along : facing) * 0.2 + (noise(Math.floor(u / 6), Math.floor(v / 6), 24) - 0.5) * 0.12));
          } else {
            // Sailcloth laced over a lattice: it swells between the laths and creases along them.
            let value = 0.62 + Math.sin(fu * Math.PI) * Math.sin(fv * Math.PI) * 0.3 + along * 0.06;
            value += (fu - 0.5) * along * 0.24 + (fv - 0.5) * facing * 0.24;
            value += (noise(Math.floor(((u - 32) / 102) * 7), Math.floor(((v - 4) / 36) * 3), 25) - 0.5) * 0.08;
            if (fu < 0.1 || fv < 0.1) value -= 0.34;
            else if (fu < 0.2 || fv < 0.2) value += 0.06;
            else if (fu > 0.9 || fv > 0.9) value -= 0.1;
            if (v < 6.5) value -= 0.14; // the shade of the arm
            c.set(x, y, pick(SAIL, value));
          }
        } else if (u >= 30 && u <= 96 && v < -4 && v >= -9) {
          // A narrow board on the arm's other side, to lead the sail into the wind.
          c.set(x, y, pick(PALE_WOOD, 0.5 - facing * 0.2 + (v < -7.5 ? -0.15 : 0) + (noise(Math.floor(u / 8), 1, 26) - 0.5) * 0.12));
        }
      }
    }
  }
  // The hub: a wooden boss bound in iron, with the end of the shaft in its middle.
  ellipse(c, 143.5, 143.5, 14, 14, (x, y, nx, ny) => {
    const r = Math.hypot(nx, ny);
    if (r > 0.82) return pick(IRON, 0.25 + lit(nx * 0.9, ny * 0.9) * 0.8);
    if (r < 0.32) return pick(IRON, 0.35 + lit(nx * 2.4, ny * 2.4) * 0.8);
    return pick(WOOD, 0.3 + lit(nx * 0.8, ny * 0.8) * 0.75);
  });
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// The silo
// ---------------------------------------------------------------------------

/** A grain silo: rings of riveted sheet metal under a red dome, with a ladder up its side. */
function silo() {
  const c = canvas(128, 288);
  const cx = 64;
  groundShadow(c, 68, 279, 56, 7, 30);
  // The concrete footing.
  drum(c, cx, 268, 6, 52, 6, (u, round, h, x, y) => pick(STONE, column(u) * 0.8 + (h < 1 ? 0.15 : 0) + (noise(x >> 2, y >> 1, 31) - 0.5) * 0.08));

  // The body. Polished metal: a bright streak left of the middle, and a soft one near the right edge.
  const sheen = (u) => 0.4 + lit(u * 0.97, 0) * 0.75 + (Math.abs(u + 0.42) < 0.09 ? 0.12 : 0) + (u > 0.72 && u < 0.9 ? 0.1 : 0);
  for (let y = 84; y < 270; y++) {
    for (let dx = -47; dx <= 47; dx++) {
      const u = dx / 47;
      const sag = Math.round(3 * (1 - u * u)); // the rings sag towards the middle, seen from above
      const yy = y - sag;
      const level = Math.floor((yy - 84) / 46);
      const fy = (yy - 84) % 46;
      const s = around(u) * 7 + (level % 2) * 0.5;
      let value = sheen(u) + (noise(Math.floor(s), level, 32) - 0.5) * 0.09;
      value += (noise(cx + dx, Math.floor(y / 26), 33) - 0.5) * 0.05; // streaks the rain has left
      const seam = frac(s) * 47 * Math.PI * Math.cos(Math.asin(u)) / 7;
      if (seam < 1) value -= 0.16;
      else if (seam < 2) value += 0.07;
      if (fy >= 0 && fy < 6 && yy >= 84) {
        // A hoop where two rings of sheet meet, with rivets round it.
        value += fy === 0 ? 0.12 : fy >= 5 ? -0.26 : -0.03;
        if ((fy === 2 || fy === 3) && frac(around(u) * 28) < 0.3) value += fy === 2 ? 0.16 : -0.22;
      } else if (fy >= 6 && fy < 9) value -= 0.08; // the hoop's shade
      else if (fy < 20 && noise(cx + dx, level, 34) > 0.78) value -= 0.05 * (1 - (fy - 9) / 11); // rust weeping from the rivets
      if (y < 98) value -= (98 - y) * 0.018; // the shade of the dome
      c.set(cx + dx, y, pick(METAL, value));
    }
  }

  // The door, low down: boards in a frame, with a brace across them.
  plank(c, 42, 212, 40, 58, DARK_WOOD, 35, { dir: "v", base: 0.4 });
  for (let i = 0; i < 4; i++) plank(c, 46 + i * 8, 216, 8, 54, WOOD, 36 + i, { dir: "v", base: 0.55 - i * 0.03 });
  for (const y of [222, 256]) plank(c, 46, y, 32, 6, WOOD, 40 + y, { base: 0.66 });
  line(c, 49, 253, 75, 230, 4.4, (t, dx, dy) => pick(WOOD, 0.6 - dy * 0.08));
  shadow(c, 46, 216, 32, 3, 0.7);
  ball(c, 73, 244, 2.6, 2.6, ["#8a6a14", "#c49a22", "#f6e27a", "#fff6b8"]);

  // The ladder: its shade on the wall first, then the rails and rungs.
  shadow(c, 93, 92, 3, 176, 0.84);
  shadow(c, 107, 92, 3, 176, 0.84);
  for (let y = 98; y < 268; y += 10) shadow(c, 93, y + 2, 14, 2, 0.86);
  for (let y = 96; y < 268; y += 10) rect(c, 90, y, 16, 2, (px, py) => (py === y ? METAL[4] : METAL[0]));
  for (const x of [89, 103]) rect(c, x, 88, 3, 182, (px) => (px === x ? METAL[6] : px === x + 1 ? METAL[2] : METAL[0]));

  // The dome: red sheets that meet at the top, their seams bending round it.
  ellipse(c, cx, 88, 51, 66, (x, y, nx, ny) => {
    if (ny > 0) return null;
    const wide = Math.max(1e-3, Math.sqrt(1 - ny * ny));
    const s = around(nx / wide) * 9;
    let value = 0.14 + lit(nx * 0.95, ny * 0.95) * 0.84 + (noise(Math.floor(s), 1, 41) - 0.5) * 0.04;
    const seam = frac(s) * wide * 18;
    if (ny > -0.93) value += seam < 1 ? -0.24 : seam < 2 ? 0.1 : 0;
    if (Math.hypot(nx + 0.38, ny + 0.62) < 0.1) value += 0.14; // a glint
    return pick(ROOF, value);
  });
  // Its rim.
  for (let dx = -52; dx <= 52; dx++) {
    const u = dx / 52;
    const lift = Math.round(3 * (1 - u * u));
    for (let k = 0; k < 8; k++) c.set(cx + dx, 84 + lift + k - 2, pick(ROOF, column(u) * 0.68 + (k === 0 ? 0.16 : k > 5 ? -0.16 : 0)));
  }
  // The finial: a rod and a ball.
  rod(c, 61, 12, 6, 12, IRON, 42, { grain: 0.04, base: 0.15 });
  ball(c, 63.5, 10, 4.5, 4.5, IRON, 0.25);
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// Market stalls
// ---------------------------------------------------------------------------

/** A slatted crate heaped with round fruit. Goods are given the middle of their place on the counter and the counter's top. */
const fruitCrate = (tones, r = 4) => (c, cx, base) => {
  const spots = r > 3.5 ? [[-9, -17], [0, -18], [9, -17], [-5, -23], [5, -23], [0, -28], [-10, -13], [-3, -13], [4, -13], [10, -13]] : [[-10, -16], [-4, -17], [2, -17], [8, -16], [-7, -21], [-1, -22], [5, -21], [-4, -26], [2, -26], [-1, -30], [-11, -13], [-6, -13], [0, -13], [6, -13], [11, -13]];
  for (const [x, y] of spots) {
    ball(c, cx + x, base + y, r, r, tones);
    c.set(cx + x - 1, base + y - 2, tones[tones.length - 1]);
  }
  plank(c, cx - 14, base - 12, 28, 6, PALE_WOOD, cx, { base: 0.66 });
  plank(c, cx - 14, base - 6, 28, 6, PALE_WOOD, cx + 1, { base: 0.54 });
  for (const x of [-14, 11]) plank(c, cx + x, base - 12, 3, 12, PALE_WOOD, cx + 2, { dir: "v", base: 0.4 });
};

/** Fish laid out on a tray of crushed ice. */
const fishTray = (c, cx, base) => {
  const ICE = ["#9fc3dc", "#c7e4fb", "#e3f3fd", "#ffffff"];
  for (let y = -20; y < -3; y++) {
    const half = 14 - Math.max(0, -14 - y) * 0.8;
    for (let x = -Math.round(half); x <= Math.round(half); x++) c.set(cx + x, base + y, pick(ICE, 0.25 + noise(cx + x, y, 50) * 0.75 - (x > 8 ? 0.2 : 0)));
  }
  plank(c, cx - 15, base - 5, 30, 5, WOOD, cx, { base: 0.6 });
  [[-1, -18, 1], [1, -13, -1], [-1, -8, 1]].forEach(([ox, oy, way]) => {
    const fx = cx + ox;
    const fy = base + oy;
    // The tail, then the body: a dark back, silver sides and a pale belly.
    for (let k = 0; k < 4; k++) rect(c, fx - way * (9 + k) - (way > 0 ? 0 : 0), fy - k, 1, k * 2 + 1, "#5f7f93");
    ellipse(c, fx, fy, 9, 2.6, (x, y, nx, ny) => (ny < -0.4 ? "#6f7f8d" : ny < 0.35 ? ((Math.round(x) + Math.round(y)) % 3 === 0 ? "#8ea6b9" : "#9fb6c9") : "#dfeaf2"));
    c.set(fx + way * 6, fy - 1, "#1c2230");
    c.set(fx + way * 3, fy, "#c7e4fb");
  });
};

/** A basket of bread: round loaves and a couple of long ones standing in it. */
const breadBasket = (c, cx, base) => {
  const BREAD = ["#8a5524", "#a8692c", "#c98a3e", "#d9a066", "#e6b877", "#ffe0a0"];
  for (const [x0, x1] of [[4, 11], [-2, -9]]) {
    line(c, cx + x0, base - 12, cx + x1, base - 28, 5.4, (t, dx, dy) => pick(BREAD, 0.62 - dx * 0.1 - dy * 0.04));
    for (const t of [0.3, 0.55, 0.8]) line(c, cx + mix(x0, x1, t) - 1.5, base - 12 - 16 * t + 1, cx + mix(x0, x1, t) + 1.5, base - 12 - 16 * t - 1, 1, BREAD[5]);
  }
  for (const [x, y] of [[-6, -16], [6, -15], [0, -19]]) {
    ball(c, cx + x, base + y, 7, 5, BREAD, 0.1);
    line(c, cx + x - 3, base + y - 1, cx + x + 2, base + y - 3, 1, BREAD[5]);
  }
  weave(c, cx - 14, base - 12, 28, 12, CANE, 3);
  rod(c, cx - 15, base - 14, 30, 4, CANE, cx, { dir: "h", base: 0.1 });
};

/** A tin bucket of cut flowers. */
const flowerBucket = (tones) => (c, cx, base) => {
  const blooms = [[-10, -22], [-4, -27], [3, -25], [10, -22], [-7, -17], [1, -19], [8, -16], [-1, -30]];
  blooms.forEach(([x, y], i) => line(c, cx + x * 0.35, base - 11, cx + x, base + y + 2, 1.2, LEAF[1 + (i % 3)]));
  for (const [x, y] of [[-8, -13], [6, -13], [-2, -15], [10, -15], [-11, -16]]) ellipse(c, cx + x, base + y, 3, 1.6, (px, py, nx) => LEAF[nx < 0 ? 3 : 2]);
  blooms.forEach(([x, y], i) => {
    ball(c, cx + x, base + y, 3.6, 3.4, tones, 0.12);
    // Petals: notches round the edge, and a heart of another colour.
    for (const [ox, oy] of [[-3, -3], [3, -3], [-3, 3], [3, 3]]) if (i % 2) c.set(cx + x + ox, base + y + oy, "");
    c.set(cx + x, base + y, tones[0]);
    c.set(cx + x - 1, base + y - 1, tones[tones.length - 1]);
  });
  for (let y = -11; y < 0; y++) {
    const half = 9 - Math.round((y + 11) * 0.2);
    for (let x = -half; x <= half; x++) c.set(cx + x, base + y, pick(METAL, column(x / half) * 0.85 + (y === -11 ? 0.2 : y === -8 ? -0.2 : 0)));
  }
};

/** Three jars with cloth tied over their lids, one raised on a block behind. */
const jars = (tones) => (c, cx, base) => {
  const jar = (x, foot) => {
    rect(c, x, foot - 13, 10, 13, (px, py, u, v) => {
      if ((v === 0 || v === 1) && (u === 0 || u === 1)) return null; // rounded shoulders and foot
      return pick(tones, 0.5 - Math.abs(u - 0.28) * 0.75 + (u > 0.8 ? 0.16 : 0) - v * 0.12 + (px === x + 2 ? 0.3 : 0));
    });
    rect(c, x + 3, foot - 8, 5, 4, (px, py) => (py === foot - 6 && px > x + 3 && px < x + 7 ? "#b8a070" : "#fff7e3")); // the label
    rect(c, x, foot - 17, 10, 4, (px, py, u, v) => (v === 0 && (u === 0 || u === 1) ? null : pick(CREAM, 0.75 - u * 0.4 - v * 0.2)));
    rect(c, x, foot - 14, 10, 1, "#a8452f"); // the string round the neck
  };
  plank(c, cx - 6, base - 7, 12, 7, PALE_WOOD, cx, { base: 0.45 });
  jar(cx - 5, base - 7);
  jar(cx - 13, base);
  jar(cx + 3, base);
};

/** A wheel of cheese with a slice cut from it, and the slice lying on top. */
const cheese = (c, cx, base) => {
  const CHEESE = ["#aa8a3b", "#cfa93e", "#f0c040", "#f3dc82", "#ffffa2"];
  const RIND = ["#9d7022", "#b88327", "#d69a2c", "#eab640"];
  plank(c, cx - 15, base - 4, 30, 4, WOOD, cx, { base: 0.62 });
  drum(c, cx, base - 13, 6, 13, 4, (u, round, h) => pick(RIND, column(u) * 0.95 + (h < 1 ? 0.2 : 0)));
  ellipse(c, cx, base - 13, 13, 4, (x, y, nx, ny) => pick(CHEESE, 0.78 - nx * 0.2 + (nx * nx + ny * ny > 0.72 ? -0.2 : 0)));
  // The cut: a notch in the front, showing the paler inside with its holes.
  for (let y = -13; y < -3; y++) for (let x = 2; x < 2 + Math.min(8, (y + 14) * 1.2); x++) c.set(cx + x, base + y, y < -11 ? CHEESE[2] : (x * 5 + y * 3) % 11 === 0 ? CHEESE[1] : CHEESE[4]);
  // The slice on top.
  for (let k = 0; k < 9; k++) rect(c, cx - 9 + k, base - 17 - Math.round(k * 0.7), 1, Math.round(k * 0.7) + 3, k % 4 === 2 ? CHEESE[2] : CHEESE[4]);
  rect(c, cx - 9, base - 15, 10, 2, RIND[2]);
  rect(c, cx, base - 23, 2, 10, RIND[3]);
};

/**
 * A market stall: a counter of boards under a striped awning hung from a
 * beam on two posts, with five lots of goods along the counter and a
 * painted sign on its front.
 * KEEP: the stall's light at night is put at the middle, 32 pixels above
 * the foot of the picture, which is on the sign; the lantern that sheds it
 * hangs from the beam straight above.
 */
function stall(stripe, goods, seed) {
  const c = canvas(192, 192);
  groundShadow(c, 98, 185, 88, 5, seed);
  // The dim space behind the counter; a little of what stands behind shows through it.
  rect(c, 10, 70, 172, 48, (px, py) => (py < 84 ? "#2d1f19b0" : "#3d2a22a0"));
  for (const x of [6, 178]) rod(c, x, 60, 8, 58, WOOD, seed + x);
  goods.forEach((paint, i) => paint(c, 28 + i * 34, 116));
  // The awning's shade on the posts and the goods.
  shadow(c, 0, 70, 192, 12, 0.72);
  shadow(c, 0, 82, 192, 8, 0.86);

  // The counter: its front of upright boards, then the top, standing a little proud.
  for (let i = 0; i < 6; i++) plank(c, 6 + i * 30, 128, 30, 56, PALE_WOOD, seed + 10 + i, { dir: "v", grain: 0.15, base: 0.44 + (noise(i, 1, seed) - 0.5) * 0.1 });
  rect(c, 6, 178, 180, 6, (px, py, u, v) => pick(PALE_WOOD, 0.22 - v * 0.1 + (noise(px >> 3, 1, seed + 3) - 0.5) * 0.1)); // the kickboard
  shadow(c, 6, 128, 180, 3, 0.62);
  shadow(c, 6, 131, 180, 3, 0.82);
  for (let i = 0; i < 6; i++) for (const y of [137, 172]) nail(c, 20 + i * 30, y);
  plank(c, 2, 116, 188, 8, PALE_WOOD, seed + 20, { base: 0.82 });
  plank(c, 2, 124, 188, 4, PALE_WOOD, seed + 21, { base: 0.56 });
  // The goods' shade on the counter top.
  goods.forEach((paint, i) => shadow(c, 16 + i * 34, 116, 28, 2, 0.84));

  // The sign: a cream board on two nails, with a line or two painted on it.
  shadow(c, 78, 142, 42, 26, 0.72);
  rect(c, 76, 140, 40, 24, (px, py, u, v) => (u === 0 || v === 0 ? "#fffdf2" : u === 1 || v === 1 ? "#c9b88a" : pick(["#e6d3a4", "#f3e2b8", "#fff7e3"], 0.75 - v * 0.3 + (noise(px >> 2, py >> 1, seed + 5) - 0.5) * 0.3)));
  for (let row = 0; row < 3; row++) {
    for (let x = 81; x < 111; x++) {
      const word = Math.floor((x - 81) / 3);
      if (noise(word, row, seed + 6) < (row === 2 ? 0.45 : 0.72) && (x - 81) % 3 < 2) rect(c, x, 145 + row * 6, 1, row === 0 ? 3 : 2, row === 0 ? "#7a3a22" : "#5f3d23");
    }
  }
  nail(c, 79, 142);
  nail(c, 111, 142);

  // The awning. Its top slopes down to the front bar; a scalloped skirt hangs from there.
  const cloth = (x) => (Math.floor(x / 16) % 2 === 0 ? stripe : CREAM);
  for (let x = 0; x < 192; x++) {
    const fold = Math.cos((x / 32) * Math.PI * 2 - 0.6) * 0.05 + Math.cos((x / 96) * Math.PI * 2) * 0.03;
    for (let y = 14; y < 56; y++) {
      const v = (y - 14) / 42;
      if ((x < 2 || x > 189) && y < 16) continue; // rounded corners
      let value = 0.88 - v * 0.3 + fold * (0.4 + v * 1.4) + (0.5 - x / 192) * 0.1;
      value -= 0.07 * Math.exp(-(((v - 0.62) / 0.13) ** 2)) * (0.6 + Math.sin(x * 0.11 + seed) * 0.4); // slack in the cloth: it sags a little before the bar
      if (y < 16) value += 0.1;
      if (y >= 52) value += 0.12 - (y - 52) * 0.02; // where it turns over the front bar
      if (x % 16 === 0) value -= 0.08; // the seam between two widths
      if (x < 2 || x > 189) value -= 0.2;
      c.set(x, y, pick(cloth(x), value));
    }
    // The skirt hangs in soft folds, a scallop to each stripe.
    const hang = 66 + Math.round(7 * Math.sqrt(1 - ((x % 16) - 7.5) ** 2 / 72));
    for (let y = 56; y <= hang; y++) {
      let value = 0.5 - (y - 56) * 0.012 + Math.sin(x * 0.39 + 1) * 0.07 + (0.5 - x / 192) * 0.08;
      if (y === 56) value -= 0.2; // the seam it hangs from
      if (y >= hang - 1) value -= 0.16; // the bound edge
      c.set(x, y, pick(cloth(x), value));
    }
  }
  // The beam the awning hangs from, with an iron cap at each end.
  plank(c, 2, 4, 188, 10, WOOD, seed + 30, { base: 0.6 });
  for (const x of [2, 182]) rect(c, x, 4, 8, 10, (px, py, u, v) => pick(IRON, 0.6 - u * 0.2 - v * 0.3));

  // The lantern, hung from the beam behind the skirt.
  rect(c, 95, 70, 2, 5, IRON[2]);
  rect(c, 91, 75, 10, 3, (px, py, u) => pick(IRON, 0.6 - u * 0.4));
  rect(c, 92, 78, 8, 9, (px, py, u, v) => pick(["#e89a28", "#f6c84a", "#f6e27a", "#fff6b8", "#ffffe8"], 0.95 - Math.hypot(u - 0.5, v - 0.55) * 1.5));
  rect(c, 92, 78, 1, 9, IRON[3]);
  rect(c, 99, 78, 1, 9, IRON[1]);
  rect(c, 91, 87, 10, 2, (px, py, u) => pick(IRON, 0.5 - u * 0.4));
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// The tent
// ---------------------------------------------------------------------------

/** A round canvas tent on one pole: seamed panels, an open doorway with its flaps tied back, guy ropes and pegs, a pennant on top. */
function tent() {
  const c = canvas(128, 128);
  const CANVAS = ["#7a6248", "#9c8055", "#b99a62", "#cbb074", "#d9bd82", "#e5cb94", "#efd9a6", "#fbeecb"];
  const RED = ["#8a2a26", "#b84038", "#e15b4f", "#f58a78"];
  const [ax, ay] = [62, 30]; // the top of the pole, where the canvas is gathered
  groundShadow(c, 66, 115, 58, 8, 60);

  // Guy ropes and their pegs, behind the canvas.
  for (const [x0, x1] of [[45, 5], [80, 123]]) {
    line(c, x0, 58, x1, 113, 1.4, (t) => (Math.floor(t * 30) % 2 ? "#c9b48a" : "#a8946c"));
    line(c, x1 + (x1 < 64 ? 3 : -3), 118, x1 + (x1 < 64 ? -1 : 1), 108, 3, (t) => pick(WOOD, 0.75 - t * 0.3));
  }

  const foot = (x) => 109 + 6 * Math.sin(Math.PI * clamp((x - 10) / 106, 0, 1));
  for (let y = ay; y <= 116; y++) {
    const t = (y - ay) / 80;
    for (let x = Math.ceil(ax - 52 * t); x <= ax + 54 * t; x++) {
      if (y > foot(x)) continue;
      const s = (x - ax) / (y - ay + 0.01) / 0.66; // -1 at the left edge, 1 at the right
      const far = Math.hypot(x - ax, y - ay);
      // Each panel faces its own way: the left ones into the light, the right ones away from it.
      let value = 0.7 - s * 0.22 + (s < -0.45 ? 0.06 : s > 0.45 ? -0.12 : 0) - t * 0.06;
      value += (noise(Math.floor((s + 2) * 24), Math.floor(far / 20), 61) - 0.5) * 0.11; // creases running down from the pole
      value += Math.sin(far * 0.21 + s * 3) * 0.025;
      for (const seam of [-0.45, 0.45]) {
        const off = (s - seam) * (y - ay) * 0.66;
        if (Math.abs(off) < 0.7) value -= 0.22;
        else if (off > -2 && off < 0) value += 0.07;
      }
      if (y > foot(x) - 4) value -= y > foot(x) - 1 ? 0.3 : (x + y) % 4 === 0 ? 0.2 : 0.1; // the stitched hem
      if (far < 7) value -= 0.25; // gathered and bound at the top
      c.set(x, y, pick(CANVAS, value));
    }
  }
  // A blue patch sewn on the right-hand side.
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 10; x++) {
      const stitch = (x === 0 || x === 9 || y === 0 || y === 10) && (x + y) % 2 === 0;
      c.set(88 + x + Math.round(y * 0.35), 82 + y, stitch ? "#d6e4ff" : pick(["#33548c", "#4166a1", "#4f7cc4"], 0.7 - x * 0.04 - y * 0.03));
    }
  }

  // The doorway: dark inside, with a bedroll just showing, and a flap rolled back on either side.
  for (let y = 60; y <= 116; y++) {
    const half = (y - 60) * 0.36;
    for (let x = Math.ceil(ax - half - 5); x <= ax + half + 5; x++) {
      if (y > foot(x)) continue;
      const off = Math.abs(x - ax) - half;
      if (off <= 0) {
        const deep = clamp((y - 60) / 56, 0, 1);
        c.set(x, y, y > 104 && x > ax - 2 ? pick(["#4a2f2a", "#7a3a30", "#9c4a3a"], 0.3 + (x - ax) * 0.03 - (y - 104) * 0.02) : pick(["#1c1513", "#2a1f1c", "#3a2c28", "#4a3b36"], 0.12 + deep * 0.62));
      } else if (y > 64) {
        // The rolled flap: round, so light on its upper left and dark underneath.
        const side = x < ax ? 1 : -0.4;
        c.set(x, y, pick(CANVAS, 0.6 + side * 0.18 - (off / 5) * 0.34 + (off < 1 ? -0.28 : 0) + (y % 9 === 0 ? -0.12 : 0)));
      }
    }
  }
  // Ties holding the flaps back.
  for (const x of [48, 76]) rect(c, x, 96, 3, 2, "#8f6548");

  // Pegs at the hem, and the pole with its pennant.
  for (const x of [11, 38, 88, 115]) line(c, x, foot(x) + 5, x + (x < 64 ? -2 : 2), foot(x) - 2, 3, (t) => pick(WOOD, 0.4 + t * 0.4));
  rod(c, 60, 6, 4, 24, WOOD, 62, { grain: 0.1 });
  for (let x = 0; x < 22; x++) {
    const wave = Math.round(Math.sin(x * 0.42) * 1.6);
    const half = Math.round(6 - x * 0.26);
    for (let y = -half; y <= half; y++) c.set(64 + x, 12 + wave + y, pick(RED, 0.72 - (y + half) * 0.05 + Math.cos(x * 0.42) * 0.2));
  }
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------
// The fountain
// ---------------------------------------------------------------------------

/**
 * The fountain at one of its three moments: a carved stone basin, a
 * pillar with a bowl on it, and water that springs from the top, fills
 * the bowl and spills over its rim into the basin. Everything that moves
 * (the falling threads, the drops, the rings on the pool) has come round
 * to where it began after three steps.
 */
function fountain(step) {
  const c = canvas(192, 192);
  const cx = 96;
  const RIM = 128; // the height of the middle of the basin's rim
  const move = step / 3;
  groundShadow(c, 98, 170, 92, 17, 70);

  // The basin's wall: panels cut between pilasters, a moulding at the top and a plinth at the foot.
  drum(c, cx, RIM, 22, 90, 32, (u, round, h, x, y) => {
    if (h < 0) return null;
    const fs = frac(round * 11 + 0.5);
    let value = column(u) * 0.86 + (noise(Math.floor(round * 11 + 0.5), 1, 71) - 0.5) * 0.07 + (noise(x >> 2, y >> 2, 72) - 0.5) * 0.03;
    if (h < 3) value += 0.12;
    else if (h < 5) value -= 0.2;
    else if (h >= 17) value += h < 18 ? 0.14 : h > 20.5 ? -0.2 : 0.02;
    else if (fs > 0.16 && fs < 0.84) value -= fs < 0.24 || h < 7.5 ? 0.24 : fs > 0.78 || h > 15 ? -0.02 : 0.1; // a sunk panel, shaded at its top and left
    else value += 0.05;
    if (h > 12 && noise(x >> 1, 3, 73) > 0.8) value -= 0.06; // damp
    return pick(STONE, value);
  });
  // The rim: a ring of dressed stones.
  ring(c, cx, RIM, 90, 32, 76, 25, (angle, x, y, nx, ny) => {
    const s = (angle / (Math.PI * 2)) * 26;
    let value = 0.8 - nx * 0.14 - ny * 0.05 + (noise(Math.floor(s), 2, 74) - 0.5) * 0.13;
    if (frac(s) < 0.07) value -= 0.2;
    const r = Math.hypot(nx, ny);
    if (r > 0.95) value += ny < 0 ? 0.08 : -0.12;
    return pick(STONE, value);
  });
  // Inside it: the wall at the back, in shade, and the pool.
  ellipse(c, cx, RIM, 76, 25, (x, y, nx, ny) => {
    const wx = (x - cx) / 75;
    const wy = (y - RIM - 6) / 24;
    if (wx * wx + wy * wy > 1) return pick(STONE, 0.34 - nx * 0.1 + (y % 3 === 0 ? -0.05 : 0));
    let value = 0.42 - nx * 0.1 + wy * 0.12;
    if (wx * wx + wy * wy > 0.86 && wy < 0) value -= 0.14; // the wall's shade on the water
    if (Math.hypot((x - cx - 6) / 46, (y - RIM - 12) / 9) < 1) value -= 0.13; // and the bowl's
    // Rings spreading from the pillar.
    const out = Math.hypot((x - cx) / 76, (y - RIM - 8) / 25) * 5 - move;
    if (out > 0.5 && frac(out) < 0.16) value += 0.3 * (1 - Math.min(1, out / 6));
    // Glints that come and go.
    if (noise(x >> 2, y >> 1, 75) > 0.955 && (Math.floor(noise(x >> 2, y >> 1, 76) * 3) + step) % 3 === 0) value += 0.3;
    return pick(WATER, value);
  });

  // The pillar: a foot standing in the pool, a fluted shaft, and the bowl flaring out from it.
  const stone = (shift) => (u, round, h, x, y) => pick(STONE, column(u) * 0.9 + shift + (noise(x >> 1, y >> 1, 77) - 0.5) * 0.06);
  drum(c, cx, RIM + 2, 8, 20, 5, (u, round, h, x, y) => (h < 0 ? null : pick(STONE, column(u) * 0.85 + (h < 2 ? 0.14 : 0))));
  ellipse(c, cx, RIM + 2, 20, 5, (x, y, nx) => pick(STONE, 0.82 - nx * 0.15));
  drum(c, cx, RIM - 4, 5, 15, 4, (u, round, h, x, y) => pick(STONE, column(u) * 0.88 + (h > 3 ? -0.15 : 0.05)));
  for (let y = 84; y < RIM - 2; y++) {
    for (let dx = -11; dx <= 11; dx++) {
      const u = dx / 11.5;
      const flute = frac(around(u) * 7);
      c.set(cx + dx, y, pick(STONE, column(u) * 0.92 + (flute < 0.22 ? -0.13 : flute < 0.4 ? 0.06 : 0) - (y < 96 ? (96 - y) * 0.012 : 0)));
    }
  }
  drum(c, cx, 98, 4, 14, 3, (u, round, h, x, y) => pick(STONE, column(u) * 0.95 + (h < 1 ? 0.12 : h > 3 ? -0.15 : 0)));
  // The bowl's underside curves in to the shaft, in the shade of its own rim.
  for (let y = 58; y < 90; y++) {
    const t = (y - 58) / 32;
    const half = mix(39, 11, Math.pow(t, 0.42));
    for (let dx = -Math.floor(half); dx <= Math.floor(half); dx++) {
      const u = dx / half;
      const rib = frac(around(u) * 9);
      c.set(cx + dx, y + Math.round(6 * (1 - t) * Math.sqrt(1 - u * u)), pick(STONE, column(u) * 0.84 - 0.06 - t * 0.1 + (rib < 0.14 && Math.abs(u) < 0.8 ? -0.1 : 0) + (t < 0.12 ? 0.16 : t < 0.2 ? -0.1 : 0)));
    }
  }
  ring(c, cx, 58, 40, 8, 35, 5.6, (angle, x, y, nx, ny) => pick(STONE, 0.84 - nx * 0.14 + (frac((angle / (Math.PI * 2)) * 14) < 0.1 ? -0.16 : 0)));
  ellipse(c, cx, 58, 35, 5.6, (x, y, nx, ny) => {
    const out = Math.hypot(nx, ny) * 3 - move;
    return pick(WATER, (ny < -0.5 ? 0.3 : 0.56) - nx * 0.1 + (frac(out) < 0.2 ? 0.2 : 0));
  });
  // The spout: a slender stem with a collar, and a bud on top.
  for (let y = 24; y < 58; y++) {
    const half = y > 50 ? 5 + (y - 50) * 0.7 : y > 34 && y < 39 ? 6.5 : 4.5;
    for (let dx = -Math.floor(half); dx <= Math.floor(half); dx++) c.set(cx + dx, y, pick(STONE, column(dx / (half + 0.5)) * 0.95 + (y === 34 || y === 51 ? 0.1 : y === 39 ? -0.15 : 0)));
  }
  ball(c, cx, 20, 7, 7, STONE, 0.22);
  outline(c, EDGE);

  // Water, painted over the outline so that it stays light against the grass.
  const drop = (x, y, colour) => c.set(Math.round(x), Math.round(y), colour);
  // It wells up at the top and arcs out to either side, into the bowl.
  for (const [x, y] of [[0, -9 - (step === 1 ? 2 : 0)], [-1, -8], [1, -8], [0, -7], [-2, -6 + (step === 2 ? 1 : 0)], [2, -6 + (step === 0 ? 1 : 0)], [0, -6]]) drop(cx + x, 20 + y, x === 0 ? "#ffffff" : WATER[7]);
  for (const side of [-1, 1]) {
    for (let i = 0; i <= 60; i++) {
      const t = i / 60;
      const x = cx + side * (3 + 25 * t);
      const y = 13 - 20 * t + 62 * t * t;
      const bead = frac(t * 5 - move) < 0.35;
      drop(x, y, bead ? "#ffffff" : WATER[6]);
      drop(x, y + 1, bead ? WATER[7] : WATER[5]);
      if (bead && t > 0.3) drop(x + side, y + 1, WATER[6]);
    }
    for (let k = 0; k < 3; k++) drop(cx + side * (28 + ((k + step) % 3) * 2), 54 - ((k * 2 + step) % 3) * 2, "#ffffff"); // spray where it lands
  }
  // It spills over the bowl's rim in threads that fall to the pool.
  [-38, -27, -14, 14, 27, 38].forEach((dx, n) => {
    const near = Math.sqrt(1 - (dx / 40) ** 2);
    const from = Math.round(59 + 8 * near);
    const to = Math.round(RIM + 8 + 14 * near);
    const x = cx + dx;
    for (let y = from; y <= to; y++) {
      const fall = frac((y - n * 5) / 15 - move);
      const sway = y > from + 20 && noise(n, Math.floor((y - move * 15) / 9), 78) > 0.7 ? 1 : 0;
      drop(x + sway, y, fall < 0.4 ? "#ffffff" : WATER[7]);
      drop(x + sway + 1, y, fall < 0.4 ? WATER[7] : WATER[5]);
      if (fall > 0.7 || y < from + 6) drop(x + sway - 1, y, WATER[6]);
    }
    // Where a thread lands: foam, rings spreading on the pool, and drops thrown up.
    for (let k = 0; k < 2; k++) {
      const r = 3 + (k + move) * 6;
      for (let a = 0; a < 40; a++) {
        const turn = (a / 40) * Math.PI * 2;
        if (k === 1 && a % 3 === (step + n) % 3) continue; // the outer ring is breaking up
        drop(x + Math.cos(turn) * r * 1.5, to + 1 + Math.sin(turn) * r * 0.5, k === 0 ? WATER[7] : WATER[5]);
      }
    }
    ellipse(c, x + 0.5, to, 3.5, 1.6, "#ffffff");
    for (let k = 0; k < 4; k++) {
      const t = frac(k / 4 + move + n * 0.13);
      const way = (k % 2 ? 1 : -1) * (2.5 + k);
      drop(x + way * t * 1.6, to - 2 - 22 * t * (1 - t) - k, t < 0.7 ? "#ffffff" : WATER[6]);
    }
  });
  return c;
}

// ---------------------------------------------------------------------------
// The well
// ---------------------------------------------------------------------------

/** A stone well under a little tiled roof, with a winch, a rope and a bucket. */
function well() {
  const c = canvas(128, 176);
  const cx = 64;
  const RIM = 132;
  groundShadow(c, 67, 160, 60, 13, 80);

  // The wall: courses of rough stone.
  drum(c, cx, RIM, 15, 62, 20, (u, round, h, x, y) => {
    if (h < 0) return null;
    const row = Math.floor(h / 7.5);
    const s = round * 12 + (row % 2) * 0.5;
    let value = column(u) * 0.84 + (noise(Math.floor(s), row, 81) - 0.5) * 0.24 + (noise(x, y, 82) - 0.5) * 0.06;
    if (frac(s) < 0.09 || frac(h / 7.5) < 0.14) value -= 0.24; // mortar
    else if (frac(h / 7.5) < 0.3) value += 0.06;
    if (h < 2) value -= 0.14; // the shade of the rim stones
    return pick(STONE, value);
  });
  // The rim: flat stones set round the mouth.
  ring(c, cx, RIM, 62, 20, 42, 12, (angle, x, y, nx, ny) => {
    const s = (angle / (Math.PI * 2)) * 16 + 0.3;
    let value = 0.78 - nx * 0.14 + (noise(Math.floor(s), 3, 83) - 0.5) * 0.2 + (noise(x >> 1, y, 84) - 0.5) * 0.06;
    if (frac(s) < 0.06) value -= 0.26;
    if (Math.hypot(nx, ny) > 0.94) value += ny < 0 ? 0.06 : -0.14;
    return pick(STONE, value);
  });
  // Down the mouth: the wall inside, in shade, and dark water with the sky caught in it.
  ellipse(c, cx, RIM, 42, 12, (x, y, nx, ny) => {
    const wx = (x - cx) / 41;
    const wy = (y - RIM - 6) / 11;
    if (wx * wx + wy * wy > 1) return pick(STONE, 0.24 - nx * 0.1 + ((Math.round(x) + 200) % 9 === 0 || Math.round(y) % 4 === 0 ? -0.1 : 0));
    const DEEP = ["#1f3f66", "#2c5480", "#35628f", "#4a7fb0", "#6fa3cf", "#9cc6e8"];
    let value = 0.3 + wy * 0.18 - nx * 0.08;
    if (frac(Math.hypot(wx, wy) * 2.5) < 0.16 && wy > -0.2) value += 0.22;
    if (wy > 0.1 && wx < -0.1 && wx > -0.6 && (Math.round(x) + Math.round(y) * 2) % 7 < 2) value += 0.34;
    return pick(DEEP, value);
  });

  // The posts stand on the rim, with a brace up to the roof beam.
  for (const x of [10, 106]) {
    rod(c, x, 46, 12, 88, WOOD, 85 + x);
    rect(c, x - 2, 130, 16, 5, (px, py, u, v) => pick(WOOD, 0.55 - u * 0.3 - v * 0.2));
    shadow(c, x + 2, 135, 16, 2, 0.8);
  }
  line(c, 22, 76, 38, 54, 4.6, (t, dx, dy) => pick(WOOD, 0.55 - dy * 0.08 - dx * 0.05));
  line(c, 105, 76, 89, 54, 4.6, (t, dx, dy) => pick(WOOD, 0.45 - dy * 0.08 - dx * 0.05));

  // The winch: a roller with the rope wound on it, and an iron crank outside the right-hand post.
  rod(c, 22, 58, 84, 9, DARK_WOOD, 86, { dir: "h", base: 0.12 });
  const ROPE = ["#8f6f48", "#b08a66", "#cfae84", "#e6d9b8"];
  rect(c, 50, 57, 28, 11, (px, py, u, v) => pick(ROPE, (v < 0.15 ? 0.5 : v < 0.45 ? 0.9 : v < 0.75 ? 0.55 : 0.2) + ((px - 50) % 4 === 3 ? -0.3 : 0)));
  rect(c, 118, 60, 6, 4, (px, py, u, v) => pick(IRON, 0.7 - v * 0.4));
  rect(c, 121, 60, 4, 20, (px, py, u) => pick(IRON, 0.7 - u * 0.4));
  rod(c, 119, 78, 9, 5, WOOD, 87, { dir: "h" });
  // The rope, and the bucket hanging over the mouth.
  rect(c, 63, 68, 2, 14, (px, py) => ((py + px) % 3 === 0 ? ROPE[0] : px === 63 ? ROPE[3] : ROPE[1]));
  for (let a = 0; a <= 40; a++) {
    const turn = Math.PI + (a / 40) * Math.PI;
    c.set(Math.round(64 + Math.cos(turn) * 13), Math.round(90 + Math.sin(turn) * 9), a % 9 === 4 ? IRON[6] : IRON[3]);
    c.set(Math.round(64 + Math.cos(turn) * 13), Math.round(91 + Math.sin(turn) * 9), IRON[1]);
  }
  for (let y = 88; y < 111; y++) {
    const t = (y - 88) / 22;
    const half = Math.round(mix(15, 12, t));
    for (let dx = -half; dx <= half; dx++) {
      const u = dx / (half + 0.5);
      const stave = frac(around(u) * 7);
      const hoop = (y >= 92 && y < 95) || (y >= 104 && y < 107);
      c.set(cx + dx, y + Math.round(2 * Math.sqrt(1 - u * u)), hoop ? pick(IRON, column(u) * 0.9 + (y === 92 || y === 104 ? 0.15 : 0)) : pick(WOOD, column(u) * 0.95 + (stave < 0.14 ? -0.2 : 0) + (noise(Math.floor(around(u) * 7), 1, 88) - 0.5) * 0.12));
    }
  }
  ellipse(c, cx, 89, 15, 3, (x, y, nx, ny) => (nx * nx + ny * ny > 0.66 ? pick(WOOD, 0.8 - nx * 0.25) : pick(["#1f3f66", "#35628f", "#6fa3cf"], 0.45 - nx * 0.3 + (ny < -0.2 ? -0.3 : 0))));

  // The roof: the beam under the eaves, five rows of tiles, and the ridge board.
  plank(c, 4, 44, 120, 7, DARK_WOOD, 89, { base: 0.42 });
  for (let y = 4; y < 47; y++) {
    const half = mix(50, 64, (y - 4) / 42);
    for (let x = Math.ceil(cx - half); x < cx + half; x++) {
      const row = Math.floor((y - 4) / 8.6);
      const fv = frac((y - 4) / 8.6);
      const s = ((x - cx) / half * 0.5 + 0.5) * 11 + (row % 2) * 0.5;
      const fu = frac(s);
      let value = 0.68 - (x / 128 - 0.5) * 0.26 - row * 0.02 + (noise(Math.floor(s), row, 90) - 0.5) * 0.24;
      if (fv > 0.78) value -= 0.2; // the tile's lower edge
      else if (fv < 0.16) value -= row === 0 ? 0 : 0.12; // the shade of the row above
      else if (fv < 0.34) value += 0.06;
      if (fu < 0.09) value -= 0.18;
      else if (fu > 0.86 && fv > 0.6) value -= 0.08; // rounded corners
      if (y >= 45) value -= 0.2;
      c.set(x, y, pick(ROOF, value));
    }
  }
  plank(c, 12, 0, 104, 6, DARK_WOOD, 91, { base: 0.62 });
  shadow(c, 6, 51, 116, 4, 0.74); // the roof's shade on the posts
  outline(c, EDGE);
  return c;
}

// ---------------------------------------------------------------------------

const RED_CLOTH = ["#8a352f", "#9e4037", "#b84b41", "#e15b4f", "#fc6658", "#ff8a78"];
const BLUE_CLOTH = ["#2d4873", "#375789", "#4166a1", "#4f7cc4", "#588bdc", "#7ea6ea"];
const GREEN_CLOTH = ["#2c5a3c", "#376e4a", "#418157", "#4f9d6a", "#58b077", "#7cc795"];
const GOLD_CLOTH = ["#835c1b", "#9d7022", "#b88327", "#e0a030", "#fbb336", "#ffce6a"];

const ORANGE = ["#a8500f", "#d9731a", "#f29a2e", "#ffc03a", "#ffe08a"];
const APPLE = ["#7d1420", "#9e2b30", "#e23d44", "#ff4c55", "#ffb0a0"];
const LIME = ["#2f6a2a", "#51863a", "#74c053", "#91f068", "#d2ffb0"];
const LEMON = ["#a8922a", "#ac9e55", "#f6e27a", "#ffff98", "#ffffd8"];
const PLUM = ["#4a3a78", "#8270a5", "#b9a0ec", "#e7c8ff", "#f6e8ff"];

const pictures = {
  windmill: { frames: [windmill()] },
  "windmill-blades": { frames: Array.from({ length: 8 }, (_, step) => blades(step)) },
  silo: { frames: [silo()] },
  stall: { frames: [stall(RED_CLOTH, [fruitCrate(ORANGE), fruitCrate(APPLE), fruitCrate(LIME), fruitCrate(LEMON), fruitCrate(PLUM, 3)], 100)] },
  "stall-b": { frames: [stall(BLUE_CLOTH, [fishTray, breadBasket, fishTray, breadBasket, breadBasket], 110)] },
  "stall-c": {
    frames: [
      stall(
        GREEN_CLOTH,
        [
          flowerBucket(["#c9608a", "#f4a6c0", "#ffd0f0", "#fff0fa"]),
          flowerBucket(["#c49a22", "#f6e27a", "#ffff98", "#ffffd8"]),
          flowerBucket(["#6a56a0", "#b9a0ec", "#e7c8ff", "#f6e8ff"]),
          flowerBucket(["#b8b0a0", "#e8e4d8", "#ffffff", "#ffffff"]),
          flowerBucket(["#8a1c24", "#e23d44", "#ff4c55", "#ff9a90"]),
        ],
        120,
      ),
    ],
  },
  "stall-d": {
    frames: [
      stall(
        GOLD_CLOTH,
        [jars(["#a8641a", "#d9921e", "#f0c040", "#fff050", "#ffffa2"]), cheese, jars(["#8a3a22", "#c4704a", "#f58c5c", "#ffb48a", "#ffe0c8"]), jars(["#a8641a", "#d9921e", "#f0c040", "#fff050", "#ffffa2"]), cheese],
        130,
      ),
    ],
  },
  tent: { frames: [tent()] },
  fountain: { frames: [0, 1, 2].map(fountain) },
  well: { frames: [well()] },
};
writePictures(pictures);
