// Every picture in the village comes from this registry, looked up by key.
//
// Sprites come from three places, later ones winning:
// 1. The villagers (drawn by the code in villager.ts, because each one's look
//    is made from a seed), and their speech icons and the small effects,
//    drawn by the code in this file.
// 2. Our own art in art/pictures/*.png, listed in art/pictures.json:
//    everything else (ground, trees, plants, props, lamps, buildings, crops
//    and animals), painted by the scripts/make-*.mjs scripts at four picture
//    pixels to a village pixel (two for the ground).
// 3. PNGs listed in public/sprites/manifest.json (see the README there).
// Nothing else in the app needs to change when art moves between these: the
// map, the agents and the camera only ever ask for a sprite by key.

import pictureList from "./art/pictures.json";
import { lookFor, paintPortrait, paintVillager, VILLAGER_COLS, type Look, type Mood } from "./villager.ts";

export type Sprite = {
  img: HTMLCanvasElement | HTMLImageElement;
  w: number; // one frame, in village pixels
  h: number;
  cols: number;
  rows: number;
  /**
   * How finely the picture is drawn: picture pixels to each village pixel.
   * 1 for most sprites; 2 or 4 means a frame is that many times as many
   * pixels each way and is shown at the same size, so it holds finer detail.
   */
  res: number;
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

/**
 * Smaller copies of fine sheets, made the first time one is needed: for a
 * sheet drawn at 4 picture pixels to a village pixel, one at 2 and one at 1.
 * Drawing from the copy nearest the size on screen keeps a fine sprite from
 * breaking into speckles when the village is zoomed out.
 */
const smaller = new WeakMap<object, Map<number, HTMLCanvasElement>>();

/** The sheet of `s` at `k` picture pixels to a village pixel (a power of two, at most its own). */
function sheetAt(s: Sprite, k: number): HTMLCanvasElement | HTMLImageElement {
  if (k >= s.res) return s.img;
  let made = smaller.get(s.img);
  if (!made) smaller.set(s.img, (made = new Map()));
  let copy = made.get(k);
  if (!copy) {
    // Halve one step at a time, which averages every pixel in.
    const from = sheetAt(s, k * 2);
    copy = document.createElement("canvas");
    copy.width = s.w * s.cols * k;
    copy.height = s.h * s.rows * k;
    const ctx = copy.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(from, 0, 0, copy.width, copy.height);
    made.set(k, copy);
  }
  return copy;
}

/** How fine a copy of `s` to draw from, given how large `ctx` is drawing: no finer than the screen can show. */
function fineness(ctx: CanvasRenderingContext2D, s: Sprite): number {
  if (s.res === 1) return 1;
  const scale = Math.abs(ctx.getTransform().a);
  let k = 1;
  while (k < s.res && k < scale) k *= 2;
  return k;
}

/** Mirrored copies of sheets, made the first time one is needed. */
const mirrors = new WeakMap<object, HTMLCanvasElement>();

function sheet(s: Sprite, flip: boolean, k = s.res): HTMLCanvasElement | HTMLImageElement {
  const plain = sheetAt(s, k);
  if (!flip) return plain;
  let m = mirrors.get(plain);
  if (!m) {
    m = document.createElement("canvas");
    const w = s.w * k;
    const h = s.h * k;
    m.width = w * s.cols;
    m.height = h * s.rows;
    const ctx = m.getContext("2d")!;
    // Each frame is mirrored in place, so frames keep their positions.
    for (let c = 0; c < s.cols; c++) {
      for (let r = 0; r < s.rows; r++) {
        ctx.setTransform(-1, 0, 0, 1, (c + 1) * w, r * h);
        ctx.drawImage(plain, c * w, r * h, w, h, 0, 0, w, h);
      }
    }
    mirrors.set(plain, m);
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
  const k = fineness(ctx, s);
  ctx.drawImage(sheet(s, flip, k), sx * k, sy * k, s.w * k, s.h * k, Math.round(x), Math.round(y), s.w, s.h);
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
  const s = sprite(key);
  const k = fineness(ctx, s);
  ctx.drawImage(sheet(s, flip, k), px * k, py * k, pw * k, ph * k, x + px, y + py, pw, ph);
}

/** A fine picture kept as a PNG file in src/art/pictures/, as listed in src/art/pictures.json. */
type Picture = {
  /** The size of one frame, in picture pixels. */
  w: number;
  h: number;
  /** Picture pixels to each village pixel. */
  res: number;
  /** How many frames stand side by side in the file. */
  frames: number;
  /**
   * For a picture of one frame that should sway: the app makes the two
   * leaning frames itself. Rows above `still` are pushed sideways, the top
   * row by `lean` picture pixels and less further down.
   */
  sway?: { lean: number; still: number };
};

const pictureFiles = import.meta.glob<string>("./art/pictures/*.png", { eager: true, query: "?url", import: "default" });
let picturesLoading: Promise<void> | undefined;

/**
 * Load the sprites that are kept as PNG files (the trees, plants, props,
 * lamps and ground tiles, painted by the scripts/make-*.mjs scripts). They must be
 * loaded before the village is drawn; the app waits for this at start-up.
 */
export function loadPictures(): Promise<void> {
  return (picturesLoading ??= Promise.all(
    Object.entries(pictureList as Record<string, Picture>).map(async ([key, p]) => {
      const img = new Image();
      img.src = pictureFiles[`./art/pictures/${key}.png`] ?? "";
      try {
        await img.decode();
      } catch {
        throw new Error(`sprite ${key}: could not load src/art/pictures/${key}.png`);
      }
      if (img.width !== p.w * p.frames || img.height !== p.h) {
        throw new Error(`sprite ${key}: its file is ${img.width}x${img.height}, the list says ${p.w * p.frames}x${p.h}`);
      }
      const cols = p.sway && p.frames === 1 ? 3 : p.frames;
      const canvas = document.createElement("canvas");
      canvas.width = p.w * cols;
      canvas.height = p.h;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      if (p.sway && p.frames === 1) {
        // Lean left, then lean right, after the still frame: the order the village expects.
        const { lean, still } = p.sway;
        [-1, 1].forEach((way, i) => {
          ctx.save();
          ctx.beginPath();
          ctx.rect(p.w * (i + 1), 0, p.w, p.h);
          ctx.clip();
          for (let y = 0; y < p.h; y++) {
            const by = y < still ? Math.round(way * lean * Math.pow((still - y) / still, 1.3)) : 0;
            ctx.drawImage(img, 0, y, p.w, 1, p.w * (i + 1) + by, y, p.w, 1);
          }
          ctx.restore();
        });
      }
      registry.set(key, { img: canvas, w: p.w / p.res, h: p.h / p.res, cols, rows: 1, res: p.res });
    }),
  ).then(() => {}));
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
      const w = s.w * s.cols * s.res;
      const h = s.h * s.rows * s.res;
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

  // ----- Finer tools, for sprites drawn at several picture pixels to a village pixel -----

  /** An oval whose centre and size need not be whole numbers. `n` above 2 makes it squarer. */
  o(cx: number, cy: number, rx: number, ry: number, color: string, n = 2) {
    this.c.fillStyle = color;
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      const t = Math.abs((y + 0.5 - cy) / ry);
      if (t >= 1) continue;
      const hw = rx * Math.pow(1 - Math.pow(t, n), 1 / n);
      const x0 = Math.round(cx - hw);
      const x1 = Math.round(cx + hw);
      if (x1 > x0) this.c.fillRect(x0, y, x1 - x0, 1);
    }
  }
  /** A box with rounded corners. */
  rr(x: number, y: number, w: number, h: number, rad: number, color: string) {
    for (let i = 0; i < h; i++) {
      const d = Math.max(rad - i, rad - (h - 1 - i), 0) - 0.5;
      const inset = d > 0 ? Math.round(rad - Math.sqrt(Math.max(0, rad * rad - d * d))) : 0;
      this.r(x + inset, y + i, w - inset * 2, 1, color);
    }
  }
  /** A straight line, `t` pixels thick. */
  ln(x0: number, y0: number, x1: number, y1: number, color: string, t = 1) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
    for (let i = 0; i <= steps; i++) this.r(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, t, t, color);
  }
  /** A round-ended limb from one point to another, `w0` wide at the start and `w1` at the end. */
  limb(x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, color: string) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const w = (w0 + (w1 - w0) * t) / 2;
      this.o(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, w, w, color);
    }
  }
  /** A filled shape through the given corners. */
  poly(pts: number[][], color: string) {
    this.c.fillStyle = color;
    const ys = pts.map((q) => q[1]);
    for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      pts.forEach(([ax, ay], i) => {
        const [bx, by] = pts[(i + 1) % pts.length];
        if (ay <= yc !== by <= yc) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
      });
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const x0 = Math.round(xs[i]);
        const x1 = Math.round(xs[i + 1]);
        if (x1 > x0) this.c.fillRect(x0, y, x1 - x0, 1);
      }
    }
  }
  /** Rub out whatever `draw` paints, instead of painting it. */
  cut(draw: () => void) {
    const before = this.c.globalCompositeOperation;
    this.c.globalCompositeOperation = "destination-out";
    draw();
    this.c.globalCompositeOperation = before;
  }
  /**
   * Shade the rim of what is already painted on this canvas: every painted
   * pixel with nothing `dx` to its side or `dy` below (or above, for a
   * negative number) takes the colour. Only for a canvas with no transform.
   */
  edge(dx: number, dy: number, color: string) {
    const { d, w, h, box } = this.shape ?? this.readShape();
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 0;
    this.c.fillStyle = color;
    for (let y = box[1]; y <= box[3]; y++) {
      // Each run of rim pixels along a row is filled in one go.
      for (let x = box[0], run = -1; x <= box[2] + 1; x++) {
        const rim = x <= box[2] && solid(x, y) && ((dx !== 0 && !solid(x + dx, y)) || (dy !== 0 && !solid(x, y + dy)));
        if (rim && run < 0) run = x;
        else if (!rim && run >= 0) {
          this.c.fillRect(run, y, x - run, 1);
          run = -1;
        }
      }
    }
  }
  /**
   * What is painted on this canvas, read once and kept by whoever is painting
   * a part in stages (see `layer`), so `edge` need not read it again.
   */
  shape: { d: Uint8ClampedArray; w: number; h: number; box: [number, number, number, number] } | null = null;
  readShape() {
    const w = this.c.canvas.width;
    const h = this.c.canvas.height;
    const d = this.c.getImageData(0, 0, w, h).data;
    return { d, w, h, box: paintedBox(d, w, h) };
  }
}

