// Paints the app's logo from the village's own sprites and writes it as
// src-tauri/app-icon.png (1024x1024). Turn that into every icon size with:
//
//   node scripts/make-logo.mjs && npx tauri icon src-tauri/app-icon.png
//
// The picture is 128x128 pixels, shown 8 times larger: a cottage between two
// trees with a campfire in front, in a rounded tile like other Mac icons.

import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { unpackFrames } from "../src/spriteCodec.ts";

const SIZE = 128;
const SCALE = 8;
const TILE = 104; // the rounded tile; the rest is the clear margin Mac icons keep
const EDGE = (SIZE - TILE) / 2;
const ROUND = 24;
const OUTLINE = [0x3b, 0x24, 0x16];

const art = {};
for (const group of ["buildings", "trees", "props", "plants", "ground"]) {
  Object.assign(art, JSON.parse(readFileSync(new URL(`../src/art/${group}.sprites.json`, import.meta.url), "utf8")));
}

// The picture, as red, green, blue and alpha for each pixel.
const px = new Uint8ClampedArray(SIZE * SIZE * 4);
const rgba = (hex) => {
  const n = hex.slice(1);
  return [0, 2, 4, 6].map((i) => (i < n.length ? parseInt(n.slice(i, i + 2), 16) : 255));
};
/** Put one colour on one pixel of the tile, mixing it in if it is see-through. */
function dot(x, y, [r, g, b, a = 255]) {
  if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
  const i = ((y + EDGE) * SIZE + x + EDGE) * 4;
  const k = a / 255;
  px[i] = r * k + px[i] * (1 - k);
  px[i + 1] = g * k + px[i + 1] * (1 - k);
  px[i + 2] = b * k + px[i + 2] * (1 - k);
  px[i + 3] = 255;
}
function rect(x, y, w, h, hex) {
  const colour = rgba(hex);
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) dot(x + dx, y + dy, colour);
}
function disc(cx, cy, r, hex) {
  for (let dy = -r; dy <= r; dy++) {
    const half = Math.round(Math.sqrt(r * r - dy * dy));
    rect(cx - half, cy + dy, half * 2, 1, hex);
  }
}
/** Draw a sprite's first frame with its top left corner at x, y. */
function sprite(key, x, y, flip = false) {
  const s = art[key];
  const rows = unpackFrames(s.frames ?? [s.rows])[0];
  rows.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx++) {
      const colour = s.palette[row[flip ? row.length - 1 - dx : dx]];
      if (colour) dot(x + dx, y + dy, rgba(colour));
    }
  });
}

// Sky, lightest at the horizon, with the sun and a cloud.
const GROUND = 70;
["#6fb7ee", "#84c4f2", "#9bd1f6", "#b4def9", "#cdeafb", "#e4f3f6", "#f8efd2"].forEach((colour, i) => rect(0, i * 10, TILE, 10, colour));
disc(82, 22, 12, "#fff1c4");
disc(82, 22, 9, "#ffe08a");
disc(82, 22, 7, "#ffd15c");
rect(10, 16, 30, 5, "#ffffff");
rect(15, 12, 11, 5, "#ffffff");
rect(24, 13, 11, 4, "#ffffff");
rect(12, 20, 26, 1, "#dcecf7");

// Hills, then the meadow in the village's grass tiles.
for (let x = 0; x < TILE; x++) {
  const far = Math.round(GROUND - 16 - 7 * Math.sin((x + 30) / 17));
  rect(x, far, 1, GROUND - far, "#a9d6a0");
  const near = Math.round(GROUND - 7 - 5 * Math.sin((x + 85) / 13));
  rect(x, near, 1, GROUND - near, "#86c383");
}
for (let y = GROUND; y < TILE; y += 16) {
  for (let x = -4; x < TILE; x += 16) sprite(`tile-grass-${(x * 7 + y * 3 + 40) % 4}`, x, y);
}

// A cottage between two trees, with a fire and flowers in front.
sprite("tree-pine", 2, 24);
sprite("tree-oak", 62, 18);
sprite("cottage", 20, 34);
sprite("flower-a", 6, 84);
sprite("flower-c", 84, 78);
sprite("flower-b", 30, 90, true);
sprite("log", 56, 90);
sprite("campfire", 72, 80);

// Cut the tile's corners round, and give it a dark pixel outline.
const inside = (x, y) => {
  const cx = Math.max(ROUND, Math.min(TILE - 1 - ROUND, x));
  const cy = Math.max(ROUND, Math.min(TILE - 1 - ROUND, y));
  return x >= 0 && y >= 0 && x < TILE && y < TILE && (x - cx) ** 2 + (y - cy) ** 2 <= ROUND * ROUND;
};
for (let y = 0; y < TILE; y++) {
  for (let x = 0; x < TILE; x++) {
    const i = ((y + EDGE) * SIZE + x + EDGE) * 4;
    if (!inside(x, y)) px[i + 3] = 0;
    else if ([[-2, 0], [2, 0], [0, -2], [0, 2], [-1, -1], [1, 1], [-1, 1], [1, -1]].some(([dx, dy]) => !inside(x + dx, y + dy))) {
      px.set([...OUTLINE, 255], i);
    }
  }
}

// Write it out as a PNG, each picture pixel a square of SCALE screen pixels.
const side = SIZE * SCALE;
const raw = Buffer.alloc(side * (side * 4 + 1));
for (let y = 0; y < side; y++) {
  const line = y * (side * 4 + 1) + 1; // each line starts with a filter byte, left at 0
  for (let x = 0; x < side; x++) {
    const from = (Math.floor(y / SCALE) * SIZE + Math.floor(x / SCALE)) * 4;
    raw.set(px.subarray(from, from + 4), line + x * 4);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
};
const head = Buffer.alloc(13);
head.writeUInt32BE(side, 0);
head.writeUInt32BE(side, 4);
head.set([8, 6, 0, 0, 0], 8); // 8 bits a channel, colour with alpha
const out = new URL("../src-tauri/app-icon.png", import.meta.url);
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]));
console.log(`wrote ${out.pathname} (${side}x${side})`);
