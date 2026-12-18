// Paints the trees and writes them as PNG files in src/art/pictures/.
//
//   node scripts/make-trees.mjs
//
// The trees are drawn at four times the village's pixel grid (RES below): a
// tree that stands 48 by 64 village pixels is painted 192 by 256.
//
// Each tree is built in the order a real one is seen, from the back forward:
//   1. the soft shadow it casts on the ground;
//   2. the far side of the crown: clusters of leaves in shade;
//   3. the trunk, with roots, plates of bark and cracks between them, and
//      the limbs and twigs that fork out of it;
//   4. the near side of the crown: clusters of leaves in the light, each
//      made of single leaves, each casting shade on what lies under it;
//   5. fruit, then a last few clusters in front of everything;
//   6. a thin dark edge, and grass at the foot.
// Gaps between clusters show the shaded leaves and the limbs behind them,
// and at the rim of the crown, the sky.
//
// One picture is kept for each tree. The app makes the two swaying frames
// itself by pushing the upper rows sideways (see `sway`).
//
// To change a tree, change its recipe at the bottom and run the script again.

import { GRASS, SHADOW, barkTone, canvas, clamp, clustersOn, foliage, fruit, grass, groundShadow, limb, lit, mix, noise, outline, patch, writePictures } from "./lib/paint.mjs";

/**
 * A trunk from its foot at `base` up to `top`: thick at the foot where it
 * spreads into roots, narrowing upward, with a slight bend, and darker near
 * the top where the crown shades it.
 */
function trunk(c, o) {
  const { cx, base, top, width, bark, seed, bend = 0, lean = 0, taper = 0.36, shade = 34, moss = null } = o;
  const height = base - top;
  const middle = (up) => cx + lean * up + bend * Math.sin(up * Math.PI);
  // Roots first, running out along the ground from under the trunk.
  for (const [dx, dy, w] of o.roots ?? []) {
    limb(c, cx + Math.sign(dx) * width * 0.2, base - 5, cx + dx, base + dy, w, 2, bark, seed + 7, { bend: Math.sign(dx) * -2.5, dark: 0.5 });
  }
  for (let y = top; y <= base; y++) {
    const up = (base - y) / height; // 0 at the foot, 1 at the top
    const flare = up < 0.15 ? Math.pow((0.15 - up) / 0.15, 1.7) * width * 0.62 : 0;
    const fork = up > 0.86 ? (up - 0.86) * width * 1.1 : 0;
    const half = (width * (1 - taper * up)) / 2 + flare + fork;
    const mid = middle(up);
    const left = Math.round(mid - half);
    const right = Math.round(mid + half) - 1;
    for (let x = left; x <= right; x++) {
      const across = (x - left) / Math.max(1, right - left);
      // The foot dips between the roots.
      if (base - y < Math.abs(Math.sin(across * Math.PI * 3.5 + 0.4)) * 4.5 - 0.8) continue;
      // Bark follows the trunk as it bends.
      let tone = barkTone(Math.round(x - (mid - cx)), y, across, seed);
      // The folds where the roots leave the trunk.
      if (up < 0.13 && Math.abs(Math.sin(across * Math.PI * 3.5 + 0.4)) > 0.9) tone -= 1.6;
      if (y - top < shade) tone -= y - top < shade * 0.45 ? 2.2 : 1.1; // in the crown's shade
      let colour = bark[clamp(Math.round(tone), 0, bark.length - 1)];
      if (moss && across < 0.55 && up > moss.from && up < moss.to) {
        const m = patch(x, y, 9, 8, seed + 60);
        if (m.rand > 0.52 && m.edge > 0.16) colour = moss.tones[clamp(Math.round(1.3 - across * 2 + (noise(x, y, seed + 61) - 0.5) * 1.6), 0, moss.tones.length - 1)];
      }
      c.set(x, y, colour);
    }
  }
  for (const [kx, ky] of o.knots ?? []) {
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const d = (dx * dx) / 16 + (dy * dy) / 36;
        if (d <= 0.32) c.set(kx + dx, ky + dy, bark[0]);
        else if (d <= 0.62) c.set(kx + dx, ky + dy, bark[1]);
        else if (d <= 1) c.set(kx + dx, ky + dy, bark[dx * 0.6 + dy < 0 ? 5 : 2]);
      }
    }
  }
  return middle;
}

