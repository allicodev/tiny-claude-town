// Paints the small things that grow or lie on the ground (bushes, flowers,
// reeds, lily pads, tall grass, rocks, stumps and logs) and writes them as
// PNG files in src/art/pictures/.
//
//   node scripts/make-plants.mjs
//
// They are painted at four picture pixels to each village pixel, like the
// trees, and lit the same way: from above and to the left.
//
// To change one, change its painter or its entry in the list at the bottom
// and run the script again.

import { GRASS, barkTone, canvas, clamp, clustersOn, foliage, grass, groundShadow, limb, lit, mix, noise, outline, patch, pick, writePictures } from "./lib/paint.mjs";

const BARK = ["#24160f", "#372116", "#4b2e1d", "#623e27", "#7b5232", "#966a40", "#b28654"];
/** Cut wood, from the dark of a crack to the pale face of a fresh cut. */
const WOOD = ["#6e4a28", "#8a6238", "#a67c48", "#c29a5e", "#d9b87a", "#ecd49a"];
const MOSS = ["#2f5a26", "#3f6a2c", "#5c8a3a", "#84ad4e", "#a8c868"];
const STEM = ["#255a2c", "#2f6b33", "#3f8a3d", "#5aa648", "#7cc25a"];

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

/**
 * A blade of grass or a reed leaf: from its foot at (x, y) up `tall`
 * pixels, its tip leaning `lean` pixels sideways, `wide` at the foot and
 * narrowing to a point. Lit on its left edge, brighter towards the tip.
 */
function blade(c, x, y, tall, lean, wide, tones, shade = 0) {
  y = Math.round(y);
  tall = Math.round(tall);
  for (let k = 0; k < tall; k++) {
    const t = k / tall;
    const mid = x + lean * t * t;
    const half = (wide * Math.pow(1 - t, 0.6)) / 2;
    const left = Math.round(mid - half);
    const right = Math.max(left, Math.round(mid + half) - 1);
    for (let px = left; px <= right; px++) {
      const across = right === left ? 0.3 : (px - left) / (right - left);
      c.set(px, y - k, pick(tones, 0.4 + t * 0.38 - across * 0.34 + shade));
    }
  }
}

/** A thin stalk, two pixels wide, from (x0, y0) to (x1, y1), bowed sideways by `bend`. */
function stalk(c, x0, y0, x1, y1, tones, bend = 0) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = Math.round(mix(x0, x1, t) + bend * Math.sin(t * Math.PI));
    const y = Math.round(mix(y0, y1, t));
    c.set(x, y, tones[3]);
    c.set(x + 1, y, tones[1]);
  }
}

/**
 * A petal or a small leaf: from (cx, cy) out `long` pixels in the direction
 * `turn`, `wide` across at its widest. `squash` below 1 flattens a ring of
 * petals, as if the flower faced a little upward.
 */
function petal(c, cx, cy, turn, long, wide, tones, squash = 1, shade = 0) {
  const ax = Math.cos(turn);
  const ay = Math.sin(turn);
  for (let dy = -long; dy <= long; dy++) {
    for (let dx = -long; dx <= long; dx++) {
      const yy = dy / squash;
      const along = dx * ax + yy * ay;
      const off = -dx * ay + yy * ax;
      if (along < 0 || along > long) continue;
      const half = (wide / 2) * Math.pow(Math.sin((along / long) * Math.PI * 0.9 + 0.2), 0.7);
      if (Math.abs(off) > half) continue;
      // Brighter on the side of the petal turned to the light, and towards its tip.
      const toLight = (-ay * off * -0.42 + ax * off * -0.72) / Math.max(1, half);
      const value = 0.56 + shade + toLight * 0.24 + (along / long) * 0.2 - ay * 0.12;
      c.set(Math.round(cx + dx), Math.round(cy + dy), pick(tones, value));
    }
  }
}

