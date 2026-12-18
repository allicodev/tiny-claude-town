// Tools for painting the village's fine pictures, shared by the scripts that
// paint them (make-trees.mjs, make-plants.mjs), and for writing them as PNG
// files in src/art/pictures/, which is where the app loads them from.
//
// A picture is painted at RES picture pixels to each village pixel.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";

export const SHADOW = "#00000038";
/** Picture pixels to each village pixel. */
export const RES = 4;
/** The grass at a tree's foot, in the colours of the village's grass tiles. */
export const GRASS = ["#4f9e45", "#66b04a", "#86d063"];
/** Where the light comes from: above, to the left, and a little towards us. */
export const LIGHT = [-0.42, -0.72, 0.55];

/** A repeatable number from 0 to 1 for a place and a seed. */
export function noise(x, y, seed = 0) {
  let n = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2246822519)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const mix = (a, b, t) => a + (b - a) * t;

/** How brightly a surface facing (nx, ny) is lit, 0 to 1. */
export function lit(nx, ny) {
  const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
  return Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
}

/** A blank picture: a grid of colours, with "" for see-through. */
export function canvas(w, h) {
  const cells = Array.from({ length: h }, () => Array(w).fill(""));
  const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
  return {
    w,
    h,
    cells,
    get: (x, y) => (inside(x, y) ? cells[y][x] : ""),
    set: (x, y, colour) => {
      if (inside(x, y)) cells[y][x] = colour;
    },
  };
}

/**
 * Which small patch (a leaf, a plate of bark) a pixel falls in. Patches are
 * about cw by ch pixels and irregular. Returns the patch's own random
 * number, where the pixel sits in it (dx, dy from its middle, -1 to 1) and
 * how near the pixel is to the patch's border (`edge`, small at the border).
 */
export function patch(x, y, cw, ch, seed) {
  const gx = Math.floor(x / cw);
  const gy = Math.floor(y / ch);
  let best = 1e9;
  let second = 1e9;
  let rand = 0;
  let bx = 0;
  let by = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const px = (gx + i + 0.15 + noise(gx + i, gy + j, seed) * 0.7) * cw;
      const py = (gy + j + 0.15 + noise(gx + i, gy + j, seed + 1) * 0.7) * ch;
      const dx = (x - px) / cw;
      const dy = (y - py) / ch;
      const d = dx * dx + dy * dy;
      if (d < best) {
        second = best;
        best = d;
        rand = noise(gx + i, gy + j, seed + 2);
        bx = dx;
        by = dy;
      } else if (d < second) second = d;
    }
  }
  return { rand, dx: bx, dy: by, edge: Math.sqrt(second) - Math.sqrt(best) };
}

/** A soft shadow on the ground under the tree, with an uneven edge. */
export function groundShadow(c, cx, cy, rx, ry, seed) {
  for (let y = -ry - 2; y <= ry + 2; y++) {
    for (let x = -rx - 3; x <= rx + 3; x++) {
      const reach = 1 + (noise(Math.floor((x + 200) / 5), Math.floor((y + 200) / 3), seed) - 0.5) * 0.22;
      if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= reach) c.set(cx + x, cy + y, SHADOW);
    }
  }
}

// ---------------------------------------------------------------------------
// Wood
// ---------------------------------------------------------------------------

/**
 * The tone of one pixel of bark. `across` runs 0 at the lit left edge to 1
 * at the right: round like a column, brightest left of the middle, darkest
 * near the right edge, with a little light thrown back onto the very edge.
 * Over that lie plates of bark, each a shade of its own with a lit side,
 * and dark cracks between them.
 */
export function barkTone(x, y, across, seed, plate = [7, 17]) {
  let tone = across < 0.07 ? 3.2 : across < 0.3 ? 5 : across < 0.55 ? 4.1 : across < 0.8 ? 2.9 : across < 0.93 ? 1.8 : 2.7;
  const p = patch(x, y, plate[0], plate[1], seed + 40);
  tone += (p.rand - 0.5) * 1.9;
  if (p.edge < 0.1) tone -= 2.1; // a crack
  else if (p.dx < -0.22 && p.edge < 0.3) tone += 0.9; // the lit side of a plate
  tone += (noise(x, y, seed + 41) - 0.5) * 0.8;
  return tone;
}

/**
 * A limb or root: a tapering, slightly bent stroke of bark from (x0, y0) to
 * (x1, y1), w0 pixels wide at the start and w1 at the end. `dark` lowers
 * its tone, for limbs in the shade of the crown.
 */
