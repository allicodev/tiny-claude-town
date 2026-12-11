// Every picture in the village comes from this registry, looked up by key.
//
// Sprites come from three places, later ones winning:
// 1. Placeholders painted by the code in this file.
// 2. Our own art in art/*.sprites.json: pixel grids we keep improving, one
//    file per group (trees.sprites.json, ground.sprites.json).
// 3. PNGs listed in public/sprites/manifest.json (see the README there).
// Nothing else in the app needs to change when art moves between these: the
// map, the agents and the camera only ever ask for a sprite by key.

import animalArt from "./art/animals.sprites.json";
import buildingArt from "./art/buildings.sprites.json";
import cropArt from "./art/crops.sprites.json";
import groundArt from "./art/ground.sprites.json";
import lampArt from "./art/lamps.sprites.json";
import plantArt from "./art/plants.sprites.json";
import propArt from "./art/props.sprites.json";
import treeArt from "./art/trees.sprites.json";
import { unpackFrames } from "./spriteCodec";

export type Sprite = {
  img: HTMLCanvasElement | HTMLImageElement;
  w: number; // one frame
  h: number;
  cols: number;
  rows: number;
};

const registry = new Map<string, Sprite>();

/** Window positions per building sprite, so they can glow at night. */
export const WINDOWS: Record<string, [number, number][]> = {
  farmhouse: [[14, 62], [72, 62]],
  barn: [[12, 62], [90, 62]],
  coop: [[8, 30], [46, 30]],
  library: [[10, 58], [60, 58]],
  workshop: [[46, 34]],
  cottage: [[8, 30], [46, 30]],
  windmill: [[19, 48]],
};

export function sprite(key: string): Sprite {
  const s = registry.get(key);
  if (!s) throw new Error(`unknown sprite: ${key}`);
  return s;
}

export function spriteKeys(): string[] {
  return [...registry.keys()];
}

/** Mirrored copies of sheets, made the first time one is needed. */
const mirrors = new WeakMap<object, HTMLCanvasElement>();

function sheet(s: Sprite, flip: boolean): HTMLCanvasElement | HTMLImageElement {
  if (!flip) return s.img;
  let m = mirrors.get(s.img);
  if (!m) {
    m = document.createElement("canvas");
    m.width = s.w * s.cols;
    m.height = s.h * s.rows;
    const ctx = m.getContext("2d")!;
    // Each frame is mirrored in place, so frames keep their positions.
    for (let c = 0; c < s.cols; c++) {
      for (let r = 0; r < s.rows; r++) {
        ctx.setTransform(-1, 0, 0, 1, (c + 1) * s.w, r * s.h);
        ctx.drawImage(s.img, c * s.w, r * s.h, s.w, s.h, 0, 0, s.w, s.h);
      }
    }
    mirrors.set(s.img, m);
  }
  return m;
}

export function drawSprite(
  ctx: CanvasRenderingContext2D,
  key: string,
  x: number,
  y: number,
  frame = 0,
  flip = false,
) {
  const s = sprite(key);
  const f = frame % (s.cols * s.rows);
  const sx = (f % s.cols) * s.w;
  const sy = Math.floor(f / s.cols) * s.h;
  ctx.drawImage(sheet(s, flip), sx, sy, s.w, s.h, Math.round(x), Math.round(y), s.w, s.h);
}

/** Draw only a rectangle (px, py, pw, ph, measured inside the frame) of a sprite's first frame. */
export function drawPart(
  ctx: CanvasRenderingContext2D,
  key: string,
  x: number,
  y: number,
  flip: boolean,
  px: number,
  py: number,
  pw: number,
  ph: number,
) {
  ctx.drawImage(sheet(sprite(key), flip), px, py, pw, ph, x + px, y + py, pw, ph);
}

/**
 * Replace placeholders with the PNGs listed in public/sprites/manifest.json.
 * A PNG must be exactly as large as the sheet it replaces.
 */
export async function loadOverrides(): Promise<void> {
  let manifest: Record<string, string>;
  try {
    const res = await fetch("sprites/manifest.json");
    if (!res.ok) return;
    manifest = await res.json();
  } catch {
    return;
  }
  await Promise.all(
    Object.entries(manifest).map(async ([key, file]) => {
      const s = registry.get(key);
      if (!s) return console.warn(`sprites: manifest lists unknown key "${key}"`);
      const img = new Image();
      img.src = `sprites/${file}`;
      try {
        await img.decode();
      } catch {
        return console.warn(`sprites: could not load ${file}`);
      }
      const w = s.w * s.cols;
      const h = s.h * s.rows;
      if (img.width !== w || img.height !== h) {
        return console.warn(`sprites: ${file} is ${img.width}x${img.height}, "${key}" needs ${w}x${h}`);
      }
      s.img = img;
    }),
  );
}

// ---------------------------------------------------------------------------
// Placeholder painting tools
// ---------------------------------------------------------------------------

const OUTLINE = "#33262b";

class Pen {
  c: CanvasRenderingContext2D;
  constructor(c: CanvasRenderingContext2D) {
    this.c = c;
  }
  r(x: number, y: number, w: number, h: number, color: string) {
    this.c.fillStyle = color;
    this.c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }
  e(cx: number, cy: number, rx: number, ry: number, color: string) {
    for (let dy = -ry; dy <= ry; dy++) {
      const hw = Math.round(rx * Math.sqrt(1 - (dy * dy) / (ry * ry + 0.01)));
      if (hw > 0) this.r(cx - hw, cy + dy, hw * 2, 1, color);
    }
  }
  shadow(cx: number, cy: number, rx: number, ry = 2) {
    this.e(cx, cy, rx, ry, "rgba(0,0,0,0.22)");
  }
}