// ---------------------------------------------------------------------------
// The kinds of tree
// ---------------------------------------------------------------------------

/** A broad-leaved tree: oak, maple, apple, orange. */
function broadleaf(r) {
  const c = canvas(r.w, r.h);
  const cx = r.w / 2;
  const top = Math.min(...r.masses.map(([, y, m]) => y - m));
  const bottom = Math.max(...r.masses.map(([, y, m]) => y + m));
  const span = { top, bottom };
  groundShadow(c, Math.round(cx) + 5, r.base + 2, r.shadow, Math.round(r.shadow * 0.2), r.seed);

  // The far side of the crown, in shade.
  foliage(c, clustersOn(r.masses, r.seed + 100, { per: r.dense * 1.25, size: [r.cluster[0] * 1.25, r.cluster[1] * 1.3] }), r.leaves, { seed: r.seed + 100, shift: -0.2, gloom: 0.16, leaf: r.leaf, ...span });

  // The trunk, then limbs reaching into the crown, each with a few twigs.
  const middle = trunk(c, { cx, base: r.base, top: r.fork - 4, width: r.trunkWidth, bark: r.bark, seed: r.seed, bend: r.bend, roots: r.roots, knots: r.knots, moss: r.moss });
  const forkX = middle(1);
  r.limbs.forEach(([tx, ty, wide], i) => {
    const from = [forkX + (tx - forkX) * 0.12, r.fork + 6];
    limb(c, from[0], from[1], tx, ty, wide, 2.4, r.bark, r.seed + i, { bend: (tx < forkX ? 1 : -1) * 5, dark: 1.3, within: i > 2 });
    for (let k = 0; k < 4; k++) {
      const t = 0.35 + noise(k, i, r.seed + 80) * 0.6;
      const sx = mix(from[0], tx, t);
      const sy = mix(from[1], ty, t);
      const turn = (noise(k, i, r.seed + 81) - 0.5) * 2.4 - Math.PI / 2 + (tx < forkX ? -0.5 : 0.5);
      const far = 12 + noise(k, i, r.seed + 82) * 16;
      limb(c, sx, sy, sx + Math.cos(turn) * far, sy + Math.sin(turn) * far, 2.6, 1.2, r.bark, r.seed + i * 9 + k, { dark: 1.8, within: true });
    }
  });

  // The near side of the crown, in the light.
  foliage(c, clustersOn(r.masses, r.seed + 200, { per: r.dense, size: r.cluster }), r.leaves, { seed: r.seed + 200, gloom: 0.2, leaf: r.leaf, ...span });
  // A last few clusters in front of everything, low and in the middle.
  foliage(c, clustersOn(r.masses.slice(-r.front), r.seed + 300, { per: r.dense * 2.3, size: [r.cluster[0] * 0.8, r.cluster[1] * 0.85] }), r.leaves, { seed: r.seed + 300, shift: 0.05, gloom: 0.2, leaf: r.leaf, ...span });
  for (const [fx, fy] of r.fruit ?? []) fruit(c, fx, fy, r.fruitSize, r.fruitTones, r.bark[1], r.leaves[r.leaves.length - 3]);

  outline(c, r.outline);
  grass(c, cx, r.base, r.trunkWidth * 1.5, r.seed);
  // Fallen leaves lie on the ground under the tree.
  for (let i = 0; i < (r.fallen ?? 0); i++) {
    const lx = Math.round(cx + (noise(i, 1, r.seed + 90) - 0.5) * r.shadow * 2.1);
    const ly = r.base + 1 + Math.round(noise(i, 2, r.seed + 90) * 9);
    const tone = r.leaves[4 + Math.floor(noise(i, 3, r.seed + 90) * 5)];
    for (const [dx, dy] of [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1], [3, 1]]) c.set(lx + dx, ly + dy, dy ? r.leaves[3] : tone);
  }
  return c;
}

/**
 * A pine: a straight trunk with whorls of boughs, each bough sloping down
 * and away, clothed in sprays of needles. Higher boughs hang over lower
 * ones and shade them, which is what gives a pine its tiers.
 */