export function limb(c, x0, y0, x1, y1, w0, w1, bark, seed, o = {}) {
  const { bend = 0, dark = 0, plate = [5, 11], within = false } = o;
  const length = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.ceil(length * 2);
  // Bent sideways in the middle, at right angles to its run.
  const ox = (-(y1 - y0) / length) * bend;
  const oy = ((x1 - x0) / length) * bend;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const arc = Math.sin(t * Math.PI);
    const mx = mix(x0, x1, t) + ox * arc;
    const my = mix(y0, y1, t) + oy * arc;
    const r = mix(w0, w1, t) / 2;
    const reach = Math.ceil(r);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        if (dx * dx + dy * dy > r * r + 0.3) continue;
        // Lit from above-left, across the limb's width.
        const across = clamp(0.5 + (dx * 0.62 + dy * 0.62) / (2 * Math.max(1, r)), 0, 1);
        const x = Math.round(mx + dx);
        const y = Math.round(my + dy);
        // `within`: only where leaves are already painted, so a twig never pokes out into the sky.
        if (within && (c.get(x, y) === "" || c.get(x, y) === SHADOW)) continue;
        const tone = barkTone(x, y, across, seed, plate) - dark;
        c.set(x, y, bark[clamp(Math.round(tone), 0, bark.length - 1)]);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Leaves
// ---------------------------------------------------------------------------

/**
 * Clusters of leaves scattered over the big rounded `masses` ([x, y, radius])
 * that give the crown its form. A cluster carries `form`: how bright it is
 * as a whole, from which way its part of the crown faces.
 *   per: the area of mass for each cluster (smaller means more clusters)
 *   size: the least and most a cluster's half-width can be
 *   squash: its height as a share of its width
 *   shell: below 1 pushes clusters out towards the surface of the mass
 */
export function clustersOn(masses, seed, o) {
  const { per, size, squash = 0.8, shell = 0.55 } = o;
  const top = Math.min(...masses.map(([, y, r]) => y - r));
  const bottom = Math.max(...masses.map(([, y, r]) => y + r));
  const left = Math.min(...masses.map(([x, , r]) => x - r));
  const right = Math.max(...masses.map(([x, , r]) => x + r));
  const out = [];
  masses.forEach((m, mi) => {
    const count = Math.round((m[2] * m[2] * Math.PI) / per);
    for (let i = 0; i < count; i++) {
      const rx = mix(size[0], size[1], noise(i, mi, seed + 22));
      const turn = noise(i, mi, seed + 20) * Math.PI * 2;
      const far = Math.pow(noise(i, mi, seed + 21), shell) * Math.max(2, m[2] - rx * 0.75);
      const x = m[0] + Math.cos(turn) * far;
      const y = m[1] + Math.sin(turn) * far;
      // Lit by where it sits on its own mass, and on the crown as a whole.
      const own = lit(clamp((x - m[0]) / m[2], -1, 1) * 0.9, clamp((y - m[1]) / m[2], -1, 1) * 0.9);
      const whole = lit(clamp(((x - left) / (right - left)) * 2 - 1, -1, 1) * 0.8, clamp(((y - top) / (bottom - top)) * 2 - 1, -1, 1) * 0.8);
      out.push({ x, y, rx, ry: rx * squash, form: own * 0.62 + whole * 0.38, id: out.length + mi * 1000, lobes: 5 + Math.floor(noise(i, mi, seed + 23) * 3) });
    }
  });
  return out;
}

/**
 * Paint clusters of leaves. Lower clusters lie in front of higher ones
 * (`order: "up"` turns that round, for boughs that hang over those below).
 * A cluster has a lobed, leafy edge; it is lit like a ball, brighter or
 * darker as a whole by its `form`; it is made of single leaves, each a
 * shade of its own with a lit side; and it lies in shadow wherever a
 * nearer cluster stands between it and the light.
 *   shift: makes the whole layer lighter or darker (the far side is darker)
 *   leaf: the size of one leaf, [wide, tall]
 *   cast: how far, in pixels, a cluster's shadow reaches
 */
export function foliage(c, clusters, tones, o) {
  const { seed, shift = 0, gloom = 0.2, leaf = [5, 4], cast = 9, order = "down", top, bottom, needles = false } = o;
  const sorted = [...clusters].sort((p, q) => (order === "up" ? q.y - p.y : p.y - q.y));
  const owner = new Int16Array(c.w * c.h).fill(-1);
  const leaves = new Array(c.w * c.h);
  sorted.forEach((cl, index) => {
    const x0 = Math.max(0, Math.floor(cl.x - cl.rx * 1.3));
    const x1 = Math.min(c.w - 1, Math.ceil(cl.x + cl.rx * 1.3));
    const y0 = Math.max(0, Math.floor(cl.y - cl.ry * 1.3));
    const y1 = Math.min(c.h - 1, Math.ceil(cl.y + cl.ry * 1.3));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cl.x) / cl.rx;
        const dy = (y - cl.y) / cl.ry;
        // The edge swells and dips in lobes round the cluster, and is notched leaf by leaf.
        const round = (Math.atan2(dy, dx) / (Math.PI * 2) + 0.5) * cl.lobes;
        const k = Math.floor(round);
        const f = round - k;
        const lobe = mix(noise(k % cl.lobes, cl.id, seed + 30), noise((k + 1) % cl.lobes, cl.id, seed + 30), f * f * (3 - 2 * f));
        const at = (leaves[y * c.w + x] ??= patch(x, y, leaf[0], leaf[1], seed + 5));
        const reach = 0.7 + lobe * 0.42 + (at.rand - 0.5) * 0.24;
        if (dx * dx + dy * dy <= reach * reach) owner[y * c.w + x] = index;
      }
    }
  });
  const last = tones.length - 1;
  const ownerAt = (x, y) => (x >= 0 && y >= 0 && x < c.w && y < c.h ? owner[y * c.w + x] : -1);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const index = owner[y * c.w + x];
      if (index < 0) continue;
      const cl = sorted[index];
      const nx = clamp((x - cl.x) / cl.rx, -1, 1) * 0.92;
      const ny = clamp((y - cl.y) / cl.ry, -1, 1) * 0.92;
      const low = clamp((y - top) / (bottom - top), 0, 1);
      let value = 0.15 + cl.form * 0.42 + lit(nx, ny) * 0.4 - low * gloom + shift;
      // Shadow: a nearer cluster between this leaf and the light.
      for (const far of [0.4, 1]) {
        if (ownerAt(Math.round(x + LIGHT[0] * cast * far * 1.4), Math.round(y + LIGHT[1] * cast * far * 1.4)) > index) value -= 0.085;
      }
      if (ny > 0.45) value -= (ny - 0.45) * 0.34; // the cluster's own underside
      // The single leaf: its own shade, a lit upper side, a dark line where it meets the next.
      const at = leaves[y * c.w + x];
      value += (at.rand - 0.5) * 0.2 - (at.dx * 0.5 + at.dy * 0.9) * 0.17;
      if (at.edge < 0.11) value -= 0.1;
      if (needles) {
        // Needles lie in fine slanting strokes, down and away from the trunk.
        const stroke = (x * (nx < 0 ? 1 : -1) + y * 2 + 4000) % 4;
        value += stroke === 0 ? 0.06 : stroke === 2 ? -0.05 : 0;
      }
      c.set(x, y, tones[clamp(Math.floor(value * (last + 1)), 0, last)]);
    }
  }
}