type Painter = (p: Pen, frame: number) => void;
type Options = { cols?: number; rows?: number; outline?: boolean };

function addOutline(ctx: CanvasRenderingContext2D, x0: number, y0: number, w: number, h: number) {
  const image = ctx.getImageData(x0, y0, w, h);
  const d = image.data;
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 200;
  const edge: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (solid(x, y)) continue;
      if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) edge.push(y * w + x);
    }
  }
  for (const i of edge) {
    d[i * 4] = 0x33;
    d[i * 4 + 1] = 0x26;
    d[i * 4 + 2] = 0x2b;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, x0, y0);
}

function define(key: string, w: number, h: number, paint: Painter, o: Options = {}) {
  const cols = o.cols ?? 1;
  const rows = o.rows ?? 1;
  const canvas = document.createElement("canvas");
  canvas.width = w * cols;
  canvas.height = h * rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const pen = new Pen(ctx);
  for (let f = 0; f < cols * rows; f++) {
    const fx = (f % cols) * w;
    const fy = Math.floor(f / cols) * h;
    ctx.save();
    ctx.beginPath();
    ctx.rect(fx, fy, w, h);
    ctx.clip();
    ctx.translate(fx, fy);
    paint(pen, f);
    ctx.restore();
    if (o.outline) addOutline(ctx, fx, fy, w, h);
  }
  registry.set(key, { img: canvas, w, h, cols, rows });
}

const OL = { outline: true };

// ---------------------------------------------------------------------------
// Path tiles (16x16); the rest of the ground lives in art/ground.sprites.json
// ---------------------------------------------------------------------------

function defineTiles() {
  define("tile-stone", 16, 16, (p) => {
    p.r(0, 0, 16, 16, "#c2bcb0");
    const line = "#a39d92";
    p.r(0, 7, 16, 1, line);
    p.r(0, 15, 16, 1, line);
    p.r(7, 0, 1, 7, line);
    p.r(15, 0, 1, 7, line);
    p.r(3, 8, 1, 7, line);
    p.r(11, 8, 1, 7, line);
    p.r(1, 1, 3, 1, "#d2cdc2");
    p.r(5, 9, 3, 1, "#d2cdc2");
  });
  define("tile-planks", 16, 16, (p) => {
    p.r(0, 0, 16, 16, "#bd8f5a");
    for (const y of [4, 9, 14]) p.r(0, y, 16, 1, "#946d3f");
    p.r(0, 15, 16, 1, "#7a582f");
    p.r(2, 2, 1, 1, "#7a582f");
    p.r(13, 7, 1, 1, "#7a582f");
    p.r(0, 0, 16, 1, "#d3a873");
  });
}

// ---------------------------------------------------------------------------
// Agent shadow and selection ring (props live in art/props.sprites.json)
// ---------------------------------------------------------------------------

function defineProps() {
  define("shadow", 14, 6, (p) => p.e(7, 3, 6, 2, "rgba(0,0,0,0.25)"));
  define("ring", 22, 10, (p) => {
    p.e(11, 5, 10, 4, "#fff7e3");
    p.c.globalCompositeOperation = "destination-out";
    p.e(11, 5, 8, 3, "#000");
    p.c.globalCompositeOperation = "source-over";
  });
}

// ---------------------------------------------------------------------------
// Villagers: each one is drawn from a description worked out from who they are
// ---------------------------------------------------------------------------

/** Everything that makes one villager look like themselves. */
type Look = {
  skin: string;
  hair: string;
  hairStyle: number; // 0 short, 1 long, 2 cropped, 3 ponytail, 4 bun, 5 curly, 6 swept, 7 bald, 8 pigtails
  hat: number; // 0 none, 1 straw hat, 2 cap, 3 woolly hat, 4 headband, 5 flower
  hatColor: string;
  top: number; // 0 shirt, 1 overalls, 2 apron, 3 striped shirt, 4 jacket, 5 dress
  topColor: string;
  bottom: string;
  boots: string;
  longSleeves: boolean;
  glasses: boolean;
  beard: number; // 0 none, 1 full, 2 moustache
  scarf: string; // a colour, or "" for none
  freckles: boolean;
};

const SKINS = ["#fbe0c8", "#f6c9a0", "#e8b48a", "#d49c6c", "#b0774c", "#8a5a3a", "#6b4329"];
const HAIRS = ["#2a2530", "#4a3326", "#7a4a2a", "#a8672f", "#d9a441", "#f0d890", "#b5452f", "#e07a3f", "#8d8d96", "#e8e6e0"];
const DYED = ["#5a6fb5", "#c45c9c", "#4fa39a"];
const CLOTHES = [
  "#e8845c", "#d9534f", "#f0c040", "#7bc47f", "#4f9d69", "#6aa9e8", "#4f6fae",
  "#b185db", "#e58fb1", "#5fc2c0", "#f2ead8", "#8b6a4a", "#59657a", "#c9a27a",
];
const BOTTOMS = ["#4f6fae", "#5b4a3a", "#6b5a8a", "#3f6a6a", "#3f4a5a", "#8b6a4a", "#7a8a4a", "#a05a4a"];
const BOOTS = ["#5b3a24", "#3a2a22", "#7a5a3a", "#2f3440", "#8a3a2a"];
const CREAM = "#fdf6e3";

