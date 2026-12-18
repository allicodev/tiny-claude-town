// Paints the farm animals (cow, sheep, pig, chicken, duck, dog) and writes
// them as PNG files in src/art/pictures/.
//
//   node scripts/make-animals.mjs
//
// They are painted at four picture pixels to each village pixel, like the
// trees and plants, and lit the same way: from above and to the left. Each
// has two frames, the two steps of its walk; all face right (the app
// mirrors them when they walk left).
//
// An animal is built from rounded lumps (a barrel, a rump, a head...) that
// are run together into one surface and shaded by the way that surface
// faces the light. Its coat (patches, fleece, feathers) is painted over the
// shading, then a thin dark line is drawn round the whole animal.
//
// To change one, change its painter and run the script again.

import { LIGHT, SHADOW, canvas, clamp, groundShadow, mix, noise, outline, patch, pick, writePictures } from "./lib/paint.mjs";

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

/**
 * How far a lump stands out towards us at (x, y). A lump is either a ball
 * [cx, cy, rx, ry] or a limb [x0, y0, x1, y1, r0, r1], a rounded stroke that
 * is r0 thick at its start and r1 at its end.
 */
function lumpHeight(p, x, y) {
  if (p.length === 6) {
    const [x0, y0, x1, y1, r0, r1] = p;
    const vx = x1 - x0;
    const vy = y1 - y0;
    const t = clamp(((x - x0) * vx + (y - y0) * vy) / (vx * vx + vy * vy || 1), 0, 1);
    const r = mix(r0, r1, t);
    const d = ((x - x0 - vx * t) ** 2 + (y - y0 - vy * t) ** 2) / (r * r);
    return d < 1 ? r * Math.sqrt(1 - d) : 0;
  }
  const [cx, cy, rx, ry] = p;
  const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
  return d < 1 ? Math.min(rx, ry) * Math.sqrt(1 - d) : 0;
}

/** The lumps moved by (dx, dy): how the body bobs and the legs swing. */
function moved(parts, dx, dy) {
  return parts.map((p) => (p.length === 6 ? [p[0] + dx, p[1] + dy, p[2] + dx, p[3] + dy, p[4], p[5]] : [p[0] + dx, p[1] + dy, p[2], p[3]]));
}

/**
 * Paint lumps as one rounded form. Where lumps overlap they melt into each
 * other, so a body made of several reads as one volume with soft folds.
 * `paint(x, y, value, height)` gives the colour of a pixel from its
 * brightness (0 to 1); or pass a list of tones, dark to light.
 *   shade: makes the whole form lighter or darker (far legs are darker)
 *   bump(x, y): extra height, for a coat with relief (fleece)
 *   maxY: nothing is painted below this row (the flat sole of a foot)
 *   only(x, y): if given, paint only where it says yes
 *   fall: [top, bottom, by], darkens the form by up to `by` from the top
 *     row to the bottom one, as the underside of a body lies in its own shade
 */
function volume(c, parts, paint, o = {}) {
  const { shade = 0, bump, maxY = 1e9, minY = -1e9, only, fall } = o;
  const colour = typeof paint === "function" ? paint : (x, y, v) => pick(paint, v);
  let [left, top, right, bottom] = [1e9, 1e9, -1e9, -1e9];
  for (const p of parts) {
    const boxes = p.length === 6 ? [[p[0], p[1], p[4], p[4]], [p[2], p[3], p[5], p[5]]] : [[p[0], p[1], p[2], p[3]]];
    for (const [x, y, rx, ry] of boxes) {
      left = Math.min(left, Math.floor(x - rx) - 2);
      right = Math.max(right, Math.ceil(x + rx) + 2);
      top = Math.min(top, Math.floor(y - ry) - 2);
      bottom = Math.max(bottom, Math.ceil(y + ry) + 2);
    }
  }
  const w = right - left + 1;
  const heights = new Float32Array(w * (bottom - top + 1));
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      let sum = 0;
      for (const p of parts) sum += lumpHeight(p, x, y) ** 4;
      let h = sum ** 0.25;
      if (h > 0 && bump) h += bump(x, y);
      heights[(y - top) * w + (x - left)] = h;
    }
  }
  const at = (x, y) => (x < left || x > right || y < top || y > bottom ? 0 : heights[(y - top) * w + (x - left)]);
  for (let y = Math.max(top, minY); y <= Math.min(bottom, maxY); y++) {
    for (let x = left; x <= right; x++) {
      const h = at(x, y);
      if (h <= 0 || (only && !only(x, y))) continue;
      // Which way the surface faces here, from how its height changes.
      const nx = -(at(x + 1, y) - at(x - 1, y)) / 2;
      const ny = -(at(x, y + 1) - at(x, y - 1)) / 2;
      const length = Math.hypot(nx, ny, 1);
      const light = Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + LIGHT[2]) / length);
      const under = fall ? clamp((y - fall[0]) / (fall[1] - fall[0]), 0, 1) ** 1.5 * fall[2] : 0;
      c.set(x, y, colour(x, y, 0.17 + light * 0.8 + shade - under, h));
    }
  }
}