/** The smallest box round every painted pixel of some image data: [left, top, right, bottom], or an empty one. */
function paintedBox(d: Uint8ClampedArray, w: number, h: number): [number, number, number, number] {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0, i = 3; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (!d[i]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  return [x0, y0, x1, y1];
}

type Painter = (p: Pen, frame: number) => void;
/** `res`: picture pixels to each village pixel; the painter then works in picture pixels. */
type Options = { cols?: number; rows?: number; outline?: boolean; res?: number };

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
  const res = o.res ?? 1;
  const pw = w * res; // one frame, in picture pixels
  const ph = h * res;
  const canvas = document.createElement("canvas");
  canvas.width = pw * cols;
  canvas.height = ph * rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const pen = new Pen(ctx);
  for (let f = 0; f < cols * rows; f++) {
    const fx = (f % cols) * pw;
    const fy = Math.floor(f / cols) * ph;
    ctx.save();
    ctx.beginPath();
    ctx.rect(fx, fy, pw, ph);
    ctx.clip();
    ctx.translate(fx, fy);
    paint(pen, f);
    ctx.restore();
    if (o.outline) addOutline(ctx, fx, fy, pw, ph);
  }
  registry.set(key, { img: canvas, w, h, cols, rows, res });
}

const OL = { outline: true };

// ---------------------------------------------------------------------------
// Agent shadow and selection ring (props are pictures in art/pictures/)
// ---------------------------------------------------------------------------

function defineProps() {
  // A soft shadow: three ovals, each a little darker towards the middle.
  define("shadow", 14, 6, (p) => {
    p.o(28, 12, 25, 9, "rgba(0,0,0,0.09)");
    p.o(28, 12, 22, 7.5, "rgba(0,0,0,0.09)");
    p.o(28, 12.5, 18, 5.5, "rgba(0,0,0,0.1)");
  }, { res: FINE });
  // The ring round a chosen villager: a pale band, golden on its near edge, with a faint glow.
  define("ring", 22, 10, (p) => {
    p.o(44, 20, 43.5, 19.5, "rgba(255, 247, 227, 0.3)");
    p.o(44, 21, 40.5, 16.5, "#f0cf7a");
    p.o(44, 19.5, 40.5, 15.5, "#fff7e3");
    p.cut(() => p.o(44, 20, 34, 11.5, "#000"));
    p.o(44, 20, 34, 11.5, "rgba(255, 247, 227, 0.22)");
    p.cut(() => p.o(44, 20, 30.5, 9, "#000"));
  }, { res: FINE });
}

// ---------------------------------------------------------------------------
// Villagers: each one is drawn from a description worked out from who they
// are. The drawing itself is in villager.ts; here their pictures are made the
// first time they are asked for, and kept.
// ---------------------------------------------------------------------------

export { VILLAGER_COLS, VILLAGER_GESTURES, VILLAGER_ROWS, VILLAGER_SITS, PORTRAIT_SIZE, MOODS } from "./villager.ts";
export type { Look, Mood } from "./villager.ts";