/** A colour made darker (f below 0) or lighter (f above 0). */
function tone(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(f < 0 ? c * (1 + f) : c + (255 - c) * f);
  return `rgb(${mix(n >> 16)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}

/** A repeatable stream of numbers from 0 to 1 for a piece of text. */
function numbersFrom(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), h | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lookFor(text: string): Look {
  const r = numbersFrom(text);
  const one = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
  const hairStyle = Math.floor(r() * 9);
  const top = Math.floor(r() * 6);
  const topColor = one(CLOTHES);
  const tall = hairStyle === 4 || hairStyle === 5; // a bun or curls leave no room for a hat
  const hatRoll = r();
  const hat = hatRoll < 0.5 ? 0 : tall ? (hatRoll < 0.75 ? 4 : 5) : 1 + Math.floor((hatRoll - 0.5) * 10);
  const beardRoll = r();
  return {
    skin: one(SKINS),
    hair: r() < 0.93 ? one(HAIRS) : one(DYED),
    hairStyle,
    hat,
    hatColor: hat === 1 ? "#e9c46a" : one(CLOTHES.filter((c) => c !== topColor)),
    top,
    topColor,
    bottom: one(BOTTOMS.filter((c) => c !== topColor)),
    boots: one(BOOTS),
    longSleeves: r() < 0.5,
    glasses: r() < 0.18,
    beard: top !== 5 && ![1, 3, 4, 8].includes(hairStyle) && beardRoll < 0.26 ? (beardRoll < 0.15 ? 1 : 2) : 0,
    scarf: r() < 0.15 ? one(CLOTHES.filter((c) => c !== topColor)) : "",
    freckles: r() < 0.2,
  };
}

const BLUSH = "#f29a8c";
const LENS = "#d6ecff";

function hatOn(p: Pen, k: Look, oy: number, view: "front" | "back" | "side") {
  const c = k.hatColor;
  if (k.hat === 1) {
    p.r(4, 3 + oy, 8, 5, c);
    p.r(5, 3 + oy, 3, 1, tone(c, 0.3));
    p.r(4, 6 + oy, 8, 1, "#b5544d");
    p.r(1, 8 + oy, 14, 2, tone(c, -0.12));
    p.r(1, 8 + oy, 14, 1, c);
  } else if (k.hat === 2) {
    p.r(4, 5 + oy, 8, 3, c);
    p.r(5, 5 + oy, 3, 1, tone(c, 0.25));
    if (view === "front") p.r(3, 8 + oy, 10, 1, tone(c, -0.28));
    else if (view === "side") p.r(9, 8 + oy, 6, 1, tone(c, -0.28));
    else p.r(4, 8 + oy, 8, 1, c);
  } else if (k.hat === 3) {
    p.r(4, 4 + oy, 8, 4, c);
    p.r(3, 7 + oy, 10, 2, tone(c, 0.25));
    p.r(7, 2 + oy, 2, 2, CREAM);
  } else if (k.hat === 4) {
    p.r(view === "side" ? 3 : 3, 8 + oy, view === "side" ? 9 : 10, 1, c);
  } else if (k.hat === 5 && view !== "back") {
    const x = view === "front" ? 10 : 5;
    p.r(x, 7 + oy, 3, 3, "#f48fb1");
    p.r(x + 1, 6 + oy, 1, 5, "#f48fb1");
    p.r(x + 1, 8 + oy, 1, 1, "#ffe27a");
  }
}

function personFront(p: Pen, f: number, k: Look, back: boolean) {
  const oy = f % 2;
  const liftL = f === 1 ? 1 : 0;
  const liftR = f === 3 ? 1 : 0;
  const skin2 = tone(k.skin, -0.14);
  const top2 = tone(k.topColor, -0.17);
  const hair2 = tone(k.hair, -0.2);
  const hairHi = tone(k.hair, 0.22);
  const dress = k.top === 5;
  const leg = dress ? k.skin : k.bottom;
  const bootHi = tone(k.boots, 0.22);

  // Legs and boots.
  for (const [x, lift, shade] of [[5, liftL, 7], [8, liftR, 8]]) {
    p.r(x, 26, 3, 4 - lift, leg);
    p.r(shade, 26, 1, 4 - lift, tone(leg, -0.14));
    p.r(x, 30 - lift, 3, 2, k.boots);
    p.r(x, 30 - lift, 3, 1, bootHi);
  }
  if (dress) {
    p.r(4, 23, 8, 2, k.topColor);
    p.r(3, 25, 10, 3, k.topColor);
    p.r(3, 27, 10, 1, top2);
    p.r(12, 25, 1, 2, top2);
  } else {
    p.r(4, 23, 8, 4, k.bottom);
    p.r(4, 23, 8, 1, tone(k.bottom, -0.22));
  }

  // Torso, then arms (bare below a short sleeve).
  p.r(4, 17 + oy, 8, 7, k.topColor);
  p.r(11, 17 + oy, 1, 7, top2);
  const sleeve = k.longSleeves ? 6 : 3;
  for (const [x, y] of [[2, 17 + oy + liftL - liftR], [12, 17 + oy + liftR - liftL]]) {
    p.r(x, y, 2, 8, k.skin);
    p.r(x, y, 2, sleeve, top2);
    p.r(x, y, 2, 1, k.topColor);
  }

  const over = k.bottom;
  if (k.top === 1) {
    // Overalls: straps and a bib in front, crossed straps behind.
    p.r(5, 17 + oy, 1, back ? 5 : 3, over);
    p.r(10, 17 + oy, 1, back ? 5 : 3, over);
    p.r(5, (back ? 21 : 19) + oy, 6, back ? 3 : 5, over);
    if (!back) {
      p.r(7, 20 + oy, 2, 2, tone(over, 0.22));
      p.r(5, 19 + oy, 1, 1, "#f0c040");
      p.r(10, 19 + oy, 1, 1, "#f0c040");
    }
  } else if (k.top === 2) {
    if (back) {
      p.r(4, 21 + oy, 8, 1, CREAM);
      p.r(7, 22 + oy, 2, 2, CREAM);
    } else {
      p.r(6, 17 + oy, 1, 2, CREAM);
      p.r(9, 17 + oy, 1, 2, CREAM);
      p.r(5, 19 + oy, 6, 8, CREAM);
      p.r(7, 22 + oy, 2, 2, tone(CREAM, -0.14));
      p.r(5, 26 + oy, 6, 1, tone(CREAM, -0.14));
    }
  } else if (k.top === 3) {
    for (const y of [18, 20, 22]) p.r(4, y + oy, 8, 1, CREAM);
  } else if (k.top === 4) {
    if (!back) p.r(6, 17 + oy, 4, 7, CREAM);
    p.r(5, 17 + oy, 1, 7, top2);
    p.r(10, 17 + oy, 1, 7, top2);
    if (back) p.r(4, 23 + oy, 8, 1, top2);
  } else if (!back) {
    p.r(6, 17 + oy, 4, 1, tone(k.topColor, 0.25));
    if (dress) p.r(4, 22 + oy, 8, 1, top2);
    else for (const y of [19, 21]) p.r(8, y + oy, 1, 1, top2);
  }
  if (k.scarf) {
    p.r(4, 17 + oy, 8, 2, k.scarf);
    if (!back) p.r(9, 19 + oy, 2, 3, tone(k.scarf, -0.16));
  }

  // Hair that hangs behind the head.
  if (k.hairStyle === 5) {
    p.r(2, 5 + oy, 12, 10, k.hair);
    p.r(3, 4 + oy, 10, 1, k.hair);
    p.r(4, 5 + oy, 3, 1, hairHi);
  }

  // Head.
  p.r(4, 8 + oy, 8, 9, k.skin);
  p.r(3, 10 + oy, 10, 5, k.skin);
  p.r(5, 16 + oy, 6, 1, skin2);

  const cap = () => {
    p.r(4, 7 + oy, 8, 3, k.hair);
    p.r(3, 8 + oy, 2, 5, k.hair);
    p.r(11, 8 + oy, 2, 5, k.hair);
    p.r(6, 7 + oy, 3, 1, hairHi);
  };
  const pigtails = () => {
    p.r(1, 11 + oy, 2, 6, hair2);
    p.r(13, 11 + oy, 2, 6, hair2);
    p.r(1, 11 + oy, 2, 1, k.hatColor);
    p.r(13, 11 + oy, 2, 1, k.hatColor);
  };
  if (back) {
    const s = k.hairStyle;
    if (s === 7) {
      p.r(3, 11 + oy, 1, 2, skin2);
      p.r(12, 11 + oy, 1, 2, skin2);
    } else if (s === 2) {
      p.r(4, 7 + oy, 8, 6, k.hair);
      p.r(3, 8 + oy, 10, 4, k.hair);
    } else if (s !== 5) {
      p.r(3, 7 + oy, 10, 8, k.hair);
      p.r(4, 15 + oy, 8, 1, k.hair);
      p.r(5, 8 + oy, 3, 1, hairHi);
    } else p.r(4, 15 + oy, 8, 1, k.hair);
    if (s === 1) {
      p.r(2, 10 + oy, 12, 9, k.hair);
      p.r(3, 18 + oy, 10, 1, hair2);
    }
    if (s === 3) {
      p.r(7, 13 + oy, 2, 7, hair2);
      p.r(7, 13 + oy, 2, 1, k.hatColor);
    }
    if (s === 4) {
      p.r(6, 4 + oy, 4, 3, k.hair);
      p.r(7, 4 + oy, 2, 1, hairHi);
    }
    if (s === 8) pigtails();
  } else {
    // Face.
    if (k.glasses) {
      p.r(5, 12 + oy, 6, 2, LENS);
      p.r(5, 11 + oy, 6, 1, "#4a4350");
      p.r(8, 12 + oy, 1, 1, "#4a4350");
    }
    p.r(6, 12 + oy, 1, 2, OUTLINE);
    p.r(9, 12 + oy, 1, 2, OUTLINE);
    p.r(4, 14 + oy, 2, 1, BLUSH);
    p.r(10, 14 + oy, 2, 1, BLUSH);
    p.r(7, 15 + oy, 2, 1, "#c97b63");
    if (k.freckles) {
      p.r(5, 13 + oy, 1, 1, skin2);
      p.r(10, 13 + oy, 1, 1, skin2);
    }
    if (k.beard === 1) {
      p.r(4, 14 + oy, 8, 3, k.hair);
      p.r(3, 12 + oy, 1, 3, k.hair);
      p.r(12, 12 + oy, 1, 3, k.hair);
      p.r(7, 15 + oy, 2, 1, hair2);
    } else if (k.beard === 2) p.r(6, 15 + oy, 4, 1, k.hair);

    const s = k.hairStyle;
    if (s === 2) {
      p.r(4, 7 + oy, 8, 2, k.hair);
      p.r(3, 8 + oy, 1, 3, k.hair);
      p.r(12, 8 + oy, 1, 3, k.hair);
    } else if (s === 5) {
      p.r(4, 7 + oy, 8, 3, k.hair);
      p.r(3, 8 + oy, 2, 4, k.hair);
      p.r(11, 8 + oy, 2, 4, k.hair);
    } else if (s === 6) {
      cap();
      p.r(4, 10 + oy, 5, 1, k.hair);
      p.r(4, 11 + oy, 2, 1, k.hair);
    } else if (s === 7) p.r(6, 8 + oy, 2, 1, tone(k.skin, 0.25));
    else cap();
    if (s === 1) {
      p.r(2, 9 + oy, 2, 10, k.hair);
      p.r(12, 9 + oy, 2, 10, k.hair);
      p.r(2, 18 + oy, 2, 1, hair2);
      p.r(12, 18 + oy, 2, 1, hair2);
    }
    if (s === 3) p.r(12, 6 + oy, 2, 4, hair2);
    if (s === 4) {
      p.r(6, 4 + oy, 4, 3, k.hair);
      p.r(7, 4 + oy, 2, 1, hairHi);
    }
    if (s === 8) pigtails();
  }
  hatOn(p, k, oy, back ? "back" : "front");
}

function personSide(p: Pen, f: number, k: Look) {
  const oy = f % 2;
  const skin2 = tone(k.skin, -0.14);
  const top2 = tone(k.topColor, -0.17);
  const hair2 = tone(k.hair, -0.2);
  const hairHi = tone(k.hair, 0.22);
  const dress = k.top === 5;
  const leg = dress ? k.skin : k.bottom;
  const boot = (x: number, y: number, w: number) => {
    p.r(x, y, w, 2, k.boots);
    p.r(x, y, w, 1, tone(k.boots, 0.22));
  };
  if (f === 1) {
    p.r(4, 26, 3, 3, leg);
    boot(3, 29, 3);
    p.r(8, 26, 3, 4, leg);
    boot(8, 30, 4);
  } else if (f === 3) {
    p.r(9, 26, 3, 3, leg);
    boot(10, 29, 3);
    p.r(5, 26, 3, 4, leg);
    boot(5, 30, 4);
  } else {
    p.r(6, 26, 4, 4, leg);
    boot(6, 30, 5);
  }
  if (dress) {
    p.r(5, 23, 6, 2, k.topColor);
    p.r(4, 25, 8, 3, k.topColor);
    p.r(4, 27, 8, 1, top2);
  } else {
    p.r(5, 23, 6, 4, k.bottom);
    p.r(5, 23, 6, 1, tone(k.bottom, -0.22));
  }
  p.r(5, 17 + oy, 6, 7, k.topColor);
  p.r(5, 17 + oy, 1, 7, top2);
  if (k.top === 1) {
    p.r(8, 19 + oy, 3, 5, k.bottom);
    p.r(8, 17 + oy, 1, 2, k.bottom);
  } else if (k.top === 2) p.r(9, 19 + oy, 2, 8, CREAM);
  else if (k.top === 3) for (const y of [18, 20, 22]) p.r(5, y + oy, 6, 1, CREAM);
  else if (k.top === 4) p.r(10, 17 + oy, 1, 7, CREAM);
  else if (dress) p.r(5, 22 + oy, 6, 1, top2);
  if (k.scarf) {
    p.r(5, 17 + oy, 6, 2, k.scarf);
    p.r(4, 18 + oy, 2, 4, tone(k.scarf, -0.16));
  }
  const swing = f === 1 ? 2 : f === 3 ? -2 : 0;
  p.r(7 + swing, 18 + oy, 2, 8, k.skin);
  p.r(7 + swing, 18 + oy, 2, k.longSleeves ? 6 : 3, top2);

  const s = k.hairStyle;
  if (s === 5) {
    p.r(1, 5 + oy, 11, 10, k.hair);
    p.r(2, 4 + oy, 9, 1, k.hair);
    p.r(4, 5 + oy, 3, 1, hairHi);
  }
  if (s === 1) {
    p.r(2, 8 + oy, 5, 11, k.hair);
    p.r(2, 18 + oy, 5, 1, hair2);
  }
  p.r(4, 8 + oy, 8, 9, k.skin);
  p.r(5, 10 + oy, 8, 5, k.skin);
  p.r(6, 16 + oy, 6, 1, skin2);
  if (s === 2) {
    p.r(4, 7 + oy, 7, 2, k.hair);
    p.r(3, 8 + oy, 4, 4, k.hair);
  } else if (s === 7) {
    p.r(7, 12 + oy, 1, 2, skin2);
    p.r(7, 8 + oy, 2, 1, tone(k.skin, 0.25));
  } else {
    p.r(3, 7 + oy, 6, 7, k.hair);
    p.r(4, 7 + oy, 8, 3, k.hair);
    p.r(6, 7 + oy, 3, 1, hairHi);
  }
  if (s === 3) {
    p.r(1, 10 + oy, 3, 2, k.hair);
    p.r(1, 12 + oy, 2, 5, hair2);
    p.r(2, 10 + oy, 1, 2, k.hatColor);
  }
  if (s === 4) {
    p.r(2, 5 + oy, 4, 3, k.hair);
    p.r(3, 5 + oy, 2, 1, hairHi);
  }
  if (s === 6) p.r(9, 10 + oy, 3, 1, k.hair);
  if (s === 8) {
    p.r(3, 12 + oy, 2, 6, hair2);
    p.r(3, 12 + oy, 2, 1, k.hatColor);
  }
  if (k.glasses) {
    p.r(9, 12 + oy, 3, 2, LENS);
    p.r(7, 12 + oy, 2, 1, "#4a4350");
    p.r(9, 11 + oy, 3, 1, "#4a4350");
  }
  p.r(10, 12 + oy, 1, 2, OUTLINE);
  p.r(9, 14 + oy, 2, 1, BLUSH);
  if (k.freckles) p.r(11, 13 + oy, 1, 1, skin2);
  if (k.beard === 1) {
    p.r(8, 14 + oy, 5, 3, k.hair);
    p.r(8, 12 + oy, 1, 2, k.hair);
  } else if (k.beard === 2) p.r(11, 15 + oy, 2, 1, k.hair);
  hatOn(p, k, oy, "side");
}

/** Which person already has each look, so that no two people share one. */
const lookOwners = new Map<string, string>();

/**
 * The sprite for one person, made from anything that identifies them (a
 * session id, a name, any text). The same text always gives the same
 * person, and different texts give people who look different. Returns the
 * key to draw them with: a 16x32 sheet, rows down, right, up, left, with
 * four walk frames each.
 */
export function characterFor(person: string): string {
  const key = `person:${person}`;
  if (registry.has(key)) return key;
  let look = lookFor(person);
  for (let n = 1; (lookOwners.get(JSON.stringify(look)) ?? person) !== person; n++) look = lookFor(`${person}#${n}`);
  lookOwners.set(JSON.stringify(look), person);
  define(key, 16, 32, (p, frame) => {
    const dir = Math.floor(frame / 4);
    const f = frame % 4;
    if (dir === 0) personFront(p, f, look, false);
    else if (dir === 2) personFront(p, f, look, true);
    else if (dir === 1) personSide(p, f, look);
    else {
      p.c.save();
      p.c.translate(16, 0);
      p.c.scale(-1, 1);
      personSide(p, f, look);
      p.c.restore();
    }
  }, { cols: 4, rows: 4, outline: true });
  return key;
}