/**
 * A leg from the hip (hx, hy) to the foot on the ground at (fx, fy), bent
 * at the knee by `bend` pixels, r0 thick at the top and r1 at the foot,
 * with a flat sole. The last `hoof` rows are painted in the hoof's tones.
 */
function leg(c, hx, hy, fx, fy, r0, r1, tones, o = {}) {
  const { bend = 0, shade = 0, hoof = 0, hoofTones = tones, knee = 0.5 } = o;
  const kx = mix(hx, fx, knee) + bend;
  const ky = mix(hy, fy, knee);
  const rk = mix(r0, r1, 0.6);
  const parts = [[hx, hy, kx, ky, r0, rk], [kx, ky, fx, fy - r1 + 1.5, rk, r1]];
  if (hoof) parts.push([fx + 0.5, fy - hoof + 1, fx + 0.8, fy, r1 + 0.6, r1 + 0.9]);
  volume(c, parts, (x, y, v) => (y > fy - hoof ? pick(hoofTones, v + 0.08) : pick(tones, v)), { shade, maxY: fy });
}

/** A line `wide` pixels thick from (x0, y0) to (x1, y1), bowed sideways by `bend`, in one colour. */
function line(c, x0, y0, x1, y1, colour, wide = 1, bend = 0) {
  const length = Math.hypot(x1 - x0, y1 - y0) || 1;
  const steps = Math.ceil(length * 2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const arc = Math.sin(t * Math.PI) * bend;
    const x = mix(x0, x1, t) - ((y1 - y0) / length) * arc;
    const y = mix(y0, y1, t) + ((x1 - x0) / length) * arc;
    for (let dy = 0; dy < wide; dy++) for (let dx = 0; dx < wide; dx++) c.set(Math.round(x - (wide - 1) / 2 + dx), Math.round(y - (wide - 1) / 2 + dy), colour);
  }
}

/** An eye: a dark bead with a glint in its upper left. */
function eye(c, x, y, dark, size = 2) {
  for (let dy = 0; dy < size + 1; dy++) for (let dx = 0; dx < size; dx++) c.set(x + dx, y + dy, dark);
  c.set(x, y, "#ffffff");
}

/** Whether (x, y) lies in a blotch of coat: a rough-edged patch [cx, cy, rx, ry, turn]. */
function inBlotch(blotches, x, y) {
  for (const [cx, cy, rx, ry, turn = 0] of blotches) {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    const round = Math.atan2(dy, dx);
    const reach = 1 + 0.16 * Math.sin(round * 3 + turn) + 0.1 * Math.sin(round * 5 + turn * 2.3) + 0.06 * Math.sin(round * 9 + turn);
    if (dx * dx + dy * dy < reach * reach) return true;
  }
  return false;
}

/**
 * The two steps of a walk. Returns how far each foot is ahead of its place
 * and how far it is off the ground: in one frame the near fore and far hind
 * feet reach forward, in the other the far fore and near hind.
 */
function stride(frame, reach, lift = 2) {
  const s = frame === 0 ? 1 : -1;
  const foot = (ahead) => ({ dx: ahead * reach, up: ahead > 0 ? lift : 0 });
  return { nearFore: foot(s), farFore: foot(-s), nearHind: foot(-s), farHind: foot(s), bob: frame === 0 ? 0 : 2 };
}

// ---------------------------------------------------------------------------
// Cow
// ---------------------------------------------------------------------------

const COW = {
  hide: ["#7d6f6c", "#9a8d84", "#b8ac9c", "#cfc6b2", "#e0d8c4", "#efe8d8", "#f8f2e4", "#fffaf0"],
  patch: ["#1f1716", "#2b201e", "#3a2d29", "#473733", "#54423b", "#6b564d", "#7f695e"],
  pink: ["#8f4a66", "#a85a78", "#c06c8b", "#d27f9d", "#e693af", "#f4a6c0", "#fcc4d6"],
  horn: ["#8f7c58", "#b9a67c", "#e6d9b8", "#f7efd6"],
  hoof: ["#1c1517", "#2a2023", "#3a2d29", "#4a3a34"],
  bell: ["#8a5f1c", "#b07f2a", "#d9a441", "#f2c960", "#ffe9a0"],
  line: "#2a2026",
};

