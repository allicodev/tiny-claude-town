// Paints the ground tiles (grass, the dirt path, tilled soil, water, sand,
// paving stones and planks) and writes them as PNG files in
// src/art/pictures/.
//
//   node scripts/make-ground.mjs
//
// Ground is painted at two picture pixels to each village pixel, half as
// fine as the things that stand on it: the whole map's ground is kept as
// one picture in memory, and at four it would be four times the size.
//
// A tile must meet its neighbours without a seam, so anything that varies
// smoothly across a tile repeats exactly at its edges (`soft`), and small
// details (tufts, pebbles) are kept clear of the edges.

import { canvas, mix, noise, pick, writePictures } from "./lib/paint.mjs";

const SIZE = 32;
const RES = 2;

/** Smooth noise from 0 to 1 that repeats every tile, with `cells` lumps across. */
function soft(x, y, cells, seed) {
  const gx = (x / SIZE) * cells;
  const gy = (y / SIZE) * cells;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const sx = (gx - x0) ** 2 * (3 - 2 * (gx - x0));
  const sy = (gy - y0) ** 2 * (3 - 2 * (gy - y0));
  const at = (i, j) => noise(((i % cells) + cells) % cells, ((j % cells) + cells) % cells, seed);
  return mix(mix(at(x0, y0), at(x0 + 1, y0), sx), mix(at(x0, y0 + 1), at(x0 + 1, y0 + 1), sx), sy);
}

/** A tile with every pixel given by `colour(x, y)`. */
function tile(colour) {
  const c = canvas(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) c.set(x, y, colour(x, y));
  return c;
}

const GRASS = ["#63ad48", "#6bb64e", "#74c053", "#7bc659", "#84cd60"];

/** Grass: an even green, faintly mottled, with tufts of blades. The four kinds differ in how many, and one has daisies. */
function grass(kind) {
  const c = tile((x, y) => pick(GRASS, 0.5 + (soft(x, y, 3, 31) - 0.5) * 0.16 + (noise(x, y, 10 + kind) - 0.5) * 0.3));
  const tufts = [5, 8, 6, 12][kind];
  for (let i = 0; i < tufts; i++) {
    const x = 3 + Math.floor(noise(i, 1, 20 + kind) * 26);
    const y = 6 + Math.floor(noise(i, 2, 20 + kind) * 23);
    for (let b = -1; b <= 1; b++) {
      if (noise(i, b + 5, 20 + kind) < 0.25) continue;
      const tall = 2 + Math.floor(noise(i, b + 9, 20 + kind) * 3);
      for (let k = 0; k < tall; k++) c.set(x + b + (k > 1 ? b : 0), y - k, k === tall - 1 ? "#9bdc74" : kind === 3 ? "#4f9e45" : "#57a040");
    }
  }
  if (kind === 2) {
    for (const [x, y] of [[7, 9], [21, 6], [14, 22], [26, 25]]) {
      c.set(x, y, "#fdf6e3");
      c.set(x + 1, y, "#fff3b0");
      c.set(x, y + 1, "#e6dcc0");
      c.set(x, y + 2, "#57a040");
    }
  }
  return c;
}

/** A few small stones, each lit on its upper left. */
function pebbles(c, count, seed, light, dark) {
  for (let i = 0; i < count; i++) {
    const x = 3 + Math.floor(noise(i, 1, seed) * 25);
    const y = 3 + Math.floor(noise(i, 2, seed) * 25);
    c.set(x, y, light);
    c.set(x + 1, y, noise(i, 3, seed) > 0.5 ? light : dark);
    c.set(x, y + 1, dark);
    c.set(x + 1, y + 1, dark);
  }
}

function dirt() {
  const tones = ["#c79c6a", "#d3aa78", "#dfb887", "#e7c394", "#efcfa4"];
  const c = tile((x, y) => pick(tones, 0.5 + (soft(x, y, 3, 3) - 0.5) * 0.22 + (noise(x, y, 4) - 0.5) * 0.36));
  pebbles(c, 2, 5, "#f6e2c0", "#b08a5c");
  return c;
}

function sand() {
  const tones = ["#d9c48a", "#e3d09a", "#ecdcaa", "#f3e6ba", "#f9efcc"];
  // Faint ripples left by the wind and water.
  const c = tile((x, y) => pick(tones, 0.5 + (soft(x, y, 3, 7) - 0.5) * 0.18 + (noise(x, y, 8) - 0.5) * 0.34 + Math.sin(((y + soft(x, y, 2, 9) * 8) / SIZE) * Math.PI * 8) * 0.07));
  pebbles(c, 1, 9, "#fffbe6", "#c4ad74");
  return c;
}