function pine(r) {
  const c = canvas(r.w, r.h);
  const cx = r.w / 2;
  const span = { top: r.top, bottom: r.skirt };
  groundShadow(c, Math.round(cx) + 4, r.base + 2, r.shadow, Math.round(r.shadow * 0.2), r.seed);
  // How far the boughs reach at a height: a cone, coming to a point.
  const reachAt = (y) => 2 + Math.pow((y - r.top) / (r.skirt - r.top), 0.95) * r.spread;
  const sprays = { back: [], front: [] };
  for (let w = 0; w < r.whorls; w++) {
    const wy = mix(r.top + 14, r.skirt - 8, Math.pow(w / (r.whorls - 1), 1.05));
    const reach = reachAt(wy);
    const boughs = 4 + Math.round(reach / 6);
    for (let b = 0; b < boughs; b++) {
      // Where round the trunk the bough points: -1 hard left, 1 hard right, 0 straight at us.
      const way = clamp(((b + 0.5) / boughs) * 2 - 1 + (noise(b, w, r.seed + 1) - 0.5) * 0.3, -1, 1);
      const behind = noise(b, w, r.seed + 2) < 0.4;
      const far = reach * (0.8 + noise(b, w, r.seed + 3) * 0.26);
      const from = wy + (noise(b, w, r.seed + 6) - 0.5) * 9; // boughs of a whorl do not all leave at one height
      const pieces = Math.max(2, Math.round((Math.abs(way) * far) / 5) + 1);
      for (let p = 0; p < pieces; p++) {
        const t = (p + 1) / pieces;
        const out = way * far * t;
        // A bough sags along its length; one pointing at us hangs down in front of the trunk.
        const sag = Math.abs(out) * 0.5 + (1 - Math.abs(way)) * t * reach * 0.34 - Math.pow(t, 3) * 2.5;
        const rx = mix(6.8, 4.2, t) * (0.85 + noise(p, b + w * 20, r.seed + 4) * 0.35);
        // Brightest out at the tips on the left; dark in near the trunk.
        const form = clamp(0.34 + t * 0.4 - way * 0.2 + (noise(p, b + w * 20, r.seed + 5) - 0.5) * 0.16, 0, 1);
        (behind ? sprays.back : sprays.front).push({ x: cx + out, y: from + sag + 3, rx, ry: rx * 0.88, form, id: w * 400 + b * 20 + p, lobes: 6 });
      }
    }
  }
  const look = { order: "up", leaf: [3, 5], needles: true, cast: 8, ...span };
  foliage(c, sprays.back, r.leaves, { ...look, seed: r.seed + 100, shift: -0.1, gloom: 0.08 });
  trunk(c, { cx, base: r.base, top: r.top + 10, width: r.trunkWidth, bark: r.bark, seed: r.seed, taper: 0.82, shade: 0, roots: r.roots });
  foliage(c, sprays.front, r.leaves, { ...look, seed: r.seed + 200, shift: 0.1, gloom: 0.08 });
  // The leader: the single shoot at the very top.
  foliage(c, [{ x: cx, y: r.top + 8, rx: 2.6, ry: 8, form: 0.8, id: 9999, lobes: 5 }, { x: cx, y: r.top + 15, rx: 4, ry: 6, form: 0.7, id: 9998, lobes: 5 }], r.leaves, { ...look, seed: r.seed + 300, shift: 0.1 });
  // Cones hang under the boughs.
  for (const [px, py] of r.cones) {
    for (let dy = 0; dy < 7; dy++) {
      const wide = dy === 0 || dy === 6 ? 0 : 1;
      for (let dx = -wide; dx <= wide; dx++) c.set(px + dx, py + dy, r.coneTones[dx < 0 ? 2 : dx === 0 ? 1 : 0]);
    }
  }
  outline(c, r.outline);
  grass(c, cx, r.base, r.trunkWidth * 1.6, r.seed);
  return c;
}

/**
 * A willow: a thick leaning trunk, limbs arching up and out, a crown of
 * leaves over them, and from it long thin shoots hanging almost to the
 * ground, each with narrow leaves down both sides.
 */