function cow(frame) {
  const c = canvas(112, 80);
  const step = stride(frame, 4);
  const b = step.bob;
  const ground = 75;
  groundShadow(c, 54, ground, 42, 4, 3);

  // The dark patches of the coat, which move with the body.
  const blotches = [[40, 27 + b, 13, 8, 0.4], [64, 43 + b, 9, 8, 2.1], [17, 34 + b, 6, 9, 4], [57, 22 + b, 5, 3, 1], [30, 49 + b, 5, 4, 3]];
  const coat = (x, y, v) => (inBlotch(blotches, x, y) ? pick(COW.patch, v * 0.9 + 0.06) : pick(COW.hide, v + 0.07));
  const legTones = (shade) => ({ shade, hoof: 5, hoofTones: COW.hoof });

  // The two legs on the far side, in the body's shade.
  leg(c, 77, 46 + b, 78 + step.farFore.dx, ground - step.farFore.up, 5, 3.2, COW.hide, { ...legTones(-0.2), bend: 0.5 });
  leg(c, 32, 46 + b, 33 + step.farHind.dx, ground - step.farHind.up, 5.5, 3.2, COW.hide, { ...legTones(-0.2), bend: -2.5 });

  // The tail: a thin rope from the top of the rump down to a dark tuft.
  const sway = frame === 0 ? 0 : 2;
  volume(c, [[12, 25 + b, 7 - sway, 38 + b, 2.2, 1.6], [7 - sway, 38 + b, 7 - sway, 50 + b, 1.6, 1.4]], COW.hide, { shade: 0.02 });
  volume(c, [[7 - sway, 50 + b, 7 - sway, 58 + b, 2.2, 3], [7 - sway, 58 + b, 8 - sway, 62 + b, 3, 1]], COW.patch, { shade: 0.1 });

  // The udder, tucked in front of the hind leg.
  volume(c, [[38, 55 + b, 7.5, 5.5]], COW.pink, { shade: -0.02 });
  for (const x of [34, 39, 43]) volume(c, [[x, 59 + b, x, 62 + b, 1.6, 1.2]], COW.pink, { shade: -0.08 });

  // The body: a deep barrel, heavy shoulders, bony hips and a sagging belly.
  const body = [[50, 37, 31, 15], [72, 36, 15, 16], [27, 36, 15, 15], [49, 43, 27, 12], [70, 26, 10, 7], [23, 26, 9, 6], [80, 31, 90, 27, 11, 8]];
  volume(c, moved(body, 0, b), coat, { fall: [24 + b, 56 + b, 0.2] });
  // The dewlap: the fold of skin under the neck.
  volume(c, [[84, 40 + b, 6, 7]], coat, { shade: -0.06 });

  // The two near legs.
  leg(c, 71, 47 + b, 71 + step.nearFore.dx, ground - step.nearFore.up, 5.5, 3.4, COW.hide, { ...legTones(0.06), bend: 0.5 });
  leg(c, 25, 45 + b, 24 + step.nearHind.dx, ground - step.nearHind.up, 6.5, 3.4, COW.hide, { ...legTones(0.06), bend: -3, knee: 0.45 });

  // The far horn and ear, then the head: a long face sloping down to a broad pink muzzle.
  const hy = b + (frame === 0 ? 0 : 1);
  volume(c, [[98, 14 + hy, 100, 7 + hy, 2, 1]], COW.horn, { shade: -0.15 });
  const head = [[93, 21, 101, 33, 8.5, 6.5], [92, 17, 8, 6]];
  const faceBlotch = [[90, 17 + hy, 6, 6, 1.5]];
  volume(c, moved(head, 0, hy), (x, y, v) => (inBlotch(faceBlotch, x, y) ? pick(COW.patch, v * 0.9 + 0.06) : pick(COW.hide, v + 0.12)));
  volume(c, [[103, 34 + hy, 6.5, 5.5]], COW.pink, { shade: 0.06 });
  c.set(106, 33 + hy, COW.pink[0]);
  c.set(107, 33 + hy, COW.pink[0]);
  c.set(106, 34 + hy, COW.pink[0]);
  line(c, 100, 38 + hy, 106, 38 + hy, COW.pink[1]);
  eye(c, 98, 23 + hy, "#1a1216");
  // The near ear, dark, standing out behind the horn; and the near horn curving up.
  volume(c, [[88, 17 + hy, 80, 14 + hy, 3.6, 2]], COW.patch, { shade: 0.12 });
  c.set(84, 15 + hy, COW.pink[2]);
  c.set(85, 16 + hy, COW.pink[2]);
  volume(c, [[92, 13 + hy, 93, 8 + hy, 2.4, 1.6], [93, 8 + hy, 96, 4 + hy, 1.6, 0.8]], COW.horn, { shade: 0.1 });

  // A bell on a strap round the neck.
  line(c, 80, 23 + b, 85, 43 + b, "#5a3a26", 2, -2);
  volume(c, [[86, 47 + b, 3.4, 3.8]], COW.bell, { shade: 0.1 });
  c.set(86, 51 + b, COW.bell[0]);

  outline(c, COW.line);
  return c;
}