/** Which person already has each look, so that no two people share one. */
const lookOwners = new Map<string, string>();
const looks = new Map<string, Look>();

/**
 * How one person looks, worked out from anything that identifies them (a
 * session id, a name, any text). The same text always gives the same look,
 * and different texts give people who look different.
 */
export function villagerLook(person: string): Look {
  let look = looks.get(person);
  if (!look) {
    look = lookFor(person);
    for (let n = 1; (lookOwners.get(JSON.stringify(look)) ?? person) !== person; n++) look = lookFor(`${person}#${n}`);
    lookOwners.set(JSON.stringify(look), person);
    looks.set(person, look);
  }
  return look;
}

/**
 * The sprite for one person. Returns the key to draw them with: a sheet of
 * 16x32 frames, drawn at four picture pixels to a village pixel, four frames
 * to a row. Rows 0 to 3 are walking down, right, up and left, as
 * `frame = direction * 4 + step`; the rows after them are listed in
 * VILLAGER_ROWS (idle, sitting, working, gestures; see villager.ts).
 */
export function characterFor(person: string): string {
  const key = `person:${person}`;
  if (!registry.has(key)) {
    registry.set(key, { img: paintVillager(villagerLook(person)), w: 16, h: 32, cols: VILLAGER_COLS, rows: 8, res: FINE });
  }
  return key;
}

/**
 * A head-and-shoulders portrait of one person, with the same hair, hat, face
 * and clothes as their sprite and the expression set by `mood`. Returns the
 * key to draw it with: one frame of 32x32 village pixels at four picture
 * pixels to a village pixel (128x128), on a clear background.
 */
export function portraitFor(person: string, mood: Mood = "calm"): string {
  const key = `portrait:${person}:${mood}`;
  if (!registry.has(key)) {
    registry.set(key, { img: paintPortrait(villagerLook(person), mood), w: 32, h: 32, cols: 1, rows: 1, res: FINE });
  }
  return key;
}

/** Shadow laid thinly over whatever colour is underneath. */
const DIM = "rgba(52, 28, 66, 0.3)";

/** Fine sprites are drawn at four picture pixels to a village pixel. */
const FINE = 4;
const PW = 16 * FINE;
const PH = 32 * FINE;

/** Two colours mixed: `t` of the way from `a` to `b`. */
function blend(a: string, b: string, t: number): string {
  const x = parseInt(a.slice(1), 16);
  const y = parseInt(b.slice(1), 16);
  const mix = (s: number) => Math.round(((x >> s) & 255) * (1 - t) + ((y >> s) & 255) * t);
  return "#" + ((1 << 24) | (mix(16) << 16) | (mix(8) << 8) | mix(0)).toString(16).slice(1);
}
/** A colour in shadow: cooler and darker. */
const dk = (c: string, t = 0.26) => blend(c, "#34203f", t);

/** A spare canvas for painting one part of a picture at a time. */
let spare: Pen | null = null;

/**
 * Paint one part of a figure: `shape` lays down its outline in flat colour,
 * then `detail` paints over it and can only land on that shape, so shading
 * and patterns follow its edges. The part's own rim is darkened a little,
 * which keeps an arm apart from the body behind it, and then the part is
 * stamped onto the picture.
 */
function layer(p: Pen, shape: (q: Pen) => void, detail?: (q: Pen) => void, rim = 0.3, w = PW, h = PH) {
  if (!spare) spare = new Pen(document.createElement("canvas").getContext("2d", { willReadFrequently: true })!);
  const q = spare;
  const c = q.c;
  if (c.canvas.width !== w || c.canvas.height !== h) {
    c.canvas.width = w;
    c.canvas.height = h;
  }
  c.globalCompositeOperation = "source-over";
  c.clearRect(0, 0, w, h);
  shape(q);
  // The outline of the part is read once, here; shading and the rim both go by it.
  const read = (q.shape = q.readShape());
  c.globalCompositeOperation = "source-atop";
  if (detail) detail(q);
  if (rim) {
    const { d, box } = read;
    const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 0;
    c.fillStyle = `rgba(26, 16, 32, ${rim})`;
    for (let y = box[1]; y <= box[3]; y++) {
      for (let x = box[0], run = -1; x <= box[2] + 1; x++) {
        const on = x <= box[2] && solid(x, y) && !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1));
        if (on && run < 0) run = x;
        else if (!on && run >= 0) {
          c.fillRect(run, y, x - run, 1);
          run = -1;
        }
      }
    }
  }
  c.globalCompositeOperation = "source-over";
  q.shape = null;
  p.c.drawImage(c.canvas, 0, 0);
}

/** A few thin strokes, each [x0, y0, x1, y1]. */
function strokes(q: Pen, lines: number[][], color: string, dy = 0) {
  for (const [x0, y0, x1, y1] of lines) q.ln(x0, y0 + dy, x1, y1 + dy, color);
}

// ---------------------------------------------------------------------------
// Speech bubble, icons and small effects
// ---------------------------------------------------------------------------

/** These small sprites are all drawn four picture pixels to a village pixel. */
const FINER = { res: FINE };

/** One part of a small sprite, painted, shaded and stamped on (see `layer`). */
function part(p: Pen, shape: (q: Pen) => void, detail?: (q: Pen) => void, rim = 0.3) {
  layer(p, shape, detail, rim, 128, 128);
}

/** A four-pointed twinkle. */
function twinkle(q: Pen, cx: number, cy: number, r: number, color: string) {
  const t = r * 0.2;
  q.poly([[cx, cy - r], [cx + t, cy - t], [cx + r, cy], [cx + t, cy + t], [cx, cy + r], [cx - t, cy + t], [cx - r, cy], [cx - t, cy - t]], color);
}

/** A falling drop of water, `h` tall, with its top at `y`. */
function droplet(q: Pen, x: number, y: number, h: number, color: string) {
  q.poly([[x, y], [x + 2, y + h - 3], [x - 2, y + h - 3]], color);
  q.o(x, y + h - 2.5, 2.2, 2.5, color);
  q.r(x - 1, y + h - 4, 1, 1, "#e6f6ff");
}