/** A ball or a dome, rx by ry, lit from above-left. */
function ball(c, cx, cy, rx, ry, tones, shade = 0) {
  for (let dy = -Math.ceil(ry); dy <= Math.ceil(ry); dy++) {
    for (let dx = -Math.ceil(rx); dx <= Math.ceil(rx); dx++) {
      const nx = dx / rx;
      const ny = dy / ry;
      if (nx * nx + ny * ny > 1) continue;
      c.set(Math.round(cx + dx), Math.round(cy + dy), pick(tones, 0.12 + lit(nx * 0.92, ny * 0.92) * 0.95 + shade));
    }
  }
}

/** The cut end of a trunk or log, seen at a slant: growth rings, a crack, and the bark round its edge. */
function cutFace(c, cx, cy, rx, ry, rings, seed, crack = [1, 0.35]) {
  for (let dy = -ry; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const d = Math.hypot(dx / rx, dy / ry);
      if (d > 1) continue;
      const x = cx + dx;
      const y = cy + dy;
      if (d > 0.84) {
        // The ring of bark: lit where it faces the light.
        c.set(x, y, BARK[dx / rx + dy / ry < -0.3 ? 5 : dx / rx + dy / ry < 0.5 ? 3 : 2]);
        continue;
      }
      // Rings are a little uneven, as if the tree grew faster on one side.
      const wobble = (noise(Math.floor((Math.atan2(dy / ry, dx / rx) + Math.PI) * 1.6), 0, seed) - 0.5) * 0.35;
      const ring = (d * rings + wobble + 8) % 1;
      let value = 0.66 - (dx / rx) * 0.1 - (dy / ry) * 0.1 + (ring < 0.3 ? -0.2 : 0) + (noise(x, y, seed + 2) - 0.5) * 0.1;
      if (d < 0.14) value -= 0.22; // the heart of the wood
      // A crack runs out from the heart.
      const run = dx * crack[0] + dy * crack[1];
      if (run > 0 && d < 0.8 && Math.abs(dy * crack[0] - dx * crack[1]) < 0.7) value -= 0.4;
      c.set(x, y, pick(WOOD, value));
    }
  }
}

// ---------------------------------------------------------------------------
// Bushes
// ---------------------------------------------------------------------------

/** A bush: a low mound of leaf clusters, built like the crown of a tree. With `berries`, hung with fruit. */
function bush(r) {
  const c = canvas(64, 64);
  const span = { top: Math.min(...r.masses.map(([, y, m]) => y - m)), bottom: Math.max(...r.masses.map(([, y, m]) => y + m)) };
  const look = { leaf: [4, 3], cast: 5, ...span };
  groundShadow(c, 34, 57, 26, 5, r.seed);
  foliage(c, clustersOn(r.masses, r.seed + 100, { per: 95, size: [6, 9] }), r.leaves, { ...look, seed: r.seed + 100, shift: -0.2, gloom: 0.16 });
  // A few stems show in the gaps.
  for (const [x, lean] of [[26, -5], [33, 1], [40, 6]]) limb(c, x, 57, x + lean, 38, 2.6, 1.4, BARK, r.seed + x, { dark: 1.5, within: true });
  foliage(c, clustersOn(r.masses, r.seed + 200, { per: 72, size: [4.5, 7.5] }), r.leaves, { ...look, seed: r.seed + 200, gloom: 0.22 });
  for (const [x, y] of r.berries ?? []) {
    ball(c, x, y, 2.5, 2.5, r.berryTones);
    c.set(x - 1, y - 1, r.berryTones[r.berryTones.length - 1]);
  }
  outline(c, r.outline);
  grass(c, 32, 53, 22, r.seed);
  return c;
}

// ---------------------------------------------------------------------------
// Flowers
// ---------------------------------------------------------------------------

/** A daisy: a ring of petals round a domed middle. */
function daisy(c, x, y, r, f) {
  // Every other petal lies a little under its neighbours, in their shade.
  for (const under of [1, 0]) for (let i = under; i < 12; i += 2) petal(c, x, y, (i / 12) * Math.PI * 2 + 0.2, r, r * 0.46, f.petals, 0.82, under ? -0.2 : 0.04);
  ball(c, x, y, r * 0.36, r * 0.3, f.heart);
}

