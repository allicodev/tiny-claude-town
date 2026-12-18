// The villagers: each one is put together from parts, like a paper doll, and
// every part is drawn by code from a description (a `Look`) that is worked
// out from who the villager is. Nothing is stored per villager.
//
// The sheet for one villager is 4 frames wide and 8 rows tall; each frame is
// 16 by 32 village pixels, drawn at 4 picture pixels to a village pixel
// (64 by 128), with the feet on the bottom rows:
//
//   row 0  walking down    4 frames (frame 0 is standing still)
//   row 1  walking right   4 frames
//   row 2  walking up      4 frames
//   row 3  walking left    4 frames
//   row 4  idle, facing down:   stand, blink, breathe in, stand
//   row 5  sitting:             facing down, right, up, left
//   row 6  working with a tool, facing right: 4 frames of a swing
//          (mirror it for facing left)
//   row 7  gestures, facing down: wave A, wave B, cheer, asleep
//
// The style is that of a classic farm game character: a big head, simple
// eyes, a dark line round every part, and three flat shades per material with
// the light coming from above and to the left.
//
// To add a part (a new hair style, hat, top...), give it a number in `Look`,
// let `lookFor` choose it, and draw it in the matching function below for the
// three views: from the front, from behind and from the side. The portrait is
// drawn by the same functions, twice as large, so it needs nothing extra.

import { dimmed, ink, Ink, mix, ramp, type Colour, type Ramp } from "./ink.ts";

/** Which row of a villager's sheet holds what, after the four rows of walking (down, right, up, left). */
export const VILLAGER_ROWS = { down: 0, right: 1, up: 2, left: 3, idle: 4, sit: 5, work: 6, gesture: 7 } as const;
/** Frames in each row of a villager's sheet. */
export const VILLAGER_COLS = 4;
/** The frames of the gesture row. */
export const VILLAGER_GESTURES = { waveA: 0, waveB: 1, cheer: 2, asleep: 3 } as const;
/** The frames of the sitting row: which way the villager faces. */
export const VILLAGER_SITS = { down: 0, right: 1, up: 2, left: 3 } as const;

/** How a portrait's face is set. */
export type Mood = "calm" | "happy" | "tired" | "worried" | "focused";
export const MOODS: Mood[] = ["calm", "happy", "tired", "worried", "focused"];