function defineEmotes() {
  // The bubble has its own dark line, thicker than a hair's breadth, and a soft shadow inside.
  define("bubble", 20, 22, (p) => {
    const line = "#3d2e36";
    p.rr(3, 3, 74, 67, 13, line);
    p.poly([[17, 66], [39, 66], [19, 85]], line);
    p.rr(5, 5, 70, 63, 11, "#ffffff");
    p.poly([[21, 64], [35, 64], [22, 79]], "#ffffff");
    // Shade along the bottom and the right, light along the top.
    p.rr(9, 64, 62, 3, 1, "#e3deee");
    p.r(24, 67, 9, 1, "#e3deee");
    p.r(72, 14, 2, 46, "#e3deee");
    p.o(66, 61, 6, 5, "#e3deee");
    p.o(64, 59, 6, 5, "#ffffff");
    p.r(12, 7, 40, 1, "#f4f1fa");
  }, FINER);

  const icon = (name: string, paint: Painter, cols = 1) => define(`icon-${name}`, 12, 12, paint, { cols, res: FINE });
  icon("thinking", (p, f) => {
    for (let i = 0; i < 3; i++) {
      if (i >= f) continue;
      const x = 10 + i * 14;
      part(p, (q) => q.o(x, 26, 5.5, 5.5, "#5b5670"), (q) => {
        q.o(x - 1.5, 24, 2.2, 1.6, "#8f8aa8");
        q.edge(2, 2, "#433e56");
      });
    }
  }, 4);
  icon("waiting", (p) => {
    part(p, (q) => {
      q.o(24, 9, 7, 5, "#e23d44");
      q.poly([[17, 9], [31, 9], [28, 31], [20, 31]], "#e23d44");
      q.o(24, 30, 4, 2, "#e23d44");
      q.o(24, 41, 5.5, 5.5, "#e23d44");
    }, (q) => {
      q.r(20, 8, 2, 16, "#ff9a9a");
      q.r(21, 38, 2, 2, "#ff9a9a");
      q.edge(3, 2, "#a8242e");
    });
  });
  icon("zzz", (p) => {
    part(p, (q) => q.poly([[4, 7], [25, 7], [25, 12], [12, 21], [25, 21], [25, 26], [4, 26], [4, 21], [17, 12], [4, 12]], "#4f7cc4"), (q) => {
      q.r(4, 7, 21, 1, "#8fb2ea");
      q.edge(2, 2, "#365a96");
    });
    part(p, (q) => q.poly([[29, 25], [45, 25], [45, 29], [36, 37], [45, 37], [45, 41], [29, 41], [29, 37], [38, 29], [29, 29]], "#77a0e4"), (q) => {
      q.r(29, 25, 16, 1, "#b4cdf5");
      q.edge(2, 2, "#4f7cc4");
    });
  });
  icon("happy", (p) => {
    part(p, (q) => {
      q.o(15, 17, 10.5, 9.5, "#e23d44");
      q.o(33, 17, 10.5, 9.5, "#e23d44");
      q.poly([[5, 21], [43, 21], [24, 43]], "#e23d44");
    }, (q) => {
      q.o(13, 14, 4.5, 3, "#ff9a9a");
      q.r(10, 12, 3, 2, "#ffe1e1");
      q.o(34, 13, 2.5, 1.5, "#f2666c");
      q.edge(4, 4, "#ad2532");
    });
  });
  icon("done", (p) => {
    part(p, (q) => twinkle(q, 24, 24, 23, "#f0c040"), (q) => {
      twinkle(q, 24, 24, 14, "#ffd166");
      q.edge(2, 2, "#c9962a");
      q.o(24, 24, 5, 5, "#fff6cf");
      q.r(21, 21, 3, 3, "#ffffff");
    });
  });
  icon("note", (p) => {
    const ink = "#5b5670";
    part(p, (q) => {
      q.r(16, 6, 4, 30, ink);
      q.r(36, 3, 4, 29, ink);
      q.poly([[16, 6], [40, 2], [40, 10], [16, 14]], ink);
      q.o(12, 37, 7, 5, ink);
      q.o(32, 33, 7, 5, ink);
    }, (q) => {
      q.o(10, 35.5, 2.5, 1.5, "#8f8aa8");
      q.o(30, 31.5, 2.5, 1.5, "#8f8aa8");
      q.ln(17, 7, 39, 3, "#8f8aa8");
      q.edge(2, 2, "#433e56");
    });
  });
  icon("reading", (p) => {
    // An open book: cover, two pages curving into the spine, lines of writing and a ribbon.
    part(p, (q) => q.rr(0, 11, 48, 31, 3, "#2a9d8f"), (q) => {
      q.r(0, 39, 48, 3, "#1f7a70");
      q.r(1, 12, 46, 1, "#57c2b4");
    });
    part(p, (q) => {
      q.rr(3, 8, 21, 30, 3, "#fdf6e3");
      q.rr(24, 8, 21, 30, 3, "#fdf6e3");
    }, (q) => {
      q.r(21, 8, 3, 30, "#e6dcc0");
      q.r(24, 8, 2, 30, "#d2c7a8");
      q.r(3, 36, 42, 2, "#e6dcc0");
      for (const y of [14, 19, 24, 29]) {
        q.r(7, y, y === 29 ? 8 : 12, 2, "#9a9690");
        q.r(29, y, y === 24 ? 7 : 12, 2, "#9a9690");
      }
    }, 0.2);
    p.r(36, 38, 4, 7, "#e23d44");
    p.r(36, 44, 2, 1, "#a8242e");
  });
  icon("searching", (p) => {
    part(p, (q) => q.limb(30, 30, 43, 43, 7, 8, "#8c5c3b"), (q) => {
      q.ln(31, 29, 43, 41, "#b98458");
      q.edge(2, 2, "#5f3c24");
    });
    part(p, (q) => q.o(20, 20, 17, 17, "#5b5670"), (q) => {
      q.o(20, 20, 12, 12, "#c4e9fb");
      q.o(22, 22, 10, 10, "#dff4fd");
      q.o(15, 14, 4, 2.5, "#ffffff");
      q.r(11, 18, 2, 4, "#ffffff");
      q.edge(2, 2, "#433e56");
      q.edge(-1, -1, "#8f8aa8");
    });
  });
  icon("typing", (p) => {
    // A seedling coming up out of a mound of earth.
    part(p, (q) => q.limb(22, 20, 23, 42, 3, 4, "#4a9e4f"), (q) => q.edge(1, 0, "#357a3c"), 0.2);
    part(p, (q) => {
      q.o(13, 19, 9, 5, "#6cc067");
      q.poly([[3, 15], [9, 15], [6, 21]], "#6cc067");
    }, (q) => {
      q.ln(6, 18, 21, 20, "#4a9e4f");
      q.o(12, 17, 4, 1.5, "#9ad98f");
      q.edge(0, 2, "#4a9e4f");
    });
    part(p, (q) => {
      q.o(33, 11, 10, 5.5, "#6cc067");
      q.poly([[39, 6], [46, 5], [43, 12]], "#6cc067");
    }, (q) => {
      q.ln(24, 14, 43, 8, "#4a9e4f");
      q.o(32, 9, 5, 1.5, "#9ad98f");
      q.edge(0, 2, "#4a9e4f");
    });
    part(p, (q) => q.o(30, 27, 6, 3, "#6cc067"), (q) => q.edge(0, 1, "#4a9e4f"));
    part(p, (q) => {
      q.o(24, 44, 21, 6, "#8c5c3b");
      q.r(3, 44, 42, 4, "#8c5c3b");
    }, (q) => {
      q.o(20, 41, 10, 1.5, "#a87648");
      for (const [x, y] of [[10, 44], [18, 46], [30, 44], [37, 46], [26, 46]]) q.r(x, y, 2, 1, "#5f3c24");
      q.edge(3, 0, "#6e4529");
    });
  });
  icon("drop", (p) => {
    part(p, (q) => {
      q.poly([[24, 2], [36, 26], [12, 26]], "#4c9fde");
      q.o(24, 31, 13, 13, "#4c9fde");
    }, (q) => {
      q.o(22, 30, 10, 11, "#63b1ea");
      q.o(18, 29, 3, 6, "#c4e9fb");
      q.r(17, 24, 2, 2, "#ffffff");
      q.edge(3, 3, "#2f77b5");
    });
  });
  icon("running", (p) => {
    // A cog: eight teeth round a ring.
    part(p, (q) => {
      q.o(24, 24, 16, 16, "#6b6f7a");
      for (let a = 0; a < 8; a++) {
        const t = (a * Math.PI) / 4;
        q.limb(24 + Math.cos(t) * 15, 24 + Math.sin(t) * 15, 24 + Math.cos(t) * 20, 24 + Math.sin(t) * 20, 8, 7, "#6b6f7a");
      }
      q.cut(() => q.o(24, 24, 6, 6, "#000"));
    }, (q) => {
      q.o(24, 24, 12, 12, "#8a8e99");
      q.o(22, 22, 10, 10, "#9da1ab");
      q.o(24, 24, 8, 8, "#6b6f7a");
      q.edge(2, 2, "#4c4f59");
      q.edge(-1, -1, "#a9adb7");
    });
  });
  icon("testing", (p) => {
    // An egg in a little straw nest.
    part(p, (q) => {
      q.o(24, 20, 12.5, 17, "#fff7e3");
      q.o(24, 26, 15, 15, "#fff7e3");
    }, (q) => {
      q.edge(5, 5, "#eadfc4");
      q.edge(2, 2, "#d9c9a3");
      q.o(18, 15, 3, 5, "#ffffff");
      for (const [x, y] of [[28, 18], [22, 28], [31, 28]]) q.r(x, y, 2, 2, "#e0d2b0");
    }, 0.45);
    part(p, (q) => {
      q.o(24, 43, 20, 5, "#e6c85a");
      for (const [x0, x1] of [[3, 0], [45, 48], [8, 4], [40, 45]]) q.ln(x0, 42, x1, 38, "#e6c85a", 2);
    }, (q) => {
      for (const x of [8, 15, 22, 29, 36]) q.ln(x, 41, x + 5, 46, "#c29f38");
      q.r(6, 40, 36, 1, "#f6e08a");
      q.edge(0, 2, "#c29f38");
    });
  });
  icon("data", (p) => {
    // A fish, nose to the left.
    part(p, (q) => q.poly([[30, 24], [46, 11], [43, 24], [46, 37]], "#3f8fd0"), (q) => {
      strokes(q, [[34, 22, 44, 14], [34, 26, 44, 34]], "#2f77b5");
    });
    part(p, (q) => q.poly([[16, 16], [26, 7], [30, 17]], "#3f8fd0"));
    part(p, (q) => q.o(20, 24, 17, 11.5, "#4c9fde"), (q) => {
      q.o(19, 30, 14, 5, "#9fd2f2");
      q.o(18, 19, 9, 2.5, "#74b8ec");
      for (const [x, y] of [[21, 22], [27, 20], [27, 25], [32, 23]]) q.o(x, y, 1.5, 2, "#3f8fd0");
      q.o(10.5, 21.5, 3, 3, "#ffffff");
      q.r(9, 20, 2, 3, OUTLINE);
      q.r(15, 19, 1, 9, "#2f77b5");
      q.r(4, 27, 4, 1, "#2f77b5");
      q.edge(0, 2, "#7fb9e0");
    });
    part(p, (q) => q.poly([[20, 28], [27, 29], [23, 35]], "#3f8fd0"), undefined, 0.2);
  });
  icon("shipping", (p) => {
    // A crate, taped shut, with a label.
    part(p, (q) => q.rr(4, 11, 40, 34, 2, "#bd8f5a"), (q) => {
      q.r(4, 11, 40, 8, "#d3a873");
      q.r(4, 11, 40, 1, "#e6c594");
      q.r(4, 19, 40, 1, "#946d3f");
      q.r(20, 11, 8, 34, "#e3cfa2");
      q.r(20, 11, 1, 34, "#c9b07c");
      q.r(27, 11, 1, 34, "#c9b07c");
      q.r(31, 30, 9, 7, "#fdf6e3");
      q.r(33, 32, 5, 1, "#9a9690");
      q.r(33, 34, 3, 1, "#9a9690");
      for (const y of [26, 33, 40]) q.r(7, y, 9, 1, "#a87d4c");
      q.edge(3, 3, "#946d3f");
    });
  });

  define("fx-can", 16, 16, (p, f) => {
    // A watering can tipped forward, water falling from its rose.
    part(p, (q) => {
      q.o(20, 18, 9, 8, "#6f7b93");
      q.cut(() => q.o(20, 19, 5.5, 4.5, "#000"));
    }, (q) => q.edge(0, -1, "#9aa5bc"));
    part(p, (q) => q.limb(30, 32, 47, 27, 5, 4, "#8f9bb3"), (q) => q.edge(0, 1, "#6f7b93"));
    part(p, (q) => q.o(49, 28, 3.5, 6.5, "#8f9bb3"), (q) => {
      q.r(50, 24, 1, 8, "#6f7b93");
      for (const y of [25, 28, 31]) q.r(51, y, 1, 1, "#4f5a70");
    });
    part(p, (q) => q.rr(8, 20, 25, 25, 4, "#8f9bb3"), (q) => {
      q.r(8, 20, 25, 3, "#b7c1d6");
      q.r(11, 25, 2, 16, "#b7c1d6");
      q.r(8, 38, 25, 1, "#6f7b93");
      q.edge(4, 2, "#6f7b93");
    });
    for (let k = 0; k < 5; k++) {
      const y = 34 + ((f * 9 + k * 7) % 24);
      droplet(p, 50 + (k % 3) * 4 + (k === 4 ? 2 : 0), y, 7, "#8fd0f0");
    }
  }, { cols: 2, res: FINE });
  define("fx-rod", 24, 28, (p, f) => {
    // A fishing rod, its line, and a float bobbing in a ring of ripples.
    const fy = 86 + f * 4;
    p.o(42, 101, 18 + f * 5, 3.5, "rgba(255,255,255,0.6)");
    p.cut(() => p.o(42, 101, 15 + f * 5, 2, "#000"));
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      p.r(45 - t * 3 - Math.sin(t * Math.PI) * 2, 6 + t * (fy - 12), 2, 2, "#f1f6f1");
    }
    part(p, (q) => q.limb(91, 51, 45, 5, 5, 2, "#7d5433"), (q) => {
      q.ln(90, 49, 46, 5, "#a87648");
      q.limb(91, 51, 80, 40, 6, 6, "#5a3c22");
      for (const t of [0.35, 0.6, 0.85]) q.r(91 - 46 * t, 51 - 46 * t, 2, 2, "#c9ccd6");
    });
    part(p, (q) => {
      q.r(41, fy - 10, 2, 6, "#3d2e36");
      q.o(42, fy, 5.5, 6, "#e23d44");
    }, (q) => {
      q.r(0, fy + 1, 128, 8, "#fdf6e3");
      q.r(0, fy, 128, 1, "#a8242e");
      q.r(39, fy - 4, 2, 3, "#ff9a9a");
      q.edge(2, 0, DIM);
    });
  }, { cols: 2, res: FINE });
  define("fx-sparkle", 28, 28, (p, f) => {
    const pts = [[18, 34], [94, 22], [30, 90], [90, 82], [58, 12]];
    pts.forEach(([x, y], i) => {
      const phase = (i + f) % 3;
      if (phase === 0) return;
      const r = phase === 1 ? 11 : 7;
      twinkle(p, x, y, r, "#ffd166");
      twinkle(p, x, y, r * 0.5, "#fff3c4");
      p.r(x - 1, y - 1, 2, 2, "#ffffff");
    });
  }, { cols: 3, res: FINE });
  define("fx-feed", 16, 16, (p, f) => {
    // Grain thrown in an arc.
    for (let k = 0; k < 8; k++) {
      const t = ((f + k) % 3) / 2;
      const x = 9 + (k % 4) * 12 + t * 12 + (k > 3 ? 5 : 0);
      const y = 18 + t * 32 - Math.sin(t * Math.PI) * 12 + (k > 3 ? -7 : 0);
      p.o(x, y, 2.6, 1.9, "#c9962a");
      p.o(x - 0.5, y - 0.5, 2, 1.4, "#f0c040");
      p.r(x - 1, y - 1, 1, 1, "#fff0b0");
    }
  }, { cols: 3, res: FINE });
  // ----- a session that is hunting a bug, or upgrading something -----
  icon("bug", (p) => {
    // A ladybird seen from above.
    for (const y of [21, 29, 37]) {
      p.ln(5, y + (y - 29) / 2, 43, y + (y - 29) / 2, OUTLINE, 2);
    }
    p.ln(20, 8, 15, 2, OUTLINE, 2);
    p.ln(27, 8, 32, 2, OUTLINE, 2);
    part(p, (q) => q.o(24, 13, 8, 6.5, OUTLINE), (q) => {
      q.r(18, 11, 3, 3, "#ffffff");
      q.r(27, 11, 3, 3, "#ffffff");
    }, 0);
    part(p, (q) => q.o(24, 29, 14, 14, "#d6453d"), (q) => {
      q.o(21, 26, 10, 10, "#e45a50");
      q.o(17, 21, 3.5, 2.5, "#f59a8f");
      q.r(23, 15, 2, 28, "#7a1f1c");
      for (const [x, y, r] of [[16, 27, 3], [32, 27, 3], [18, 37, 2.5], [30, 37, 2.5], [14, 33, 1.5], [34, 33, 1.5]]) q.o(x, y, r, r, OUTLINE);
      q.edge(3, 3, "#a82f2a");
    });
  });
  icon("upgrade", (p) => {
    part(p, (q) => q.poly([[24, 2], [43, 21], [32, 21], [32, 45], [16, 45], [16, 21], [5, 21]], "#3f9b4b"), (q) => {
      q.ln(23, 5, 9, 19, "#8fd88a", 2);
      q.r(18, 21, 3, 22, "#8fd88a");
      q.edge(3, 2, "#2c7436");
    });
  });
  define("fx-hit", 10, 10, (p) => {
    // A burst: eight points, white hot in the middle.
    const burst = (r0: number, r1: number, color: string) => {
      const pts: number[][] = [];
      for (let i = 0; i < 16; i++) {
        const t = (i * Math.PI) / 8;
        const r = i % 2 ? r1 : i % 4 ? r0 * 0.78 : r0;
        pts.push([20 + Math.cos(t) * r, 20 + Math.sin(t) * r]);
      }
      p.poly(pts, color);
    };
    burst(20, 9, "#ffc93c");
    burst(17, 8, "#ffe27a");
    burst(10, 5, "#ffffff");
  }, FINER);
  // Pests, all drawn facing left; each has two frames.
  define("pest-crow", 16, 14, (p, f) => {
    const dark = "#2d2a3a";
    const wing = "#443f58";
    part(p, (q) => q.poly([[42, 28], [63, 27], [62, 33], [63, 39], [42, 38]], dark), (q) => {
      strokes(q, [[46, 31, 62, 30], [46, 35, 62, 36]], wing);
    });
    part(p, (q) => q.poly([[0, 26], [10, 21], [10, 29]], "#f0b030"), (q) => q.r(0, 26, 10, 1, "#b87f1c"));
    part(p, (q) => {
      q.o(32, 33, 16, 11, dark);
      q.o(16, 24, 9, 8.5, dark);
    }, (q) => {
      q.o(28, 28, 9, 3, "#3d3950");
      q.o(15, 20, 5, 2, "#3d3950");
      q.o(13.5, 22.5, 2.5, 2.5, "#ffffff");
      q.r(12, 22, 2, 2, "#15121c");
      q.edge(0, 3, "#1c1926");
    });
    part(p, (q) => {
      if (f) q.poly([[24, 34], [47, 34], [45, 44], [41, 52], [36, 46], [32, 53], [28, 45]], wing);
      else q.poly([[23, 28], [27, 12], [31, 5], [35, 12], [40, 6], [44, 14], [47, 28]], wing);
    }, (q) => {
      if (f) strokes(q, [[30, 36, 32, 50], [36, 36, 37, 46], [42, 36, 42, 50]], dark);
      else strokes(q, [[29, 26, 31, 8], [35, 26, 36, 12], [41, 26, 41, 9]], dark);
      q.edge(0, f ? -1 : 1, "#5a5472");
    });
  }, { cols: 2, outline: true, res: FINE });
  define("pest-fox", 20, 12, (p, f) => {
    const fur = "#d9722b";
    const furD = "#b0561c";
    const sock = "#5a2e14";
    // Brush of a tail, with its white tip.
    part(p, (q) => q.limb(56, 26, 73, 16 + f * 5, 10, 12, fur), (q) => {
      q.o(75, 15 + f * 5, 6, 7, "#fff7e3");
      q.ln(58, 23, 68, 16 + f * 4, "#e8914e");
      q.edge(0, 3, furD);
    });
    for (const x of [30 - f * 4, 38 + f * 4, 50 - f * 4, 56 + f * 3]) {
      part(p, (q) => q.rr(x, 32, 5, 15, 2, sock), (q) => q.r(x, 32, 5, 5, furD));
    }
    part(p, (q) => q.rr(24, 18, 37, 18, 8, fur), (q) => {
      q.o(40, 21, 14, 2.5, "#e8914e");
      q.o(27, 33, 8, 5, "#fff7e3");
      q.edge(0, 4, furD);
    });
    for (const x of [11, 22]) {
      part(p, (q) => q.poly([[x - 2, 14], [x + 2, 3], [x + 7, 13]], fur), (q) => {
        q.poly([[x, 8], [x + 2, 3], [x + 4, 8]], sock);
        q.poly([[x + 1, 14], [x + 2, 9], [x + 5, 14]], "#f4c9a8");
      });
    }
    part(p, (q) => {
      q.o(18, 20, 11, 9.5, fur);
      q.poly([[0, 25], [10, 17], [16, 29], [4, 30]], fur);
    }, (q) => {
      q.poly([[0, 25], [9, 21], [16, 30], [3, 31]], "#fff7e3");
      q.o(22, 27, 5, 3, "#fff7e3");
      q.o(2, 25, 2.2, 2.2, OUTLINE);
      q.r(12, 17, 3, 4, OUTLINE);
      q.r(12, 17, 1, 1, "#ffffff");
      q.r(10, 15, 6, 1, furD);
      q.o(20, 15, 5, 2, "#e8914e");
    });
  }, { cols: 2, outline: true, res: FINE });
  define("pest-rat", 14, 9, (p, f) => {
    const fur = "#8a8590";
    const furD = "#6c6773";
    const pink = "#e8a0a8";
    // Tail first, curling behind.
    for (let i = 0; i <= 14; i++) p.r(44 + i * 0.8, 24 + f * 3 - Math.sin(i / 4.5) * (4 + f * 3), 2, 2, pink);
    for (const x of [20 + f * 4, 40 - f * 4]) {
      p.r(x, 28, 5, 5, "#5d5963");
      p.r(x - 2, 32, 5, 2, pink);
    }
    part(p, (q) => q.o(20, 11, 5, 5, fur), (q) => q.o(20, 11.5, 3, 3, pink));
    part(p, (q) => {
      q.o(32, 21, 16, 9.5, fur);
      q.o(14, 22, 9, 7, fur);
      q.poly([[0, 24], [9, 16], [10, 28], [2, 27]], fur);
    }, (q) => {
      q.o(30, 16, 10, 2.5, "#a09ba6");
      q.o(28, 28, 12, 3, "#b5b0ba");
      q.o(1.5, 24.5, 1.8, 1.8, pink);
      q.r(9, 18, 3, 3, OUTLINE);
      q.r(9, 18, 1, 1, "#ffffff");
      strokes(q, [[36, 18, 40, 22], [42, 19, 45, 23]], furD);
      q.edge(0, 2, furD);
    });
    p.r(0, 27, 5, 1, "rgba(255,255,255,0.7)");
    part(p, (q) => q.o(17, 12, 4.5, 4.5, fur), (q) => q.o(17, 12.5, 2.8, 2.8, pink));
  }, { cols: 2, outline: true, res: FINE });
  define("pest-pike", 18, 16, (p, f) => {
    const y = 34 - f * 12;
    const green = "#4f8a5b";
    const dark = "#3c6e47";
    // Splashes on the water it has leapt from.
    const foam = "rgba(255,255,255,0.8)";
    p.o(16, 60, 9, 2, foam);
    p.o(52, 60 - f * 2, 11, 2, foam);
    for (const [x, dy] of [[10, 52], [22, 49], [46, 50], [60, 53], [34, 55]]) p.o(x, dy - f * 5, 1.5, 2, foam);
    part(p, (q) => q.poly([[54, y], [70, y - 14], [66, y], [70, y + 13]], dark), (q) => {
      strokes(q, [[58, y - 1, 68, y - 10], [58, y + 1, 68, y + 9]], "#2c5637");
    });
    part(p, (q) => q.poly([[30, y - 8], [44, y - 18], [48, y - 8]], dark));
    part(p, (q) => q.poly([[30, y + 8], [38, y + 16], [42, y + 8]], dark));
    part(p, (q) => {
      q.o(36, y, 24, 11, green);
      q.poly([[2, y + 1], [16, y - 7], [18, y + 8], [4, y + 5]], green);
    }, (q) => {
      q.o(36, y + 7, 22, 5, "#cfe3b0");
      q.o(34, y - 6, 16, 2.5, "#6aa676");
      for (const [sx, sy] of [[28, -2], [35, 1], [42, -3], [48, 1], [31, 3], [44, 4]]) q.o(sx, y + sy, 2, 1.3, "#8fc48f");
      q.o(15, y - 2, 3.2, 3.2, "#ffffff");
      q.r(14, y - 3, 2, 3, OUTLINE);
      q.ln(3, y + 3, 16, y + 4, dark);
      for (const x of [5, 8, 11, 14]) q.poly([[x, y + 3], [x + 2, y + 3], [x + 1, y + 6]], "#ffffff");
      q.r(22, y - 6, 1, 13, dark);
      q.edge(0, 2, "#a9c48f");
    });
  }, { cols: 2, outline: true, res: FINE });
  // Building jobs, two frames each.
  /** A plank of wood, with grain and a lit top edge. */
  const plank = (p: Pen, x: number, y: number, w: number, h: number, wood: string, hi: string) => {
    part(p, (q) => q.rr(x, y, w, h, 1, wood), (q) => {
      q.r(x, y, w, 2, hi);
      for (let i = 0; i < 3; i++) q.r(x + 5 + i * 17, y + 4 + (i % 2) * 3, 11, 1, dk(wood, 0.22));
      q.r(x + w - 4, y, 4, h, dk(wood, 0.2));
      q.o(x + w - 2, y + h / 2, 1, 2, dk(wood, 0.45));
      q.edge(0, 2, dk(wood, 0.3));
    });
  };
  /** A hammer: `up` holds it raised, otherwise it lies struck. */
  const hammer = (p: Pen, x: number, y: number, up: boolean) => {
    if (up) {
      part(p, (q) => q.rr(x + 8, y + 4, 8, 28, 2, "#7d5433"), (q) => {
        q.r(x + 9, y + 4, 2, 28, "#a87648");
        q.edge(2, 0, "#5a3c22");
      });
      part(p, (q) => q.rr(x, y, 24, 12, 2, "#8f9bb3"), (q) => {
        q.r(x, y, 24, 2, "#c9d1e0");
        q.r(x + 2, y + 3, 6, 2, "#c9d1e0");
        q.edge(3, 3, "#6f7b93");
      });
    } else {
      part(p, (q) => q.rr(x, y + 8, 28, 8, 2, "#7d5433"), (q) => {
        q.r(x, y + 9, 28, 2, "#a87648");
        q.edge(0, 2, "#5a3c22");
      });
      part(p, (q) => q.rr(x + 24, y, 12, 22, 2, "#8f9bb3"), (q) => {
        q.r(x + 24, y, 2, 22, "#c9d1e0");
        q.r(x + 27, y + 2, 2, 6, "#c9d1e0");
        q.edge(3, 3, "#6f7b93");
      });
    }
  };
  define("up-house", 18, 16, (p, f) => {
    plank(p, 12, 36, 56, 12, "#b0834a", "#d3a873");
    plank(p, 4, 48, 56, 13, "#c79a5e", "#e2bd85");
    for (const x of [10, 52]) p.r(x, 52, 2, 2, "#6f7b93");
    if (f) hammer(p, 28, 16, false);
    else hammer(p, 28, 0, true);
  }, { cols: 2, outline: true, res: FINE });
  define("up-farm", 18, 16, (p, f) => {
    // A sprinkler throwing water to both sides.
    part(p, (q) => q.rr(32, 34, 8, 30, 2, "#8f9bb3"), (q) => {
      q.r(33, 34, 2, 30, "#b7c1d6");
      q.edge(2, 0, "#6f7b93");
    });
    part(p, (q) => q.rr(24, 31, 24, 9, 3, "#6f7b93"), (q) => {
      q.r(25, 32, 22, 1, "#9aa5bc");
      q.edge(0, 2, "#4f5a70");
    });
    part(p, (q) => q.rr(31, 22, 10, 10, 3, "#b7c1d6"), (q) => {
      q.r(33, 23, 3, 2, "#e3e8f2");
      q.edge(2, 2, "#8f9bb3");
    });
    const drops = f
      ? [[20, 12], [48, 12], [8, 24], [60, 24], [1, 40], [68, 40], [14, 16], [54, 16], [4, 32], [64, 32]]
      : [[24, 20], [44, 20], [12, 16], [56, 16], [4, 32], [64, 32], [18, 14], [50, 14], [8, 22], [60, 22]];
    for (const [x, y] of drops) droplet(p, x + 2, y, 8, "#8fd0f0");
  }, { cols: 2, res: FINE });
  define("up-livestock", 18, 18, (p, f) => {
    // A fence post being driven in with a mallet.
    plank(p, 0, 44, 30, 8, "#b0834a", "#d3a873");
    part(p, (q) => q.rr(28, 28 + f * 8, 12, 44 - f * 8, 2, "#c79a5e"), (q) => {
      q.r(28, 28 + f * 8, 12, 3, "#e2bd85");
      q.r(31, 34 + f * 8, 1, 30, "#a87d4c");
      q.r(35, 40 + f * 8, 1, 20, "#a87d4c");
      q.edge(3, 0, "#a87d4c");
    });
    part(p, (q) => q.rr(46, 4 + f * 12, 24, 8, 2, "#5a3c22"), (q) => q.r(46, 5 + f * 12, 24, 2, "#7d5433"));
    part(p, (q) => q.rr(20, f * 12, 28, 16, 3, "#7d5433"), (q) => {
      q.r(20, f * 12, 28, 3, "#9b6d47");
      q.r(24, f * 12, 2, 16, "#5a3c22");
      q.r(42, f * 12, 2, 16, "#5a3c22");
      q.edge(3, 3, "#5a3c22");
    });
  }, { cols: 2, outline: true, res: FINE });
  define("up-lake", 18, 16, (p, f) => {
    // A dock on its piles, with a hammer nailing the planks down.
    p.o(12, 61 - f * 4, 12, 2.5, "rgba(255,255,255,0.6)");
    for (const x of [8, 56]) {
      part(p, (q) => q.rr(x, 42, 8, 19, 2, "#7a582f"), (q) => {
        q.r(x + 1, 42, 2, 19, "#96703f");
        q.edge(2, 0, "#5a3f20");
      });
    }
    part(p, (q) => q.rr(4, 32, 64, 12, 1, "#b98a52"), (q) => {
      q.r(4, 32, 64, 2, "#d6ab73");
      for (const x of [24, 44]) {
        q.r(x, 32, 2, 12, "#7a582f");
        q.r(x + 2, 32, 1, 12, "#d6ab73");
      }
      for (const x of [12, 34, 54]) q.r(x, 38, 8, 1, "#a37845");
      for (const x of [8, 20, 28, 40, 48, 62]) q.r(x, 35, 2, 2, "#6f7b93");
      q.edge(0, 2, "#946d3f");
    });
    part(p, (q) => q.rr(36, 10 + f * 12, 8, 14, 2, "#7d5433"), (q) => {
      q.r(37, 10 + f * 12, 2, 14, "#a87648");
      q.edge(2, 0, "#5a3c22");
    });
    part(p, (q) => q.rr(31, 3 + f * 12, 18, 9, 2, "#8f9bb3"), (q) => {
      q.r(31, 3 + f * 12, 18, 2, "#c9d1e0");
      q.edge(3, 2, "#6f7b93");
    });
  }, { cols: 2, outline: true, res: FINE });
  define("fx-parcel", 10, 9, (p) => {
    // A parcel tied up with string.
    part(p, (q) => q.rr(4, 5, 32, 28, 2, "#cfa871"), (q) => {
      q.r(4, 5, 32, 3, "#e4c898");
      q.r(17, 5, 6, 28, "#a8824f");
      q.r(4, 14, 32, 4, "#a8824f");
      q.r(17, 5, 1, 28, "#c79d63");
      q.r(4, 14, 32, 1, "#c79d63");
      q.edge(4, 3, "#b08a55");
    });
    part(p, (q) => {
      q.o(16, 6, 4.5, 3.5, "#a8824f");
      q.o(24, 6, 4.5, 3.5, "#a8824f");
    }, (q) => {
      q.r(15, 5, 2, 1, "#c79d63");
      q.r(23, 5, 2, 1, "#c79d63");
      q.r(19, 5, 2, 3, "#7d5c33");
    });
  }, { ...OL, res: FINE });
}

let built = false;

/** Paint every placeholder. Safe to call more than once. */
export function buildSprites() {
  if (built) return;
  built = true;
  defineProps();
  defineEmotes();
}
