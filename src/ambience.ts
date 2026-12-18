// The feel of the village from hour to hour: the weather, the colour of the
// light, and the small living things that come and go with them.
//
// Each village day gets its own weather from its number (clear, cloudy, a
// spell of rain, or fog), so it is the same however often the day is drawn.
// Over the sprites go, in order: butterflies and birds by day, the shadows of
// clouds drifting over the ground, a colour grade for the hour (pink at dawn,
// gold in the late afternoon, blue at dusk), and after the night's darkness,
// lamplight that flickers, a soft dark rim round the view, mist and rain.
//
// Everything here is drawn in village pixels, and only what is in view.

import { clamp, hash } from "./util.ts";

export type Weather = "clear" | "cloudy" | "rain" | "fog";

/** The weather at one moment: what kind of day it is, and how much of each thing there is (0 to 1). */
export type Sky = { weather: Weather; rain: number; cloud: number; mist: number };

/** The part of the village in view, in village pixels. */
export type View = { x0: number; y0: number; x1: number; y1: number };

export type Point = { x: number; y: number };
export type Light = { x: number; y: number; r: number };

/** The weather on village day `day` at `hour`. */
export function skyAt(day: number, hour: number): Sky {
  const pick = hash(day * 7.31 + 3.7);
  const weather: Weather = pick < 0.5 ? "clear" : pick < 0.72 ? "cloudy" : pick < 0.88 ? "rain" : "fog";
  let rain = 0;
  let cloud = weather === "clear" ? 0.25 : weather === "cloudy" ? 0.75 : 0.45;
  if (weather === "rain") {
    // A spell of rain of a few hours, coming on and easing off over most of an hour.
    const start = 2 + hash(day * 3.3 + 1) * 15;
    const end = start + 3 + hash(day * 5.1 + 2) * 6;
    rain = clamp(Math.min(hour - start, end - hour) / 0.75, 0, 1);
    cloud = 0.5 + rain * 0.5;
  }
  // Mist lies over the village early in the morning, thick on a foggy day.
  const morning = clamp(1 - Math.abs(hour - 6.5) / 2.5, 0, 1);
  const mist = weather === "fog" ? clamp(0.45 + morning * 0.55 - clamp((hour - 11) / 5, 0, 1) * 0.35, 0, 1) : morning * 0.3;
  return { weather, rain, cloud, mist };
}

/** A small symbol for the weather, for the clock button. */
export function skySymbol(sky: Sky, night: boolean): string {
  if (sky.rain > 0.2) return "☂";
  if (sky.weather === "fog" && sky.mist > 0.3) return "≋";
  if (night) return "☾";
  return sky.weather === "cloudy" ? "☁" : "☀";
}

/**
 * The colour laid over the village at each hour, blended in with "soft-light":
 * [hour, red, green, blue, strength]. Between two hours it is mixed. Night
 * itself is the separate darkness the scene draws; this only colours it.
 */
const GRADE: [number, number, number, number, number][] = [
  [0, 90, 100, 200, 0.35],
  [4.5, 90, 100, 200, 0.35],
  [5.75, 255, 130, 170, 0.6], // dawn
  [7, 255, 190, 130, 0.42],
  [9, 255, 244, 220, 0.12],
  [12, 255, 255, 255, 0],
  [15, 255, 230, 180, 0.18],
  [17.5, 255, 150, 60, 0.7], // the golden hour
  [19, 214, 100, 150, 0.6], // dusk
  [20.5, 80, 90, 210, 0.45], // the blue hour
  [24, 90, 100, 200, 0.35],
];

function gradeAt(hour: number): [number, number, number, number] {
  let i = 0;
  while (i < GRADE.length - 2 && GRADE[i + 1][0] <= hour) i++;
  const [h0, r0, g0, b0, a0] = GRADE[i];
  const [h1, r1, g1, b1, a1] = GRADE[i + 1];
  const t = clamp((hour - h0) / (h1 - h0), 0, 1);
  const s = t * t * (3 - 2 * t);
  return [r0 + (r1 - r0) * s, g0 + (g1 - g0) * s, b0 + (b1 - b0) * s, a0 + (a1 - a0) * s];
}

/** A canvas of w by h with something painted on it once. */
function picture(w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  paint(canvas.getContext("2d")!);
  return canvas;
}

/** A soft round blob of `colour`, strongest in the middle. */
function blob(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, colour: string) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, colour);
  g.addColorStop(1, colour.replace(/[\d.]+\)$/, "0)"));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

const BUTTERFLIES = ["#ffffff", "#fff3a0", "#ffd27a", "#9cc8ff", "#f7a8d0"];