// ---------------------------------------------------------------------------
// Sheep
// ---------------------------------------------------------------------------

const SHEEP = {
  wool: ["#857a70", "#a0958a", "#b9afa1", "#cfc7b8", "#e0d9cb", "#eee9dd", "#f8f5ec", "#ffffff"],
  face: ["#1c1516", "#2a2020", "#3f332f", "#4d3f3a", "#5a4a44", "#75625a", "#8c786e"],
  line: "#2a2228",
};

function sheep(frame) {
  const c = canvas(96, 72);
  const step = stride(frame, 3);
  const b = step.bob;
  const ground = 67;
  groundShadow(c, 46, ground, 34, 4, 5);

  const shank = (shade) => ({ shade, hoof: 4, hoofTones: SHEEP.face.slice(0, 3) });
  leg(c, 62, 46 + b, 63 + step.farFore.dx, ground - step.farFore.up, 3.4, 2.4, SHEEP.face, shank(-0.12));
  leg(c, 30, 46 + b, 31 + step.farHind.dx, ground - step.farHind.up, 3.4, 2.4, SHEEP.face, { ...shank(-0.12), bend: -1.5 });

  // The fleece: one big cloud with a lumpy edge, every lock of wool a small
  // mound with a lit top and a dark crease round it.
  const fleece = [[42, 33, 29, 18], [60, 31, 14, 15], [24, 33, 14, 15], [42, 40, 24, 13], [9, 30, 5, 4]];
  for (let i = 0; i < 26; i++) {
    const turn = (i / 26) * Math.PI * 2;
    fleece.push([42 + Math.cos(turn) * 28.5, 34 + Math.sin(turn) * 17.5, 4.5 + noise(i, 0, 9) * 2.5, 4 + noise(i, 1, 9) * 2]);
  }
  const curl = (x, y) => {
    const p = patch(x, y - b, 7, 6, 21);
    return Math.max(0, 1 - (p.dx * p.dx + p.dy * p.dy) * 2.2) * 2.6;
  };
  const wool = (x, y, v) => {
    const p = patch(x, y - b, 7, 6, 21);
    return pick(SHEEP.wool, v * 0.88 + 0.14 + (p.rand - 0.5) * 0.07 - (p.edge < 0.12 ? 0.09 : 0));
  };
  volume(c, moved(fleece, 0, b), wool, { bump: curl });

  leg(c, 56, 48 + b, 56 + step.nearFore.dx, ground - step.nearFore.up, 3.6, 2.6, SHEEP.face, shank(0.1));
  leg(c, 25, 48 + b, 24 + step.nearHind.dx, ground - step.nearHind.up, 3.6, 2.6, SHEEP.face, { ...shank(0.1), bend: -2 });
  // Wool hangs over the tops of the near legs.
  volume(c, moved([[56, 46, 6, 4.5], [25, 46, 6.5, 4.5], [40, 48, 14, 5]], 0, b), wool, { bump: curl, shade: -0.08 });

  // The head: a dark, bare face under a cap of wool, with an ear held out behind.
  const hy = b + (frame === 0 ? 0 : 1);
  volume(c, moved([[74, 27, 84, 35, 7.5, 5.2], [73, 25, 7, 6.5]], 0, hy), SHEEP.face, { shade: 0.08 });
  volume(c, [[70, 27 + hy, 63, 30 + hy, 3, 1.8]], SHEEP.face, { shade: 0.16 });
  volume(c, moved([[72, 19, 6.5, 5], [67, 21, 5, 5], [77, 21, 4, 3.5], [66, 27, 5, 6]], 0, hy), wool, { bump: curl, shade: 0.04 });
  eye(c, 78, 26 + hy, "#0e0a0c");
  c.set(88, 35 + hy, "#f4a6c0");
  c.set(88, 36 + hy, "#d98aa6");
  line(c, 84, 38 + hy, 87, 38 + hy, SHEEP.face[0]);

  outline(c, SHEEP.line);
  return c;
}