/** A tulip: a cup of three pointed petals, the middle one nearest. */
function tulip(c, x, y, wide, tall, f) {
  for (let dy = 0; dy < tall; dy++) {
    const t = dy / (tall - 1); // 0 at the tips, 1 where it meets the stalk
    const half = (wide / 2) * (t < 0.2 ? 0.8 + t : t < 0.62 ? 1 : Math.sqrt(Math.max(0, 1 - Math.pow((t - 0.62) / 0.4, 2))));
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      if (Math.abs(dx) > half) continue;
      // Three tips with dips between them.
      if (dy < Math.round(2.6 * (1 - Math.abs(Math.cos((dx / wide) * Math.PI * 3))))) continue;
      const seam = Math.abs(Math.abs(dx) - wide / 6) < 0.6 && t < 0.75;
      const value = 0.58 - (dx / wide) * 0.7 - t * 0.26 + (Math.abs(dx) < wide / 6 ? 0.12 : 0) - (seam ? 0.24 : 0);
      c.set(x + dx, y - tall + 1 + dy, pick(f.petals, value));
    }
  }
}

/** A spike of lavender: whorls of small florets up a stalk, coming to a point. */
function lavender(c, x, top, tall, f, seed) {
  for (let k = 0; k < tall; k++) {
    const t = k / tall; // 0 at the tip
    const whorl = k % 4 === 3 ? 0.9 : 0; // the stalk shows between whorls
    const half = 0.9 + 2.5 * Math.sin(t * Math.PI * 0.8 + 0.3) - whorl;
    for (let dx = -Math.ceil(half); dx <= Math.ceil(half); dx++) {
      if (Math.abs(dx) > half) continue;
      const value = 0.58 - (dx / 3.4) * 0.3 + (noise(x + dx, top + (k >> 1), seed) - 0.5) * 0.55 - t * 0.08 - (k % 4 === 0 ? 0.1 : 0);
      c.set(x + dx, top + k, pick(f.petals, value));
    }
  }
}

/** A clump of three or four flowers of one kind, with their stalks and leaves, in a little grass. */
function flowers(r) {
  const c = canvas(64, 64);
  const foot = 59;
  groundShadow(c, 33, foot, 19, 3, r.seed);
  // Grass behind the stalks.
  for (let i = 0; i < 9; i++) blade(c, 14 + i * 4.5 + noise(i, 1, r.seed) * 3, foot + 1, 7 + noise(i, 2, r.seed) * 9, (noise(i, 3, r.seed) - 0.5) * 5, 2.4, GRASS, -0.1);
  r.blooms.forEach(([x, y, from, bend], i) => {
    const neck = r.kind === "lavender" ? y + r.tall - 2 : y + (r.kind === "tulip" ? 0 : 2);
    stalk(c, from, foot, x, neck, STEM, bend);
    // Two leaves low on the stalk, one each side.
    for (const side of [-1, 1]) {
      const up = 0.16 + noise(i, side + 5, r.seed) * 0.2;
      const lx = mix(from, x, up) + bend * Math.sin(up * Math.PI);
      const ly = mix(foot, neck, up);
      if (r.kind === "tulip") blade(c, lx + side, ly + 4, 15 + noise(i, side, r.seed) * 5, side * 6, 3.6, STEM, side < 0 ? 0.08 : -0.06);
      else petal(c, lx + (side > 0 ? 1 : 0), ly, -Math.PI / 2 + side * (0.75 + noise(i, side, r.seed) * 0.4), r.kind === "lavender" ? 10 : 8, r.kind === "lavender" ? 2.4 : 4.4, STEM, 1, side < 0 ? 0.05 : -0.1);
    }
  });
  r.blooms.forEach(([x, y], i) => {
    if (r.kind === "daisy") daisy(c, x, y, 7 + (i % 2), r);
    else if (r.kind === "tulip") tulip(c, x, y, 11, 13, r);
    else lavender(c, x, y, r.tall - (i % 2) * 3, r, r.seed + i);
  });
  // A few blades in front.
  for (let i = 0; i < 6; i++) blade(c, 17 + i * 6 + noise(i, 4, r.seed) * 3, foot + 2, 5 + noise(i, 5, r.seed) * 6, (noise(i, 6, r.seed) - 0.5) * 4, 2.2, GRASS, 0.08);
  return c;
}