// ---------------------------------------------------------------------------
// Speech bubble, icons and small effects
// ---------------------------------------------------------------------------

function defineEmotes() {
  define("bubble", 20, 22, (p) => {
    p.r(2, 1, 16, 16, "#ffffff");
    p.r(1, 2, 18, 14, "#ffffff");
    p.r(5, 17, 4, 2, "#ffffff");
    p.r(5, 19, 2, 1, "#ffffff");
  }, OL);

  const icon = (name: string, paint: Painter, cols = 1) => define(`icon-${name}`, 12, 12, paint, { cols });
  icon("thinking", (p, f) => {
    for (let i = 0; i < 3; i++) if (i < f) p.r(1 + i * 4, 5, 3, 3, "#5b5670");
  }, 4);
  icon("waiting", (p) => {
    p.r(5, 1, 3, 6, "#e23d44");
    p.r(5, 9, 3, 2, "#e23d44");
  });
  icon("zzz", (p) => {
    p.r(1, 2, 5, 1, "#4f7cc4");
    p.r(3, 3, 2, 1, "#4f7cc4");
    p.r(2, 4, 2, 1, "#4f7cc4");
    p.r(1, 5, 5, 1, "#4f7cc4");
    p.r(7, 6, 4, 1, "#77a0e4");
    p.r(9, 7, 1, 1, "#77a0e4");
    p.r(8, 8, 1, 1, "#77a0e4");
    p.r(7, 9, 4, 1, "#77a0e4");
  });
  icon("happy", (p) => {
    p.r(2, 2, 3, 3, "#e23d44");
    p.r(7, 2, 3, 3, "#e23d44");
    p.r(1, 3, 10, 3, "#e23d44");
    p.r(2, 6, 8, 1, "#e23d44");
    p.r(3, 7, 6, 1, "#e23d44");
    p.r(4, 8, 4, 1, "#e23d44");
    p.r(5, 9, 2, 1, "#e23d44");
    p.r(2, 3, 2, 1, "#ff9a9a");
  });
  icon("done", (p) => {
    p.r(5, 0, 2, 12, "#f0c040");
    p.r(0, 5, 12, 2, "#f0c040");
    p.r(3, 3, 6, 6, "#ffd166");
    p.r(5, 5, 2, 2, "#fff6cf");
  });
  icon("note", (p) => {
    p.r(4, 1, 6, 2, "#5b5670");
    p.r(4, 1, 1, 8, "#5b5670");
    p.r(9, 1, 1, 7, "#5b5670");
    p.r(2, 8, 3, 2, "#5b5670");
    p.r(7, 7, 3, 2, "#5b5670");
  });
  icon("reading", (p) => {
    p.r(0, 2, 12, 8, "#2a9d8f");
    p.r(1, 2, 10, 7, "#fdf6e3");
    p.r(5, 2, 2, 8, "#c9bfa5");
    p.r(2, 4, 2, 1, "#9a9690");
    p.r(8, 4, 2, 1, "#9a9690");
    p.r(2, 6, 2, 1, "#9a9690");
    p.r(8, 6, 2, 1, "#9a9690");
  });
  icon("searching", (p) => {
    p.e(5, 5, 4, 4, "#5b5670");
    p.e(5, 5, 2, 2, "#c4e9fb");
    p.r(8, 8, 2, 2, "#5b5670");
    p.r(9, 9, 2, 2, "#5b5670");
  });
  icon("typing", (p) => {
    p.r(5, 5, 1, 6, "#4a9e4f");
    p.r(2, 4, 3, 2, "#6cc067");
    p.r(6, 2, 4, 2, "#6cc067");
    p.r(6, 6, 3, 1, "#6cc067");
    p.r(1, 10, 10, 2, "#8c5c3b");
  });
  icon("drop", (p) => {
    p.r(5, 1, 2, 2, "#4c9fde");
    p.r(4, 3, 4, 2, "#4c9fde");
    p.e(6, 7, 3, 3, "#4c9fde");
    p.r(4, 6, 1, 2, "#c4e9fb");
  });
  icon("running", (p) => {
    p.e(6, 6, 4, 4, "#6b6f7a");
    p.e(6, 6, 1, 1, "#ffffff");
    for (const [x, y] of [[5, 0], [5, 10], [0, 5], [10, 5]]) p.r(x, y, 2, 2, "#6b6f7a");
    for (const [x, y] of [[1, 1], [9, 1], [1, 9], [9, 9]]) p.r(x, y, 2, 2, "#6b6f7a");
  });
  icon("testing", (p) => {
    p.e(6, 6, 4, 5, "#fdf6e3");
    p.e(6, 6, 3, 4, "#fff7e3");
    p.r(3, 9, 6, 1, "#e8dcc0");
    p.r(4, 4, 1, 2, "#ffffff");
    p.r(2, 11, 8, 1, "#e6c85a");
  });
  icon("data", (p) => {
    p.e(5, 6, 4, 3, "#4c9fde");
    p.r(8, 4, 3, 1, "#4c9fde");
    p.r(9, 5, 2, 3, "#4c9fde");
    p.r(8, 8, 3, 1, "#4c9fde");
    p.r(3, 5, 1, 1, OUTLINE);
    p.r(4, 7, 3, 1, "#9fd2f2");
  });
  icon("shipping", (p) => {
    p.r(1, 3, 10, 8, "#bd8f5a");
    p.r(1, 3, 10, 2, "#d3a873");
    p.r(5, 3, 2, 8, "#946d3f");
    p.r(1, 6, 10, 1, "#946d3f");
  });

  define("fx-can", 16, 16, (p, f) => {
    p.r(2, 5, 6, 6, "#8f9bb3");
    p.r(2, 5, 6, 1, "#b7c1d6");
    p.r(8, 7, 4, 1, "#8f9bb3");
    p.r(11, 6, 2, 3, "#8f9bb3");
    p.r(4, 3, 3, 2, "#6f7b93");
    for (let k = 0; k < 3; k++) p.r(12 + (k % 2), 9 + ((f * 2 + k * 2) % 6), 1, 2, "#8fd0f0");
  }, { cols: 2 });
  define("fx-rod", 24, 28, (p, f) => {
    for (let k = 0; k < 12; k++) p.r(22 - k, 12 - k, 2, 1, "#7d5433");
    for (let y = 2; y < 21 + f; y += 2) p.r(10, y, 1, 1, "#f1f6f1");
    p.r(9, 21 + f, 3, 2, "#e23d44");
    p.r(9, 23 + f, 3, 1, "#fdf6e3");
    p.r(6 - f, 25, 9 + f * 2, 1, "rgba(255,255,255,0.6)");
  }, { cols: 2 });
  define("fx-sparkle", 28, 28, (p, f) => {
    const pts = [[4, 8], [23, 5], [7, 22], [22, 20], [14, 2]];
    pts.forEach(([x, y], i) => {
      if ((i + f) % 3 === 0) return;
      p.r(x, y - 2, 1, 5, "#ffd166");
      p.r(x - 2, y, 5, 1, "#ffd166");
      p.r(x, y, 1, 1, "#ffffff");
    });
  }, { cols: 3 });
  define("fx-feed", 16, 16, (p, f) => {
    for (let k = 0; k < 4; k++) {
      const t = ((f + k) % 3) / 2;
      p.r(2 + k * 3 + t * 3, 4 + t * 8 - Math.sin(t * Math.PI) * 3, 1, 1, "#f0c040");
    }
  }, { cols: 3 });
  // ----- a session that is hunting a bug, or upgrading something -----
  icon("bug", (p) => {
    p.e(6, 7, 3, 3, "#d6453d");
    p.r(6, 4, 1, 7, "#7a1f1c");
    p.r(5, 2, 3, 2, OUTLINE);
    for (const y of [5, 7, 9]) {
      p.r(1, y, 2, 1, OUTLINE);
      p.r(9, y, 2, 1, OUTLINE);
    }
  });
  icon("upgrade", (p) => {
    p.r(5, 1, 2, 1, "#3f9b4b");
    p.r(4, 2, 4, 1, "#3f9b4b");
    p.r(3, 3, 6, 1, "#3f9b4b");
    p.r(2, 4, 8, 1, "#3f9b4b");
    p.r(5, 5, 2, 6, "#3f9b4b");
    p.r(5, 2, 1, 8, "#8fd88a");
  });
  define("fx-hit", 10, 10, (p) => {
    p.r(4, 0, 2, 10, "#ffe27a");
    p.r(0, 4, 10, 2, "#ffe27a");
    p.r(2, 2, 6, 6, "#ffe27a");
    p.r(3, 3, 4, 4, "#ffffff");
  });
  // Pests, all drawn facing left; each has two frames.
  define("pest-crow", 16, 14, (p, f) => {
    p.e(8, 8, 4, 3, "#2d2a3a");
    p.e(4, 6, 2, 2, "#2d2a3a");
    p.r(0, 6, 2, 1, "#f0b030");
    p.r(3, 5, 1, 1, "#ffffff");
    p.r(11, 8, 4, 2, "#2d2a3a");
    if (f) p.r(6, 10, 6, 3, "#443f58");
    else p.r(6, 2, 6, 4, "#443f58");
  }, { cols: 2, outline: true });
  define("pest-fox", 20, 12, (p, f) => {
    p.r(6, 5, 9, 4, "#d9722b");
    p.r(2, 3, 5, 4, "#d9722b");
    p.r(3, 2, 1, 1, "#d9722b");
    p.r(6, 2, 1, 1, "#d9722b");
    p.r(0, 5, 2, 2, "#fff7e3");
    p.r(0, 5, 1, 1, OUTLINE);
    p.r(3, 4, 1, 1, OUTLINE);
    p.r(14, 3 + f, 5, 3, "#d9722b");
    p.r(18, 3 + f, 2, 3, "#fff7e3");
    p.r(7 - f, 9, 1, 2, "#5a2e14");
    p.r(9 + f, 9, 1, 2, "#5a2e14");
    p.r(13 - f, 9, 1, 2, "#5a2e14");
  }, { cols: 2, outline: true });
  define("pest-rat", 14, 9, (p, f) => {
    p.e(8, 5, 4, 2, "#8a8590");
    p.r(1, 4, 4, 3, "#8a8590");
    p.r(4, 2, 2, 2, "#e8a0a8");
    p.r(0, 5, 1, 1, "#e8a0a8");
    p.r(2, 4, 1, 1, OUTLINE);
    p.r(12, 5 + f, 2, 1, "#e8a0a8");
    p.r(5 + f, 7, 1, 1, "#5d5963");
    p.r(10 - f, 7, 1, 1, "#5d5963");
  }, { cols: 2, outline: true });
  define("pest-pike", 18, 16, (p, f) => {
    const y = 8 - f * 3;
    p.e(9, y, 6, 3, "#4f8a5b");
    p.r(5, y + 1, 9, 2, "#cfe3b0");
    p.r(15, y - 3, 2, 6, "#3c6e47");
    p.r(8, y - 4, 4, 2, "#3c6e47");
    p.r(5, y - 1, 1, 1, "#ffffff");
    p.r(2, y + 1, 3, 1, "#ffffff");
    p.r(2, 14, 4, 1, "rgba(255,255,255,0.8)");
    p.r(11, 14 - f, 5, 1, "rgba(255,255,255,0.8)");
  }, { cols: 2, outline: true });
  // Building jobs, two frames each.
  define("up-house", 18, 16, (p, f) => {
    p.r(1, 12, 14, 3, "#c79a5e");
    p.r(1, 12, 14, 1, "#e2bd85");
    p.r(3, 9, 14, 3, "#b0834a");
    p.r(3, 9, 14, 1, "#d3a873");
    if (f) {
      p.r(7, 6, 7, 2, "#7d5433");
      p.r(13, 4, 3, 5, "#8f9bb3");
    } else {
      p.r(9, 1, 2, 7, "#7d5433");
      p.r(7, 0, 6, 3, "#8f9bb3");
    }
  }, { cols: 2, outline: true });
  define("up-farm", 18, 16, (p, f) => {
    p.r(8, 9, 2, 7, "#8f9bb3");
    p.r(6, 8, 6, 2, "#6f7b93");
    p.r(8, 6, 2, 2, "#b7c1d6");
    const drops = f ? [[5, 3], [12, 3], [2, 6], [15, 6], [0, 10], [17, 10]] : [[6, 5], [11, 5], [3, 4], [14, 4], [1, 8], [16, 8]];
    for (const [x, y] of drops) p.r(x, y, 1, 2, "#8fd0f0");
  }, { cols: 2 });
  define("up-livestock", 18, 18, (p, f) => {
    p.r(0, 11, 7, 2, "#b0834a");
    p.r(7, 7 + f * 2, 3, 11 - f * 2, "#c79a5e");
    p.r(7, 7 + f * 2, 3, 1, "#e2bd85");
    p.r(5, f * 3, 7, 4, "#7d5433");
    p.r(5, f * 3, 7, 1, "#9b6d47");
    p.r(12, 1 + f * 3, 5, 2, "#5a3c22");
  }, { cols: 2, outline: true });
  define("up-lake", 18, 16, (p, f) => {
    p.r(1, 8, 16, 3, "#b98a52");
    p.r(1, 8, 16, 1, "#d6ab73");
    p.r(6, 8, 1, 3, "#7a582f");
    p.r(11, 8, 1, 3, "#7a582f");
    p.r(2, 11, 2, 4, "#7a582f");
    p.r(14, 11, 2, 4, "#7a582f");
    p.r(8, 1 + f * 3, 4, 2, "#8f9bb3");
    p.r(9, 3 + f * 3, 2, 3, "#7d5433");
    p.r(0, 15 - f, 6, 1, "rgba(255,255,255,0.6)");
  }, { cols: 2, outline: true });
  define("fx-parcel", 10, 9, (p) => {
    p.r(1, 1, 8, 7, "#cfa871");
    p.r(4, 1, 2, 7, "#a8824f");
    p.r(1, 3, 8, 1, "#a8824f");
  }, OL);
}