// ---------------------------------------------------------------------------
// Pig
// ---------------------------------------------------------------------------

const PIG = {
  skin: ["#8a4a5a", "#a65a6e", "#c26a82", "#d87590", "#e88ca3", "#f4a6b8", "#fcc7d2", "#ffe1e8"],
  hoof: ["#4a2832", "#643644", "#8a4a5a"],
  line: "#3a1f2a",
};

function pig(frame) {
  const c = canvas(96, 64);
  const step = stride(frame, 3);
  const b = step.bob;
  const ground = 59;
  groundShadow(c, 46, ground, 36, 4, 7);

  // A few freckled patches of darker skin, and sparse bristles along the back.
  const spots = [[34, 24 + b, 6, 4, 1], [52, 36 + b, 5, 4, 3], [22, 36 + b, 4, 4, 5]];
  const skin = (x, y, v) => {
    let value = v + 0.03;
    if (inBlotch(spots, x, y)) value -= 0.1;
    if (y < 26 + b && noise(x, y - b, 31) > 0.9) value -= 0.08;
    return pick(PIG.skin, value);
  };
  const trotter = (shade) => ({ shade, hoof: 3, hoofTones: PIG.hoof });

  leg(c, 62, 44 + b, 63 + step.farFore.dx, ground - step.farFore.up, 4.6, 3.2, PIG.skin, trotter(-0.16));
  leg(c, 28, 44 + b, 29 + step.farHind.dx, ground - step.farHind.up, 4.6, 3.2, PIG.skin, { ...trotter(-0.16), bend: -1.5 });

  // The curly tail: a loop and a flick.
  const tx = 9;
  const ty = 24 + b;
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const turn = t * Math.PI * 2.6 + 0.4;
    const r = 4.2 - t * 1.2;
    const x = Math.round(tx - t * 3 + Math.cos(turn) * r);
    const y = Math.round(ty - t * 2 + Math.sin(turn) * r);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) c.set(x + dx, y + dy, PIG.skin[Math.sin(turn) < -0.2 ? 5 : Math.sin(turn) < 0.5 ? 4 : 2]);
  }

  // The body: a long round barrel, heavy hams behind and a thick neck into the head.
  const body = [[44, 33, 30, 16], [24, 33, 14, 15.5], [62, 33, 16, 16], [44, 38, 26, 13]];
  volume(c, moved(body, 0, b), skin, { fall: [20 + b, 50 + b, 0.2] });

  leg(c, 56, 46 + b, 56 + step.nearFore.dx, ground - step.nearFore.up, 5, 3.5, PIG.skin, trotter(0.08));
  leg(c, 23, 45 + b, 22 + step.nearHind.dx, ground - step.nearHind.up, 5.6, 3.5, PIG.skin, { ...trotter(0.08), bend: -2 });

  // The head, set a little proud of the shoulders so the jowl shows.
  volume(c, [[75, 32 + b, 12.5, 12.5], [72, 38 + b, 8, 7]], skin, { shade: 0.05, fall: [24 + b, 46 + b, 0.14] });
  // The snout: a short blunt cylinder with a flat disc on the end and two nostrils.
  volume(c, [[82, 35 + b, 89, 36 + b, 7, 5.5]], skin, { shade: 0.02 });
  volume(c, [[90, 36 + b, 3.2, 5.2]], PIG.skin, { shade: 0.2 });
  c.set(90, 34 + b, PIG.skin[0]);
  c.set(90, 35 + b, PIG.skin[0]);
  c.set(91, 37 + b, PIG.skin[0]);
  c.set(91, 38 + b, PIG.skin[0]);
  line(c, 80, 41 + b, 86, 42 + b, PIG.skin[1]);
  eye(c, 80, 28 + b, "#24121a");
  // The far ear behind, the near ear folded forward over the brow.
  volume(c, [[80, 22 + b, 83, 16 + b, 3.6, 1.6]], PIG.skin, { shade: -0.2 });
  volume(c, [[71, 23 + b, 74, 16 + b, 5.4, 2.4], [74, 16 + b, 78, 18 + b, 2.4, 1.4]], PIG.skin, { shade: -0.02 });
  line(c, 72, 23 + b, 74, 18 + b, PIG.skin[2], 2);

  outline(c, PIG.line);
  return c;
}

// ---------------------------------------------------------------------------
// Chicken
// ---------------------------------------------------------------------------

