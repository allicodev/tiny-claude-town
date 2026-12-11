// Rewrites src/art/*.sprites.json in the packed form described in
// src/spriteCodec.ts, or back into plain rows for editing by hand.
//
//   node scripts/pack-sprites.mjs            pack every file
//   node scripts/pack-sprites.mjs --unpack   write plain rows again
//
// Both directions keep every pixel. Files already in the wanted form are
// left as they are, so it is safe to run again after editing.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packFrames, unpackFrames } from "../src/spriteCodec.ts";

const dir = fileURLToPath(new URL("../src/art/", import.meta.url));
const unpack = process.argv.includes("--unpack");
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Give any palette key that is not a letter a spare letter, in the palette and the rows. */
function letterKeys(key, art, frames) {
  const spare = [...LETTERS].filter((c) => !(c in art.palette));
  const swap = new Map();
  const palette = {};
  for (const [k, colour] of Object.entries(art.palette)) {
    if (LETTERS.includes(k)) {
      palette[k] = colour;
      continue;
    }
    const letter = spare.shift();
    if (!letter) throw new Error(`${key}: more than ${LETTERS.length} colours, no letter left for "${k}"`);
    swap.set(k, letter);
    palette[letter] = colour;
  }
  art.palette = palette;
  return swap.size ? frames.map((frame) => frame.map((row) => row.replace(/./g, (c) => swap.get(c) ?? c))) : frames;
}

let before = 0;
let after = 0;
for (const name of readdirSync(dir).filter((n) => n.endsWith(".sprites.json")).sort()) {
  const path = join(dir, name);
  const text = readFileSync(path, "utf8");
  const file = JSON.parse(text);
  for (const [key, art] of Object.entries(file)) {
    const field = art.frames ? "frames" : "rows";
    let frames = art.frames ?? [art.rows];
    // Only plain rows can still hold digit keys; in packed rows a digit is a count.
    const plain = frames.every((frame) => frame.every((row) => row.length === art.w && !/[=^]/.test(row)));
    frames = plain ? letterKeys(key, art, frames) : unpackFrames(frames);
    frames.forEach((frame, f) => {
      if (frame.length !== art.h) throw new Error(`${key}: frame ${f} has ${frame.length} rows, not ${art.h}`);
      frame.forEach((row, y) => {
        if (row.length !== art.w) throw new Error(`${key}: frame ${f}, row ${y} is ${row.length} wide, not ${art.w}`);
      });
    });
    if (!unpack) frames = packFrames(frames);
    art[field] = field === "frames" ? frames : frames[0];
  }
  const result = JSON.stringify(file, null, 2) + "\n";
  if (result !== text) writeFileSync(path, result);
  before += text.length;
  after += result.length;
  console.log(`${name}: ${text.length} -> ${result.length}`);
}
console.log(`total: ${before} -> ${after}`);