// ---------------------------------------------------------------------------
// Grass, reeds and lilies
// ---------------------------------------------------------------------------

const TALL_GRASS = ["#3f8a3d", "#4f9e45", "#57a040", "#66b04a", "#86d063", "#9bdc74"];

/** A tuft of long grass, some of it gone to seed. */
function tallgrass(r) {
  const c = canvas(64, 64);
  const foot = 60;
  // Far blades first, then nearer and lighter ones over them.
  for (const [count, shade, tallest] of [[16, -0.2, 40], [16, -0.04, 34], [12, 0.1, 24]]) {
    for (let i = 0; i < count; i++) {
      const id = i + count * 31 + shade * 100;
      const x = 9 + noise(id, 1, r.seed) * 46;
      const tall = tallest * (0.45 + noise(id, 2, r.seed) * 0.55);
      const lean = (noise(id, 3, r.seed) - 0.5) * tall * 0.6 + (x - 32) * 0.12;
      blade(c, x, foot - noise(id, 4, r.seed) * 3, tall, lean, 2.6 + noise(id, 5, r.seed) * 1.4, TALL_GRASS, shade);
      // A seed head on some of the tallest: pale grains up both sides of the tip.
      if (tall > 30 && noise(id, 6, r.seed) > 0.45) {
        for (let k = 0; k < 8; k++) {
          const t = (tall - 1 - k) / tall;
          const sx = Math.round(x + lean * t * t);
          const sy = Math.round(foot - (tall - 1 - k));
          c.set(sx + (k % 2 ? 1 : -1), sy, k % 3 ? "#d6dc8e" : "#b9bf6c");
          c.set(sx, sy, "#e9eeae");
        }
      }
    }
  }
  return c;
}

const REED = ["#1f4d2b", "#2c6a33", "#3d873d", "#58a34a", "#7dbd5c", "#a3d274"];
const CATTAIL = ["#2e1b11", "#47291a", "#633c22", "#7f522d", "#9c6d3c", "#b88c54"];

/** A stand of reeds with three cattails. */
function reeds(r) {
  const c = canvas(64, 96);
  const foot = 91;
  groundShadow(c, 33, foot, 25, 4, r.seed);
  const leaves = (count, shade, tallest, id0) => {
    for (let i = 0; i < count; i++) {
      const id = id0 + i;
      const x = 10 + ((i + noise(id, 1, r.seed) * 0.8) / count) * 44;
      const tall = tallest * (0.55 + noise(id, 2, r.seed) * 0.45);
      const lean = (noise(id, 3, r.seed) - 0.5) * 16 + (x - 32) * 0.3;
      blade(c, x, foot + 1, tall, lean, 3.4 + noise(id, 5, r.seed) * 1.6, REED, shade);
    }
  };
  leaves(13, -0.22, 74, 0);
  // Cattails: a brown velvet head on a tall stalk, with a bare spike above it.
  for (const [x, top, tall, from] of r.cattails) {
    stalk(c, from, foot, x, top + tall, REED, (x - from) * 0.3);
    for (let k = -7; k < 0; k++) c.set(x, top + k, REED[k < -4 ? 4 : 3]);
    for (let k = 0; k < tall; k++) {
      const end = Math.min(k, tall - 1 - k);
      const half = end === 0 ? 1.5 : end === 1 ? 2.5 : 3;
      for (let dx = -3; dx <= 3; dx++) {
        if (Math.abs(dx) > half) continue;
        const across = (dx + 3) / 6;
        const value = (across < 0.2 ? 0.55 : across < 0.45 ? 0.8 : across < 0.7 ? 0.5 : 0.22) + (noise(x + dx, top + k, r.seed + 9) - 0.5) * 0.3;
        c.set(x + dx, top + k, pick(CATTAIL, value));
      }
    }
  }
  leaves(13, -0.04, 62, 100);
  leaves(10, 0.12, 40, 200);
  return c;
}