const HEN = {
  plume: ["#8f8268", "#ab9d80", "#c7b996", "#dccfb0", "#ece2c8", "#f8f0dc", "#fffaf0", "#ffffff"],
  red: ["#8a1c2a", "#b52a36", "#e23d44", "#f0625f", "#ff8f86"],
  horn: ["#a65c14", "#c8721c", "#f29a2e", "#ffbe5a"],
  line: "#33262a",
};

/** A feather: a narrow leaf shape from (x, y) out `long` pixels along `turn`, with a dark shaft side and a pale edge. */
function feather(c, x, y, turn, long, wide, tones, shade = 0) {
  const ax = Math.cos(turn);
  const ay = Math.sin(turn);
  for (let dy = -long - 1; dy <= long + 1; dy++) {
    for (let dx = -long - 1; dx <= long + 1; dx++) {
      const along = dx * ax + dy * ay;
      const off = -dx * ay + dy * ax;
      if (along < 0 || along > long) continue;
      const half = (wide / 2) * Math.pow(Math.sin((along / long) * Math.PI * 0.85 + 0.35), 0.8);
      if (Math.abs(off) > half) continue;
      const value = 0.6 + shade - (off / Math.max(1, half)) * 0.2 * (ax < 0 ? -1 : 1) + (along / long) * 0.12 - (Math.abs(off) > half - 0.9 && off * (ax < 0 ? -1 : 1) > 0 ? 0.16 : 0);
      c.set(Math.round(x + dx), Math.round(y + dy), pick(tones, value));
    }
  }
}

function chicken(frame) {
  const c = canvas(56, 56);
  const b = frame === 0 ? 0 : 1;
  const ground = 51;
  groundShadow(c, 26, ground, 16, 3, 11);

  // The legs: thin and scaly, with three toes forward; one steps ahead of the other.
  const shank = (hx, fx, up, tones) => {
    line(c, hx, 42 + b, fx, ground - 2 - up, tones[0], 2);
    line(c, fx, ground - 2 - up, fx + 5, ground - up, tones[1], 2);
    line(c, fx, ground - 1 - up, fx + 3, ground - 1 - up, tones[0], 2);
    line(c, fx, ground - 2 - up, fx - 2, ground - up, tones[0], 1);
  };
  const s = frame === 0 ? 1 : -1;
  shank(29, 30 - s * 3, s < 0 ? 2 : 0, [HEN.horn[0], HEN.horn[1]]);

  // The tail: a fan of stiff feathers standing up behind.
  const tailTurns = [-2.5, -2.2, -1.95, -1.7];
  tailTurns.forEach((turn, i) => feather(c, 13, 30 + b, turn + (frame ? 0.04 : 0), 18 - Math.abs(i - 1.5) * 2, 6.5, HEN.plume, -0.2 + i * 0.05));

  // The body: a plump breast carried forward, tapering back to the tail.
  const body = [[25, 33, 14.5, 11.5], [33, 32, 10.5, 11], [16, 31, 8, 7], [34, 26, 39, 15, 6.5, 5]];
  volume(c, moved(body, 0, b), (x, y, v) => {
    // Breast and back feathers: small overlapping scales, each lit on its upper edge.
    const p = patch(x, y - b, 5, 4, 41);
    return pick(HEN.plume, v * 0.85 + 0.2 - (p.edge < 0.12 ? 0.07 : 0) - p.dy * 0.05);
  });

  // The near leg, in front of the body's underside.
  shank(24, 24 + s * 3, s > 0 ? 2 : 0, [HEN.horn[1], HEN.horn[2]]);
  // Fluffy thigh feathers over the top of the legs.
  volume(c, [[26, 41 + b, 8, 4]], HEN.plume, { shade: 0 });

  // The folded wing: rows of feathers lying back along the side, longest at the bottom.
  volume(c, [[22, 32 + b, 11, 7.5]], HEN.plume, { shade: 0.02 });
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 4 - row; i++) {
      feather(c, 29 - row * 2 - i * 4.4, 29 + row * 3.2 + b, Math.PI - 0.28 - row * 0.07, 10 - row, 4.6, HEN.plume, 0.08 - row * 0.07);
    }
  }

  // The head, with its comb, beak and wattle.
  const hy = b + (frame === 0 ? 0 : 1);
  volume(c, [[40, 13 + hy, 6, 5.8]], HEN.plume, { shade: 0.18 });
  // The comb: three red lobes along the crown.
  volume(c, [[36, 7 + hy, 2.6, 3], [40, 5 + hy, 3, 3.6], [44, 7 + hy, 2.6, 3], [40, 8 + hy, 5, 2]], HEN.red, { shade: 0.2 });
  // The beak, open a crack.
  for (let i = 0; i < 6; i++) {
    for (let dy = 0; dy <= Math.round((5 - i) * 0.5); dy++) c.set(45 + i, 12 + hy + dy, HEN.horn[i < 2 ? 3 : 2]);
    if (i < 4) c.set(45 + i, 15 + hy, HEN.horn[1]);
  }
  volume(c, [[44, 19 + hy, 2.4, 3.4]], HEN.red, { shade: 0.14 });
  eye(c, 41, 11 + hy, "#1a1014");
  c.set(40, 14 + hy, HEN.red[3]);

  outline(c, HEN.line);
  return c;
}