/** A round fruit `r` pixels in radius: lit like a ball, with a glint, a stalk and a leaf. */
export function fruit(c, x, y, r, tones, stalk, leaf) {
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + 0.6) continue;
      const light = lit((dx / r) * 0.95, (dy / r) * 0.95);
      c.set(x + dx, y + dy, tones[light > 0.86 ? 3 : light > 0.52 ? 2 : light > 0.22 ? 1 : 0]);
    }
  }
  c.set(x - Math.round(r * 0.4), y - Math.round(r * 0.5), tones[4] ?? tones[3]); // the glint
  for (let i = 1; i <= Math.max(2, Math.round(r * 0.5)); i++) c.set(x, y - r - i + 1, stalk);
  for (let i = 0; i < r; i++) {
    c.set(x + 1 + i, y - r - 1 - Math.round(i * 0.5), leaf);
    if (i > 0 && i < r - 1) c.set(x + 1 + i, y - r - Math.round(i * 0.5), leaf);
  }
}

/** A thin dark line round everything painted so far, except the ground shadow. */
export function outline(c, colour) {
  const solid = (x, y) => {
    const v = c.get(x, y);
    return v !== "" && v !== SHADOW && v !== colour;
  };
  const edge = [];
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      if (solid(x, y)) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) edge.push([x, y]);
    }
  }
  for (const [x, y] of edge) c.set(x, y, colour);
}

