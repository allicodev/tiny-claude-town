// The village map, generated for one project: what the ground is made of,
// where things stand, which tiles can be walked on, and where villagers work
// and meet. This file only describes the layout. It knows nothing about
// drawing, so the art can be replaced without touching it (see sprites.ts).
//
// The middle of the map is the meeting place (a campfire, or a market once
// there are enough sessions). Establishments settle around it wherever they
// find room, and a winding path is trodden from each one to the middle.
// There are never more establishments than sessions, so a small project
// gets a small map.

import { hash } from "./util.ts";

export const TILE = 16;

export const G = { grass: 0, dirt: 1, soil: 2, water: 3, sand: 4, stone: 5, planks: 6 } as const;

/** 0 down, 1 right, 2 up, 3 left. Matches the rows of a character sheet. */
export type Dir = 0 | 1 | 2 | 3;

export type Spot = { x: number; y: number; face: Dir };
export type Hangout = Spot & { label: string; icon: string; seat?: boolean };

/** Something standing on the map. (tx, ty) is the bottom-left tile it occupies. */
export type Obj = {
  key: string;
  tx: number;
  ty: number;
  w: number; // footprint width in tiles; the sprite is centred on it
  oy: number; // pixel nudge, negative is up
  bias: number; // added to the draw order
  anim: number; // milliseconds per frame, 0 for a still sprite
  tag: string;
};

export type Crop = { tx: number; ty: number; type: string };
export type AnimalSpec = { key: string; x0: number; y0: number; x1: number; y1: number; swim: boolean };

/** What a session owns. Its level (1 to 7) follows the session's experience. */
export type Kind = "house" | "farm" | "livestock" | "lake";
export type Plan = { kind: Kind; level: number };
export const MAX_LEVEL = 7;
/** The most establishments a village can hold (a 5 by 5 grid less the middle). */
export const MAX_PLOTS = 24;

/** An establishment as built: its owner's door, where agents wait, and where work is done. */
export type Home = Plan & {
  door: Spot;
  yard: Spot[];
  work: Spot[];
  /** The ground it stands on, in tiles: where a click picks it. */
  area: { x: number; y: number; w: number; h: number };
};

export type World = {
  cols: number;
  rows: number;
  ground: Uint8Array;
  blocked: Uint8Array;
  objects: Obj[];
  crops: Crop[];
  animals: AnimalSpec[];
  /** One per plan, in the same order. */
  homes: Home[];
  /** Places to stand and pass the time in the middle of the village. */
  social: Hangout[];
  /** Where a newly arrived helper walks in. */
  gate: Spot;
  centre: Spot;
};

export const CROP_TYPES = ["cabbage", "tomato", "corn", "pumpkin", "carrot"];

type PutOptions = {
  w?: number;
  h?: number;
  solid?: boolean;
  oy?: number;
  bias?: number;
  anim?: number;
  tag?: string;
};

type Box = { x: number; y: number; w: number; h: number };
type Way = [number, number];
type Built = Omit<Home, "kind" | "level" | "area">;

const PLOT_W = 17; // tiles inside one plot
const PLOT_H = 15;
const MARGIN = 4; // meadow and forest around the outermost place

/**
 * How the scattered and border trees are mixed: cumulative chances for pine,
 * oak and maple among scattered trees (the rest are fruit trees), then the
 * share of pines and of maples in the forest around the edge.
 */
const WOODS = [
  { mix: [0.4, 0.75, 0.87], pine: 0.55, maple: 0 }, // mixed wood
  { mix: [0.72, 0.9, 0.95], pine: 0.88, maple: 0 }, // pine forest
  { mix: [0.12, 0.8, 0.9], pine: 0.15, maple: 0 }, // oak wood
  { mix: [0.12, 0.38, 0.92], pine: 0.25, maple: 0.45 }, // autumn maples
  { mix: [0.18, 0.45, 0.6], pine: 0.4, maple: 0.1 }, // orchard country
];

/**
 * The part of a plot each establishment really fills, as [x0, y0, x1, y1],
 * by level. Small places take little room, so a village of newcomers is
 * compact. The bottom row is always kept: the garden path ends there.
 */
const EXTENT: Record<Exclude<Kind, "lake">, number[][]> = {
  house: [[6, 9, 12], [4, 8, 11], [2, 8, 11], [2, 7, 15], [0, 6, 15], [0, 4, 16], [0, 3, 16]],
  farm: [[6, 8, 10], [5, 6, 10], [3, 6, 12], [2, 5, 14], [0, 4, 15], [0, 3, 16], [0, 1, 16]],
  livestock: [[4, 6, 11], [4, 3, 12], [3, 1, 12], [2, 1, 13], [0, 0, 16], [0, 0, 16], [0, 0, 16]],
};

function extent(plan: Plan): number[] {
  const lv = Math.max(1, Math.min(MAX_LEVEL, Math.round(plan.level)));
  if (plan.kind === "lake") {
    const halfW = Math.min(8, Math.ceil(2 + lv * 0.75) + 2);
    const halfH = Math.min(7, Math.ceil(1.5 + lv * 0.5) + 2);
    return [8 - halfW, 7 - halfH, 8 + halfW, 7 + halfH];
  }
  const [x0, y0, x1] = EXTENT[plan.kind][lv - 1];
  return [x0, y0, x1, PLOT_H - 1];
}