// ---------------------------------------------------------------------------
// Duck
// ---------------------------------------------------------------------------

const DUCK = {
  plume: ["#8d8f8c", "#a9aba4", "#c4c5ba", "#d2d2c2", "#e4e4d8", "#f4f4ea", "#fbfbf5", "#ffffff"],
  bill: ["#a65c14", "#c8721c", "#f29a2e", "#ffb84d", "#ffd27a"],
  line: "#2b2a34",
};

function duck(frame) {
  const c = canvas(64, 48);
  const b = frame === 0 ? 0 : 1;
  const water = 38;

  // The duck floats: its body is cut off at the waterline, and has no legs to show.
  const body = [[26, 30, 20, 10], [38, 30, 11, 10], [14, 27, 9, 6], [5, 19, 14, 25, 1.5, 5], [42, 26, 46, 13, 6.5, 5.2]];
  volume(c, moved(body, 0, b), (x, y, v) => pick(DUCK.plume, v * 0.9 + 0.14 - (y > water - 4 ? (y - water + 4) * 0.035 : 0)), { maxY: water });

  // The folded wing, its long feathers crossing over the tail.
  volume(c, [[23, 27 + b, 13, 6.5]], DUCK.plume, { shade: 0.03, maxY: water });
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 4 - row; i++) feather(c, 32 - row * 2 - i * 5.5, 24.5 + row * 2.8 + b, Math.PI - 0.2 - row * 0.05, 12 - row, 4.4, DUCK.plume, 0.1 - row * 0.07);
  }
  feather(c, 16, 26 + b, Math.PI + 0.45, 11, 4, DUCK.plume, -0.04);

  // The head and the broad flat bill.
  volume(c, [[47, 11 + b, 6.2, 5.8]], DUCK.plume, { shade: 0.18 });
  volume(c, [[52, 12 + b, 59, 13.5 + b, 2.6, 2]], DUCK.bill, { shade: 0.2 });
  line(c, 53, 14 + b, 59, 15 + b, DUCK.bill[0]);
  c.set(55, 11 + b, DUCK.bill[0]);
  eye(c, 48, 9 + b, "#14121a");

  outline(c, DUCK.line);

  // The water: the outline is wiped off along the waterline, where bright
  // ripples spread out from the breast and trail behind. They widen from one
  // frame to the next.
  for (let x = 0; x < 64; x++) for (let y = water + 1; y < 48; y++) if (c.get(x, y) === DUCK.line) c.set(x, y, "");
  const ripple = (x0, x1, y, colour) => {
    for (let x = x0; x <= x1; x++) c.set(x, y, colour);
  };
  const g = frame === 0 ? 0 : 2;
  ripple(4 - g, 50 + g, water + 1, "#ffffff90");
  ripple(8, 22, water, "#ffffffc0");
  ripple(36, 46, water, "#ffffffc0");
  ripple(1 + g, 12 + g, water + 3, "#ffffff60");
  ripple(18 - g, 40 - g, water + 3, "#ffffff60");
  ripple(46 + g, 56 + g, water + 3, "#ffffff60");
  ripple(10 - g, 26, water + 5, "#ffffff40");
  ripple(34, 48 + g, water + 5, "#ffffff40");
  return c;
}

// ---------------------------------------------------------------------------
// Dog
// ---------------------------------------------------------------------------

const DOG = {
  coat: ["#4a2f1a", "#5e3d22", "#75502c", "#8d5f36", "#a67242", "#b9824f", "#d6a06a", "#e8bc88"],
  cream: ["#8f7a52", "#b09a6c", "#ccb88a", "#e0cda0", "#f1dfb6", "#faefd2", "#fff8e6"],
  red: ["#8a2a2a", "#c8433b", "#e23d44", "#f26a62"],
  line: "#2e1f1c",
};