/** Tilled soil: two furrows across the tile, their ridges in the light, with clods and a stone or two. */
function soil() {
  const tones = ["#3f2418", "#54301f", "#6b422a", "#855636", "#9c6a44", "#b5835a"];
  const c = tile((x, y) => {
    const phase = ((y + 3) % 16) / 16;
    return pick(tones, 0.46 + 0.34 * Math.sin(phase * Math.PI * 2 - 0.9) + (noise(x >> 1, y >> 1, 11) - 0.5) * 0.3 + (noise(x, y, 12) - 0.5) * 0.12);
  });
  pebbles(c, 1, 13, "#cfc8bc", "#8c857a");
  return c;
}

function water() {
  const tones = ["#3f8ad0", "#4494da", "#4a9fe2", "#55a8e8", "#66b4ee"];
  // Slow swells, and bands of ripple that bend a little as they cross the tile.
  return tile((x, y) => pick(tones, 0.5 + (soft(x, y, 3, 15) - 0.5) * 0.5 + Math.sin(((y + Math.sin((x / SIZE) * Math.PI * 2) * 2) / SIZE) * Math.PI * 6) * 0.11));
}

/** Glints on the water, laid over a water tile: two frames to flick between. */
function shine(frame) {
  const c = canvas(SIZE, SIZE);
  for (const [x, y, long] of [[5, 8, 6], [18, 21, 5], [24, 5, 3], [10, 27, 3]]) {
    const sx = x + frame * 3;
    const sy = y + frame * 2;
    for (let k = 0; k < long; k++) c.set(sx + k, sy, k === 0 || k === long - 1 ? "#cfeaff90" : "#ffffffc8");
    c.set(sx + long - 1, sy + 1, "#bfe4ff80");
    c.set(sx + long, sy + 1, "#bfe4ff60");
  }
  c.set(frame ? 26 : 14, frame ? 14 : 15, "#ffffffe0"); // a sparkle
  return c;
}

/** Paving: two courses of slabs, each its own shade, with worn edges and a little moss in the joints. */
function stone() {
  const tones = ["#8f897e", "#a39d92", "#b3ada1", "#c2bcb0", "#cfcabf", "#dbd7ce"];
  return tile((x, y) => {
    const course = y < 16 ? 0 : 1;
    const lx = (x + course * 8) % 16;
    const ly = y % 16;
    if (lx === 15 || ly === 15) return noise(x >> 1, y >> 1, 17) > 0.82 ? "#7f9a5c" : tones[0];
    const slab = course * 2 + (Math.floor((x + course * 8) / 16) % 2);
    let value = 0.6 + (noise(slab, 0, 18) - 0.5) * 0.22 + (noise(x, y, 19) - 0.5) * 0.14 + (soft(x, y, 4, 20) - 0.5) * 0.2;
    if (lx === 0 || ly === 0) value += 0.14;
    if (lx === 14 || ly === 14) value -= 0.12;
    return pick(tones, value);
  });
}

/** Decking: four boards across the tile, with grain, butt joints and nails. */
function planks() {
  const tones = ["#7a582f", "#946d3f", "#a87d4b", "#bd8f5a", "#cba06a", "#d8b07c"];
  return tile((x, y) => {
    const board = Math.floor(y / 8);
    const ly = y % 8;
    const joint = (board * 13 + 5) % SIZE;
    if (ly === 7 || x === joint) return tones[0];
    if ((x === (joint + 2) % SIZE || x === (joint + SIZE - 2) % SIZE) && (ly === 2 || ly === 5)) return "#5a4024";
    let value = 0.58 + (noise(board, 0, 21) - 0.5) * 0.16 + (noise(Math.floor((x + noise(y, 1, 22) * 30) / 7), y, 22) - 0.5) * 0.24;
    if (ly === 0) value += 0.16;
    if (ly === 6) value -= 0.12;
    return pick(tones, value);
  });
}

const out = {
  "tile-dirt": { frames: [dirt()] },
  "tile-sand": { frames: [sand()] },
  "tile-soil": { frames: [soil()] },
  "tile-water": { frames: [water()] },
  "water-shine": { frames: [shine(0), shine(1)] },
  "tile-stone": { frames: [stone()] },
  "tile-planks": { frames: [planks()] },
};
for (let kind = 0; kind < 4; kind++) out[`tile-grass-${kind}`] = { frames: [grass(kind)] };
for (const picture of Object.values(out)) picture.res = RES;
writePictures(out);