const PAD = ["#174a34", "#1f5c3b", "#2c7444", "#3d8f4e", "#56a85c", "#7cc272"];
const LILY = ["#d98aa8", "#f0a8c0", "#fbc8d8", "#ffe4ec", "#ffffff"];

/** A lily pad with its notch and veins, at (cx, cy). */
function pad(c, cx, cy, rx, ry, notch, seed) {
  for (let dy = -ry; dy <= ry + 1; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const turn = Math.atan2(dy / ry, dx / rx);
      const d = Math.hypot(dx / rx, dy / ry);
      // The edge is a little wavy.
      const reach = 1 + Math.sin(turn * 7 + seed) * 0.035;
      let gap = Math.abs(turn - notch);
      if (gap > Math.PI) gap = Math.PI * 2 - gap;
      const cut = gap < 0.2 * (0.25 + d) && d > 0.12;
      if (d > reach || cut) {
        // The pad's thickness shows as a dark line along its near edge.
        const above = Math.hypot(dx / rx, (dy - 1) / ry);
        if (dy > 0 && above <= reach && !cut) c.set(cx + dx, cy + dy, PAD[0]);
        continue;
      }
      const vein = Math.abs(((turn - notch) / (Math.PI * 2)) * 9 - Math.round(((turn - notch) / (Math.PI * 2)) * 9)) < 0.07 && d > 0.15;
      let value = 0.52 - (dx / rx) * 0.16 - (dy / ry) * 0.2 + (noise(cx + dx, cy + dy, seed) - 0.5) * 0.1;
      if (vein) value += 0.17;
      if (d > 0.86) value += 0.14; // the rim turns up and catches the light
      if (gap < 0.34 * (0.25 + d) && d > 0.12) value -= 0.14; // into the notch
      c.set(cx + dx, cy + dy, pick(PAD, value));
    }
  }
}

/** Lily pads on the water, one in flower. `frame` moves the rings on the water round them. */
function lily(r, frame) {
  const c = canvas(64, 64);
  // Rings on the water, wider and fainter from one frame to the next.
  const grow = 1.1 + frame * 0.09;
  for (let i = 0; i < 400; i++) {
    const turn = (i / 400) * Math.PI * 2;
    if (noise(Math.floor(i / 16), frame, r.seed) < 0.45) continue;
    c.set(Math.round(31 + Math.cos(turn) * 23 * grow), Math.round(41 + Math.sin(turn) * 12.5 * grow), frame === 2 ? "#ffffff38" : "#ffffff5c");
  }
  pad(c, 47, 27, 9, 5, 2.4, r.seed + 1);
  pad(c, 31, 41, 22, 12, 0.5, r.seed);
  // The flower: a ring of outer petals, a ring of inner ones standing up, a golden heart.
  const [fx, fy] = [26, 36];
  for (let i = 0; i < 9; i++) petal(c, fx, fy, (i / 9) * Math.PI * 2 + 0.35, 10, 5, LILY, 0.62, -0.12);
  for (let i = 0; i < 7; i++) petal(c, fx, fy - 1, (i / 7) * Math.PI * 2, 6.5, 3.8, LILY, 0.7, 0.14);
  ball(c, fx, fy - 2, 2.4, 1.8, ["#c9871f", "#f0b429", "#ffd95e", "#fff0a8"]);
  return c;
}

// ---------------------------------------------------------------------------
// Rocks, stumps and logs
// ---------------------------------------------------------------------------