export class Ambience {
  /** The shadow of one cloud: a few soft blobs run together. */
  private cloud = picture(160, 96, (ctx) => {
    for (const [x, y, r] of [[48, 54, 38], [82, 44, 44], [116, 56, 36], [70, 66, 30], [100, 68, 28]]) blob(ctx, x, y, r, "rgba(20, 30, 60, 0.55)");
  });
  /** One drift of mist. */
  private mist = picture(320, 64, (ctx) => {
    // Low and wide: many faint blobs in a band, thinner at the ends.
    for (let i = 0; i < 14; i++) {
      const x = 40 + i * 18 + Math.sin(i * 2.1) * 8;
      const r = 22 + Math.sin(i * 1.3 + 1) * 6 - Math.abs(i - 6.5) * 1.2;
      blob(ctx, x, 32 + Math.sin(i * 1.7) * 5, r, "rgba(236, 242, 248, 0.22)");
    }
  });
  /** Warm light round a lamp, a window or a fire. */
  private glow = picture(64, 64, (ctx) => blob(ctx, 32, 32, 32, "rgba(255, 190, 110, 1)"));
  /** Darker towards the rim, for the edge of the view at night. */
  private rim = picture(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 34, 64, 64, 92);
    g.addColorStop(0, "rgba(8, 10, 40, 0)");
    g.addColorStop(1, "rgba(8, 10, 40, 1)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  });
  /** Where butterflies keep to: flowers and bushes. */
  private flowers: Point[] = [];

  setFlowers(points: Point[]) {
    this.flowers = points;
  }

  /** Butterflies round the flowers and, now and then, birds crossing the view. By day, when it is not raining. */
  drawLife(ctx: CanvasRenderingContext2D, v: View, now: number, sky: Sky, dark: number) {
    if (dark > 0.4 || sky.rain > 0.2) return;
    let shown = 0;
    for (let i = 0; i < this.flowers.length && shown < 30; i++) {
      // Only some flowers have a butterfly, and not all day.
      if (hash(i * 3.7) > 0.3) continue;
      const f = this.flowers[i];
      if (f.x < v.x0 - 20 || f.x > v.x1 + 20 || f.y < v.y0 - 20 || f.y > v.y1 + 20) continue;
      shown++;
      const x = Math.round(f.x + Math.sin(now / 1300 + i) * 10 + Math.sin(now / 530 + i * 2) * 4);
      const y = Math.round(f.y - 12 + Math.cos(now / 1700 + i) * 6 + Math.sin(now / 410 + i) * 2);
      const colour = BUTTERFLIES[i % BUTTERFLIES.length];
      ctx.fillStyle = "#3a2a2a";
      ctx.fillRect(x, y, 1, 2);
      ctx.fillStyle = colour;
      if (Math.floor(now / 120 + i) % 2) {
        ctx.fillRect(x - 2, y - 1, 2, 2);
        ctx.fillRect(x + 1, y - 1, 2, 2);
      } else {
        ctx.fillRect(x - 1, y - 2, 1, 2);
        ctx.fillRect(x + 1, y - 2, 1, 2);
      }
    }
    // A flock crosses the view every 45 seconds or so, with its shadow on the ground below.
    const round = Math.floor(now / 45000);
    const p = (now % 45000) / 12000;
    if (p >= 1) return;
    const w = v.x1 - v.x0;
    const h = v.y1 - v.y0;
    const left = hash(round * 1.7) < 0.5;
    const count = 3 + Math.floor(hash(round * 2.3) * 3);
    for (let b = 0; b < count; b++) {
      const lag = b * 0.012;
      const across = (left ? p - lag : 1 - p + lag) * (w + 60) - 30;
      const x = Math.round(v.x0 + across + (b % 2) * 3);
      const y = Math.round(v.y0 + h * (0.15 + hash(round * 3.1) * 0.4) - p * 24 + b * 4 - (b % 2) * 6);
      ctx.fillStyle = "rgba(20, 30, 40, 0.16)";
      ctx.fillRect(x - 2, y + 34, 5, 1);
      ctx.fillStyle = "#2c2a36";
      ctx.fillRect(x, y, 1, 1);
      const up = Math.floor(now / 140 + b) % 2;
      ctx.fillRect(x - 2, y - up, 2, 1);
      ctx.fillRect(x + 1, y - up, 2, 1);
    }
  }

  /** The shadows of clouds drifting slowly across the whole village. */
  drawCloudShadows(ctx: CanvasRenderingContext2D, v: View, now: number, sky: Sky, dark: number, size: { w: number; h: number }) {
    const strength = 0.55 * sky.cloud * (1 - dark);
    if (strength < 0.02) return;
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    const count = Math.max(4, Math.round((size.w * size.h) / 140000));
    for (let i = 0; i < count; i++) {
      const scale = 1.6 + hash(i + 11) * 1.8;
      const cw = 160 * scale;
      const ch = 96 * scale;
      const span = size.w + cw * 2;
      const x = ((hash(i + 1) * span + now * (0.004 + hash(i + 7) * 0.004)) % span) - cw;
      const y = hash(i + 3) * size.h - ch / 2 + Math.sin(now / 60000 + i) * 20;
      if (x > v.x1 || x + cw < v.x0 || y > v.y1 || y + ch < v.y0) continue;
      ctx.globalAlpha = strength * (0.6 + hash(i + 5) * 0.4);
      ctx.drawImage(this.cloud, x, y, cw, ch);
    }
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = smooth;
  }

  /** The colour of the hour, and the grey of a rainy day, over everything in view. */
  drawGrade(ctx: CanvasRenderingContext2D, v: View, hour: number, sky: Sky) {
    const [r, g, b, a] = gradeAt(hour);
    const w = v.x1 - v.x0;
    const h = v.y1 - v.y0;
    if (a > 0.01) {
      ctx.globalCompositeOperation = "soft-light";
      ctx.fillStyle = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;
      ctx.fillRect(v.x0, v.y0, w, h);
    }
    const grey = Math.max(sky.rain * 0.4, (sky.cloud - 0.5) * 0.25, sky.weather === "fog" ? 0.12 : 0);
    if (grey > 0.01) {
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = `rgba(140, 150, 170, ${grey})`;
      ctx.fillRect(v.x0, v.y0, w, h);
    }
    ctx.globalCompositeOperation = "source-over";
  }

  /** At night: light that flickers round every lamp, window and fire, and a soft dark rim round the view. */
  drawNight(ctx: CanvasRenderingContext2D, v: View, now: number, dark: number, lights: Light[]) {
    if (dark < 0.05) return;
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    ctx.globalCompositeOperation = "lighter";
    for (const l of lights) {
      const r = l.r * 0.6;
      if (l.x + r < v.x0 || l.x - r > v.x1 || l.y + r < v.y0 || l.y - r > v.y1) continue;
      const flicker = 0.82 + 0.1 * Math.sin(now / 90 + l.x) + 0.08 * Math.sin(now / 37 + l.y * 1.3);
      ctx.globalAlpha = 0.17 * dark * flicker;
      ctx.drawImage(this.glow, l.x - r, l.y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 0.5 * dark;
    ctx.drawImage(this.rim, v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = smooth;
  }

  /** Mist drifting low over the ground, then rain falling and splashing. */
  drawWeather(ctx: CanvasRenderingContext2D, v: View, now: number, sky: Sky, dark: number, size: { w: number; h: number }) {
    if (sky.mist > 0.02) {
      const smooth = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = true;
      const count = Math.max(8, Math.round((size.w * size.h) / 45000));
      for (let i = 0; i < count; i++) {
        const scale = 1.2 + hash(i + 41) * 1.4;
        const mw = 320 * scale;
        const mh = 64 * scale * 0.8;
        const span = size.w + mw * 2;
        const x = ((hash(i + 31) * span + now * (0.003 + hash(i + 37) * 0.003)) % span) - mw;
        const y = hash(i + 33) * size.h - mh / 2;
        if (x > v.x1 || x + mw < v.x0 || y > v.y1 || y + mh < v.y0) continue;
        ctx.globalAlpha = sky.mist * (0.6 + hash(i + 35) * 0.4) * (1 - dark * 0.5);
        ctx.drawImage(this.mist, x, y, mw, mh);
      }
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = smooth;
    }
    if (sky.rain < 0.02) return;
    // Rain is laid out in squares of the village, so it stays put as the view moves.
    const CELL = 256;
    const drops = Math.round(90 * sky.rain);
    const splashes = Math.round(8 * sky.rain);
    const streak = `rgba(214, 230, 255, ${0.78 - dark * 0.25})`;
    for (let cy = Math.floor(v.y0 / CELL); cy <= Math.floor(v.y1 / CELL); cy++) {
      for (let cx = Math.floor(v.x0 / CELL); cx <= Math.floor(v.x1 / CELL); cx++) {
        const seed = cx * 31.7 + cy * 17.3;
        ctx.fillStyle = streak;
        for (let i = 0; i < drops; i++) {
          const fall = (hash(seed + i * 1.3) * CELL + now * (0.32 + hash(seed + i) * 0.08)) % CELL;
          const drift = (hash(seed + i * 2.1) * CELL - now * 0.07) % CELL;
          const x = cx * CELL + ((drift + CELL) % CELL);
          const y = cy * CELL + fall;
          ctx.fillRect(Math.round(x), Math.round(y), 1, 4);
          ctx.fillRect(Math.round(x) - 1, Math.round(y) + 4, 1, 4);
        }
        // Rings where drops land, opening out and fading.
        for (let i = 0; i < splashes; i++) {
          const phase = (now / 450 + hash(seed + i * 5.7)) % 1;
          const round = Math.floor(now / 450 + hash(seed + i * 5.7));
          const x = Math.round(cx * CELL + hash(seed + i * 3.3 + round) * CELL);
          const y = Math.round(cy * CELL + hash(seed + i * 4.4 + round) * CELL);
          const r = 1 + Math.round(phase * 3);
          ctx.fillStyle = `rgba(225, 238, 255, ${(1 - phase) * 0.6})`;
          ctx.fillRect(x - r, y, 1, 1);
          ctx.fillRect(x + r, y, 1, 1);
          ctx.fillRect(x - r + 1, y - 1, r * 2 - 1, 1);
          ctx.fillRect(x - r + 1, y + 1, r * 2 - 1, 1);
        }
      }
    }
  }
}