function dog(frame) {
  const c = canvas(88, 64);
  const step = stride(frame, 4);
  const b = step.bob;
  const ground = 59;
  groundShadow(c, 42, ground, 30, 3, 13);

  // The coat: brown, with a darker saddle over the back and cream on the
  // belly, chest and the lower legs.
  const saddle = [[36, 25 + b, 13, 6, 2]];
  const coat = (x, y, v) => {
    const fur = 0;
    // The cream runs along the belly and sweeps up over the chest to the throat.
    if (y - b > 41 || ((x - 63) / 6.5) ** 2 + ((y - b - 39) / 9) ** 2 < 1) return pick(DOG.cream, v + 0.14);
    if (inBlotch(saddle, x, y)) return pick(DOG.coat, v * 0.8 - 0.02 + fur);
    return pick(DOG.coat, v + 0.1 + fur);
  };
  const paw = (fy) => (x, y, v) => (y > fy - 9 ? pick(DOG.cream, v + 0.12) : pick(DOG.coat, v + 0.08));
  const limbOf = (hx, hy, fx, fy, r0, r1, shade, bend) => {
    const kx = (hx + fx) / 2 + bend;
    const ky = (hy + fy) / 2;
    volume(c, [[hx, hy, kx, ky, r0, (r0 + r1) / 2], [kx, ky, fx, fy - r1 + 1.5, (r0 + r1) / 2, r1], [fx + 1.5, fy - 1.5, 4, 2.6]], paw(fy), { shade, maxY: fy });
  };

  limbOf(57, 42 + b, 58 + step.farFore.dx, ground - step.farFore.up, 4, 2.6, -0.2, 0);
  limbOf(26, 42 + b, 27 + step.farHind.dx, ground - step.farHind.up, 4.4, 2.6, -0.2, -2.5);

  // The tail, held up and curling forward, wagging between the frames.
  const wag = frame === 0 ? 0 : 3;
  volume(c, [[15, 27 + b, 9 + wag * 0.3, 17 + b, 3.6, 3], [9 + wag * 0.3, 17 + b, 12 + wag, 8 + b, 3, 1.6]], (x, y, v) => (y < 13 + b ? pick(DOG.cream, v + 0.1) : pick(DOG.coat, v + 0.1)));

  // The body: a deep chest, a tucked-up waist and lean hindquarters.
  const body = [[57, 34, 12, 12], [28, 32, 56, 34, 9, 11.5], [24, 33, 11, 11], [60, 30, 66, 21, 8.5, 7]];
  volume(c, moved(body, 0, b), coat, { fall: [22 + b, 46 + b, 0.14] });

  limbOf(52, 43 + b, 52 + step.nearFore.dx, ground - step.nearFore.up, 4.4, 2.9, 0.06, 0);
  limbOf(22, 42 + b, 21 + step.nearHind.dx, ground - step.nearHind.up, 5.4, 2.9, 0.06, -3);

  // The head: a domed skull, a blunt muzzle with a pale underside and a wet black nose.
  const hy = b + (frame === 0 ? 0 : 1);
  const head = [[68, 18, 8.5, 8], [72, 21, 81, 23, 5.6, 4.2]];
  volume(c, moved(head, 0, hy), (x, y, v) => (y - hy > 22 + (x < 71 ? (71 - x) * 1.5 : 0) ? pick(DOG.cream, v + 0.12) : pick(DOG.coat, v + 0.12)));
  volume(c, [[84, 21 + hy, 2.4, 2.4]], ["#15101a", "#241c26", "#3a303c", "#6a6070"], { shade: 0.1 });
  line(c, 76, 26 + hy, 82, 26 + hy, DOG.coat[0]);
  eye(c, 72, 16 + hy, "#170f10");
  c.set(72, 14 + hy, DOG.coat[2]);
  c.set(73, 14 + hy, DOG.coat[2]);
  // The ear: a dark flap folded over and hanging beside the cheek.
  volume(c, [[63, 12 + hy, 61, 22 + hy, 4.2, 2.6]], DOG.coat, { shade: -0.14 });

  // A red collar with a brass tag.
  line(c, 59, 23 + b, 66, 31 + b, DOG.red[1], 3, -1.5);
  line(c, 59, 22 + b, 66, 30 + b, DOG.red[3], 1, -1.5);
  c.set(66, 33 + b, "#f0c040");
  c.set(67, 33 + b, "#f0c040");
  c.set(66, 34 + b, "#c8921f");
  c.set(67, 34 + b, "#f0c040");

  outline(c, DOG.line);
  return c;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

const ANIMALS = { cow, sheep, pig, chicken, duck, dog };

const out = {};
for (const [key, paint] of Object.entries(ANIMALS)) out[key] = { frames: [paint(0), paint(1)] };
writePictures(out);