const STONE = ["#2c2d38", "#42434d", "#595a62", "#727378", "#8c8d8e", "#a6a6a2", "#c0bfb6", "#dbd8c9"];

/**
 * A boulder: a few rounded lumps run together, broken into flat faces that
 * each catch the light a little differently, with cracks between the faces
 * and moss on the top.
 */
function rock(r) {
  const c = canvas(64, 64);
  const base = 56;
  groundShadow(c, 35, 56, 26, 5, r.seed);
  for (let y = 0; y <= base; y++) {
    for (let x = 0; x < 64; x++) {
      if (y > base - (noise(x >> 2, 0, r.seed) > 0.5 ? 0 : 1)) continue;
      let height = 0;
      let facing = null;
      r.lumps.forEach(([lx, ly, rx, ry], i) => {
        const dx = (x - lx) / rx;
        const dy = (y - ly) / ry;
        // The outline is cut in straight-ish stretches, not a smooth curve.
        const reach = 1 + (noise(Math.floor((Math.atan2(dy, dx) + Math.PI) * 2.2), i, r.seed) - 0.5) * 0.16;
        const h = reach - Math.hypot(dx, dy);
        if (h > height) {
          height = h;
          facing = [dx / reach, dy / reach];
        }
      });
      if (!facing) continue;
      // Each face is tilted its own way.
      const face = patch(x, y, 12, 10, r.seed);
      let nx = facing[0] * 0.8 + (face.rand - 0.5) * 0.7;
      let ny = facing[1] * 0.8 + (noise(Math.floor(face.rand * 9973), 1, r.seed) - 0.5) * 0.6;
      const length = Math.hypot(nx, ny);
      if (length > 0.98) {
        nx *= 0.98 / length;
        ny *= 0.98 / length;
      }
      let value = 0.1 + lit(nx, ny) * 0.92 + (noise(x, y, r.seed + 3) - 0.5) * 0.09;
      if (face.edge < 0.07) value -= 0.16; // a crack
      else if (face.edge < 0.17 && face.dx + face.dy < 0) value += 0.07; // the lit lip of a face
      if (y > base - 7) value -= (y - (base - 7)) * 0.03; // darker where it meets the ground
      let colour = pick(STONE, value);
      if (ny < -0.22 && nx < 0.45) {
        const moss = patch(x, y, 8, 6, r.seed + 9);
        if (moss.rand > 0.56 && moss.edge > 0.12) colour = pick(MOSS, 0.2 + lit(nx, ny) * 0.75 + (noise(x, y, r.seed + 4) - 0.5) * 0.3);
      }
      c.set(x, y, colour);
    }
  }
  outline(c, "#1d1e27");
  grass(c, 32, 53, 26, r.seed);
  return c;
}