function willow(r) {
  const c = canvas(r.w, r.h);
  const cx = r.w / 2;
  const top = Math.min(...r.masses.map(([, y, m]) => y - m));
  const bottom = Math.max(...r.masses.map(([, y, m]) => y + m));
  const span = { top, bottom };
  const last = r.leaves.length - 1;
  groundShadow(c, Math.round(cx) + 5, r.base + 2, r.shadow, Math.round(r.shadow * 0.2), r.seed);

  /** One hanging shoot from (x, y), `long` pixels, `tone` its brightness from 0 to 1. */
  const shoot = (x, y, long, tone, id) => {
    const drift = ((x - cx) / (r.w / 2)) * 7 + (noise(id, 1, r.seed + 3) - 0.5) * 5;
    const phase = noise(id, 2, r.seed + 3) * 6;
    for (let k = 0; k < long; k++) {
      const t = k / long;
      const sx = Math.round(x + drift * t * t + Math.sin(t * 4 + phase) * 1.6);
      const sy = Math.round(y + k);
      if (sy > r.base - 4) break;
      // Brighter towards the tip, where it hangs clear of the crown.
      const value = tone + t * 0.16 - (k < 10 ? 0.16 : 0);
      const stem = r.leaves[clamp(Math.floor((value - 0.12) * (last + 1)), 0, last)];
      c.set(sx, sy, stem);
      // A narrow leaf every few pixels, on one side then the other, slanting down.
      const side = Math.floor(k / 3) % 2 === 0 ? -1 : 1;
      if (k % 3 === 0 && k < long - 2) {
        const leafTone = r.leaves[clamp(Math.floor((value + (side < 0 ? 0.12 : -0.04)) * (last + 1)), 0, last)];
        c.set(sx + side, sy + 1, leafTone);
        c.set(sx + side * 2, sy + 2, leafTone);
        if (noise(id, k, r.seed + 4) > 0.4) c.set(sx + side * 2, sy + 3, leafTone);
      }
    }
  };
  /** Shoots hanging from under the crown. `near` picks the brighter ones in front. */
  const curtain = (count, near) => {
    for (let i = 0; i < count; i++) {
      const id = i + (near ? 1000 : 0);
      const x = cx + (noise(id, 5, r.seed) * 2 - 1) * r.reach;
      const away = Math.abs(x - cx) / r.reach;
      // Hung from the underside of the dome, a little way up inside it.
      const y = r.domeFoot - Math.sqrt(Math.max(0, 1 - away * away)) * r.domeDrop - noise(id, 6, r.seed) * 12;
      // In front, most shoots keep clear of the middle, so the trunk shows.
      if (near && away < 0.22 && noise(id, 7, r.seed) > 0.25) continue;
      const long = mix(r.hang[0], r.hang[1], Math.pow(away, 0.6)) + (noise(id, 8, r.seed) - 0.5) * 34;
      const tone = (near ? 0.5 : 0.24) + noise(id, 9, r.seed) * 0.26 - ((x - cx) / r.reach) * 0.1;
      shoot(x, y, long, tone, id);
    }
  };

  curtain(r.shoots, false);
  foliage(c, clustersOn(r.masses, r.seed + 100, { per: r.dense * 1.25, size: [r.cluster[0] * 1.25, r.cluster[1] * 1.3] }), r.leaves, { seed: r.seed + 100, shift: -0.2, gloom: 0.14, leaf: r.leaf, ...span });
  const middle = trunk(c, { cx: cx - 6, base: r.base, top: r.fork - 4, width: r.trunkWidth, bark: r.bark, seed: r.seed, lean: 12, bend: -4, taper: 0.3, roots: r.roots, knots: r.knots, moss: r.moss, shade: 40 });
  const forkX = middle(1);
  r.limbs.forEach(([tx, ty, wide], i) => limb(c, forkX + (tx - forkX) * 0.1, r.fork + 8, tx, ty, wide, 2.6, r.bark, r.seed + i, { bend: (tx < forkX ? 1 : -1) * 9, dark: 1.2 }));
  curtain(Math.round(r.shoots * 0.8), true);
  foliage(c, clustersOn(r.masses, r.seed + 200, { per: r.dense, size: r.cluster }), r.leaves, { seed: r.seed + 200, gloom: 0.16, leaf: r.leaf, ...span });
  outline(c, r.outline);
  grass(c, cx, r.base, r.trunkWidth * 1.5, r.seed);
  return c;
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------
// Positions are in picture pixels: four to each village pixel. Colours run
// from deep shade (cool) to full light (warm).

const BARK = ["#24160f", "#372116", "#4b2e1d", "#623e27", "#7b5232", "#966a40", "#b28654"];
const GREY_BARK = ["#241d17", "#362c22", "#4a3d2f", "#60513d", "#79674d", "#948162", "#b19e7d"];
const RED_BARK = ["#27130d", "#3b1d13", "#52291b", "#6b3824", "#864a2e", "#a1613a", "#bc7e4c"];
const MOSS = ["#3f6a2c", "#5c8a3a", "#84ad4e"];

/** Masses given at half size, [x, y, radius], doubled. */
const twice = (list) => list.map((m) => m.map((v) => v * 2));

const TREES = {
  "tree-oak": {
    paint: broadleaf, w: 192, h: 256, base: 238, shadow: 62, seed: 11,
    fork: 150, trunkWidth: 30, bend: 3, bark: BARK,
    roots: [[-34, 5, 9], [33, 6, 9], [-15, 9, 8], [16, 10, 8]],
    knots: [[93, 200]], moss: { from: 0.06, to: 0.5, tones: MOSS },
    limbs: [[52, 104, 10], [140, 104, 10], [96, 84, 9], [34, 128, 8], [158, 126, 8]],
    leaves: ["#0f2a24", "#153a2b", "#1c4c32", "#25603a", "#317542", "#40894a", "#55a052", "#70b65c", "#93cb6c", "#bce086"],
    outline: "#0b1d19", dense: 250, cluster: [9, 14], leaf: [5, 4], front: 5,
    masses: twice([
      [48, 25, 17], [31, 29, 15], [65, 29, 15], [48, 40, 19],
      [21, 46, 13], [75, 46, 13], [34, 50, 15], [62, 50, 15],
      [20, 60, 11], [76, 60, 11], [29, 66, 13], [67, 66, 13], [48, 62, 15],
    ]),
  },
  "tree-maple": {
    paint: broadleaf, w: 192, h: 256, base: 238, shadow: 58, seed: 23,
    fork: 154, trunkWidth: 26, bend: -3, bark: GREY_BARK,
    roots: [[-30, 5, 8], [30, 6, 8], [-13, 9, 7], [14, 10, 7]],
    knots: [[99, 206]],
    limbs: [[56, 108, 9], [136, 108, 9], [96, 82, 8], [40, 128, 7], [152, 128, 7]],
    leaves: ["#4a1612", "#662015", "#862c18", "#a63d1c", "#c45222", "#dd6d2a", "#ee8c34", "#f8ab45", "#fdc95f", "#ffe58a"],
    outline: "#34100c", dense: 240, cluster: [9, 13], leaf: [5, 5], front: 5, fallen: 16,
    // Taller and more pointed than the oak.
    masses: twice([
      [48, 19, 13], [37, 27, 13], [59, 27, 13], [48, 35, 17],
      [26, 41, 13], [70, 41, 13], [36, 48, 15], [60, 48, 15],
      [21, 56, 11], [75, 56, 11], [29, 66, 13], [67, 66, 13], [48, 62, 15],
    ]),
  },
  "tree-apple": {
    paint: broadleaf, w: 192, h: 256, base: 238, shadow: 62, seed: 37,
    fork: 154, trunkWidth: 26, bend: 4, bark: BARK,
    roots: [[-31, 5, 8], [31, 6, 8], [-14, 9, 7], [15, 10, 7]],
    knots: [[90, 204]],
    limbs: [[50, 112, 9], [142, 112, 9], [96, 90, 8], [38, 134, 7], [154, 134, 7]],
    leaves: ["#12301f", "#1a4126", "#24552e", "#316b37", "#418240", "#56994a", "#70b055", "#8ec663", "#b0da78", "#d2ec98"],
    outline: "#0c2016", dense: 250, cluster: [9, 14], leaf: [5, 4], front: 3,
    masses: twice([
      [48, 27, 17], [29, 33, 15], [67, 33, 15], [48, 42, 19],
      [21, 50, 13], [75, 50, 13], [34, 54, 15], [62, 54, 15],
      [23, 66, 13], [73, 66, 13], [48, 66, 15],
    ]),
    fruit: [[44, 50], [108, 34], [142, 72], [26, 96], [78, 84], [118, 110], [52, 128], [156, 118], [90, 138], [126, 62], [66, 66], [140, 140], [34, 136]],
    fruitSize: 5, fruitTones: ["#6e1220", "#b3262e", "#dc3f3c", "#f46a58", "#ffc2b0"],
  },
  "tree-fruit": {
    paint: broadleaf, w: 128, h: 192, base: 174, shadow: 40, seed: 51,
    fork: 114, trunkWidth: 17, bend: -2, bark: BARK,
    roots: [[-20, 4, 6], [20, 5, 6], [-9, 7, 5], [9, 8, 5]],
    limbs: [[40, 86, 6], [88, 86, 6], [64, 70, 5]],
    leaves: ["#0b2724", "#10362c", "#164836", "#1e5c41", "#28714c", "#368757", "#4c9e64", "#69b575", "#8ccb8b", "#b4e0a6"],
    outline: "#081b19", dense: 200, cluster: [8, 12], leaf: [5, 4], front: 3,
    masses: twice([
      [32, 19, 13], [21, 25, 11], [43, 25, 11], [32, 30, 13],
      [16, 36, 9], [48, 36, 9], [23, 42, 11], [41, 42, 11], [32, 46, 11],
    ]),
    fruit: [[34, 36], [78, 28], [96, 62], [24, 70], [56, 66], [74, 90], [40, 94], [92, 88], [62, 46], [50, 80]],
    fruitSize: 4, fruitTones: ["#9c450b", "#d8711a", "#f39324", "#ffb84a", "#ffe4a6"],
  },
  "tree-pine": {
    paint: pine, w: 128, h: 224, base: 206, top: 6, skirt: 182, spread: 50, whorls: 16, shadow: 40, seed: 67,
    trunkWidth: 15, bark: RED_BARK,
    roots: [[-17, 4, 5], [17, 5, 5], [-7, 7, 4], [8, 7, 4]],
    leaves: ["#071f22", "#0b2c2c", "#103b37", "#164b42", "#1d5c4d", "#267058", "#338565", "#479a74", "#65b088", "#8dc8a2"],
    outline: "#051618",
    cones: [[54, 66], [76, 92], [42, 112], [84, 132], [58, 150], [32, 158], [94, 164], [68, 116]],
    coneTones: ["#3f2010", "#673a1c", "#93602f"],
  },
  "tree-willow": {
    paint: willow, w: 192, h: 256, base: 238, shadow: 62, seed: 83,
    fork: 104, trunkWidth: 30, bark: GREY_BARK,
    roots: [[-34, 5, 9], [32, 6, 9], [-15, 9, 8], [15, 10, 8]],
    knots: [[96, 186]], moss: { from: 0.05, to: 0.42, tones: MOSS },
    limbs: [[54, 64, 10], [146, 62, 10], [100, 50, 9], [34, 80, 7], [164, 78, 7]],
    leaves: ["#20331a", "#2b4520", "#395a27", "#4a702e", "#5e8736", "#759d40", "#8eb44d", "#a9c95f", "#c4dc78", "#deec9a"],
    outline: "#162412", dense: 230, cluster: [9, 13], leaf: [6, 3], shoots: 110,
    masses: twice([
      [48, 21, 15], [31, 27, 13], [65, 27, 13], [48, 32, 17],
      [22, 36, 11], [74, 36, 11], [33, 40, 13], [63, 40, 13], [48, 42, 13],
    ]),
    domeFoot: 96, domeDrop: 26, reach: 80, hang: [84, 128],
  },
};

// ---------------------------------------------------------------------------
// Write the files
// ---------------------------------------------------------------------------

const out = {};
for (const [key, recipe] of Object.entries(TREES)) {
  // The app leans the rows above `still` to make the tree sway: the crown moves, the foot does not.
  const still = Math.round(recipe.base - (recipe.base - (recipe.fork ?? recipe.skirt)) * 0.45);
  out[key] = { frames: [recipe.paint(recipe)], sway: { lean: 6, still } };
}
writePictures(out);