/** Everything that makes one villager look like themselves. */
export type Look = {
  skin: string;
  hair: string;
  /**
   * 0 short, 1 long, 2 cropped, 3 side ponytail, 4 bun, 5 afro, 6 swept, 7 bald, 8 pigtails,
   * 9 undercut, 10 long and wavy, 11 bob, 12 curls, 13 braid, 14 high ponytail,
   * 15 balding, 16 two buns, 17 quiff, 18 two braids
   */
  hairStyle: number;
  /** 0 none, 1 straw hat, 2 cap, 3 woolly hat, 4 headband, 5 flower, 6 felt hat, 7 beret, 8 bandana */
  hat: number;
  hatColor: string;
  /** 0 shirt, 1 overalls, 2 apron, 3 striped shirt, 4 jacket, 5 dress, 6 hoodie, 7 vest over a shirt, 8 patterned sweater, 9 raincoat */
  top: number;
  topColor: string;
  bottom: string;
  boots: string;
  longSleeves: boolean;
  glasses: boolean;
  /** 0 none, 1 full, 2 moustache, 3 long, 4 goatee, 5 stubble */
  beard: number;
  scarf: string; // a colour, or "" for none
  freckles: boolean;
  /** 0 medium, 1 slim, 2 broad */
  build: number;
  /** 0 medium, 1 short, 2 tall */
  height: number;
  /** 0 round, 1 tall, 2 wide with whites, 3 sleepy, 4 small */
  eyes: number;
  eyeColor: string;
  /** 0 thin, 1 thick, 2 arched, 3 slanted */
  brows: number;
  /** 0 none, 1 dot, 2 button, 3 long */
  nose: number;
  /** 0 smile, 1 small, 2 grin, 3 smirk */
  mouth: number;
  /** 0 none, 1 a little, 2 rosy */
  blush: number;
  lashes: boolean;
  /** 0 round, 1 square (only seen with glasses) */
  glassesStyle: number;
  /** 0 trousers, 1 shorts, 2 skirt */
  bottomStyle: number;
  /** 0 boots, 1 low shoes, 2 tall wellies */
  shoes: number;
  /** A second clothing colour: patterns, toggles, a vest's buttons. */
  accent: string;
  /** 0 none, 1 backpack, 2 satchel */
  bag: number;
  bagColor: string;
  /** 0 none, 1 studs, 2 hoops */
  earrings: number;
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
const EYES = ["#3b2a24", "#6a4638", "#8a6a2f", "#4a74b0", "#4f8a5b", "#737a8c"];
const BAGS = ["#8b5a34", "#a8763f", "#5b6a4a", "#a0503c", "#4f5f7a"];
const CREAM = "#fdf6e3";

// The newer hair styles, tops and hats are each a relative of an older one: a
// villager is first given one of the older kinds, exactly as before, and a
// later number then picks among that kind and its relatives.
const HAIR_KIN = [[0, 9, 17], [1, 10, 13], [2, 2, 15], [3, 14], [4, 16], [5, 12], [6, 11], [7, 7, 15], [8, 18]];
const TOP_KIN = [[0, 0, 7], [1], [2], [3, 8], [4, 6, 9], [5]];
const HAT_KIN = [[0], [1, 6], [2, 7], [3, 8], [4], [5]];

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

/** The look for a piece of text: the same text always gives the same look. */
export function lookFor(text: string): Look {
  const r = numbersFrom(text);
  const one = <T,>(list: T[]): T => list[Math.floor(r() * list.length)];
  // The first numbers are taken in the order they always were, so a villager
  // keeps the skin, hair colour and clothes colours they had before.
  const hairKind = Math.floor(r() * 9);
  const topKind = Math.floor(r() * 6);
  const topColor = one(CLOTHES);
  const tall = hairKind === 4 || hairKind === 5; // a bun or curls leave no room for a hat
  const hatRoll = r();
  const hatKind = hatRoll < 0.5 ? 0 : tall ? (hatRoll < 0.75 ? 4 : 5) : 1 + Math.floor((hatRoll - 0.5) * 10);
  const beardRoll = r();
  const skin = one(SKINS);
  const hair = r() < 0.93 ? one(HAIRS) : one(DYED);
  const hatColor = hatKind === 1 ? "#e9c46a" : one(CLOTHES.filter((c) => c !== topColor));
  const bottom = one(BOTTOMS.filter((c) => c !== topColor));
  const boots = one(BOOTS);
  const longSleeves = r() < 0.5;
  const glasses = r() < 0.18;
  const mayBeard = topKind !== 5 && ![1, 3, 4, 8].includes(hairKind);
  const beardKind = mayBeard && beardRoll < 0.26 ? (beardRoll < 0.15 ? 1 : 2) : 0;
  const scarf = r() < 0.15 ? one(CLOTHES.filter((c) => c !== topColor)) : "";
  const freckles = r() < 0.2;

  // Everything below is newer, and takes its numbers after the ones above.
  const hairStyle = one(HAIR_KIN[hairKind]);
  const top = one(TOP_KIN[topKind]);
  const hat = one(HAT_KIN[hatKind]);
  const beardTurn = r();
  const beard = beardKind === 1 ? (beardTurn < 0.35 ? 3 : 1) : beardKind === 2 ? (beardTurn < 0.4 ? 4 : 2) : mayBeard && beardTurn < 0.1 ? 5 : 0;
  const pick = (chances: number[]) => {
    let roll = r();
    for (let i = 0; i < chances.length; i++) if ((roll -= chances[i]) < 0) return i;
    return 0;
  };
  const build = pick([0.5, 0.25, 0.25]);
  const height = pick([0.6, 0.2, 0.2]);
  const eyes = Math.floor(r() * 5);
  const eyeColor = one(EYES);
  const brows = Math.floor(r() * 4);
  const nose = Math.floor(r() * 4);
  const mouth = Math.floor(r() * 4);
  const blush = Math.floor(r() * 3);
  const lashes = r() < 0.4;
  const glassesStyle = Math.floor(r() * 2);
  const bottomRoll = pick([0.6, 0.22, 0.18]);
  const shoes = Math.floor(r() * 3);
  const accent = one(CLOTHES.filter((c) => c !== topColor));
  const bag = pick([0.74, 0.13, 0.13]);
  const bagColor = one(BAGS);
  const earrings = pick([0.8, 0.12, 0.08]);
  return {
    skin, hair, hairStyle, hat, hatColor, top, topColor, bottom, boots,
    // A hoodie, a sweater and a raincoat always have long sleeves.
    longSleeves: longSleeves || top === 6 || top === 8 || top === 9,
    glasses, beard, scarf, freckles, build, height, eyes, eyeColor, brows, nose, mouth, blush, lashes,
    glassesStyle: glasses ? glassesStyle : 0,
    // Overalls are trousers, and a dress has its own skirt.
    bottomStyle: top === 1 || top === 5 ? 0 : bottomRoll,
    shoes, accent, bag, bagColor, earrings,
  };
}

// ---------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------

const BLACK = ink("#000000");
const EYE = ink("#2b2028");
const WHITE = ink("#fffaf2");
const GOLD = ramp("#f0c040");
const FRAME = ink("#4a4350");

/** The colours one villager is painted with. */
function kitFor(k: Look) {
  const s = ink(k.skin);
  const skin: Ramp = {
    line: mix(mix(s, ink("#7a2a3a"), 0.45), ink("#22141f"), 0.5),
    d: mix(mix(s, BLACK, 0.14), ink("#c2473c"), 0.14),
    m: s,
    l: mix(s, ink("#fff4d6"), 0.4),
  };
  const hair = ramp(k.hair, 0.36, 0.36);
  const pale = ((hair.m & 255) + ((hair.m >> 8) & 255) + ((hair.m >> 16) & 255)) / 3 > 150;
  return {
    skin,
    /** Skin in deeper shadow: a nostril, the inside of an ear. */
    skinDD: mix(mix(s, BLACK, 0.3), ink("#a03a3a"), 0.18),
    hair,
    /** Hair shaved close to the head. */
    fuzz: ramp(k.hair, 0.36, 0.2),
    stubble: mix(s, hair.m, pale ? 0.22 : 0.26),
    top: ramp(k.topColor),
    bottom: ramp(k.bottom),
    boot: ramp(k.boots, 0.3, 0.28),
    sole: mix(ink(k.boots), ink("#1c1418"), 0.6),
    hat: ramp(k.hatColor),
    ribbon: ramp("#b5544d"),
    accent: ramp(k.accent),
    cream: ramp(CREAM, 0.2, 0.6),
    scarf: ramp(k.scarf || CREAM),
    bag: ramp(k.bagColor),
    wood: ramp("#a8763f"),
    metal: ramp("#9aa3ad", 0.34, 0.5),
    brow: mix(hair.m, EYE, pale ? 0.35 : 0.55),
    iris: ink(k.eyeColor),
    mouth: mix(mix(s, BLACK, 0.25), ink("#a02a34"), 0.5),
    mouthIn: ink("#7a2230"),
    blush: mix(s, ink("#f0706a"), k.blush === 2 ? 0.5 : 0.32),
  };
}
type Kit = ReturnType<typeof kitFor>;

// ---------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------

const W = 64; // one frame, in picture pixels
const FH = 128;
/** The soles stand on the row above this one; the rows below are left for the line round the figure. */
const GROUND = 126;

type View = "front" | "back" | "side";
/**
 * An arm: where the elbow and the hand are. From the front or behind, the
 * sideways numbers count outwards from the side of the body; from the side
 * they are plain places in the frame.
 */
type Arm = [ex: number, ey: number, hx: number, hy: number];
/** A leg seen from the side: where the ankle is, how far the foot is off the ground, how far forward the knee bends. */
type Leg = [ankle: number, lift: number, knee: number];
type Face = {
  eyes: "open" | "shut" | "glad" | "half" | "wide" | "narrow";
  brows: "rest" | "up" | "sad" | "down";
  mouth: "rest" | "grin" | "flat" | "frown" | "open" | "sleep";
};

type Pose = {
  view: View;
  /** How far the body is lowered from standing. */
  b?: number;
  /** How far the head is moved, on top of that. */
  head?: [number, number];
  /** From the front or behind: the arm on the left of the picture and the one on the right. From the side: the near arm and the far one. */
  armA?: Arm;
  armB?: Arm | null;
  /** From the front or behind: how far each foot is lifted. */
  lifts?: [number, number];
  /** From the side: the near leg and the far one. */
  legA?: Leg;
  legB?: Leg | null;
  sit?: boolean;
  /** Raised arms are drawn in front of the head. */
  armsOver?: boolean;
  /** The hand of arm B is held open. */
  openHand?: boolean;
  /** A tool in the near hand, pointing this many degrees round from straight ahead. */
  tool?: number;
  /** How far whatever hangs (a ponytail, a scarf end) has swung. */
  sway?: number;
  face?: Partial<Face>;
};

const REST: Arm = [3.5, 84, 4, 95];
const BACK_SWING: Arm = [5, 82, 6.5, 89];
const FRONT_SWING: Arm = [2.5, 85, 1.5, 98];
const SIDE_REST: Arm = [31, 85, 31, 96];

/** The walk seen from the front or behind: stand, step, rise, step with the other foot. */
function walkFront(view: View): Pose[] {
  return [
    { view },
    { view, b: 2, lifts: [0, 6], armA: BACK_SWING, armB: FRONT_SWING, sway: 1 },
    { view, b: -1, sway: 0 },
    { view, b: 2, lifts: [6, 0], armA: FRONT_SWING, armB: BACK_SWING, sway: -1 },
  ];
}

const WALK_SIDE: Pose[] = [
  { view: "side" },
  { view: "side", b: 2, legA: [41, 0, 2], legB: [23, 3, -1], armA: [28, 84, 23, 93], armB: [35, 84, 41, 92], sway: 1 },
  { view: "side", b: -1, legA: [32, 0, 0], legB: [30, 6, 5], armA: [31, 85, 32, 96], sway: 0 },
  { view: "side", b: 2, legA: [23, 3, -1], legB: [41, 0, 2], armA: [34, 84, 40, 92], armB: [29, 84, 24, 93], sway: -1 },
];

const SIT_FRONT: Arm = [3, 86, -3, 95];

/** Every frame of the sheet, row by row. A frame that is a copy of another, or its mirror image, is left empty here. */
const POSES: (Pose | null)[][] = [
  walkFront("front"),
  WALK_SIDE,
  walkFront("back"),
  [null, null, null, null],
  // Idle: the first and last frames are the standing frame again.
  [
    null,
    { view: "front", face: { eyes: "shut" } },
    { view: "front", b: -1, armA: [4, 84, 4.5, 94], armB: [4, 84, 4.5, 94] },
    null,
  ],
  [
    { view: "front", sit: true, b: 12, armA: SIT_FRONT, armB: SIT_FRONT },
    { view: "side", sit: true, b: 12, armA: [33, 86, 40, 96], armB: null },
    { view: "back", sit: true, b: 12 },
    null,
  ],
  [
    // The swing: back over the shoulder, up, down in front, and coming back up.
    { view: "side", b: 0, head: [-1, 0], legA: [36, 0, 1], legB: [26, 0, 0], armA: [25, 64, 30, 52], armB: [36, 82, 41, 88], tool: -125 },
    { view: "side", b: -1, legA: [36, 0, 1], legB: [26, 0, 0], armA: [34, 62, 40, 51], armB: [35, 80, 40, 84], tool: -75 },
    { view: "side", b: 3, head: [3, 1], legA: [38, 0, 3], legB: [25, 0, 0], armA: [38, 81, 45, 87], armB: [36, 84, 42, 90], tool: 32 },
    { view: "side", b: 1, head: [1, 0], legA: [37, 0, 2], legB: [26, 0, 0], armA: [37, 78, 44, 75], armB: [36, 83, 42, 88], tool: -30 },
  ],
  [
    { view: "front", armB: [7, 69, 9, 52], armsOver: true, openHand: true, face: { mouth: "grin" } },
    { view: "front", armB: [6.5, 69, 3, 51], armsOver: true, openHand: true, face: { mouth: "grin" } },
    { view: "front", b: -3, armA: [7, 64, 8, 47], armB: [7, 64, 8, 47], armsOver: true, openHand: true, face: { eyes: "glad", mouth: "open" } },
    { view: "front", b: 1, head: [0, 4], face: { eyes: "shut", mouth: "sleep" } },
  ],
];

/** One figure being drawn: who, in what pose, and the measurements that follow from their build. */
type Fig = {
  g: Ink;
  k: Look;
  c: Kit;
  p: Pose;
  face: Face;
  /** Half the width of the body from the front, and from the side. */
  hw: number;
  sw: number;
  /** How far the body is below a medium villager's standing height. */
  by: number;
  /** Only the head and shoulders are wanted. */
  bust: boolean;
};

/** Hats that cover the top of the head. */
const covers = (k: Look) => [1, 2, 3, 6, 7, 8].includes(k.hat);
/** Hair that hides the ears. */
const overEars = (k: Look) => [1, 5, 10, 11, 12].includes(k.hairStyle);

// ---------------------------------------------------------------------------
// Legs, shoes and what is worn below the waist
// ---------------------------------------------------------------------------

/** Legs show bare under a skirt or a dress. */
const bareLegs = (k: Look) => k.top === 5 || k.bottomStyle === 2;
const SHOE_HEIGHT = [9, 6, 14];

/** A shoe seen from the front or behind: `x` is its left edge, `bottom` the row under its sole. */
function shoeFront(f: Fig, x: number, w: number, bottom: number, back: boolean) {
  const { g, k, c } = f;
  const h = SHOE_HEIGHT[k.shoes];
  g.part((q) => {
    q.rr(x, bottom - h, w, h, 3, c.boot.m);
    q.r(x, bottom - 4, w, 4, c.boot.m);
  }, (q) => {
    if (k.shoes === 2) q.r(x, bottom - h + 1, w, 2, c.boot.l);
    else q.r(x + 2, bottom - h + 1, w - 4, 1, c.boot.l);
    if (!back) q.o(x + w / 2 - 1, bottom - 5, 3, 1.5, c.boot.l);
    q.shade(3, 0, c.boot);
    q.r(x, bottom - 2, w, 2, c.sole);
  });
}

/** A shoe seen from the side, toe to the right, with the ankle at `ax`. */
function shoeSide(f: Fig, ax: number, bottom: number, far: boolean) {
  const { g, k, c } = f;
  const B = far ? dimmed(c.boot) : c.boot;
  const h = SHOE_HEIGHT[k.shoes] + 1;
  g.part((q) => {
    q.rr(ax - 6, bottom - h, 12, h, 3, B.m);
    q.rr(ax - 6, bottom - 7, 18, 7, 3, B.m);
    q.r(ax - 6, bottom - 3, 17, 3, B.m);
  }, (q) => {
    if (k.shoes === 2) q.r(ax - 6, bottom - h + 1, 12, 2, B.l);
    else q.r(ax - 4, bottom - h + 1, 8, 1, B.l);
    q.o(ax + 7, bottom - 5, 3.5, 1.3, B.l);
    q.shade(2, 0, B);
    q.r(ax - 6, bottom - 2, 18, 2, c.sole);
  });
}

/** Both legs and the hips, seen from the front or behind, with the shoes. */
function legsFront(f: Fig, back: boolean) {
  const { g, k, c, p, hw } = f;
  const lw = hw >= 16 ? 12 : 11; // one leg
  const hip = 90 + f.by;
  const bare = bareLegs(k);
  const L = bare ? c.skin : c.bottom;
  const lifts = p.lifts ?? [0, 0];
  const feet = [GROUND - lifts[0], GROUND - lifts[1]];
  const shoeTop = (i: number) => feet[i] - SHOE_HEIGHT[k.shoes];
  const kneeY = hip + 16;
  g.part((q) => {
    for (let i = 0; i < 2; i++) {
      const x = i ? 32 : 32 - lw;
      q.r(x, hip, lw, feet[i] - 4 - hip, L.m);
      // Shorts stop above the knee; low shoes show a sock.
      if (!bare && k.bottomStyle === 1) q.r(x, kneeY, lw, feet[i] - 4 - kneeY, c.skin.m);
      if (k.shoes === 1) q.r(x, shoeTop(i) - 3, lw, 4, c.cream.m);
    }
    if (!bare) q.rr(32 - hw + 1, hip - 2, hw * 2 - 2, 14, 4, c.bottom.m);
  }, (q) => {
    // The lifted leg falls into shadow.
    for (let i = 0; i < 2; i++) {
      if (!lifts[i]) continue;
      const x = i ? 32 : 32 - lw;
      for (const R of [L, c.skin]) q.on(R.m, () => q.r(x, hip + 12, lw, 40, R.d));
    }
    if (!bare && k.bottomStyle === 1) {
      q.on(c.bottom.m, () => q.r(0, kneeY - 2, W, 2, c.bottom.d));
    }
    q.on(c.skin.m, () => {
      q.r(32 - lw + 3, kneeY + 3, 4, 1, c.skin.d);
      q.r(32 + lw - 7, kneeY + 3, 4, 1, c.skin.d);
    });
    // Light down the left of the left leg, and shadow where it meets the right one.
    for (const R of bare ? [c.skin] : [L, c.skin]) {
      q.on(R.m, () => {
        q.r(32 - lw + 2, hip + 12, 1, 12, R.l);
        q.r(30, hip + 12, 1, 40, R.d);
      });
    }
    q.shade(3, 0, L, c.skin, c.cream);
    // The line between the legs.
    q.r(31, hip + (bare ? 0 : 10), 2, Math.min(feet[0], feet[1]) - hip, L.line);
  });
  for (let i = 0; i < 2; i++) shoeFront(f, i ? 32 : 32 - lw - 2, lw + 2, feet[i], back);
}

/** A skirt, or the skirt of a dress, seen from the front or behind. */
function skirtFront(f: Fig) {
  const { g, k, c, hw } = f;
  if (!bareLegs(k)) return;
  const dress = k.top === 5;
  const S = dress ? c.top : c.bottom;
  const y0 = f.by + (dress ? 86 : 90);
  const y1 = f.by + (dress ? 112 : 109);
  const flare = dress ? 5 : 4;
  g.part((q) => q.poly([[32 - hw, y0], [32 + hw, y0], [32 + hw + flare, y1 - 3], [32 + hw + flare - 1, y1], [32 - hw - flare + 1, y1], [32 - hw - flare, y1 - 3]], S.m), (q) => {
    q.strokes([[25, y0 + 6, 22, y1 - 2], [32, y0 + 7, 32, y1 - 2], [39, y0 + 6, 43, y1 - 2]], S.d);
    q.strokes([[26, y0 + 6, 23, y1 - 2], [33, y0 + 7, 33, y1 - 2]], S.l);
    q.r(0, y1 - 4, W, 1, S.l);
    q.r(0, y1 - 2, W, 2, S.d);
    q.shade(4, 0, S);
  });
}

/** Sitting, seen from the front or behind: the lap, the shins and the shoes. */
function lapFront(f: Fig, back: boolean) {
  const { g, k, c, hw } = f;
  const lw = hw >= 16 ? 12 : 11;
  const bare = bareLegs(k);
  const y = 89 + f.by;
  const S = k.top === 5 ? c.top : c.bottom;
  const shin = bare || k.bottomStyle === 1 ? c.skin : c.bottom;
  const shoeTop = GROUND - SHOE_HEIGHT[k.shoes];
  g.part((q) => {
    q.r(32 - lw, y + 6, lw * 2, shoeTop + 2 - (y + 6), shin.m);
    q.rr(32 - hw - 1, y, hw * 2 + 2, 12, 4, S.m);
    if (bare) q.r(32 - hw - 3, y + 8, hw * 2 + 6, 5, S.m);
  }, (q) => {
    q.r(32 - hw + 1, y + 1, hw * 2 - 4, 2, S.l);
    if (bare) q.r(0, y + 11, W, 2, S.d);
    else if (!back) q.r(31, y + 3, 2, 9, S.d);
    q.r(31, y + (bare ? 13 : 12), 2, 40, shin.line);
    q.shade(3, 0, S, shin);
  });
  for (let i = 0; i < 2; i++) shoeFront(f, i ? 32 : 32 - lw - 2, lw + 2, GROUND, back);
}

/** One leg seen from the side, from hip to knee to ankle, with its shoe. */
function legSide(f: Fig, hip: number[], knee: number[], ax: number, lift: number, far: boolean) {
  const { g, k, c } = f;
  const bare = bareLegs(k);
  const T = bare ? c.skin : c.bottom;
  const S = bare || k.bottomStyle === 1 ? c.skin : c.bottom;
  const thigh = far ? dimmed(T) : T;
  const shin = far ? dimmed(S) : S;
  const ay = GROUND - 8 - lift;
  g.part((q) => {
    q.limb(knee[0], knee[1], ax, ay, 10.5, 10, shin.m);
    if (k.shoes === 1) q.limb(ax + (knee[0] - ax) * 0.25, ay + (knee[1] - ay) * 0.25, ax, ay, 10, 10, c.cream.m);
    q.limb(hip[0], hip[1], knee[0], knee[1], 12, 11, thigh.m);
  }, (q) => q.shade(3, 0, thigh, shin, c.cream));
  shoeSide(f, ax, GROUND - lift, far);
}

/** A skirt lying over the lap of someone sitting, seen from the side. */
function lapSide(f: Fig) {
  const { g, k, c, sw } = f;
  const S = k.top === 5 ? c.top : c.bottom;
  g.part((q) => q.rr(32 - sw, 94, sw + 20, 15, 5, S.m), (q) => {
    q.r(0, 95, W, 1, S.l);
    q.r(0, 107, W, 2, S.d);
    q.shade(3, 0, S);
  });
}

/** A leg in a standing or walking pose, seen from the side. */
function stride(f: Fig, leg: Leg, far: boolean) {
  const hip = [32, 99 + f.by];
  const ay = GROUND - 8 - leg[1];
  legSide(f, hip, [(hip[0] + leg[0]) / 2 + leg[2], (hip[1] + ay) / 2], leg[0], leg[1], far);
}

/** The hips, or a skirt, seen from the side. */
function hipsSide(f: Fig) {
  const { g, k, c, sw } = f;
  const y = f.by;
  if (bareLegs(k)) {
    const dress = k.top === 5;
    const S = dress ? c.top : c.bottom;
    const y0 = y + (dress ? 86 : 90);
    const y1 = y + (dress ? 112 : 109);
    g.part((q) => q.poly([[32 - sw + 1, y0], [32 + sw - 1, y0], [32 + sw + 4, y1 - 3], [32 + sw + 3, y1], [32 - sw - 3, y1], [32 - sw - 4, y1 - 3]], S.m), (q) => {
      q.strokes([[27, y0 + 6, 24, y1 - 2], [36, y0 + 6, 39, y1 - 2]], S.d);
      q.strokes([[28, y0 + 6, 25, y1 - 2]], S.l);
      q.r(0, y1 - 4, W, 1, S.l);
      q.r(0, y1 - 2, W, 2, S.d);
      q.shade(4, 0, S);
    });
  } else {
    g.part((q) => q.rr(32 - sw + 1, 88 + y, sw * 2 - 2, 18, 5, c.bottom.m), (q) => {
      q.r(32 - sw + 3, 96 + y, 1, 7, c.bottom.l);
      q.shade(4, 0, c.bottom);
    });
  }
}

// ---------------------------------------------------------------------------
// The body, the arms and what is worn on top
// ---------------------------------------------------------------------------

/** Tops whose sleeves are not the colour of the top itself. */
const sleeveOf = (k: Look, c: Kit) => (k.top === 7 ? c.cream : c.top);
/** How far down the body a top reaches. */
const topLength = (k: Look) => (k.top === 5 ? 22 : k.top === 9 ? 40 : 31);

/** A knitted band of ribs along the bottom of a hoodie or sweater. */
function ribs(q: Ink, T: Ramp, y: number) {
  q.on(T.m, () => q.r(0, y, W, 4, T.d));
  for (let x = 1; x < W; x += 3) q.on(T.d, () => q.r(x, y + 1, 1, 3, T.m));
}

/** The body seen from the front or behind, in whatever top is worn. */
function torsoFront(f: Fig, back: boolean) {
  const { g, k, c, hw } = f;
  const T = c.top;
  const B = c.bottom;
  const C = c.cream;
  const A = c.accent;
  const x0 = 32 - hw;
  const x1 = 32 + hw;
  const w = hw * 2;
  const end = 67 + topLength(k);
  g.part((q) => {
    q.rr(x0, 67, w, 20, 6, T.m);
    q.r(x0, 80, w, end - 80, T.m);
    // A raincoat widens a little towards its hem.
    if (k.top === 9) q.r(x0 - 1, 96, w + 2, end - 96, T.m);
  }, (q) => {
    if (k.top === 0) {
      if (back) q.r(x0 + 2, 75, w - 4, 1, T.d);
      else {
        // Collar, a row of buttons and a breast pocket.
        q.poly([[23, 66], [32, 74], [27, 78], [21, 71]], T.l);
        q.poly([[41, 66], [32, 74], [37, 78], [43, 71]], T.l);
        q.r(32, 76, 1, 22, T.d);
        for (const y of [79, 86, 93]) q.r(30, y, 2, 2, C.m);
        q.r(36, 81, 6, 1, T.d);
        q.r(36, 82, 1, 4, T.d);
        q.r(41, 82, 1, 4, T.d);
        q.r(37, 86, 4, 1, T.d);
      }
    } else if (k.top === 1) {
      // Overalls: straps over the shoulders and a bib; the straps cross behind.
      if (back) {
        q.ln(x0 + 4, 66, x1 - 8, 87, B.m, 4);
        q.ln(x1 - 8, 66, x0 + 4, 87, B.m, 4);
        q.r(x0, 87, w, 12, B.m);
        q.r(x0, 87, w, 1, B.d);
      } else {
        q.r(x0 + 4, 66, 4, 14, B.m);
        q.r(x1 - 8, 66, 4, 14, B.m);
        q.rr(x0 + 3, 77, w - 6, 13, 2, B.m);
        q.r(x0, 89, w, 10, B.m);
        q.r(x0 + 3, 77, w - 6, 1, B.l);
        q.rr(27, 81, 10, 7, 2, B.d);
        q.r(28, 83, 8, 4, B.m);
        q.o(x0 + 6, 79.5, 1.8, 1.8, GOLD.m);
        q.o(x1 - 6, 79.5, 1.8, 1.8, GOLD.m);
      }
    } else if (k.top === 3) {
      for (const y of [71, 79, 87, 95]) q.r(0, y, W, 4, C.m);
    } else if (k.top === 4) {
      if (back) {
        q.r(32, 72, 1, 26, T.d);
        q.r(x0, 92, w, 1, T.d);
      } else {
        // An open jacket over a pale shirt.
        q.r(26, 60, 12, 40, C.m);
        q.r(31, 74, 1, 24, C.d);
        for (const y of [78, 85, 92]) q.r(33, y, 2, 2, C.d);
        q.poly([[22, 66], [26, 66], [30, 80], [25, 84]], T.l);
        q.poly([[42, 66], [38, 66], [34, 80], [39, 84]], T.l);
        q.ln(22, 67, 25, 83, T.d);
        q.ln(41, 67, 38, 83, T.d);
        q.r(25, 84, 1, 14, T.d);
        q.r(38, 84, 1, 14, T.d);
        q.r(x0 + 2, 88, 5, 1, T.d);
        q.r(x1 - 7, 88, 5, 1, T.d);
      }
    } else if (k.top === 5) {
      if (!back) {
        q.o(32, 66, 7, 5.5, c.skin.m);
        q.o(32, 66, 7, 3.5, c.skin.d);
      }
      q.r(x0, 86, w, 3, T.d);
      q.r(x0, 86, w, 1, T.l);
    } else if (k.top === 6) {
      // Hoodie: the hood lies round the neck, with two cords, a pouch and a ribbed hem.
      if (back) {
        q.o(32, 71, 12.5, 9.5, T.d);
        q.o(32, 70, 11.5, 8.5, T.m);
        q.o(29, 67, 6, 2.5, T.l);
      } else {
        q.o(32, 68, 13, 5, T.l);
        q.o(32, 66.5, 9, 3.5, T.d);
        q.r(28, 72, 1, 8, C.m);
        q.r(35, 72, 1, 9, C.m);
        q.r(28, 80, 1, 1, C.d);
        q.r(35, 81, 1, 1, C.d);
        q.poly([[24, 94], [26, 85], [38, 85], [40, 94]], T.d);
        q.poly([[25, 94], [27, 86], [37, 86], [39, 94]], T.m);
      }
      ribs(q, T, 94);
    } else if (k.top === 7) {
      // A vest over a pale shirt.
      if (back) {
        q.r(32, 72, 1, 26, T.d);
        q.r(27, 88, 10, 2, T.d);
        q.r(31, 87, 2, 4, GOLD.m);
      } else {
        q.poly([[25, 66], [39, 66], [32, 83]], C.m);
        q.poly([[25, 66], [29, 66], [31, 72], [27, 73]], C.l);
        q.poly([[39, 66], [35, 66], [33, 72], [37, 73]], C.l);
        q.ln(25, 66, 32, 83, T.d);
        q.ln(39, 66, 32, 83, T.d);
        q.r(32, 83, 1, 15, T.d);
        for (const y of [86, 91]) q.r(33, y, 2, 2, A.m);
        q.r(x0 + 2, 90, 5, 1, T.d);
        q.r(x1 - 7, 90, 5, 1, T.d);
      }
    } else if (k.top === 8) {
      // A sweater with a patterned band across the chest.
      if (!back) q.o(32, 66.5, 10, 3.5, T.l);
      q.r(0, 77, W, 1, C.m);
      q.r(0, 86, W, 1, C.m);
      for (let x = x0 - 2; x < x1 + 2; x += 6) {
        q.r(x + 2, 79, 2, 2, C.m);
        q.r(x, 81, 2, 2, A.m);
        q.r(x + 4, 81, 2, 2, A.m);
        q.r(x + 2, 83, 2, 2, C.m);
      }
      ribs(q, T, 94);
    } else if (k.top === 9) {
      // A raincoat: a wide collar, toggles down the front and a pocket flap on each side.
      if (back) {
        q.o(32, 71, 12.5, 9.5, T.d);
        q.o(32, 70, 11.5, 8.5, T.m);
        q.o(29, 67, 6, 2.5, T.l);
        q.r(32, 94, 1, 14, T.d);
      } else {
        q.poly([[21, 66], [32, 76], [27, 80], [20, 72]], T.l);
        q.poly([[43, 66], [32, 76], [37, 80], [44, 72]], T.l);
        q.r(32, 78, 1, 30, T.d);
        for (const y of [82, 91]) {
          q.r(29, y, 7, 2, A.m);
          q.r(29, y + 2, 7, 1, T.d);
        }
        q.r(x0 + 2, 94, 6, 3, T.l);
        q.r(x0 + 2, 97, 6, 1, T.d);
        q.r(x1 - 8, 94, 6, 3, T.l);
        q.r(x1 - 8, 97, 6, 1, T.d);
      }
      q.on(T.m, () => q.r(0, end - 2, W, 1, T.d));
    }
    // Light on the left shoulder, shadow under the chin and down the right side.
    q.on(T.m, () => q.o(x0 + 5, 72, 3.5, 2.5, T.l));
    for (const R of [T, C, B]) q.on(R.m, () => q.o(32, 67, 12, 4.5, R.d));
    if (k.top === 0 || k.top === 3 || k.top === 4 || k.top === 7) q.on(T.m, () => q.r(0, end - 2, W, 2, T.d));
    q.shade(4, 0, T, C, B, A);
  });
}

/** One arm seen from the front or behind: `side` is -1 for the one on the left of the picture. */
function armFront(f: Fig, side: number, a: Arm, back: boolean, open: boolean) {
  const { g, k, c, hw } = f;
  const S = sleeveOf(k, c);
  const sx = 32 + side * (hw + 2.5);
  const sy = 73;
  const ex = 32 + side * (hw + a[0]);
  const ey = a[1];
  const hx = 32 + side * (hw + a[2]);
  const hy = a[3];
  const along = (t: number) => [ex + (hx - ex) * t, ey + (hy - ey) * t];
  const cuff = along(0.7);
  g.part((q) => {
    q.limb(sx, sy, ex, ey, 8, 8, c.skin.m);
    q.limb(ex, ey, hx, hy, 8, 7, c.skin.m);
    q.o(hx, hy + 0.5, open ? 5 : 4.3, open ? 5 : 4.3, c.skin.m);
    if (k.longSleeves) {
      q.limb(sx, sy - 1, ex, ey, 10, 9.5, S.m);
      q.limb(ex, ey, cuff[0], cuff[1], 9.5, 9.5, S.m);
    } else q.limb(sx, sy - 1, sx + (ex - sx) * 0.75, sy + (ey - sy) * 0.75, 10, 10, S.m);
  }, (q) => {
    if (k.top === 3) q.on(S.m, () => {
      for (const y of [71, 79, 87, 95]) q.r(side < 0 ? 0 : 32, y, 32, 4, c.cream.m);
    });
    if (k.top === 8 || k.top === 6) q.on(S.m, () => q.o(cuff[0], cuff[1] + 2, 6, 2.5, S.d));
    q.on(S.m, () => q.o(sx - 1.5, sy - 2, 2.5, 2, S.l));
    q.on(c.skin.m, () => q.r(hx - 3, hy - 3, 2, 2, c.skin.l));
    // A thumb, or the gaps between open fingers.
    if (open) {
      q.r(hx - 2, hy - 4, 1, 3, c.skin.d);
      q.r(hx + 1, hy - 4, 1, 3, c.skin.d);
    } else if (!back) q.r(hx + (side < 0 ? 1.5 : -2.5), hy, 1, 3, c.skin.d);
    q.shade(2, 0, S, c.skin, c.cream);
  });
}

/** One arm seen from the side, from the shoulder through the elbow to the hand. */
function armSide(f: Fig, a: Arm, far: boolean) {
  const { g, k, c } = f;
  const S0 = sleeveOf(k, c);
  const S = far ? dimmed(S0) : S0;
  const K = far ? dimmed(c.skin) : c.skin;
  const C = far ? dimmed(c.cream) : c.cream;
  const sx = far ? 34 : 31;
  const sy = 73;
  const [ex, ey, hx, hy] = a;
  const cuff = [ex + (hx - ex) * 0.7, ey + (hy - ey) * 0.7];
  g.part((q) => {
    q.limb(sx, sy, ex, ey, 8, 8, K.m);
    q.limb(ex, ey, hx, hy, 8, 7.5, K.m);
    q.o(hx, hy + 0.5, 4.5, 4.5, K.m);
    if (k.longSleeves) {
      q.limb(sx, sy - 1, ex, ey, 11, 10, S.m);
      q.limb(ex, ey, cuff[0], cuff[1], 10, 9.5, S.m);
    } else q.limb(sx, sy - 1, sx + (ex - sx) * 0.75, sy + (ey - sy) * 0.75, 11, 10.5, S.m);
  }, (q) => {
    if (k.top === 3) q.on(S.m, () => {
      for (const y of [71, 79, 87, 95]) q.r(0, y, W, 4, C.m);
    });
    if (k.top === 8 || k.top === 6) q.on(S.m, () => q.o(cuff[0], cuff[1] + 2, 6, 2.5, S.d));
    if (!far) q.on(S.m, () => q.o(sx - 2, sy - 1, 2.5, 2.5, S.l));
    q.shade(2, 1, S, K, C);
  });
}

/** The tool swung at work: a mallet, held at (hx, hy) and pointing `deg` degrees round from straight ahead. */
function tool(f: Fig, hx: number, hy: number, deg: number) {
  const { g, c } = f;
  const a = (deg * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const tx = hx + dx * 12;
  const ty = hy + dy * 12;
  g.part((q) => q.limb(hx - dx * 5, hy - dy * 5, tx, ty, 4, 4, c.wood.m), (q) => q.shade(1, 1, c.wood));
  const at = (along: number, across: number) => [tx + dx * along - dy * across, ty + dy * along + dx * across];
  g.part((q) => q.poly([at(-3.5, -6), at(3.5, -6), at(3.5, 6), at(-3.5, 6)], c.metal.m), (q) => {
    q.poly([at(-3.5, -6), at(-1.5, -6), at(-1.5, 6), at(-3.5, 6)], c.metal.l);
    q.shade(2, 2, c.metal);
  });
}

/** The body seen from the side. */
function torsoSide(f: Fig) {
  const { g, k, c, sw } = f;
  const T = c.top;
  const B = c.bottom;
  const C = c.cream;
  const A = c.accent;
  const x0 = 32 - sw;
  const x1 = 32 + sw;
  const w = sw * 2;
  const end = 67 + topLength(k);
  const hood = k.top === 6 || k.top === 9;
  g.part((q) => {
    q.rr(x0, 67, w, 20, 7, T.m);
    q.r(x0, 80, w, end - 80, T.m);
    if (k.top === 9) q.r(x0 - 1, 96, w + 2, end - 96, T.m);
    // The hood lies in a bunch behind the neck.
    if (hood) q.o(x0 + 1, 71, 6.5, 5.5, T.m);
  }, (q) => {
    if (k.top === 0) {
      q.poly([[36, 66], [x1, 66], [x1, 74], [39, 76]], T.l);
      q.r(x1 - 2, 76, 1, 22, T.d);
    } else if (k.top === 1) {
      q.rr(31, 77, sw + 2, 12, 2, B.m);
      q.r(0, 89, W, 10, B.m);
      q.ln(32, 66, 34, 78, B.m, 4);
      q.r(31, 77, sw + 2, 1, B.l);
      q.o(35.5, 79.5, 1.8, 1.8, GOLD.m);
    } else if (k.top === 3) {
      for (const y of [71, 79, 87, 95]) q.r(0, y, W, 4, C.m);
    } else if (k.top === 4) {
      q.r(x1 - 5, 60, 6, 40, C.m);
      q.poly([[34, 66], [x1 - 4, 66], [x1 - 3, 82], [x1 - 7, 78]], T.l);
      q.r(x1 - 6, 82, 1, 16, T.d);
      q.r(x0 + 2, 88, 6, 1, T.d);
    } else if (k.top === 5) {
      q.r(0, 86, W, 3, T.d);
      q.r(0, 86, W, 1, T.l);
    } else if (k.top === 6) {
      q.o(x0 + 1, 70, 5, 3.5, T.l);
      q.r(x1 - 4, 72, 1, 8, C.m);
      q.poly([[x1 - 10, 94], [x1 - 8, 85], [x1, 85], [x1, 94]], T.d);
      q.poly([[x1 - 9, 94], [x1 - 7, 86], [x1, 86], [x1, 94]], T.m);
      ribs(q, T, 94);
    } else if (k.top === 7) {
      q.poly([[36, 66], [x1, 66], [x1, 82]], C.m);
      q.ln(36, 66, x1 - 1, 82, T.d);
      for (const y of [86, 91]) q.r(x1 - 3, y, 2, 2, A.m);
    } else if (k.top === 8) {
      q.r(0, 77, W, 1, C.m);
      q.r(0, 86, W, 1, C.m);
      for (let x = x0 - 2; x < x1 + 2; x += 6) {
        q.r(x + 2, 79, 2, 2, C.m);
        q.r(x, 81, 2, 2, A.m);
        q.r(x + 4, 81, 2, 2, A.m);
        q.r(x + 2, 83, 2, 2, C.m);
      }
      ribs(q, T, 94);
    } else if (k.top === 9) {
      q.o(x0 + 1, 70, 5, 3.5, T.l);
      q.poly([[35, 66], [x1, 66], [x1, 76], [38, 78]], T.l);
      q.r(x1 - 2, 78, 1, 30, T.d);
      for (const y of [82, 91]) q.r(x1 - 5, y, 5, 2, A.m);
      q.r(x0 + 4, 94, 7, 3, T.l);
      q.r(x0 + 4, 97, 7, 1, T.d);
      q.on(T.m, () => q.r(0, end - 2, W, 1, T.d));
    }
    q.on(T.m, () => q.o(x0 + 5, 73, 3, 2.5, T.l));
    for (const R of [T, C]) q.on(R.m, () => q.o(34, 67, 10, 4, R.d));
    if (k.top === 0 || k.top === 3 || k.top === 4 || k.top === 7) q.on(T.m, () => q.r(0, end - 2, W, 2, T.d));
    q.shade(4, 0, T, C, B, A);
  });
}

/** An apron: a pale bib and skirt in front, its ties and bow behind. */
function apron(f: Fig, view: View) {
  const { g, c, hw, sw } = f;
  const C = c.cream;
  const x0 = 32 - hw;
  if (view === "back") {
    g.part((q) => {
      q.r(x0, 86, hw * 2, 3, C.m);
      q.ln(25, 66, 25, 86, C.m, 3);
      q.ln(37, 66, 37, 86, C.m, 3);
      q.o(27, 88, 4.5, 3.5, C.m);
      q.o(37, 88, 4.5, 3.5, C.m);
      q.limb(31, 90, 29, 99, 3, 3, C.m);
      q.limb(33, 90, 35, 100, 3, 3, C.m);
    }, (q) => {
      q.r(31, 86, 2, 4, C.d);
      q.shade(2, 2, C);
    });
  } else if (view === "front") {
    g.part((q) => {
      q.ln(25, 66, 24, 77, C.m, 3);
      q.ln(36, 66, 37, 77, C.m, 3);
      q.rr(x0 + 4, 76, hw * 2 - 8, 16, 2, C.m);
      q.rr(x0 + 2, 88, hw * 2 - 4, 21, 3, C.m);
    }, (q) => {
      q.r(0, 88, W, 2, C.d);
      q.rr(26, 94, 12, 9, 2, C.d);
      q.r(27, 96, 10, 6, C.m);
      q.r(0, 106, W, 1, C.d);
      q.shade(3, 2, C);
    });
  } else {
    g.part((q) => {
      q.rr(32 + sw - 8, 76, 10, 33, 3, C.m);
      q.r(32 - sw, 86, sw * 2 - 4, 3, C.m);
      q.ln(36, 66, 38, 77, C.m, 3);
      // The bow at the back.
      q.o(32 - sw - 1, 87, 2.5, 2.5, C.m);
      q.limb(32 - sw - 1, 89, 32 - sw - 2, 95, 2, 2, C.m);
    }, (q) => {
      q.r(32 + sw - 8, 88, 10, 2, C.d);
      q.r(32 + sw - 8, 106, 10, 1, C.d);
      q.shade(2, 2, C);
    });
  }
}

/** A scarf wound round the neck, with one end hanging. */
function scarf(f: Fig, view: View) {
  const { g, c, p, hw, sw } = f;
  const S = c.scarf;
  const sway = p.sway ?? 0;
  if (view === "side") {
    g.part((q) => {
      q.rr(32 - sw - 1, 65, sw * 2 + 3, 11, 4, S.m);
      q.rr(32 - sw - 6 - sway, 70, 9, 19, 3, S.m);
    }, (q) => {
      q.strokes([[24, 72, 34, 74], [36, 74, 44, 71]], S.d);
      q.r(21, 67, 22, 1, S.l);
      q.r(0, 84, 32 - sw + 4, 1, S.l);
      for (let x = 32 - sw - 5 - sway; x < 32 - sw + 3 - sway; x += 3) q.r(x, 87, 1, 2, S.d);
      q.shade(3, 2, S);
    });
    return;
  }
  const back = view === "back";
  g.part((q) => {
    q.rr(32 - hw - 1, 65, hw * 2 + 2, 11, 4, S.m);
    if (!back) q.rr(36 + sway, 73, 9, 17, 2, S.m);
  }, (q) => {
    q.strokes([[20, 72, 30, 74], [34, 74, 44, 71]], S.d);
    q.r(18, 67, 26, 1, S.l);
    if (!back) {
      q.r(36 + sway, 76, 9, 1, S.d);
      q.r(36 + sway, 85, 9, 1, S.l);
      for (const x of [37, 40, 43]) q.r(x + sway, 88, 1, 2, S.d);
    }
    q.shade(3, 2, S);
  });
}

/** A backpack (1) or a satchel on a strap (2). */
function bag(f: Fig, view: View) {
  const { g, k, c, hw, sw } = f;
  const G = c.bag;
  const x0 = 32 - hw;
  const x1 = 32 + hw;
  const flap = (q: Ink, x: number, y: number, w: number) => {
    q.r(x, y, w, 4, G.l);
    q.r(x, y + 4, w, 1, G.d);
    q.r(x + w / 2 - 1, y + 3, 2, 3, GOLD.m);
  };
  if (k.bag === 1) {
    if (view === "front") {
      // Only the straps show from the front.
      g.part((q) => {
        q.r(x0 + 2, 67, 3, 17, G.m);
        q.r(x1 - 5, 67, 3, 17, G.m);
      }, (q) => {
        q.r(x0 + 2, 79, 3, 1, G.l);
        q.r(x1 - 5, 79, 3, 1, G.l);
      });
    } else if (view === "back") {
      g.part((q) => q.rr(22, 70, 20, 25, 5, G.m), (q) => {
        q.r(22, 70, 20, 9, G.l);
        q.r(22, 79, 20, 1, G.d);
        q.r(31, 77, 2, 4, GOLD.m);
        q.rr(26, 84, 12, 8, 2, G.d);
        q.r(27, 85, 10, 6, G.m);
        q.shade(3, 2, G);
      });
    } else {
      g.part((q) => {
        q.rr(32 - sw - 9, 70, 12, 25, 4, G.m);
        q.r(30, 67, 3, 16, G.m);
      }, (q) => {
        q.r(0, 70, 32 - sw + 3, 8, G.l);
        q.r(0, 78, 32 - sw + 3, 1, G.d);
        q.r(30, 78, 3, 1, G.l);
        q.shade(2, 2, G);
      });
    }
  } else if (k.bag === 2) {
    if (view === "side") {
      g.part((q) => {
        q.ln(34, 67, 30, 91, G.m, 2);
        q.rr(25, 90, 13, 11, 3, G.m);
      }, (q) => {
        flap(q, 25, 90, 13);
        q.shade(2, 2, G);
      });
    } else {
      // The strap crosses the body from one shoulder to the other hip.
      const m = view === "back" ? -1 : 1;
      const X = (x: number) => 32 + (x - 32) * m;
      g.part((q) => q.ln(X(x1 - 4) - (m < 0 ? 3 : 0), 67, X(x0 + 2) - (m < 0 ? 3 : 0), 92, G.m, 3), (q) => q.shade(1, 0, G), false);
      const bx = m > 0 ? x0 - 2 : x1 - 9;
      g.part((q) => q.rr(bx, 90, 11, 11, 3, G.m), (q) => {
        flap(q, bx, 90, 11);
        q.shade(2, 2, G);
      });
    }
  }
}

// ---------------------------------------------------------------------------
// The head and the face
// ---------------------------------------------------------------------------

/** One eye at the size of the village sprite: `x` and `y` are the top left corner of its five-by-seven box. */
function eyeSmall(q: Ink, f: Fig, x: number, y: number, side: number) {
  const { k, c, face } = f;
  const out = side < 0 ? x - 1 : x + 5; // the column just outside the eye
  if (face.eyes === "shut") {
    q.r(x, y + 5, 5, 2, EYE);
    if (k.lashes) q.r(out, y + 4, 1, 2, EYE);
    return;
  }
  if (face.eyes === "glad") {
    // Shut in a smile: an upturned curve.
    q.r(x + 1, y + 2, 3, 2, EYE);
    q.r(x, y + 3, 1, 3, EYE);
    q.r(x + 4, y + 3, 1, 3, EYE);
    return;
  }
  if (k.eyes === 0) {
    q.rr(x, y, 5, 7, 2, EYE);
    q.r(x + 1, y + 4, 3, 2, c.iris);
    q.r(x + 1, y + 1, 2, 2, WHITE);
  } else if (k.eyes === 1) {
    q.rr(x, y - 1, 5, 9, 2, EYE);
    q.r(x + 1, y + 4, 3, 3, c.iris);
    q.r(x + 1, y, 2, 3, WHITE);
  } else if (k.eyes === 2) {
    q.rr(x - 1, y, 7, 7, 2, WHITE);
    q.rr(x, y, 5, 7, 2, EYE);
    q.r(x + 1, y + 4, 3, 2, c.iris);
    q.r(x + 1, y + 1, 2, 2, WHITE);
    q.r(x - 1, y - 1, 7, 1, EYE);
  } else if (k.eyes === 3) {
    q.rr(x, y + 2, 5, 5, 2, EYE);
    q.r(x - 1, y + 1, 7, 1, EYE);
    q.r(x + 1, y + 5, 3, 1, c.iris);
    q.r(x + 1, y + 3, 2, 1, WHITE);
  } else {
    const ex = side < 0 ? x + 1 : x;
    q.rr(ex, y + 1, 4, 6, 2, EYE);
    q.r(ex + 1, y + 2, 1, 2, WHITE);
  }
  if (k.lashes) {
    q.r(out, y, 1, 2, EYE);
    q.r(out + side, y - 1, 1, 1, EYE);
  }
}

function browSmall(q: Ink, f: Fig, x: number, y: number, side: number) {
  const { k, c } = f;
  const hi = side < 0 ? x : x + 2; // the outer half
  const lo = side < 0 ? x + 2 : x; // the inner half
  if (k.brows === 0) q.r(x, y - 4, 5, 1, c.brow);
  else if (k.brows === 1) q.r(x - 1, y - 5, 7, 2, c.brow);
  else if (k.brows === 2) {
    q.r(x + 1, y - 5, 3, 1, c.brow);
    q.r(x, y - 4, 1, 1, c.brow);
    q.r(x + 4, y - 4, 1, 1, c.brow);
  } else {
    q.r(hi, y - 5, 3, 1, c.brow);
    q.r(lo, y - 4, 3, 1, c.brow);
  }
}

function mouthSmall(q: Ink, f: Fig) {
  const { k, c, face } = f;
  const M = c.mouth;
  const kind = face.mouth === "rest" ? ["smile", "small", "grin", "smirk"][k.mouth] : face.mouth;
  if (kind === "smile") {
    q.r(29, 62, 6, 1, M);
    q.r(28, 61, 1, 1, M);
    q.r(35, 61, 1, 1, M);
  } else if (kind === "small" || kind === "flat") q.r(30, 62, 4, 1, M);
  else if (kind === "grin") {
    q.r(28, 61, 8, 1, M);
    q.r(29, 62, 6, 2, c.mouthIn);
    q.r(30, 62, 4, 1, WHITE);
  } else if (kind === "smirk") {
    q.r(30, 62, 5, 1, M);
    q.r(35, 61, 1, 1, M);
  } else if (kind === "frown") {
    q.r(30, 62, 4, 1, M);
    q.r(29, 63, 1, 1, M);
    q.r(34, 63, 1, 1, M);
  } else if (kind === "open") {
    q.rr(29, 60, 6, 5, 2, c.mouthIn);
    q.r(30, 60, 4, 1, WHITE);
  } else q.r(31, 62, 2, 2, M);
}

/** The face at the size of the village sprite. */
function faceSmall(f: Fig) {
  const { g: q, k, c } = f;
  const K = c.skin;
  eyeSmall(q, f, 22, 47, -1);
  eyeSmall(q, f, 37, 47, 1);
  browSmall(q, f, 22, 47, -1);
  browSmall(q, f, 37, 47, 1);
  if (k.blush) {
    q.on(K.m, () => {
      q.o(19, 59, 3.5, 2, c.blush);
      q.o(45, 59, 3.5, 2, c.blush);
    });
  }
  if (k.nose === 1) q.r(31, 57, 2, 1, K.d);
  else if (k.nose === 2) {
    q.r(30, 57, 4, 1, K.d);
    q.r(31, 56, 2, 1, K.l);
  } else if (k.nose === 3) {
    q.r(33, 53, 1, 4, K.d);
    q.r(31, 57, 3, 1, K.d);
  }
  if (k.freckles) for (const [x, y] of [[16, 56], [19, 55], [22, 57], [42, 57], [45, 55], [48, 56]]) q.r(x, y, 1, 1, c.skinDD);
  mouthSmall(q, f);
}

/** One eye of the portrait, centred on `cx`. Measurements are still the sprite's, so a half is one portrait pixel. */
function eyeBig(q: Ink, f: Fig, cx: number, side: number) {
  const { k, c, face } = f;
  const K = c.skin;
  const w = [6, 5.5, 7.5, 6.5, 5][k.eyes];
  const h = [8, 9.5, 8, 7, 6.5][k.eyes] + (face.eyes === "wide" ? 1 : 0);
  const x = cx - w / 2;
  const y = 51.5 - h / 2;
  const out = side < 0 ? x - 1 : x + w;
  if (face.eyes === "shut" || face.eyes === "glad") {
    q.r(x, 53, w, 1.5, EYE);
    q.r(out, face.eyes === "glad" ? 54 : 52, 1, 1.5, EYE);
    return;
  }
  q.rr(x, y, w, h, 2.5, WHITE);
  // The coloured part, darker round its edge, with the dark of the eye and two glints.
  const ir = Math.min(w / 2 - 0.4, 2.7);
  const iy = y + h * 0.56;
  const small = face.eyes === "wide" ? 0.5 : 0;
  q.o(cx, iy, ir - small, Math.min(h / 2 - 0.5, 3.5) - small, mix(c.iris, EYE, 0.55));
  q.o(cx, iy + 0.5, ir - 0.6 - small, Math.min(h / 2 - 1.2, 2.8) - small, c.iris);
  q.o(cx, iy, 1.2, 1.7, EYE);
  q.r(cx - 0.5, iy + 2, 1.5, 0.5, mix(c.iris, WHITE, 0.45));
  q.r(cx - 2, iy - 2.5, 1.5, 1.5, WHITE);
  q.r(cx + 1, iy + 0.5, 0.5, 0.5, WHITE);
  // The upper lid, which comes down when tired or narrowed.
  let lid = k.eyes === 3 ? h * 0.22 : 0;
  if (face.eyes === "half") lid = h * 0.45;
  if (face.eyes === "narrow") lid = Math.max(lid, h * 0.24);
  if (lid) q.r(x - 0.5, y - 1, w + 1, lid + 0.5, K.d);
  q.rr(x - 0.5, y - 1 + lid, w + 1, 2, 1, EYE);
  q.r(out, y + lid, 1, 1.5, EYE);
  if (k.lashes) {
    q.r(out + side * 0.5, y - 1 + lid, 1, 1, EYE);
    q.r(out + side, y - 1.5 + lid, 1, 1, EYE);
  }
  if (face.eyes === "narrow") {
    q.r(x, y + h - 1.5, w, 1.5, K.m);
    q.r(x + 0.5, y + h - 2, w - 1, 0.5, K.d);
  } else q.r(x + 1, y + h, w - 2, 0.5, K.d);
  if (face.eyes === "half") q.r(x + 0.5, y + h + 1.5, w - 1, 0.5, K.d);
}

/**
 * One brow of the portrait: its shape is the villager's own, its tilt follows
 * the mood. Brows are drawn over the fringe, so the mood shows whatever the hair.
 */
function browBig(q: Ink, f: Fig, cx: number, side: number) {
  const { k, c, face } = f;
  const h = [8, 9.5, 8, 7, 6.5][k.eyes] + (face.eyes === "wide" ? 1 : 0);
  const y = 51.5 - h / 2;
  const t = [1, 2, 1.5, 1.5][k.brows];
  const inner = cx - side * 3.5;
  const outer = cx + side * 4.5;
  let yi = y - 4.5 + (k.brows === 3 ? 1 : 0);
  let ym = y - 5 - (k.brows === 2 ? 1 : 0);
  let yo = y - 4;
  if (face.brows === "up") {
    yi -= 1.5;
    ym -= 1.5;
    yo -= 1.5;
  } else if (face.brows === "sad") {
    yi -= 1.5;
    yo += 1;
  } else if (face.brows === "down") {
    yi += 2;
    ym += 0.5;
    yo -= 0.5;
  }
  q.ln(Math.min(inner, cx), inner < cx ? yi : ym, Math.max(inner, cx), inner < cx ? ym : yi, c.brow, t);
  q.ln(Math.min(outer, cx), outer < cx ? yo : ym, Math.max(outer, cx), outer < cx ? ym : yo, c.brow, t);
}

/** The face of the portrait: the same features as the sprite's, with more in them, set by the mood. */
function faceBig(f: Fig) {
  const { g: q, k, c, face } = f;
  const K = c.skin;
  const M = c.mouth;
  eyeBig(q, f, 24.5, -1);
  eyeBig(q, f, 39.5, 1);
  if (k.blush || face.mouth === "grin") {
    const B = face.mouth === "grin" ? mix(c.blush, ink("#f0706a"), 0.25) : c.blush;
    for (const x of [18.5, 45.5]) {
      q.on(K.m, () => q.o(x, 59, 4, 2.2, B));
      q.on(B, () => q.r(x - 2, 58, 1.5, 0.5, mix(B, WHITE, 0.4)));
    }
  }
  if (k.nose === 0) q.r(31, 57, 2, 0.5, K.d);
  else if (k.nose === 1) {
    q.r(31, 56.5, 2, 1, K.d);
    q.r(31, 55.5, 1, 0.5, K.l);
  } else if (k.nose === 2) {
    q.o(32, 56.8, 2.6, 1.8, K.d);
    q.o(31.8, 56.2, 2.2, 1.4, K.m);
    q.r(31, 55.5, 1, 1, K.l);
  } else {
    q.r(33, 51.5, 0.5, 5, K.d);
    q.r(31, 57, 3.5, 1, K.d);
    q.r(31.5, 53, 0.5, 3, K.l);
  }
  if (k.freckles) {
    for (const [x, y] of [[15.5, 56], [17.5, 55], [20, 56.5], [22, 55.5], [18.5, 57.5], [42, 55.5], [44, 56.5], [46.5, 55], [48.5, 56], [45.5, 57.5]]) q.r(x, y, 0.5, 0.5, c.skinDD);
  }
  const kind = face.mouth === "rest" ? ["smile", "small", "grin0", "smirk"][k.mouth] : face.mouth;
  if (kind === "smile") {
    q.r(28.5, 61.5, 7, 1, M);
    q.r(27.5, 60.5, 1, 1, M);
    q.r(35.5, 60.5, 1, 1, M);
    q.r(30.5, 63.5, 3, 0.5, K.d);
  } else if (kind === "small") {
    q.r(30, 61.5, 4, 1, M);
    q.r(30.5, 63.5, 3, 0.5, K.d);
  } else if (kind === "grin0") {
    q.r(28, 60.5, 8, 1, M);
    q.r(28.5, 61.5, 7, 1.5, WHITE);
    q.r(28.5, 63, 7, 0.5, M);
    q.r(27.5, 60, 0.5, 1, M);
    q.r(36, 60, 0.5, 1, M);
  } else if (kind === "smirk") {
    q.r(29.5, 61.5, 6, 1, M);
    q.r(35.5, 60.5, 1, 1, M);
    q.r(30.5, 63.5, 3, 0.5, K.d);
  } else if (kind === "grin") {
    q.rr(27, 59.5, 10, 6, 2.5, c.mouthIn);
    q.r(28, 59.5, 8, 2, WHITE);
    q.o(32, 64.5, 2.5, 1, ink("#d9667a"));
    q.r(26, 59, 1, 1, M);
    q.r(37, 59, 1, 1, M);
  } else if (kind === "flat") {
    q.r(29.5, 62, 5, 1, M);
    if (face.brows === "down") q.r(34.5, 61.5, 1.5, 0.5, M);
    else q.r(30.5, 64, 3, 0.5, K.d);
  } else if (kind === "frown") {
    q.r(29.5, 61.5, 5, 1, M);
    q.r(28.5, 62.5, 1, 1, M);
    q.r(34.5, 62.5, 1, 1, M);
  } else q.o(32, 62, 2, 2, c.mouthIn);
}

/** Close-shaven stubble: the jaw takes a tint of the hair, laid down before the features. */
function stubble(q: Ink, f: Fig, cx: number) {
  const { c } = f;
  const K = c.skin;
  for (const from of [K.m, K.d]) q.on(from, () => q.r(0, 54, W, 20, c.stubble));
  q.on(c.stubble, () => {
    q.o(cx, 48, 16.5, 14.5, K.m);
    q.o(cx + (cx - 32) * 1.2, 62, 5, 2.5, K.m);
  });
}

/** The head seen from the front, with its face, or from behind. */
function headFront(f: Fig, back: boolean) {
  const { g, k, c } = f;
  const K = c.skin;
  const bare = (k.hairStyle === 7 || k.hairStyle === 15) && !covers(k);
  g.part((q) => {
    q.o(12.5, 53, 3, 4.5, K.m);
    q.o(51.5, 53, 3, 4.5, K.m);
    q.o(32, 50, 20, 18, K.m, 2.6);
  }, (q) => {
    q.edge(3, 3, K.d);
    q.r(11.5, 52, 1.5, 3, K.d);
    q.r(51, 52, 1.5, 3, K.d);
    if (bare) q.o(back ? 26 : 24, 38, 6, 3, K.l);
    if (back) return;
    // The shadow the hair or hat throws on the forehead.
    if (!bare) q.r(0, 0, W, 43 + (k.hat === 1 || k.hat === 2 || k.hat === 6 ? 3 : 0), K.d);
    if (k.beard === 5) stubble(q, f, 32);
    if (q.scale > 1) faceBig(f);
    else faceSmall(f);
  });
}

/** The head seen from the side, with the nose and chin pushing out to the right. */
function headSide(f: Fig) {
  const { g, k, c } = f;
  const K = c.skin;
  const bare = (k.hairStyle === 7 || k.hairStyle === 15) && !covers(k);
  g.part((q) => {
    q.o(33, 50, 18.5, 18, K.m, 2.4);
    q.o(k.nose === 3 ? 51.5 : 51, 56, k.nose === 3 ? 3 : k.nose === 0 ? 1.8 : 2.2, 2.2, K.m);
  }, (q) => {
    q.edge(0, 3, K.d);
    q.r(14, 40, 5, 28, K.d);
    if (bare) q.o(36, 37, 6, 3, K.l);
    else q.r(0, 0, W, 43 + (k.hat === 1 || k.hat === 2 || k.hat === 6 ? 3 : 0), K.d);
    if (k.beard === 5) stubble(q, f, 37);
    // The eye looks ahead.
    eyeSmall(q, f, 42, 47, 1);
    browSmall(q, f, 42, 47, 1);
    if (k.blush) q.on(K.m, () => q.o(41, 59.5, 3.5, 2, c.blush));
    q.r(51, 58, 2, 1, K.d);
    if (k.freckles) for (const [x, y] of [[38, 56], [41, 55], [44, 57]]) q.r(x, y, 1, 1, c.skinDD);
    const M = c.mouth;
    if (f.face.mouth === "open") q.rr(46, 60, 5, 4, 1, c.mouthIn);
    else {
      q.r(47, 62, 4, 1, M);
      if (k.mouth !== 1) q.r(46, 61, 1, 1, M);
    }
  });
}

/** Glasses: two rims, a bridge and the arms going back to the ears. */
function glasses(f: Fig, side: boolean) {
  const { g, k } = f;
  const round = k.glassesStyle === 0 ? 4.5 : 2;
  g.part((q) => {
    for (const x of side ? [39] : [19, 34]) {
      q.rr(x, 45, side ? 10 : 11, 12, round, FRAME);
      q.cut(() => q.rr(x + 1, 46, side ? 8 : 9, 10, round - 1, 0));
    }
    if (side) q.r(29, 49, 10, 1, FRAME);
    else {
      q.r(30, 49, 4, 1, FRAME);
      q.r(13, 49, 6, 1, FRAME);
      q.r(45, 49, 6, 1, FRAME);
    }
  }, undefined, false);
}

/** A beard or moustache, seen from the front (`cx` 32) or the side. */
function beard(f: Fig, side: boolean) {
  const { g, k, c } = f;
  const H = c.hair;
  const b = k.beard;
  if (b === 1 || b === 3) {
    g.part((q) => {
      if (side) {
        q.o(34, 50, 19, 20, H.m, 2.4);
        if (b === 3) q.o(40, 67, 9, 9, H.m);
        q.cut(() => {
          q.r(0, 0, W, 51, 0);
          q.r(0, 0, 31, 200, 0);
          q.o(44, 49, 11, 10.5, 0);
          q.o(50, 61.5, 3, 1.5, 0);
        });
      } else {
        q.o(32, 50, 21, 20, H.m, 2.6);
        if (b === 3) q.o(32, 67, 11, 10, H.m);
        q.cut(() => {
          q.r(0, 0, W, 52, 0);
          q.o(32, 46.5, 16.5, 13.5, 0);
          q.o(32, 61.5, 4, 1.6, 0);
        });
      }
    }, (q) => {
      if (side) q.strokes([[36, 58, 37, 66], [42, 62, 42, 68]], H.d);
      else {
        q.strokes([[18, 60, 20, 66], [24, 63, 25, 68], [39, 63, 38, 68], [44, 60, 43, 66]], H.d);
        q.strokes([[21, 60, 23, 65], [28, 64, 28, 68]], H.l);
      }
      if (b === 3) q.strokes(side ? [[38, 68, 39, 74], [43, 68, 42, 73]] : [[29, 69, 30, 75], [35, 69, 34, 75]], H.d);
      q.shade(3, 2, H);
    });
  } else if (b === 2 || b === 4) {
    g.part((q) => {
      if (side) q.o(47, 60, 3.5, 1.7, H.m);
      else {
        q.o(27.5, 60, 5, 2.2, H.m);
        q.o(36.5, 60, 5, 2.2, H.m);
      }
      if (b === 4) q.o(side ? 46 : 32, 66, side ? 4 : 5, 3, H.m);
    }, (q) => {
      if (!side) q.r(24, 59, 3, 1, H.l);
      q.shade(0, 1, H);
    }, false);
  }
}

/** Earrings, where the ears show. */
function earrings(f: Fig, side: boolean) {
  const { g, k } = f;
  if (!k.earrings || overEars(k)) return;
  for (const x of side ? [30] : [12, 51.5]) {
    g.part((q) => {
      if (k.earrings === 1) q.r(x - 0.5, 57, 2, 2, GOLD.m);
      else {
        q.rr(x - 1.5, 57, 4, 5, 2, GOLD.m);
        q.cut(() => q.r(x - 0.5, 58, 2, 2.5, 0));
      }
    }, (q) => q.r(x - 0.5, 57, 1, 1, GOLD.l), false);
  }
}

// ---------------------------------------------------------------------------
// Hair
// ---------------------------------------------------------------------------

/** Little curls all over whatever hair is being painted. */
function curls(q: Ink, R: Ramp) {
  for (let gy = 0; gy < 13; gy++) {
    for (let gx = 0; gx < 10; gx++) {
      const x = 4 + gx * 7 + (gy % 2) * 3;
      const y = 12 + gy * 6;
      q.r(x, y, 3, 1, R.l);
      q.r(x + 3, y + 1, 1, 2, R.l);
      q.r(x, y + 3, 3, 1, R.d);
      q.r(x - 1, y + 1, 1, 2, R.d);
    }
  }
}

/** A round mass of curls with a bumpy edge. */
function afro(q: Ink, cx: number, cy: number, R: Ramp, rx = 21, ry = 20) {
  q.o(cx, cy, rx, ry, R.m);
  for (let a = 0; a < 360; a += 30) {
    const t = (a * Math.PI) / 180;
    q.o(cx + Math.cos(t) * (rx - 1.5), cy + Math.sin(t) * (ry - 1.5), 5.5, 5.5, R.m);
  }
}

/** A plait from one point to another, with a tie and a tuft at its end. */
function plait(g: Ink, R: Ramp, tie: Colour, x0: number, y0: number, x1: number, y1: number) {
  const n = Math.max(2, Math.round(Math.hypot(x1 - x0, y1 - y0) / 6));
  const at = (i: number) => [x0 + ((x1 - x0) * i) / n + (i % 2 ? 1 : -1), y0 + ((y1 - y0) * i) / n];
  g.part((q) => {
    for (let i = 0; i <= n; i++) q.o(at(i)[0], at(i)[1], 4.4 - i / n, 4, R.m);
    q.o(x1, y1 + 6, 2.5, 3.5, R.m);
  }, (q) => {
    for (let i = 0; i <= n; i++) {
      const [x, y] = at(i);
      if (i % 2) q.ln(x - 2, y + 1, x + 1, y - 2, R.d);
      else q.ln(x - 2, y - 2, x + 1, y + 1, R.d);
      q.r(x - 2, y - 3, 2, 1, R.l);
    }
    q.shade(2, 0, R);
    q.r(x1 - 5, y1 + 2, 10, 2, tie);
  });
}

/** Hair that hangs behind the body when seen from the front: drawn before anything else. */
function hairBehind(f: Fig) {
  const { g, k, c, p } = f;
  const R = c.hair;
  const s = k.hairStyle;
  const sway = p.sway ?? 0;
  const tie = c.hat.m;
  if (s === 1) g.part((q) => q.rr(9, 44, 46, 37, 8, R.d));
  if (s === 10) g.part((q) => {
    q.rr(8, 44, 48, 34, 8, R.d);
    for (const x of [12, 22, 32, 42, 52]) q.o(x, 78, 5.5, 5, R.d);
  });
  if (s === 11) g.part((q) => q.rr(10, 42, 44, 26, 8, R.d));
  if (s === 5) g.part((q) => afro(q, 32, 41, R), (q) => {
    curls(q, R);
    q.shade(4, 3, R);
  });
  if (s === 12) g.part((q) => afro(q, 32, 44, R, 20, 18), (q) => {
    curls(q, R);
    q.shade(4, 3, R);
  });
  if (s === 4) g.part((q) => q.o(32, 23, 8.5, 7.5, R.m), (q) => {
    q.o(29, 20, 3.5, 1.5, R.l);
    q.strokes([[28, 26, 36, 24], [30, 28, 37, 27]], R.d);
    q.shade(3, 2, R);
  });
  if (s === 16) for (const x of [16, 48]) g.part((q) => q.o(x, 28, 7.5, 7, R.m), (q) => {
    q.o(x - 2, 25, 3, 1.5, R.l);
    q.strokes([[x - 4, 30, x + 3, 28]], R.d);
    q.shade(3, 2, R);
  });
  if (s === 3) g.part((q) => {
    q.limb(46, 34, 53, 27, 8, 8, R.m);
    q.limb(53, 27, 57 + sway, 41, 8, 4, R.m);
  }, (q) => {
    q.ln(51, 26, 55, 30, R.l);
    q.shade(2, 2, R);
    q.r(46, 30, 5, 3, tie);
  });
  if (s === 14) {
    // A high ponytail: it shows above the head unless a hat sits there, and falls to one side.
    const low = covers(k);
    g.part((q) => {
      if (!low) q.o(37, 26, 5.5, 4.5, R.m);
      q.limb(low ? 47 : 41, low ? 36 : 27, 54, 34, 7, 7, R.m);
      q.limb(54, 34, 56 + sway, 52, 7, 3, R.m);
    }, (q) => {
      q.ln(47, 28, 54, 33, R.l);
      q.shade(2, 2, R);
      if (!low) q.r(33, 28, 9, 2, tie);
    });
  }
}

/** Shading for smooth hair: a few strands, a flat patch of light, and shadow down the right. */
function sheen(q: Ink, R: Ramp, strands: number[][], lx: number, ly: number) {
  q.strokes(strands, R.d);
  q.on(R.m, () => {
    q.o(lx, ly, 6.5, 2, R.l);
    q.r(lx + 9, ly - 2.5, 5, 2, R.l);
  });
  q.shade(3, 2, R);
}

/** The hair on the head, seen from the front. */
function hairFront(f: Fig) {
  const { g, k, c, p } = f;
  const R = c.hair;
  const s = k.hairStyle;
  const hid = covers(k);
  const sway = p.sway ?? 0;
  const tie = c.hat.m;
  if (s === 7) return;
  /** The hair over the skull, with the face left open down to where the sideburns end. */
  const cap = (q: Ink, burn = 55, color = R.m) => {
    q.o(32, 48.5, 21.5, 20.5, color, 2.4);
    q.cut(() => {
      q.o(32, 61, 16.5, 21, 0);
      q.r(0, burn, W, 99, 0);
    });
  };
  /** A fringe parted in the middle. */
  const parted = (q: Ink) => {
    q.o(22, 40, 9.5, 5, R.m);
    q.o(42, 40, 9.5, 5, R.m);
    q.cut(() => q.poly([[29.5, 46], [35.5, 46], [32.5, 38]], 0));
  };
  const cropped = (q: Ink, color: Colour) => {
    q.o(32, 49, 20.5, 19.5, color, 2.5);
    q.cut(() => {
      q.o(32, 64, 18, 24, 0);
      q.r(0, 50, W, 99, 0);
    });
  };
  const stipple = (q: Ink, T: Ramp) => {
    for (let y = 30; y < 50; y += 2) for (let x = 12 + (y % 4); x < 54; x += 4) q.r(x, y, 1, 1, T.d);
    q.o(25, 32, 5, 1.5, T.l);
  };
  const strands = [[38, 31, 42, 40], [44, 33, 49, 44], [27, 31, 23, 40]];

  if (s === 2) {
    g.part((q) => cropped(q, R.m), (q) => stipple(q, R));
  } else if (s === 15) {
    // Balding: hair only round the sides.
    g.part((q) => {
      q.o(32, 49, 21, 20, R.m, 2.5);
      q.cut(() => {
        q.o(32, 50, 17.5, 22, 0);
        q.r(0, 0, W, 41, 0);
        q.r(0, 58, W, 99, 0);
      });
    }, (q) => q.shade(2, 2, R));
  } else if (s === 9) {
    // Undercut: shaved close at the sides, long on top and swept across.
    g.part((q) => cropped(q, c.fuzz.d), (q) => stipple(q, { ...c.fuzz, d: c.fuzz.line, l: c.fuzz.d }));
    g.part((q) => {
      q.poly([[13, 40], [15, 33], [22, 28], [44, 27], [50, 33], [50, 39], [40, 43], [24, 45], [15, 46]], R.m);
      if (!hid) q.o(34, 30, 14, 6, R.m);
    }, (q) => sheen(q, R, [[44, 31, 30, 38], [30, 38, 18, 43], [46, 35, 36, 41]], 25, 31));
  } else if (s === 17) {
    // Quiff: neat sides and a tall wave of hair above the forehead.
    g.part((q) => {
      cap(q, 53);
      if (hid) q.rr(16, 37, 32, 6, 2, R.m);
      else {
        q.poly([[15, 42], [16, 32], [24, 25], [40, 23], [49, 28], [50, 39], [42, 43], [28, 42]], R.m);
        q.o(37, 27, 12, 6, R.m);
      }
    }, (q) => sheen(q, R, [[22, 40, 30, 28], [30, 41, 38, 26], [40, 41, 46, 30]], 27, 29));
  } else {
    g.part((q) => {
      if (s === 5 || s === 12) {
        // A mass of curls: open over the face, and whole to either side of it.
        if (s === 5) afro(q, 32, 41, R);
        else afro(q, 32, 44, R, 20, 18);
        q.cut(() => {
          q.o(32, 61, 16.5, 21, 0);
          q.r(13, 51, 38, 99, 0);
        });
      } else cap(q, s === 11 ? 62 : s === 1 || s === 10 ? 58 : 55);
      if (s === 0) q.poly([[14, 38], [50, 38], [49, 44], [45, 41], [41, 45], [36, 41], [31, 46], [26, 41], [21, 45], [17, 41], [14, 45]], R.m);
      else if (s === 6) q.poly([[12, 36], [48, 36], [46, 40], [36, 44], [23, 45.5], [16, 50], [12, 53]], R.m);
      else if (s === 3) q.rr(16, 37, 32, 7, 2, R.m);
      else if (s === 5 || s === 12) {
        for (const x of [14, 20, 26, 32, 38, 44, 50]) q.o(x, 40 + ((x - 32) * (x - 32)) / 60, 4.5, 4.2, R.m);
      } else if (s === 11) {
        // A bob: a blunt fringe, and the sides cut level with the chin.
        q.rr(14, 36, 36, 9, 3, R.m);
        q.rr(8, 42, 10, 25, 5, R.m);
        q.rr(46, 42, 10, 25, 5, R.m);
      } else if (s === 14) {
        q.o(20, 40, 8, 5, R.m);
        q.o(40, 39.5, 12, 5.5, R.m);
        q.cut(() => q.poly([[24.5, 46], [30.5, 46], [27.5, 38]], 0));
      } else {
        parted(q);
        // Long hair falls in front of the shoulders.
        if (s === 1) for (const x of [8, 47]) q.rr(x, 44, 9, 36, 4, R.m);
        if (s === 10) {
          for (let i = 0; i < 6; i++) {
            q.o(12 + (i % 2 ? -1.5 : 1), 47 + i * 6.5, 6, 5.5, R.m);
            q.o(52 + (i % 2 ? 1.5 : -1), 47 + i * 6.5, 6, 5.5, R.m);
          }
        }
      }
    }, (q) => {
      if (s === 5 || s === 12) {
        curls(q, R);
        q.shade(3, 2, R);
        return;
      }
      if (s === 1) q.strokes([[11, 48, 11, 76], [50, 48, 50, 76]], R.d);
      if (s === 10) for (let i = 0; i < 6; i++) {
        q.ln(10, 46 + i * 6.5, 14, 50 + i * 6.5, R.d);
        q.ln(54, 46 + i * 6.5, 50, 50 + i * 6.5, R.d);
      }
      if (s === 11) {
        q.strokes([[20, 37, 19, 44], [27, 37, 27, 44], [36, 37, 36, 44], [44, 37, 45, 44]], R.d);
        q.on(R.m, () => q.r(0, 65, W, 2, R.d));
      }
      if (s === 6) sheen(q, R, [[44, 37, 30, 42], [30, 42, 18, 47], [40, 34, 26, 38]], 24, 33.5);
      else sheen(q, R, strands, 23, 33.5);
    });
  }
  if (s === 8) {
    // Pigtails, each with a tie in the hat's colour.
    for (const x of [8.5, 55.5]) g.part((q) => q.o(x + sway * 0.5, 58, 5.5, 12, R.m), (q) => {
      q.ln(x - 2, 50, x - 2, 64, R.l);
      q.ln(x + 1, 52, x + 1, 67, R.d);
      q.shade(2, 3, R);
      q.r(0, 47, W, 3, tie);
    });
  }
  if (s === 18) {
    plait(g, R, tie, 11, 52, 11 + sway * 0.5, 80);
    plait(g, R, tie, 53, 52, 53 + sway * 0.5, 80);
  }
  if (s === 13) plait(g, R, tie, 50, 54, 46 + sway * 0.5, 84);
}

/** The hair seen from behind. */
function hairBack(f: Fig) {
  const { g, k, c, p } = f;
  const R = c.hair;
  const s = k.hairStyle;
  const sway = p.sway ?? 0;
  const tie = c.hat.m;
  if (s === 7) return;
  const strands = [[32, 33, 32, 64], [26, 34, 21, 62], [38, 34, 43, 62], [21, 38, 14, 56], [43, 38, 50, 56]];
  if (s === 4) g.part((q) => q.o(32, 23, 8.5, 7.5, R.m), (q) => {
    q.o(29, 20, 3.5, 1.5, R.l);
    q.strokes([[28, 26, 36, 24], [30, 28, 37, 27]], R.d);
    q.shade(3, 2, R);
  });
  if (s === 16) for (const x of [16, 48]) g.part((q) => q.o(x, 28, 7.5, 7, R.m), (q) => {
    q.o(x - 2, 25, 3, 1.5, R.l);
    q.shade(3, 2, R);
  });
  if (s === 5 || s === 12) {
    g.part((q) => (s === 5 ? afro(q, 32, 43, R) : afro(q, 32, 46, R, 20.5, 18.5)), (q) => {
      curls(q, R);
      q.shade(4, 3, R);
    });
  } else if (s === 15) {
    g.part((q) => {
      q.o(32, 49, 21, 20, R.m, 2.5);
      q.cut(() => {
        q.r(0, 0, W, 44, 0);
        q.r(0, 61, W, 99, 0);
      });
    }, (q) => {
      q.strokes([[20, 46, 19, 58], [28, 46, 28, 59], [36, 46, 36, 59], [44, 46, 45, 58]], R.d);
      q.shade(3, 2, R);
    });
  } else if (s === 2 || s === 9) {
    const T = s === 9 ? { ...c.fuzz, m: c.fuzz.d, d: c.fuzz.line, l: c.fuzz.d } : R;
    g.part((q) => {
      q.o(32, 48, 20.5, 19.5, T.m, 2.5);
      q.cut(() => q.r(0, 58, W, 99, 0));
      q.o(32, 55, 17, 7, T.m);
    }, (q) => {
      for (let y = 30; y < 62; y += 2) for (let x = 12 + (y % 4); x < 54; x += 4) q.r(x, y, 1, 1, T.d);
    });
    if (s === 9) g.part((q) => {
      q.o(32, 39, 20, 11, R.m);
      if (!covers(k)) q.o(31, 31, 14, 6, R.m);
    }, (q) => sheen(q, R, [[24, 32, 20, 46], [32, 30, 31, 48], [40, 32, 43, 46]], 24, 33));
  } else {
    g.part((q) => {
      q.o(32, 48.5, 21.5, 20.5, R.m, 2.4);
      // Short hair narrows to the nape of the neck.
      q.cut(() => q.r(0, 60, W, 99, 0));
      q.o(32, 58, 19, 8, R.m);
      // Long hair carries on down the back.
      if (s === 1) q.rr(9, 44, 46, 37, 8, R.m);
      if (s === 10) {
        q.rr(8, 44, 48, 34, 8, R.m);
        for (const x of [12, 22, 32, 42, 52]) q.o(x, 78, 5.5, 5, R.m);
      }
      if (s === 11) q.rr(8, 42, 48, 26, 8, R.m);
      if (s === 17 && !covers(k)) q.o(32, 29, 13, 5, R.m);
    }, (q) => {
      if (s === 1 || s === 10) {
        for (let x = 13; x < 54; x += 5) q.ln(x, 62, x + (x < 32 ? -1 : 1), 78, R.d);
        if (s === 1) q.on(R.m, () => q.r(0, 78, W, 3, R.d));
      }
      if (s === 11) q.on(R.m, () => q.r(0, 65, W, 3, R.d));
      sheen(q, R, strands, 22, 37);
    });
  }
  if (s === 3) g.part((q) => {
    q.limb(18, 34, 11, 27, 8, 8, R.m);
    q.limb(11, 27, 7 - sway, 41, 8, 4, R.m);
  }, (q) => {
    q.ln(10, 26, 7, 31, R.l);
    q.shade(2, 2, R);
    q.r(13, 30, 5, 3, tie);
  });
  if (s === 14) g.part((q) => {
    q.o(32, 34, 6, 5, R.m);
    q.limb(32, 36, 32 + sway, 62, 12, 5, R.m);
  }, (q) => {
    q.strokes([[31, 40, 31 + sway, 60], [34, 41, 33 + sway, 56]], R.d);
    q.ln(29, 40, 30, 52, R.l);
    q.shade(2, 2, R);
    q.r(26, 35, 12, 3, tie);
  });
  if (s === 8) for (const x of [8.5, 55.5]) g.part((q) => q.o(x + sway * 0.5, 58, 5.5, 12, R.m), (q) => {
    q.ln(x - 2, 50, x - 2, 64, R.l);
    q.ln(x + 1, 52, x + 1, 67, R.d);
    q.shade(2, 3, R);
    q.r(0, 47, W, 3, tie);
  });
  if (s === 18) {
    plait(g, R, tie, 16, 58, 16 + sway * 0.5, 82);
    plait(g, R, tie, 48, 58, 48 + sway * 0.5, 82);
  }
  if (s === 13) plait(g, R, tie, 32, 56, 32 + sway * 0.5, 86);
}

/** Hair that hangs behind the head when seen from the side. */
function hairBehindSide(f: Fig) {
  const { g, k, c } = f;
  const R = c.hair;
  const s = k.hairStyle;
  if (s === 5) g.part((q) => afro(q, 28, 41, R), (q) => {
    curls(q, R);
    q.shade(4, 3, R);
  });
  if (s === 12) g.part((q) => afro(q, 30, 45, R, 19.5, 18), (q) => {
    curls(q, R);
    q.shade(4, 3, R);
  });
  if (s === 1) g.part((q) => q.rr(10, 36, 23, 44, 9, R.m), (q) => {
    for (let x = 13; x < 32; x += 5) q.ln(x, 56, x - 1, 77, R.d);
    q.ln(16, 54, 15, 72, R.l);
    q.on(R.m, () => q.r(0, 77, W, 3, R.d));
    q.shade(3, 0, R);
  });
  if (s === 10) g.part((q) => {
    q.rr(11, 36, 22, 40, 9, R.m);
    for (let i = 0; i < 7; i++) q.o(13 + (i % 2 ? -2 : 1), 42 + i * 6, 6, 5.5, R.m);
    q.o(22, 78, 6, 5, R.m);
    q.o(30, 76, 5, 5, R.m);
  }, (q) => {
    for (let i = 0; i < 7; i++) q.ln(11, 41 + i * 6, 16, 45 + i * 6, R.d);
    q.ln(22, 54, 21, 74, R.d);
    q.ln(18, 52, 17, 66, R.l);
    q.shade(3, 0, R);
  });
  if (s === 4) g.part((q) => q.o(18, 26, 8.5, 7.5, R.m), (q) => {
    q.o(15, 23, 3.5, 1.5, R.l);
    q.strokes([[14, 29, 22, 27], [16, 31, 23, 30]], R.d);
    q.shade(3, 2, R);
  });
}

/** The hair on the head, seen from the side, facing right. */
function hairSide(f: Fig) {
  const { g, k, c, p } = f;
  const R = c.hair;
  const s = k.hairStyle;
  const hid = covers(k);
  const sway = p.sway ?? 0;
  const tie = c.hat.m;
  if (s === 7) return;
  const cap = (q: Ink, burn = 60, color = R.m) => {
    q.o(32, 48.5, 20, 20.5, color, 2.4);
    q.cut(() => {
      q.o(50, 62, 17, 22, 0);
      q.r(0, burn, W, 99, 0);
    });
  };
  const cropped = (q: Ink, color: Colour) => {
    q.o(32, 48.5, 20, 20.5, color, 2.4);
    q.cut(() => {
      q.o(50, 64, 21, 28, 0);
      q.r(0, 52, W, 99, 0);
    });
  };
  const stipple = (q: Ink, T: Ramp) => {
    for (let y = 30; y < 52; y += 2) for (let x = 12 + (y % 4); x < 54; x += 4) q.r(x, y, 1, 1, T.d);
    q.o(27, 32, 5, 1.5, T.l);
  };
  const strands = [[30, 31, 22, 44], [22, 44, 20, 57], [36, 31, 30, 44], [30, 44, 29, 57], [24, 32, 16, 46]];
  if (s === 2) g.part((q) => cropped(q, R.m), (q) => stipple(q, R));
  else if (s === 15) {
    g.part((q) => {
      cap(q);
      q.cut(() => q.o(36, 34, 25, 13, 0));
    }, (q) => {
      q.strokes([[18, 46, 17, 57], [24, 46, 24, 58]], R.d);
      q.shade(2, 2, R);
    });
  } else if (s === 9) {
    g.part((q) => cropped(q, c.fuzz.d), (q) => stipple(q, { ...c.fuzz, d: c.fuzz.line, l: c.fuzz.d }));
    g.part((q) => {
      q.poly([[13, 42], [14, 33], [22, 28], [44, 27], [53, 33], [54, 40], [44, 44], [30, 41], [18, 44]], R.m);
      if (!hid) q.o(34, 30, 15, 6, R.m);
    }, (q) => sheen(q, R, [[20, 40, 30, 30], [30, 40, 42, 31], [42, 42, 50, 34]], 26, 31));
  } else if (s === 17) {
    g.part((q) => {
      cap(q, 55);
      if (hid) q.rr(34, 37, 18, 6, 2, R.m);
      else {
        q.poly([[26, 38], [28, 27], [40, 22], [52, 25], [56, 33], [52, 41], [42, 41]], R.m);
        q.o(42, 27, 12, 6, R.m);
      }
    }, (q) => sheen(q, R, [[30, 31, 22, 44], [22, 44, 20, 54], [34, 40, 42, 26], [44, 40, 50, 28]], 30, 29));
  } else {
    g.part((q) => {
      if (s === 5 || s === 12) {
        if (s === 5) afro(q, 28, 41, R);
        else afro(q, 30, 45, R, 19.5, 18);
        q.cut(() => {
          q.o(50, 62, 17, 22, 0);
          q.r(15, 54, 40, 99, 0);
        });
      } else cap(q);
      if (s === 0) q.poly([[34, 37], [52, 37], [52, 44], [48, 41], [44, 46], [39, 42], [35, 47]], R.m);
      else if (s === 6) q.poly([[30, 36], [51, 36], [53, 42], [44, 45], [36, 50]], R.m);
      else if (s === 3) q.rr(34, 37, 18, 7, 2, R.m);
      else if (s === 5 || s === 12) for (const [x, y] of [[35, 52], [36, 46], [40, 41], [46, 39], [51, 40]]) q.o(x, y, 4.5, 4.2, R.m);
      else if (s === 11) {
        q.rr(34, 36, 19, 9, 3, R.m);
        q.rr(13, 40, 25, 27, 7, R.m);
      } else q.o(42, 40, 9, 5.5, R.m);
    }, (q) => {
      if (s === 5 || s === 12) {
        curls(q, R);
        q.shade(3, 2, R);
        return;
      }
      if (s === 6) q.strokes([[34, 38, 46, 42], [38, 36, 50, 39]], R.d);
      if (s === 11) q.on(R.m, () => q.r(0, 65, W, 2, R.d));
      sheen(q, R, strands, 27, 33);
    });
  }
  // An ear shows where the hair is short or tied back.
  if (!overEars(k) && s !== 8) {
    const K = c.skin;
    g.part((q) => q.o(30, 54, 3.5, 5, K.m), (q) => {
      q.r(30, 52, 1, 4, K.d);
      q.r(31, 55, 1, 2, K.d);
    });
  }
  if (s === 3) g.part((q) => {
    q.limb(14, 43, 8, 53, 9, 9, R.m);
    q.limb(8, 53, 10 - sway, 69, 9, 4, R.m);
  }, (q) => {
    q.ln(8, 50, 7, 62, R.l);
    q.ln(11, 52, 11, 66, R.d);
    q.shade(2, 2, R);
    q.r(9, 45, 10, 3, tie);
  });
  if (s === 14) {
    const low = hid ? 8 : 0;
    g.part((q) => {
      q.limb(17, 32 + low, 9, 34 + low, 10, 9, R.m);
      q.limb(9, 34 + low, 7 - sway * 2, 58 + low, 9, 3, R.m);
    }, (q) => {
      q.ln(7, 38 + low, 6 - sway, 52 + low, R.l);
      q.ln(11, 38 + low, 9 - sway, 54 + low, R.d);
      q.shade(2, 2, R);
      q.r(13, 28 + low, 4, 9, tie);
    });
  }
  if (s === 16) g.part((q) => q.o(22, 27, 7.5, 7, R.m), (q) => {
    q.o(20, 24, 3, 1.5, R.l);
    q.strokes([[18, 29, 25, 27]], R.d);
    q.shade(3, 2, R);
  });
  if (s === 8) g.part((q) => q.o(19 - sway * 0.5, 60, 5.5, 12, R.m), (q) => {
    q.ln(17, 52, 17, 66, R.l);
    q.ln(20, 54, 20, 69, R.d);
    q.shade(2, 3, R);
    q.r(0, 49, W, 3, tie);
  });
  if (s === 18) plait(g, R, tie, 22, 56, 22 - sway * 0.5, 82);
  if (s === 13) plait(g, R, tie, 14, 54, 13 - sway, 84);
}

// ---------------------------------------------------------------------------
// Hats
// ---------------------------------------------------------------------------

function hat(f: Fig, view: View) {
  const { g, k, c } = f;
  const T = c.hat;
  const C = c.cream;
  const bareHead = k.hairStyle === 7 || k.hairStyle === 15;
  if (k.hat === 1 || k.hat === 6) {
    // A straw hat, or a felt one: a wide brim, then the crown with its band.
    const felt = k.hat === 6;
    const band = felt ? c.accent : c.ribbon;
    g.part((q) => q.o(32, 36, felt ? 26 : 28, 5.5, T.m), (q) => {
      q.o(30, 34.5, felt ? 22 : 24, 3, T.l);
      q.o(31, 35.5, felt ? 21 : 23, 3, T.m);
      if (!felt) for (let x = 6; x < 60; x += 4) q.r(x + ((x >> 2) % 2), 38, 2, 1, T.d);
      q.shade(3, 2, T);
    });
    g.part((q) => {
      if (felt) {
        q.rr(17, 15, 30, 22, 7, T.m);
        // The dent along the top of the crown.
        q.cut(() => q.o(32, 14, 6, 2.5, 0));
      } else q.o(32, 27, 16.5, 16, T.m, 2.6);
      q.cut(() => q.r(0, 35, W, 99, 0));
    }, (q) => {
      if (!felt) for (let y = 14; y < 27; y += 3) for (let x = 14 + (y % 2) * 2; x < 50; x += 4) q.r(x, y, 2, 1, T.d);
      q.on(T.m, () => q.o(25, felt ? 19 : 16, 5, 2, T.l));
      q.shade(4, 0, T);
      q.r(0, 27, W, 5, band.m);
      q.r(0, 27, W, 1, band.l);
      q.r(0, 31, W, 1, band.d);
      if (view === "back" && !felt) {
        // The ribbon's bow at the back.
        q.o(28, 29.5, 3.5, 2.5, band.l);
        q.o(36, 29.5, 3.5, 2.5, band.l);
        q.r(31, 28, 2, 3, band.d);
      }
      q.on(T.m, () => q.r(0, 32, W, 3, T.d));
    });
  } else if (k.hat === 2) {
    // Cap: a panelled dome with a button on top and a peak.
    const peak = dimmed(T);
    g.part((q) => {
      q.o(32, 36, 21.5, 17.5, T.m, 2.3);
      q.cut(() => q.r(0, 35, W, 99, 0));
    }, (q) => {
      if (view === "side") q.strokes([[32, 19, 30, 35], [22, 22, 17, 35], [42, 22, 46, 35]], T.d);
      else q.strokes([[32, 19, 32, 35], [23, 21, 18, 35], [41, 21, 46, 35]], T.d);
      q.on(T.m, () => q.o(24, 24, 4.5, 2.5, T.l));
      q.o(32, 19.5, 2.5, 1.5, T.d);
      q.shade(4, 0, T);
      if (view === "back") {
        // The gap above the strap at the back.
        q.o(32, 34, 5, 3.5, bareHead ? c.skin.m : c.hair.m);
        q.r(27, 33, 10, 2, T.d);
      } else q.on(T.m, () => q.r(0, 33, W, 2, T.d));
    });
    if (view === "front") {
      g.part((q) => {
        q.o(32, 35.5, 20, 5.5, peak.m);
        q.cut(() => q.r(0, 0, W, 33, 0));
      }, (q) => {
        q.r(14, 34, 34, 1, peak.l);
        q.edge(0, 2, peak.d);
      });
    } else if (view === "side") {
      g.part((q) => q.poly([[35, 31], [56, 32], [62, 35], [61, 38], [35, 37]], peak.m), (q) => {
        q.ln(37, 32, 56, 33, peak.l);
        q.edge(0, 2, peak.d);
      });
    }
  } else if (k.hat === 3) {
    // Woolly hat: a knitted dome, a turned-up cuff and a bobble.
    g.part((q) => q.o(32, 15.5, 5.5, 5.5, C.m), (q) => {
      for (const [x, y] of [[29, 13], [33, 12], [35, 16], [30, 17], [33, 19]]) q.r(x, y, 1, 1, C.d);
      q.shade(2, 2, C);
    });
    g.part((q) => {
      q.o(32, 36, 21, 19, T.m, 2.2);
      q.cut(() => q.r(0, 31, W, 99, 0));
    }, (q) => {
      for (let x = 10; x < 56; x += 4) {
        q.r(x, 23, 2, 1, C.m);
        q.r(x + 2, 24, 2, 1, C.m);
        q.r(x + 1, 27, 1, 1, T.d);
      }
      q.on(T.m, () => q.o(25, 20, 4, 1.5, T.l));
      q.shade(4, 0, T);
    });
    g.part((q) => q.rr(10, 28, 44, 9, 4, T.l), (q) => {
      for (let x = 12; x < 54; x += 3) q.r(x, 29, 1, 7, T.m);
      q.edge(4, 2, T.d);
    });
  } else if (k.hat === 4) {
    // Headband: a band that follows the curve of the head.
    g.part((q) => {
      q.o(32, 63, 40, 28, T.m);
      q.cut(() => {
        q.o(32, 67, 40, 28, 0);
        q.r(-20, 0, 31, 200, 0);
        q.r(53, 0, 31, 200, 0);
        q.r(0, 46, W, 99, 0);
      });
      if (view === "back") {
        // Its knot, with two loose ends.
        q.o(32, 37.5, 3, 2.5, T.m);
        q.limb(31, 39, 27, 46, 3, 2, T.m);
        q.limb(33, 39, 36, 47, 3, 2, T.m);
      }
    }, (q) => {
      q.edge(0, -1, T.l);
      q.edge(4, 1, T.d);
    });
  } else if (k.hat === 5 && view !== "back") {
    // A flower tucked into the hair: a leaf, five petals and a yellow heart.
    const x = view === "front" ? 46 : 27;
    const y = 35;
    const petal = ramp("#f48fb1");
    g.part((q) => q.o(x - 6, y + 4, 3.5, 2, ink("#5fa35a")), (q) => q.r(x - 8, y + 4, 4, 1, ink("#3f7a45")));
    g.part((q) => {
      for (let i = 0; i < 5; i++) {
        const t = ((i * 72 - 90) * Math.PI) / 180;
        q.o(x + Math.cos(t) * 4.2, y + Math.sin(t) * 4.2, 3.3, 3.3, petal.m);
      }
    }, (q) => {
      for (let i = 0; i < 5; i++) {
        const t = ((i * 72 - 90) * Math.PI) / 180;
        q.o(x + Math.cos(t) * 4.6 - 0.8, y + Math.sin(t) * 4.6 - 0.8, 1.5, 1.5, petal.l);
      }
      q.shade(2, 2, petal);
      q.o(x, y, 2.4, 2.4, GOLD.l);
      q.r(x, y, 2, 2, GOLD.m);
    });
  } else if (k.hat === 7) {
    // Beret: a soft round cap pulled to one side, with a little stalk on top.
    const lean = view === "back" ? 3 : view === "side" ? -3 : -3;
    g.part((q) => q.r(31 + lean, 15, 2, 4, T.d));
    g.part((q) => {
      q.o(32 + lean, 28, 23, 11, T.m);
      q.o(32, 33, 20, 5, T.m);
      q.cut(() => q.r(0, 38, W, 99, 0));
    }, (q) => {
      q.on(T.m, () => q.o(24 + lean, 22, 7, 2.5, T.l));
      q.shade(4, 0, T);
      q.on(T.m, () => q.r(0, 35, W, 3, T.d));
    });
  } else if (k.hat === 8) {
    // Bandana: a spotted kerchief tied over the hair, knotted at the back.
    if (view !== "front") {
      const x = view === "back" ? 32 : 11;
      g.part((q) => {
        q.o(x, 38, 3.5, 3, T.m);
        q.limb(x - 1, 40, x - 4, 49, 4, 2, T.m);
        q.limb(x + 1, 40, x + 3, 50, 4, 2, T.m);
      }, (q) => q.shade(1, 1, T));
    }
    g.part((q) => {
      q.o(32, 41, 21.5, 18, T.m, 2.3);
      q.cut(() => q.r(0, 39, W, 99, 0));
    }, (q) => {
      for (let y = 26; y < 36; y += 5) for (let x = 13 + (y % 2) * 3; x < 54; x += 6) q.r(x, y, 2, 2, C.m);
      q.on(T.m, () => q.o(24, 27, 5, 2, T.l));
      q.shade(4, 0, T);
      q.on(T.m, () => q.r(0, 37, W, 2, T.d));
    });
  }
}

// ---------------------------------------------------------------------------
// Putting a villager together
// ---------------------------------------------------------------------------

const CALM: Face = { eyes: "open", brows: "rest", mouth: "rest" };

function figure(g: Ink, k: Look, c: Kit, p: Pose, bust: boolean, face?: Face): Fig {
  const drop = bust ? 0 : [0, 5, -3][k.height];
  return {
    g, k, c, p, bust,
    face: face ?? { ...CALM, ...p.face },
    hw: [14, 13, 16][k.build],
    sw: [11, 10, 13][k.build],
    by: (p.b ?? 0) + drop,
  };
}

/** A villager seen from the front or from behind, part by part, back to front. */
function drawFront(f: Fig, back: boolean) {
  const { g, k, p } = f;
  const view: View = back ? "back" : "front";
  const [hx, hy] = p.head ?? [0, 0];
  const body = (draw: () => void) => g.at(0, f.by, draw);
  const head = (draw: () => void) => g.at(hx, f.by + hy, draw);
  const arms = () => body(() => {
    armFront(f, -1, p.armA ?? REST, back, false);
    armFront(f, 1, p.armB ?? REST, back, !!p.openHand);
  });

  if (!back) head(() => hairBehind(f));
  if (!f.bust && !p.sit) {
    legsFront(f, back);
    skirtFront(f);
  }
  body(() => torsoFront(f, back));
  if (!f.bust && p.sit) lapFront(f, back);
  body(() => {
    if (k.top === 2) apron(f, view);
    if (k.bag && !back) bag(f, view);
  });
  if (!p.armsOver) arms();
  body(() => {
    if (k.bag && back) bag(f, view);
    if (k.scarf) scarf(f, view);
  });
  head(() => {
    headFront(f, back);
    if (!back) {
      if (k.beard) beard(f, false);
      if (k.glasses) glasses(f, false);
      hairFront(f);
      if (g.scale > 1) g.part((q) => {
        browBig(q, f, 24.5, -1);
        browBig(q, f, 39.5, 1);
      }, undefined, false);
    } else hairBack(f);
    earrings(f, false);
    hat(f, view);
  });
  if (p.armsOver) arms();
}

/** A villager seen from the side, facing right. */
function drawSide(f: Fig) {
  const { g, k, p } = f;
  const [hx, hy] = p.head ?? [0, 0];
  const body = (draw: () => void) => g.at(0, f.by, draw);
  const head = (draw: () => void) => g.at(hx, f.by + hy, draw);
  const near = p.armA ?? SIDE_REST;
  const legs = () => {
    if (p.sit) {
      // The thighs lie level and the shins hang down in front.
      const y = 102 + f.by;
      legSide(f, [30, y], [45, y + 1], 46, 0, true);
      legSide(f, [29, y], [43, y], 44, 0, false);
    } else {
      if (p.legB) stride(f, p.legB, true);
      stride(f, p.legA ?? [32, 0, 0], false);
    }
  };

  // The far arm and far leg go behind the body.
  if (p.armB) body(() => armSide(f, p.armB!, true));
  if (!p.sit) {
    legs();
    body(() => hipsSide(f));
  }
  body(() => torsoSide(f));
  if (p.sit) {
    legs();
    if (bareLegs(k)) body(() => lapSide(f));
  }
  body(() => {
    if (k.top === 2) apron(f, "side");
    if (k.bag) bag(f, "side");
    if (k.scarf) scarf(f, "side");
  });
  head(() => {
    hairBehindSide(f);
    headSide(f);
    if (k.beard) beard(f, true);
    if (k.glasses) glasses(f, true);
    hairSide(f);
    earrings(f, true);
    hat(f, "side");
  });
  body(() => {
    if (p.tool !== undefined) tool(f, near[2], near[3], p.tool);
    armSide(f, near, false);
  });
}

let sheetInk: Ink | null = null;
let portraitInk: Ink | null = null;

function ready(g: Ink, c: Kit) {
  g.px.fill(0);
  g.tie(c.skin, c.hair, c.fuzz, c.top, c.bottom, c.boot, c.hat, c.ribbon, c.accent, c.cream, c.scarf, c.bag, c.wood, c.metal, GOLD);
  for (const r of [c.skin, c.top, c.bottom, c.boot, c.cream]) g.tie(dimmed(r));
}

/** The whole sheet for one look: 4 frames by 8 rows of 64 by 128 picture pixels (see the top of this file). */
export function paintVillager(k: Look): HTMLCanvasElement {
  const g = (sheetInk ??= new Ink(W * VILLAGER_COLS, FH * POSES.length));
  const c = kitFor(k);
  ready(g, c);
  POSES.forEach((row, r) => row.forEach((p, col) => {
    if (!p) return;
    g.frame(col * W, r * FH, W, FH);
    const f = figure(g, k, c, p, false);
    if (p.view === "side") drawSide(f);
    else drawFront(f, p.view === "back");
  }));
  for (const col of [0, 3]) g.copy(0, 0, col * W, VILLAGER_ROWS.idle * FH, W, FH);
  // Facing left is facing right, mirrored.
  for (let col = 0; col < VILLAGER_COLS; col++) g.mirror(col * W, VILLAGER_ROWS.right * FH, col * W, VILLAGER_ROWS.left * FH, W, FH);
  g.mirror(VILLAGER_SITS.right * W, VILLAGER_ROWS.sit * FH, VILLAGER_SITS.left * W, VILLAGER_ROWS.sit * FH, W, FH);
  g.outline(W, FH);
  return g.canvas();
}

/** The size of a portrait, in picture pixels: 32 village pixels at 4 picture pixels each. */
export const PORTRAIT_SIZE = 128;

const MOOD_FACES: Record<Mood, Face> = {
  calm: CALM,
  happy: { eyes: "open", brows: "up", mouth: "grin" },
  tired: { eyes: "half", brows: "sad", mouth: "flat" },
  worried: { eyes: "wide", brows: "sad", mouth: "frown" },
  focused: { eyes: "narrow", brows: "down", mouth: "flat" },
};

/**
 * A head-and-shoulders portrait of one look: the same parts as the sprite,
 * drawn twice as large, with a fuller face set by the mood. 128 by 128
 * picture pixels on a clear background.
 */
export function paintPortrait(k: Look, mood: Mood): HTMLCanvasElement {
  const g = (portraitInk ??= new Ink(PORTRAIT_SIZE, PORTRAIT_SIZE));
  const c = kitFor(k);
  ready(g, c);
  // Start high enough to fit a tall hat or a bun, and lower for a bare head, to show more of the shoulders.
  const top = k.hat === 1 || k.hat === 3 || k.hat === 6 ? 9 : [4, 5, 16, 17].includes(k.hairStyle) || k.hat === 7 ? 12 : 16;
  g.frame(0, 0, PORTRAIT_SIZE, PORTRAIT_SIZE, 2, 0, -top);
  const f = figure(g, k, c, { view: "front" }, true, MOOD_FACES[mood]);
  drawFront(f, false);
  if (mood === "worried") {
    // A bead of sweat at the temple.
    const drop = ramp("#8fd0f0", 0.25, 0.6);
    g.tie(drop);
    g.part((q) => {
      q.poly([[49, 38], [51, 43], [47, 43]], drop.m);
      q.o(49, 43.5, 2.2, 2.4, drop.m);
    }, (q) => q.r(48, 42.5, 1, 1, drop.l));
  }
  g.outline(PORTRAIT_SIZE, PORTRAIT_SIZE, 2);
  return g.canvas();
}