/** A tree stump: roots, bark, the rings of its cut top, moss, and a toadstool at its side. */
function stump(r) {
  const c = canvas(64, 64);
  const [cx, cy, rx, ry, base] = [33, 30, 15, 6, 55];
  groundShadow(c, 36, 56, 26, 5, r.seed);
  for (const [dx, dy, wide] of [[-23, 2, 7], [22, 3, 7], [-9, 5, 6], [11, 5, 6]]) {
    limb(c, cx + Math.sign(dx) * 8, base - 6, cx + dx, base + dy, wide, 2, BARK, r.seed + 7, { bend: Math.sign(dx) * -2, dark: 0.5 });
  }
  for (let y = cy; y <= base; y++) {
    const up = (base - y) / (base - cy);
    const half = rx + (up < 0.4 ? Math.pow((0.4 - up) / 0.4, 1.6) * 6 : 0);
    const left = Math.round(cx - half);
    const right = Math.round(cx + half) - 1;
    for (let x = left; x <= right; x++) {
      const across = (x - left) / (right - left);
      if (base - y < Math.abs(Math.sin(across * Math.PI * 3.5 + 0.4)) * 3.5 - 0.8) continue; // the foot dips between the roots
      let tone = barkTone(x, y, across, r.seed, [6, 13]);
      // Shade just under the rim of the cut.
      const rim = cy + ry * Math.sqrt(Math.max(0, 1 - Math.pow((x - cx) / rx, 2)));
      if (y < rim + 3) tone -= 1.3;
      if (up < 0.14 && Math.abs(Math.sin(across * Math.PI * 3.5 + 0.4)) > 0.9) tone -= 1.5;
      c.set(x, y, BARK[clamp(Math.round(tone), 0, BARK.length - 1)]);
    }
  }
  cutFace(c, cx, cy, rx, ry, 4.5, r.seed);
  // Moss creeping over the edge of the cut and down the lit side.
  for (let y = cy - ry; y < base - 6; y++) {
    for (let x = cx - rx - 2; x < cx + 2; x++) {
      if (!c.get(x, y) || Math.hypot((x - cx) / rx, (y - cy) / ry) < 0.72) continue;
      const moss = patch(x, y, 8, 7, r.seed + 60);
      if (moss.rand > 0.5 + (y - cy) * 0.012 && moss.edge > 0.14) c.set(x, y, pick(MOSS, 0.75 - (x - cx + rx) / (rx * 2.2) + (noise(x, y, r.seed + 61) - 0.5) * 0.3 - (y - cy) * 0.012));
    }
  }
  // The toadstool: a pale stem and a red cap with white spots.
  const [mx, my] = [9, 46];
  for (let k = 0; k < 7; k++) {
    c.set(mx, my + k, "#f4ead2");
    c.set(mx + 1, my + k, "#fffaf0");
    c.set(mx + 2, my + k, "#d8c9a8");
  }
  for (let dy = -5; dy <= 0; dy++) {
    for (let dx = -6; dx <= 6; dx++) {
      if ((dx * dx) / 42 + (dy * dy) / 26 > 1) continue;
      c.set(mx + 1 + dx, my + dy, pick(["#7d1420", "#a81f28", "#cf3232", "#ea5548", "#f98a72"], 0.1 + lit((dx / 6.5) * 0.9, (dy / 5) * 0.9 - 0.2) * 0.95));
    }
  }
  for (const [dx, dy] of [[-3, -2], [2, -3], [4, -1], [-1, -4]]) c.set(mx + 1 + dx, my + dy, "#fff6ea");
  for (let dx = -5; dx <= 5; dx++) c.set(mx + 1 + dx, my + 1, Math.abs(dx) > 1 ? "#e8d9bb" : "#f4ead2"); // the gills under the cap
  outline(c, "#1c110b");
  grass(c, 33, 53, 26, r.seed);
  return c;
}