/** How many stalls a market has for this many sessions; none below five. */
export function stallsFor(sessions: number, jitter = 0): number {
  if (sessions < 5) return 0;
  return Math.max(2, Math.min(10, Math.round(sessions * 0.38) + jitter));
}

/**
 * Build the village for a list of establishments (at most MAX_PLOTS; the
 * first ones get the plots nearest the middle). The same plans and seed
 * always give the same village, and a plan whose level rises grows in place.
 */
export function buildWorld(plans: Plan[] = [], seed = 0): World {
  plans = plans.slice(0, MAX_PLOTS);
  const S = seed % 99991;
  /** A steady number from 0 to 1 for this village and this question. */
  const pick = (k: number) => hash(S * 0.731 + k * 17.3);
  const wood = WOODS[Math.floor(pick(1) * WOODS.length)];

  // ---------- where everything goes ----------
  // Places are settled relative to the middle of the village first, each one
  // as near the middle as it can find room, at a random bearing. The map is
  // then sized to fit, so the middle is exactly the middle and a small
  // project gets a small map.
  const n = plans.length;
  const GAP = 2; // room left between places for a path
  const FAR = 4000;
  const boxes: Box[] = [{ x: -8, y: -7, w: PLOT_W, h: PLOT_H }]; // the middle itself
  const strips: Box[] = []; // where a stream runs off to the edge
  const hits = (a: Box, b: Box, gap: number) =>
    a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  const stripFor = (b: Box, ox: number, oy: number, [sx, sy]: Way): Box =>
    sy ? { x: ox + 5, y: b.y + b.h, w: 7, h: FAR } : { x: sx < 0 ? b.x - FAR : b.x + b.w, y: oy + 4, w: FAR, h: 8 };
  /**
   * Find room for something that fills the part [x0, y0, x1, y1] of a plot.
   * Returns the room it takes and where the plot's top-left corner falls.
   */
  const settle = ([ix0, iy0, ix1, iy1]: number[], k: number, lake: boolean) => {
    const w = ix1 - ix0 + 1;
    const h = iy1 - iy0 + 1;
    for (let r = 4; ; r += 0.5) {
      for (let t = 0; t < 6; t++) {
        const a = pick(500 + k * 13.7 + r * 3.1 + t * 0.77) * 6.283;
        const box = { x: Math.round(Math.cos(a) * r * 1.5 - w / 2), y: Math.round(Math.sin(a) * r - h / 2), w, h };
        if (boxes.some((b) => hits(box, b, GAP)) || strips.some((s) => hits(box, s, 1))) continue;
        const ox = box.x - ix0;
        const oy = box.y - iy0;
        let way: Way | null = null;
        if (lake) {
          // A lake drains away from the middle: west, east or south, never north.
          const ways = ([[-1, 0], [1, 0], [0, 1]] as Way[]).filter(([sx, sy]) => (sy ? box.y > 0 : sx * (box.x + w / 2) > 0));
          if (pick(520 + k) < 0.5) ways.reverse();
          way = ways.find((d) => !boxes.some((b) => hits(stripFor(box, ox, oy, d), b, 1))) ?? null;
          if (!way) continue;
          strips.push(stripFor(box, ox, oy, way));
        }
        return { box, ox, oy, way };
      }
    }
  };
  const sites = plans.map((plan, k) => {
    const site = settle(extent(plan), k, plan.kind === "lake");
    boxes.push(site.box);
    return site;
  });
  // A windmill and a few other landmarks stand wherever there is room left.
  const extras = Array.from({ length: 1 + Math.floor(n / 6) }, (_, m) => {
    const { box } = settle([0, 0, 6, 5], 100 + m, false);
    boxes.push(box);
    return box;
  });

  const reachX = Math.max(...boxes.map((b) => Math.max(-b.x, b.x + b.w - 1))) + MARGIN;
  const reachY = Math.max(...boxes.map((b) => Math.max(-b.y, b.y + b.h - 1))) + MARGIN;
  const cols = reachX * 2 + 1;
  const rows = reachY * 2 + 1;
  const mx = reachX - 8; // the middle plot's top-left tile
  const my = reachY - 7;

  const ground = new Uint8Array(cols * rows);
  const blocked = new Uint8Array(cols * rows);
  const reserved = new Uint8Array(cols * rows); // scattered decoration stays off these
  const objects: Obj[] = [];
  const crops: Crop[] = [];
  const animals: AnimalSpec[] = [];

  const idx = (x: number, y: number) => y * cols + x;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows;
  const each = (x0: number, y0: number, x1: number, y1: number, fn: (x: number, y: number) => void) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(x, y)) fn(x, y);
  };
  const reserve = (x0: number, y0: number, x1: number, y1: number) =>
    each(x0, y0, x1, y1, (x, y) => (reserved[idx(x, y)] = 1));
  const fill = (g: number, x0: number, y0: number, x1: number, y1: number) =>
    each(x0, y0, x1, y1, (x, y) => {
      ground[idx(x, y)] = g;
      reserved[idx(x, y)] = 1;
    });
  const put = (key: string, tx: number, ty: number, o: PutOptions = {}) => {
    const w = o.w ?? 1;
    const h = o.h ?? 1;
    each(tx, ty - h + 1, tx + w - 1, ty, (x, y) => {
      if (o.solid !== false) blocked[idx(x, y)] = 1;
      reserved[idx(x, y)] = 1;
    });
    objects.push({ key, tx, ty, w, oy: o.oy ?? 0, bias: o.bias ?? 0, anim: o.anim ?? 0, tag: o.tag ?? "" });
  };
  /** A fence around a box, with a gap for each "x,y" listed. */
  const fence = (x0: number, y0: number, x1: number, y1: number, gaps: string[]) => {
    each(x0, y0, x1, y1, (x, y) => {
      const edgeRow = y === y0 || y === y1;
      const edgeCol = x === x0 || x === x1;
      if ((!edgeRow && !edgeCol) || gaps.includes(`${x},${y}`)) return;
      put(edgeRow ? "fence-h" : "fence-v", x, y);
    });
  };
  /** A place to stand: kept clear of scattered trees and rocks. */
  const spot = (x: number, y: number, face: Dir): Spot => {
    reserve(x, y, x, y);
    return { x, y, face };
  };
  const flower = (x: number, y: number) => put(`flower-${"abc"[(x * 3 + y) % 3]}`, x, y, { solid: false });

  // ---------- establishments ----------
  const ROW = 11; // the row inside a plot that buildings and field fences stand on

  const house = (px: number, py: number, lv: number): Built => {
    const [key, w, h] = (
      [["tent", 2, 2], ["workshop", 4, 3], ["cottage", 4, 3], ["library", 5, 4], ["farmhouse", 6, 5], ["farmhouse", 6, 5], ["farmhouse", 6, 5]] as const
    )[lv - 1];
    const bx = px + Math.floor((PLOT_W - w) / 2);
    const door = bx + Math.floor(w / 2);
    const y = py + ROW;
    put(key, bx, y, { w, h });
    fill(G.dirt, door, y + 1, door, py + PLOT_H - 1);
    // The yard fills up as the owner gains experience.
    if (lv === 1) {
      put("campfire", bx + w + 1, y, { anim: 180 });
      put("log", bx + w + 2, y + 1);
    }
    if (lv >= 2) put("barrel", bx - 1, y);
    if (lv === 2) put("crate", bx + w, y);
    if (lv >= 3) put("mailbox", bx + w, y);
    if (lv >= 3) for (const x of [bx - 2, bx - 3]) flower(x, y);
    if (lv >= 4) put("bench", bx + w + 2, y, { w: 2 });
    if (lv >= 4) for (const x of [bx - 2, bx - 3, bx + w + 2, bx + w + 3]) flower(x, y + 1);
    if (lv >= 5) {
      put("lamp", bx + w + 1, y + 1);
      // A kitchen garden beside the house.
      fill(G.soil, bx - 5, y - 1, bx - 4, y);
      each(bx - 5, y - 1, bx - 4, y, (x, yy) => crops.push({ tx: x, ty: yy, type: CROP_TYPES[(x + yy + lv) % CROP_TYPES.length] }));
    }
    if (lv >= 6) {
      put("tree-apple", bx + w + 3, y - 3);
      put("lamp", bx - 2, y + 1);
      for (let x = bx; x < bx + w; x++) if (Math.abs(x - door) > 2) flower(x, y + 1);
    }
    if (lv >= 7) {
      put("silo", bx - 3, y - 3, { w: 2, h: 2 });
      put("beehive", bx + w + 1, y - 2);
      put("beehive", bx + w + 2, y - 2);
      put("tree-fruit", bx - 5, y - 4);
    }
    const front = y + 1;
    return {
      door: spot(door, front, 0),
      yard: [door - 1, door + 1, door + 2].map((x) => spot(x, front, 0)),
      work: [spot(door, front, 2), spot(door - 2, front, 2), spot(door + 1, front + 1, 1)],
    };
  };

  const farm = (px: number, py: number, lv: number, k: number): Built => {
    const [w, h] = [[3, 2], [4, 3], [6, 3], [8, 4], [10, 5], [8, 6], [9, 7]][lv - 1];
    const glass = lv >= 6; // only a seasoned farmer has a greenhouse
    const fx = px + (glass ? 1 : Math.floor((PLOT_W - w) / 2));
    const fy1 = py + ROW - 1;
    const fy0 = fy1 - h + 1;
    const fenced = lv >= 3;
    const gate = fx + Math.floor(w / 2);
    fill(G.soil, fx, fy0, fx + w - 1, fy1);
    reserve(fx - 1, fy0 - 1, fx + w, fy1 + 1);
    if (fenced) fence(fx - 1, fy0 - 1, fx + w, fy1 + 1, [`${gate},${fy1 + 1}`, ...(w >= 6 ? [`${gate - 1},${fy1 + 1}`] : [])]);
    const scare = lv >= 2 ? `${fx + w - 1},${fy0}` : "";
    if (scare) put("scarecrow", fx + w - 1, fy0);
    const work: Spot[] = [];
    const shift = Math.floor(pick(200 + k) * CROP_TYPES.length);
    each(fx, fy0, fx + w - 1, fy1, (x, y) => {
      if (`${x},${y}` === scare) return;
      if (h >= 4 && (y - fy0) % 3 === 2) {
        // A walking row between the beds.
        if ((x - fx) % 2 === 1) work.push(spot(x, y, 2));
        return;
      }
      const bed = Math.floor((x - fx) / 3) + Math.floor((y - fy0) / 3) * 2;
      crops.push({ tx: x, ty: y, type: CROP_TYPES[(bed + shift) % CROP_TYPES.length] });
    });
    if (!work.length) for (let x = fx; x < fx + w; x += 2) work.push(spot(x, fy1 + (fenced ? 2 : 1), 2));
    fill(G.dirt, gate, fy1 + 2, gate, py + PLOT_H - 1);
    if (lv >= 4) put("barrel", fx + w + 1, fy1 + 1);
    if (lv >= 5) put("hay", fx + w + 1, fy1);
    if (lv === 5) put("crate", fx - 2, fy1 + 1);
    if (glass) {
      put("greenhouse", px + 11, py + ROW, { w: 5, h: 4 });
      work.push(spot(px + 13, py + ROW + 1, 2));
    }
    if (lv >= 7) {
      put("silo", px + 12, py + 6, { w: 2, h: 2 });
      put("hay", px + 14, py + 6);
    }
    const front = fy1 + 2;
    return {
      door: spot(gate, front, 2),
      yard: [gate + 1, gate - 1, gate + 2].map((x) => spot(x, front + 1, 2)),
      work,
    };
  };

  const livestock = (px: number, py: number, lv: number): Built => {
    const [w, h] = [[4, 3], [5, 3], [6, 4], [8, 4], [10, 4], [13, 4], [13, 5]][lv - 1];
    const ax = px + Math.floor((PLOT_W - w) / 2);
    const ay1 = py + ROW - 1;
    const ay0 = ay1 - h + 1;
    const gate = ax + Math.floor(w / 2);
    reserve(ax - 1, ay0 - 1, ax + w, ay1 + 1);
    fence(ax - 1, ay0 - 1, ax + w, ay1 + 1, [`${gate},${ay1 + 1}`, `${gate - 1},${ay1 + 1}`]);
    put("hay", ax + w - 1, ay0);
    if (lv >= 2) put("trough", ax, ay0, { w: 2 });
    if (lv >= 6) put("hay", ax + w - 2, ay0);
    // Sheds stand behind the pen.
    const back = ay0 - 2;
    if (lv >= 2 && lv <= 4) put("coop", px + 6, back, { w: 4, h: 3 });
    if (lv === 5) put("barn", px + 5, back, { w: 7, h: 5 });
    if (lv >= 6) {
      put("barn", px + 1, back, { w: 7, h: 5 });
      put("coop", px + 9, back, { w: 4, h: 3 });
    }
    if (lv >= 7) put("silo", px + 14, back, { w: 2, h: 2 });
    const herd = (
      [
        [["chicken", 2]],
        [["chicken", 3]],
        [["chicken", 3], ["pig", 1]],
        [["chicken", 3], ["pig", 1], ["sheep", 2]],
        [["cow", 2], ["sheep", 2], ["chicken", 3]],
        [["cow", 3], ["sheep", 2], ["pig", 2], ["chicken", 4]],
        [["cow", 4], ["sheep", 3], ["pig", 2], ["chicken", 5]],
      ] as [string, number][][]
    )[lv - 1];
    for (const [key, count] of herd) {
      for (let c = 0; c < count; c++) animals.push({ key, x0: ax, y0: ay0 + 1, x1: ax + w - 1, y1: ay1, swim: false });
    }
    fill(G.dirt, gate, ay1 + 2, gate, py + PLOT_H - 1);
    const front = ay1 + 2;
    const work = [spot(gate, ay1, 2), spot(gate - 1, ay1, 3)];
    for (let x = ax + 1; x < ax + w - 1; x += 3) if (Math.abs(x - gate) > 1) work.push(spot(x, ay1, 2));
    return {
      door: spot(gate, front, 2),
      yard: [gate + 1, gate - 1, gate + 2].map((x) => spot(x, front + 1, 2)),
      work,
    };
  };

  /** Water touching grass grows a sandy shore. */
  const shore = () =>
    each(0, 0, cols - 1, rows - 1, (x, y) => {
      if (ground[idx(x, y)] !== G.grass) return;
      let wet = false;
      each(x - 1, y - 1, x + 1, y + 1, (nx, ny) => {
        if (ground[idx(nx, ny)] === G.water) wet = true;
      });
      if (wet) {
        ground[idx(x, y)] = G.sand;
        reserved[idx(x, y)] = 1;
      }
    });

  const lake = (px: number, py: number, lv: number, way: Way, k: number): Built => {
    const cx = px + 8;
    const cy = py + 7;
    const rx = 2 + lv * 0.75;
    const ry = 1.5 + lv * 0.5;
    const lobes = 2 + Math.floor(pick(300 + k) * 3);
    const turn = pick(310 + k) * 6.28;
    const wet = (x: number, y: number) => inside(x, y) && ground[idx(x, y)] === G.water;
    each(px, py, px + PLOT_W - 1, py + PLOT_H - 1, (x, y) => {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 0.92 * (1 + 0.1 * Math.sin(Math.atan2(dy, dx) * lobes + turn))) {
        ground[idx(x, y)] = G.water;
        reserved[idx(x, y)] = 1;
      }
    });
    // The stream: out of the lake to the west, east or south, and off the
    // map. Paths that cross it later get a bridge.
    const [sx, sy] = way;
    const wide = lv >= 4 ? 2 : 1;
    // The stream wanders a little on its way off the map.
    const phase = pick(320 + k) * 6.283;
    for (let t = 0, x = cx, y = cy, was = 0; inside(x, y); t++, x += sx, y += sy) {
      const bend = t < 9 ? 0 : Math.round(Math.sin((t - 9) * 0.3 + phase) * 1.4 - Math.sin(phase) * 1.4);
      for (let o = Math.min(was, bend); o < Math.max(was, bend) + wide; o++) {
        const tx = x + (sx ? 0 : o);
        const ty = y + (sy ? 0 : o);
        if (!inside(tx, ty)) continue;
        ground[idx(tx, ty)] = G.water;
        reserved[idx(tx, ty)] = 1;
      }
      was = bend;
    }
    // A jetty on the side away from the stream, once the lake is worth fishing.
    const side = sx > 0 ? -1 : 1;
    let jetty: Spot | null = null;
    if (lv >= 4) {
      let x = cx + side * Math.ceil(rx + 1);
      while (!wet(x, cy) && x !== cx) x -= side;
      for (let t = -1; t < 3; t++) fill(G.planks, x - side * t, cy, x - side * t, cy);
      jetty = spot(x - side * 2, cy, side > 0 ? 3 : 1);
    }
    shore();
    if (lv >= 5 && wet(cx - side * 2, cy - 1) && wet(cx - side * 2 + 1, cy - 1)) put("boat", cx - side * 2, cy - 1, { w: 2, solid: false });
    for (let m = 0; m < lv - 2; m++) {
      const x = Math.round(cx + (pick(330 + k + m) - 0.5) * rx * 1.3);
      const y = Math.round(cy + (pick(350 + k + m) - 0.5) * ry * 1.3);
      if (wet(x, y)) put("lily", x, y, { solid: false, bias: -16 });
    }
    for (let d = 0; d < lv - 4; d++) {
      animals.push({
        key: "duck", swim: true,
        x0: Math.ceil(cx - rx * 0.45), y0: Math.ceil(cy - ry * 0.35), x1: Math.floor(cx + rx * 0.45) - 1, y1: Math.floor(cy + ry * 0.35),
      });
    }
    // Anglers stand on the sand at the water's edge, facing it.
    const bank: Spot[] = [];
    each(px, py, px + PLOT_W - 1, py + PLOT_H - 1, (x, y) => {
      if (ground[idx(x, y)] !== G.sand) return;
      const face = wet(x, y - 1) ? 2 : wet(x, y + 1) ? 0 : wet(x - 1, y) ? 3 : wet(x + 1, y) ? 1 : -1;
      if (face < 0) return;
      if (lv >= 2 && hash(idx(x, y) * 3.1 + S) < 0.08 + lv * 0.04) put("reeds", x, y, { solid: false });
      bank.push({ x, y, face: face as Dir });
    });
    bank.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    const want = Math.min(bank.length, 7);
    const chosen = Array.from({ length: want }, (_, m) => bank[Math.floor((m * bank.length) / want)]).map((s) => spot(s.x, s.y, s.face));
    const south = [...chosen].sort((a, b) => b.y - a.y);
    return {
      door: jetty ?? south[0],
      yard: south.slice(1, 4),
      work: jetty ? [jetty, ...chosen] : chosen,
    };
  };

  const homes: Home[] = plans.map((plan, k) => {
    const px = sites[k].ox + reachX;
    const py = sites[k].oy + reachY;
    const lv = Math.max(1, Math.min(MAX_LEVEL, Math.round(plan.level)));
    const built =
      plan.kind === "farm" ? farm(px, py, lv, k)
      : plan.kind === "livestock" ? livestock(px, py, lv)
      : plan.kind === "lake" ? lake(px, py, lv, sites[k].way ?? [0, 1], k)
      : house(px, py, lv);
    const { box } = sites[k];
    return { kind: plan.kind, level: lv, ...built, area: { x: box.x + reachX, y: box.y + reachY, w: box.w, h: box.h } };
  });

  // ---------- landmarks: a windmill, a picnic spot and the like ----------
  extras.forEach((box, m) => {
    const px = box.x + reachX - 5;
    const py = box.y + reachY - 4;
    const what = Math.floor(pick(400 + m * 5) * 5);
    if (m === 0 || what === 0) {
      put("windmill", px + 7, py + 9, { w: 3, h: 3 });
      put("windmill-blades", px + 7, py + 9, { w: 3, solid: false, oy: -28, bias: 1, anim: 160, tag: "blades" });
      put("hay", px + 10, py + 9);
      put("barrel", px + 6, py + 9);
    } else if (what === 1) {
      put("tree-oak", px + 8, py + 7);
      put("bench", px + 7, py + 9, { w: 2 });
    } else if (what === 2) {
      put("tree-willow", px + 6, py + 7);
      put("hammock", px + 8, py + 9, { w: 3, solid: false, bias: -4 });
    } else if (what === 3) {
      put("tree-apple", px + 10, py + 7);
      put("blanket", px + 6, py + 9, { w: 2, solid: false, bias: -16 });
    } else {
      for (const [x, y] of [[6, 7], [8, 6], [10, 7], [7, 9], [10, 9]]) put("bush-berry", px + x, py + y);
      put("basket", px + 8, py + 8, { solid: false });
    }
  });

  // ---------- the middle: a campfire, or a market that grows with the village ----------
  const social: Hangout[] = [];
  // `seat`: a bench, where the villager sits down.
  const meet = (x: number, y: number, face: Dir, label: string, icon: string, seat = false) => social.push({ ...spot(x, y, face), label, icon, seat });
  const stalls = stallsFor(n, Math.round(pick(2) * 2 - 1));
  const centre = spot(mx + 8, my + 10, 0);
  reserve(mx, my, mx + PLOT_W - 1, my + PLOT_H - 1);
  if (!stalls) {
    each(mx + 4, my + 4, mx + 12, my + 10, (x, y) => {
      const dx = (x - mx - 8) / 4.4;
      const dy = (y - my - 7) / 3.4;
      if (dx * dx + dy * dy <= 1) ground[idx(x, y)] = G.dirt;
    });
    put("campfire", mx + 8, my + 7, { anim: 180 });
    put("log", mx + 6, my + 6);
    put("log", mx + 10, my + 6);
    put("log", mx + 6, my + 9);
    put("lamp", mx + 3, my + 9);
    const fire = "Warming up by the campfire";
    meet(mx + 7, my + 7, 1, fire, "note");
    meet(mx + 9, my + 7, 3, fire, "note");
    meet(mx + 8, my + 8, 2, "Swapping stories by the fire", "happy");
    meet(mx + 8, my + 6, 0, "Swapping stories by the fire", "happy");
    meet(mx + 10, my + 8, 3, "Toasting something on a stick", "happy");
    meet(mx + 6, my + 8, 1, "Watching the flames", "note");
  } else {
    // Stall pitches: [x, row the stall stands on], nearest the middle first.
    const pitches: [number, number][] = [[4, 3], [10, 3], [4, 13], [10, 13], [0, 3], [14, 3], [0, 13], [14, 13], [0, 8], [14, 8]];
    const used = pitches.slice(0, stalls);
    const big = stalls >= 4;
    const bx0 = Math.max(0, Math.min(3, ...used.map(([x]) => x - 1)));
    const bx1 = Math.min(PLOT_W - 1, Math.max(13, ...used.map(([x]) => x + 3)));
    const by1 = Math.min(PLOT_H - 1, Math.max(12, ...used.map(([, y]) => y + 1)));
    fill(G.stone, mx + bx0, my + 1, mx + bx1, my + by1);
    // Paved lanes out to the streets around the market.
    fill(G.stone, mx + 7, my, mx + 9, my + PLOT_H - 1);
    fill(G.stone, mx, my + 6, mx + PLOT_W - 1, my + 8);
    used.forEach(([x, y], m) => {
      put(["stall", "stall-b", "stall-c", "stall-d"][(m + Math.floor(pick(3) * 4)) % 4], mx + x, my + y, { w: 3, h: 2 });
      meet(mx + x + 1, my + y + 1, 2, "Browsing the stalls", "happy");
      if (m % 2 === 0) meet(mx + x + 2, my + y + 1, 2, "Haggling over the price", "note");
    });
    if (big) {
      put("fountain", mx + 7, my + 8, { w: 3, h: 3, anim: 220 });
      const by = "Chatting by the fountain";
      meet(mx + 6, my + 7, 1, by, "happy");
      meet(mx + 10, my + 7, 3, by, "happy");
      meet(mx + 8, my + 9, 2, "Tossing a coin in the fountain", "drop");
      meet(mx + 8, my + 5, 0, "Listening to the water", "note");
      put("bench", mx + 4, my + 10, { w: 2 });
      put("bench", mx + 11, my + 10, { w: 2 });
      meet(mx + 4, my + 11, 0, "Resting on a bench", "zzz", true);
      meet(mx + 12, my + 11, 0, "Resting on a bench", "zzz", true);
    } else {
      put("well", mx + 8, my + 8, { w: 2, h: 2 });
      meet(mx + 7, my + 8, 1, "Fetching water at the well", "drop");
      meet(mx + 10, my + 8, 3, "Chatting at the well", "happy");
      put("bench", mx + 11, my + 10, { w: 2 });
      meet(mx + 11, my + 11, 0, "Resting on a bench", "zzz", true);
    }
    // Pairs of neighbours catching up.
    for (const [x, y] of [[4, 6], [11, 5], [5, 9], [11, 8], [2, 10], [13, 6]] as const) {
      if (social.length >= Math.max(8, n + 2)) break;
      const taken = (tx: number) => blocked[idx(mx + tx, my + y)] || social.some((s) => s.x === mx + tx && s.y === my + y);
      if (taken(x) || taken(x + 1)) continue;
      meet(mx + x, my + y, 1, "Catching up with a neighbour", "happy");
      meet(mx + x + 1, my + y, 3, "Catching up with a neighbour", "happy");
    }
    for (const [x, y] of [[bx0, 1], [bx1, 1], [bx0, by1], [bx1, by1]]) {
      if (!blocked[idx(mx + x, my + y)] && !social.some((s) => s.x === mx + x && s.y === my + y)) put("lamp", mx + x, my + y);
    }
  }

  // ---------- paths: a winding track from every establishment to the middle ----------
  const keepOut = new Uint8Array(cols * rows); // paths go round places, not through them
  for (const b of boxes.slice(stalls ? 0 : 1)) {
    each(b.x + reachX, b.y + reachY, b.x + reachX + b.w - 1, b.y + reachY + b.h - 1, (x, y) => (keepOut[idx(x, y)] = 1));
  }
  const goals = (
    stalls
      ? [[mx + 8, my - 1], [mx + 8, my + PLOT_H], [mx - 1, my + 7], [mx + PLOT_W, my + 7]]
      : [[mx + 8, my + 11], [mx + 8, my + 3], [mx + 3, my + 7], [mx + 13, my + 7]]
  ).map(([x, y]) => idx(x, y));
  /** The cheapest way from a tile to the middle. Trodden paths are cheap, so tracks join up. */
  const track = (from: number): number[] | null => {
    const dist = new Float32Array(cols * rows).fill(Infinity);
    const prev = new Int32Array(cols * rows).fill(-1);
    const heap: [number, number][] = [[0, from]];
    dist[from] = 0;
    while (heap.length) {
      // Take the nearest tile off the heap.
      const [d, i] = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let a = 0; ; ) {
          let m = a;
          for (const c of [a * 2 + 1, a * 2 + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c;
          if (m === a) break;
          [heap[a], heap[m]] = [heap[m], heap[a]];
          a = m;
        }
      }
      if (d > dist[i]) continue;
      if (goals.includes(i)) {
        const route = [i];
        while (prev[route[0]] >= 0) route.unshift(prev[route[0]]);
        return route;
      }
      const x = i % cols;
      const y = (i - x) / cols;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (!inside(nx, ny)) continue;
        const j = idx(nx, ny);
        if (keepOut[j] || blocked[j]) continue;
        const g = ground[j];
        const rim = nx < 3 || ny < 3 || nx >= cols - 3 || ny >= rows - 3 ? 8 : 0;
        const step = g === G.dirt || g === G.planks ? 0.35 : g === G.water ? 7 : 1 + hash(j * 0.913 + S) * 1.6;
        if (d + step + rim >= dist[j]) continue;
        dist[j] = d + step + rim;
        prev[j] = i;
        heap.push([dist[j], j]);
        for (let a = heap.length - 1; a > 0; ) {
          const up = (a - 1) >> 1;
          if (heap[up][0] <= heap[a][0]) break;
          [heap[a], heap[up]] = [heap[up], heap[a]];
          a = up;
        }
      }
    }
    return null;
  };
  /** Tread a route into the ground, two tiles wide, with a bridge over water and a lamp now and then. */
  const lampPosts: [number, number, boolean][] = [];
  const lay = (route: number[]) => {
    let fresh = 0;
    route.forEach((i, s) => {
      const x = i % cols;
      const y = (i - x) / cols;
      const sideways = s > 0 && Math.abs(route[s - 1] - i) === 1;
      const isNew = ground[i] !== G.dirt && ground[i] !== G.planks && ground[i] !== G.stone;
      for (const [tx, ty] of [[x, y], sideways ? [x, y + 1] : [x + 1, y]]) {
        if (!inside(tx, ty)) continue;
        const j = idx(tx, ty);
        if (keepOut[j] || blocked[j] || ground[j] === G.stone) continue;
        ground[j] = ground[j] === G.water || ground[j] === G.planks ? G.planks : G.dirt;
        reserved[j] = 1;
      }
      if (isNew && ++fresh % 11 === 6) lampPosts.push([x, y, sideways]);
    });
  };
  // Each track starts just below its establishment, where the garden path ends.
  const starts = homes.map((home, k) => {
    const b = sites[k].box;
    const below = b.y + reachY + b.h;
    let x = home.kind === "lake" ? sites[k].ox + reachX + (sites[k].way?.[1] ? 3 : 8) : home.door.x;
    if (home.kind === "lake") {
      // A short path up to the shore.
      for (let y = below - 1; y > below - 8 && ground[idx(x, y)] === G.grass && !blocked[idx(x, y)]; y--) fill(G.dirt, x, y, x, y);
    }
    x = Math.max(1, Math.min(cols - 2, x));
    reserve(x, below, x + 1, below + 1);
    return idx(x, below);
  });
  const nearness = (i: number) => Math.abs((i % cols) - reachX) + Math.abs(Math.floor(i / cols) - reachY);
  for (const from of [...starts].sort((a, b) => nearness(a) - nearness(b))) {
    const route = track(from);
    if (route) lay(route);
  }
  // The road in from outside, where helpers arrive.
  const east = pick(7) < 0.5;
  let gateY = reachY + Math.round((pick(8) - 0.5) * rows * 0.4);
  const gateX = east ? cols - 1 : 0;
  while (ground[idx(gateX, gateY)] !== G.grass || ground[idx(gateX, gateY + 1)] !== G.grass) gateY = gateY > 4 ? gateY - 1 : rows - 6;
  const road = track(idx(gateX, gateY));
  if (road) lay(road);
  fill(G.dirt, gateX, gateY, gateX, gateY);
  // Lamps go up only now that every path is laid, so each one stands on
  // the grass beside a path and never in the middle of one.
  for (const [x, y, sideways] of lampPosts) {
    for (const [lx, ly] of sideways ? [[x, y - 1], [x, y + 2], [x, y - 2], [x, y + 3]] : [[x - 1, y], [x + 2, y], [x - 2, y], [x + 3, y]]) {
      if (!inside(lx, ly) || lx < 3 || ly < 3 || lx >= cols - 3 || ly >= rows - 3) continue;
      const j = idx(lx, ly);
      if (ground[j] !== G.grass || reserved[j] || blocked[j] || keepOut[j]) continue;
      // Not in a sliver of grass between two paths either.
      const paved = [[lx + 1, ly], [lx - 1, ly], [lx, ly + 1], [lx, ly - 1]].filter(([ax, ay]) => inside(ax, ay) && ground[idx(ax, ay)] === G.dirt).length;
      if (paved > 1) continue;
      put("lamp", lx, ly);
      break;
    }
  }

  // ---------- forest around the edge ----------
  each(0, 0, cols - 1, rows - 1, (x, y) => {
    const edge = x < 2 || y < 2 || x >= cols - 2 || y >= rows - 2;
    if (!edge || ground[idx(x, y)] !== G.grass) return;
    blocked[idx(x, y)] = 1;
    reserved[idx(x, y)] = 1;
    if (hash(idx(x, y) * 1.9 + S) < 0.7) {
      objects.push({
        key: hash(idx(x, y) * 2.3) < wood.pine ? "tree-pine" : hash(idx(x, y) * 6.1) < wood.maple ? "tree-maple" : "tree-oak",
        // Along the south edge only the treetops poke into view, so they
        // do not hide what stands in front of them.
        tx: x, ty: y, w: 1, oy: y >= rows - 2 ? 26 : 0, bias: 0, anim: 0, tag: "",
      });
    }
  });

  // ---------- scattered trees, bushes, rocks and flowers ----------
  const trees = 0.02 + pick(5) * 0.025; // how wooded the meadows are
  const solid = new Uint8Array(cols * rows);
  const kept = reserved.slice(); // everything placed on purpose
  each(2, 2, cols - 3, rows - 3, (x, y) => {
    const i = idx(x, y);
    if (ground[i] !== G.grass || reserved[i] || blocked[i]) return;
    const r = hash(i * 1.37 + S);
    if (r < trees + 0.028) {
      // Anything solid keeps a tile clear of what was placed on purpose, so
      // it can never wall off a door or a gate.
      let near = false;
      each(x - 1, y - 1, x + 1, y + 1, (nx, ny) => {
        if (kept[idx(nx, ny)] || solid[idx(nx, ny)]) near = true;
      });
      if (near) return;
      solid[i] = 1;
      const k = hash(i * 4.1 + S);
      const [pine, oak, maple] = wood.mix;
      if (r < trees) put(k < pine ? "tree-pine" : k < oak ? "tree-oak" : k < maple ? "tree-maple" : "tree-fruit", x, y);
      else put(r < trees + 0.013 ? "bush" : r < trees + 0.023 ? "rock" : "stump", x, y);
    } else if (r < trees + 0.085) put(`flower-${"abc"[Math.floor(hash(i * 5.3 + S) * 3)]}`, x, y, { solid: false });
    else if (r < trees + 0.165) put("tallgrass", x, y, { solid: false });
  });

  each(0, 0, cols - 1, rows - 1, (x, y) => {
    if (ground[idx(x, y)] === G.water) blocked[idx(x, y)] = 1;
  });

  return {
    cols,
    rows,
    ground,
    blocked,
    objects,
    crops,
    animals,
    homes,
    social,
    gate: { x: gateX, y: gateY, face: east ? 3 : 1 },
    centre,
  };
}