/** Blades of grass growing up round the foot of the trunk. */
export function grass(c, cx, base, spread, seed) {
  for (let i = 0; i < Math.round(spread / 2.4); i++) {
    const x = Math.round(cx + (noise(i, 1, seed + 70) - 0.5) * spread * 2);
    const foot = base + 2 + Math.round(noise(i, 2, seed + 70) * 7);
    const tall = 4 + Math.round(noise(i, 3, seed + 70) * 7);
    const slant = noise(i, 4, seed + 70) - 0.5;
    const tone = GRASS[Math.floor(noise(i, 5, seed + 70) * GRASS.length)];
    for (let k = 0; k < tall; k++) c.set(Math.round(x + slant * k * 0.6), foot - k, k > tall - 3 ? GRASS[2] : tone);
  }
}


/** The colour for a brightness from 0 to 1, from `tones` ordered dark to light. */
export const pick = (tones, value) => tones[clamp(Math.floor(value * tones.length), 0, tones.length - 1)];

// ---------------------------------------------------------------------------
// PNG files
// ---------------------------------------------------------------------------

const ART = new URL("../../src/art/", import.meta.url);
const LIST = new URL("pictures.json", ART);
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
const rgba = (hex) => [1, 3, 5, 7].map((i) => (i < hex.length ? parseInt(hex.slice(i, i + 2), 16) : 255));

/** A PNG of `rows` (rows of colours, "" for see-through), with a colour table of up to 256 colours. */
function png(rows) {
  const w = rows[0].length;
  const colours = [""];
  const index = new Map([["", 0]]);
  const raw = Buffer.alloc(rows.length * (w + 1));
  rows.forEach((row, y) => {
    row.forEach((colour, x) => {
      if (!index.has(colour)) {
        if (colours.length === 256) throw new Error("more than 255 colours in one picture");
        index.set(colour, colours.length);
        colours.push(colour);
      }
      raw[y * (w + 1) + 1 + x] = index.get(colour);
    });
  });
  const table = colours.map((colour) => (colour ? rgba(colour) : [0, 0, 0, 0]));
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(rows.length, 4);
  header.set([8, 3, 0, 0, 0], 8); // 8 bits a pixel, each an entry in the colour table
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from(table.flatMap(([r, g, b]) => [r, g, b]))),
    chunk("tRNS", Buffer.from(table.map((c) => c[3]))),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Write pictures as PNG files and list them in src/art/pictures.json.
 * `pictures` maps a sprite's key to { frames, sway, res }: `frames` are canvases
 * of one size, set side by side in the file; `sway`, for a picture of one
 * frame, asks the app to make two leaning frames (see src/sprites.ts);
 * `res` is picture pixels to each village pixel, when not RES.
 */
export function writePictures(pictures) {
  mkdirSync(new URL("pictures/", ART), { recursive: true });
  let list = {};
  try {
    list = JSON.parse(readFileSync(LIST, "utf8"));
  } catch {
    // The first run: no list yet.
  }
  let bytes = 0;
  for (const [key, { frames, sway, res = RES }] of Object.entries(pictures)) {
    const { w, h } = frames[0];
    const rows = Array.from({ length: h }, (_, y) => frames.flatMap((frame) => frame.cells[y]));
    const file = png(rows);
    bytes += file.length;
    writeFileSync(new URL(`pictures/${key}.png`, ART), file);
    list[key] = { w, h, res, frames: frames.length, ...(sway ? { sway } : {}) };
  }
  const sorted = Object.fromEntries(Object.keys(list).sort().map((key) => [key, list[key]]));
  writeFileSync(LIST, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`wrote ${Object.keys(pictures).length} pictures, ${Math.round(bytes / 1024)} KB, to ${new URL("pictures/", ART).pathname}`);
}

/**
 * Read a picture written by writePictures: its entry in the list, and
 * `at(x, y)`, the colour of a pixel as [red, green, blue, alpha].
 */
export function readPicture(key) {
  const about = JSON.parse(readFileSync(LIST, "utf8"))[key];
  if (!about) throw new Error(`no picture called ${key}`);
  const file = readFileSync(new URL(`pictures/${key}.png`, ART));
  const parts = {};
  for (let i = 8; i < file.length; ) {
    const length = file.readUInt32BE(i);
    const type = file.toString("latin1", i + 4, i + 8);
    parts[type] = Buffer.concat([parts[type] ?? Buffer.alloc(0), file.subarray(i + 8, i + 8 + length)]);
    i += length + 12;
  }
  const w = parts.IHDR.readUInt32BE(0);
  const raw = inflateSync(parts.IDAT);
  const at = (x, y) => {
    const n = raw[y * (w + 1) + 1 + x];
    return [parts.PLTE[n * 3], parts.PLTE[n * 3 + 1], parts.PLTE[n * 3 + 2], parts.tRNS[n]];
  };
  return { ...about, at };
}