/** A log lying on its side, its cut end towards us on the left, with a broken branch stub and moss on top. */
function log(r) {
  const c = canvas(64, 56);
  const [cy, rad, x0, x1] = [35, 10, 11, 57];
  groundShadow(c, 35, 47, 27, 4, r.seed);
  limb(c, 39, cy - rad + 3, 44, cy - rad - 6, 6, 4.4, BARK, r.seed + 5, { plate: [4, 6] });
  cutFace(c, 44, cy - rad - 6, 2, 2, 1, r.seed + 5, [0, 0]);
  for (let x = x0; x <= x1; x++) {
    // The far end is rounded off.
    const end = x > x1 - 4 ? Math.sqrt(1 - Math.pow((x - (x1 - 4)) / 4.5, 2)) : 1;
    for (let dy = -rad; dy <= rad; dy++) {
      if (Math.abs(dy) > rad * end) continue;
      // Bark runs along the log, so its plates lie sideways; the top is in the light.
      let tone = barkTone(cy + dy, x, (dy + rad) / (rad * 2), r.seed, [6, 14]);
      if (x > x1 - 5) tone -= 1;
      let colour = BARK[clamp(Math.round(tone), 0, BARK.length - 1)];
      if (dy < -rad * 0.35) {
        const moss = patch(x, cy + dy, 9, 6, r.seed + 60);
        if (moss.rand > 0.6 && moss.edge > 0.14) colour = pick(MOSS, 0.55 - (dy + rad) / rad + (noise(x, cy + dy, r.seed + 61) - 0.5) * 0.3 + 0.3);
      }
      c.set(x, cy + dy, colour);
    }
  }
  cutFace(c, x0, cy, 5, rad, 4, r.seed, [0.5, -1]);
  outline(c, "#1c110b");
  grass(c, 34, 43, 27, r.seed);
  return c;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------
// Positions are in picture pixels: four to each village pixel. `sway` asks
// the app to make two leaning frames: rows above `still` lean by up to
// `lean` pixels. `frames` paints that many frames itself.

const BUSH = [[32, 35, 17], [23, 31, 10], [42, 32, 10], [18, 44, 12], [46, 44, 12], [32, 46, 13]];

const THINGS = {
  bush: {
    paint: bush, seed: 5, masses: BUSH, outline: "#0c2016", sway: { lean: 4, still: 57 },
    leaves: ["#12301f", "#1a4126", "#24552e", "#316b37", "#418240", "#56994a", "#70b055", "#8ec663", "#b0da78", "#d2ec98"],
  },
  "bush-berry": {
    paint: bush, seed: 9, masses: BUSH, outline: "#0b1d19", sway: { lean: 4, still: 57 },
    leaves: ["#0f2a24", "#153a2b", "#1c4c32", "#25603a", "#317542", "#40894a", "#55a052", "#70b65c", "#93cb6c", "#bce086"],
    berries: [[22, 30], [27, 33], [41, 28], [45, 33], [16, 44], [21, 47], [33, 42], [38, 45], [34, 48], [47, 47], [51, 43], [29, 24]],
    berryTones: ["#6a0f2a", "#a51a3c", "#d22f52", "#f0577a", "#ffb9c8"],
  },
  "flower-a": {
    paint: flowers, kind: "daisy", seed: 3, sway: { lean: 4, still: 59 },
    blooms: [[16, 26, 20, -2], [46, 16, 42, 2], [31, 40, 31, 1]],
    petals: ["#b9bfd6", "#d6dbea", "#eef0f7", "#ffffff"], heart: ["#b9741a", "#e39a1f", "#f7c23a", "#ffe58a"],
  },
  "flower-b": {
    paint: flowers, kind: "tulip", seed: 4, sway: { lean: 4, still: 59 },
    blooms: [[16, 24, 21, -2], [47, 22, 42, 2], [32, 38, 31, 1]],
    petals: ["#a83a62", "#c9527c", "#e57398", "#f79bb6", "#ffc6d6", "#ffe3ea"],
  },
  "flower-c": {
    paint: flowers, kind: "lavender", seed: 6, tall: 22, sway: { lean: 4, still: 59 },
    blooms: [[15, 14, 20, -2], [31, 6, 31, 1], [46, 16, 42, 2], [24, 26, 27, 0]],
    petals: ["#4b3d8c", "#6554ad", "#8370cb", "#a492e4", "#c6b8f5", "#e4dcfd"],
  },
  reeds: { paint: reeds, w: 64, h: 96, seed: 7, sway: { lean: 5, still: 90 }, cattails: [[21, 30, 22, 24], [33, 16, 24, 32], [46, 36, 20, 41]] },
  lily: { paint: lily, seed: 8, frames: 3 },
  tallgrass: { paint: tallgrass, seed: 12, sway: { lean: 5, still: 60 } },
  rock: { paint: rock, seed: 14, lumps: [[30, 39, 21, 16], [44, 44, 14, 12], [19, 46, 11, 10]] },
  stump: { paint: stump, seed: 15 },
  log: { paint: log, seed: 16 },
};

const out = {};
for (const [key, recipe] of Object.entries(THINGS)) {
  out[key] = { frames: Array.from({ length: recipe.frames ?? 1 }, (_, frame) => recipe.paint(recipe, frame)), sway: recipe.sway };
}
writePictures(out);