// ---------------------------------------------------------------------------
// Sprites kept as pixel grids in art/*.sprites.json
// ---------------------------------------------------------------------------

/**
 * One sprite in art/*.sprites.json. Each row is a string with one character per
 * pixel: a palette key, or "." for see-through. Use `frames` instead of
 * `rows` for an animated sprite. Rows may be packed; see spriteCodec.ts.
 */
type ArtSprite = {
  w: number;
  h: number;
  palette: Record<string, string>;
  rows?: string[];
  frames?: string[][];
};

function defineArt() {
  for (const [key, art] of Object.entries({ ...groundArt, ...treeArt, ...plantArt, ...lampArt, ...propArt, ...cropArt, ...animalArt, ...buildingArt } as unknown as Record<string, ArtSprite>)) {
    let frames: string[][];
    try {
      frames = unpackFrames(art.frames ?? [art.rows ?? []]);
    } catch (e) {
      throw new Error(`sprite ${key}: ${(e as Error).message}`);
    }
    for (const frame of frames) {
      if (frame.length !== art.h || frame.some((row) => row.length !== art.w)) {
        throw new Error(`sprite ${key}: its rows do not fill ${art.w}x${art.h}`);
      }
    }
    define(key, art.w, art.h, (p, f) => {
      frames[f].forEach((row, y) => {
        // Paint each run of one colour as a single strip.
        for (let x = 0, end = 0; x < row.length; x = end) {
          end = x + 1;
          while (end < row.length && row[end] === row[x]) end++;
          const color = art.palette[row[x]];
          if (color) p.r(x, y, end - x, 1, color);
        }
      });
    }, { cols: frames.length });
  }
}

let built = false;

/** Paint every placeholder. Safe to call more than once. */
export function buildSprites() {
  if (built) return;
  built = true;
  defineArt();
  defineTiles();
  defineProps();
  defineEmotes();
}
