// A small painter for pixel art that is worked out by code (the villagers).
//
// It paints into plain arrays of numbers, one number per picture pixel, and
// never mixes colours on the way: every pixel is exactly one of the colours it
// was given. That is what keeps the art in flat, clean patches with a small
// fixed set of shades per material, the way a hand-made sprite is.
//
// A picture is built one part at a time, back to front (see `part`): the part
// is first laid down in flat colour, then shaded (shading can only land on the
// part itself), then stamped onto the picture with a dark line round its rim.

/** A colour packed into one number, the way a canvas stores it. */
export type Colour = number;

/** "#rrggbb" as a packed colour. */
export function ink(hex: string): Colour {
  const v = parseInt(hex.slice(1), 16);
  return (0xff000000 | ((v & 255) << 16) | (v & 0xff00) | (v >> 16)) >>> 0;
}

/** Two packed colours mixed: `t` of the way from `a` to `b`. */
export function mix(a: Colour, b: Colour, t: number): Colour {
  const ch = (s: number) => Math.round(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t);
  return (0xff000000 | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

/** The shades one material is painted with: its line, its shadow, itself and its light. */
export type Ramp = { line: Colour; d: Colour; m: Colour; l: Colour };

const COOL = ink("#3a2a6e"); // shadows lean towards this
const WARM = ink("#fff0c4"); // lights lean towards this
const DARK = ink("#22141f"); // lines lean towards this

/** The shades for a material of the given colour: shadows cooler and darker, lights warmer. */
export function ramp(hex: string, shadow = 0.3, light = 0.34): Ramp {
  const m = ink(hex);
  const d = mix(m, COOL, shadow);
  return { line: mix(mix(m, COOL, 0.3), DARK, 0.62), d, m, l: mix(m, WARM, light) };
}

/** The same material a step further into shadow: for an arm or a leg on the far side. */
export function dimmed(r: Ramp): Ramp {
  return { line: r.line, d: mix(r.d, r.line, 0.4), m: r.d, l: mix(r.m, r.d, 0.5) };
}

export class Ink {
  readonly w: number;
  readonly h: number;
  /** The finished picture. */
  readonly px: Uint32Array;
  /** The part being painted, before it is stamped onto the picture. */
  private m: Uint32Array;
  // The frame being painted: nothing lands outside it.
  private cx0 = 0;
  private cy0 = 0;
  private cx1: number;
  private cy1: number;
  // Where a drawing's own measurements land in the picture, and how much larger.
  private s = 1;
  private ox = 0;
  private oy = 0;
  // The box round everything painted in the current part.
  private bx0 = 0;
  private by0 = 0;
  private bx1 = -1;
  private by1 = -1;
  /** 0 laying down the part, 1 shading it, 2 rubbing out. */
  private mode = 0;
  /** While shading: only pixels of this colour are changed (0 for any). */
  private only = 0;
  /** Pixels found by `edge`, kept between calls to save making a list each time. */
  private hits: Int32Array;
  /** The line colour for each colour, so a part's rim matches what it is made of. */
  private lines = new Map<Colour, Colour>();

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Uint32Array(w * h);
    this.m = new Uint32Array(w * h);
    this.hits = new Int32Array(w * h);
    this.cx1 = w;
    this.cy1 = h;
  }

  /** Paint inside the frame at (x, y), `w` by `h` picture pixels, with drawings made `scale` times larger and moved by (dx, dy) of their own pixels. */
  frame(x: number, y: number, w: number, h: number, scale = 1, dx = 0, dy = 0) {
    this.cx0 = x;
    this.cy0 = y;
    this.cx1 = x + w;
    this.cy1 = y + h;
    this.s = scale;
    this.ox = x + dx * scale;
    this.oy = y + dy * scale;
  }

  /** How many times larger than its own measurements a drawing is being painted. */
  get scale(): number {
    return this.s;
  }

  /** Move everything `draw` paints by (dx, dy). */
  at(dx: number, dy: number, draw: () => void) {
    const ox = this.ox;
    const oy = this.oy;
    this.ox += dx * this.s;
    this.oy += dy * this.s;
    draw();
    this.ox = ox;
    this.oy = oy;
  }

  /** Remember the line colour that goes with each shade of a material. */
  tie(...ramps: Ramp[]) {
    for (const r of ramps) for (const c of [r.d, r.m, r.l]) this.lines.set(c, r.line);
  }
  /** Give one colour its own line colour. */
  tieOne(c: Colour, line: Colour) {
    this.lines.set(c, line);
  }
  private lineOf(c: Colour): Colour {
    let l = this.lines.get(c);
    if (l === undefined) this.lines.set(c, (l = mix(c, DARK, 0.6)));
    return l;
  }

  // ----- One part at a time -----

  /**
   * Paint one part: `shape` lays it down in flat colours, `detail` then paints
   * over it and can only land on that shape, and the part is stamped onto the
   * picture. With `rim`, its edge becomes a line in the dark shade of whatever
   * colour is there, which keeps an arm apart from the body behind it.
   */
  part(shape: (q: Ink) => void, detail?: (q: Ink) => void, rim = true) {
    this.mode = 0;
    this.bx1 = this.by1 = -1;
    this.bx0 = this.w;
    this.by0 = this.h;
    shape(this);
    if (this.bx1 < this.bx0) return;
    if (detail) {
      this.mode = 1;
      detail(this);
      this.mode = 0;
    }
    const { m, px, w, s } = this;
    const left = this.cx0;
    const right = this.cx1 - 1;
    const top = this.cy0;
    const bottom = this.cy1 - 1;
    // The line colour is looked up once for each run of one colour.
    let last = 0;
    let line = 0;
    for (let y = this.by0; y <= this.by1; y++) {
      for (let x = this.bx0, i = y * w + x; x <= this.bx1; x++, i++) {
        const v = m[i];
        if (!v) continue;
        let edge = false;
        if (rim) {
          for (let t = 1; t <= s && !edge; t++) {
            edge = x - t < left || !m[i - t] || x + t > right || !m[i + t] || y - t < top || !m[i - t * w] || y + t > bottom || !m[i + t * w];
          }
        }
        if (edge) {
          if (v !== last) line = this.lineOf((last = v));
          px[i] = line;
        } else px[i] = v;
      }
    }
    for (let y = this.by0; y <= this.by1; y++) m.fill(0, y * w + this.bx0, y * w + this.bx1 + 1);
  }

  /** Rub out whatever `draw` paints, instead of painting it (while laying a part down). */
  cut(draw: () => void) {
    const before = this.mode;
    this.mode = 2;
    draw();
    this.mode = before;
  }

  /** While shading: let `draw` change only the pixels that are `colour`. */
  on(colour: Colour, draw: () => void) {
    const before = this.only;
    this.only = colour;
    draw();
    this.only = before;
  }

  /**
   * While shading: colour the band along the part's edge. Every pixel with
   * nothing `dx` to its side or `dy` below (above, for a negative number)
   * takes the colour.
   */
  edge(dx: number, dy: number, c: Colour) {
    const { m, w } = this;
    const ddx = Math.round(dx * this.s);
    const ddy = Math.round(dy * this.s);
    const only = this.only;
    const hit = this.hits;
    let n = 0;
    for (let y = this.by0; y <= this.by1; y++) {
      const rowIn = y + ddy >= this.cy0 && y + ddy < this.cy1;
      for (let x = this.bx0, i = y * w + x; x <= this.bx1; x++, i++) {
        const v = m[i];
        if (!v || (only && v !== only)) continue;
        if ((ddx && (x + ddx < this.cx0 || x + ddx >= this.cx1 || !m[i + ddx])) || (ddy && (!rowIn || !m[i + ddy * w]))) hit[n++] = i;
      }
    }
    for (let j = 0; j < n; j++) m[hit[j]] = c;
  }

  /** Shade the right and lower edge of each material in the part with its own shadow. */
  shade(dx: number, dy: number, ...ramps: Ramp[]) {
    for (const r of ramps) this.on(r.m, () => this.edge(dx, dy, r.d));
  }

  // ----- Shapes -----

  /** One row of pixels, in picture pixels. */
  private span(y: number, x0: number, x1: number, c: Colour) {
    if (y < this.cy0 || y >= this.cy1) return;
    if (x0 < this.cx0) x0 = this.cx0;
    if (x1 > this.cx1) x1 = this.cx1;
    if (x1 <= x0) return;
    const m = this.m;
    let i = y * this.w + x0;
    const end = y * this.w + x1;
    if (this.mode === 0) {
      m.fill(c, i, end);
      if (x0 < this.bx0) this.bx0 = x0;
      if (x1 - 1 > this.bx1) this.bx1 = x1 - 1;
      if (y < this.by0) this.by0 = y;
      if (y > this.by1) this.by1 = y;
    } else if (this.mode === 1) {
      const only = this.only;
      for (; i < end; i++) if (m[i] !== 0 && (!only || m[i] === only)) m[i] = c;
    } else m.fill(0, i, end);
  }

  /** A box. */
  r(x: number, y: number, w: number, h: number, c: Colour) {
    const x0 = Math.round(x * this.s + this.ox);
    const x1 = Math.round((x + w) * this.s + this.ox);
    const y1 = Math.round((y + h) * this.s + this.oy);
    for (let py = Math.round(y * this.s + this.oy); py < y1; py++) this.span(py, x0, x1, c);
  }

  /** An oval. `n` above 2 makes it squarer. */
  o(cx: number, cy: number, rx: number, ry: number, c: Colour, n = 2) {
    this.oval(cx * this.s + this.ox, cy * this.s + this.oy, rx * this.s, ry * this.s, c, n);
  }
  private oval(cx: number, cy: number, rx: number, ry: number, c: Colour, n: number) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      const t = Math.abs((y + 0.5 - cy) / ry);
      if (t >= 1) continue;
      const hw = n === 2 ? rx * Math.sqrt(1 - t * t) : rx * Math.pow(1 - Math.pow(t, n), 1 / n);
      this.span(y, Math.round(cx - hw), Math.round(cx + hw), c);
    }
  }

  /** A box with rounded corners. */
  rr(x: number, y: number, w: number, h: number, rad: number, c: Colour) {
    const s = this.s;
    const x0 = Math.round(x * s + this.ox);
    const y0 = Math.round(y * s + this.oy);
    const pw = Math.round(w * s);
    const ph = Math.round(h * s);
    const R = rad * s;
    for (let i = 0; i < ph; i++) {
      const d = Math.max(R - i, R - (ph - 1 - i), 0) - 0.5;
      const inset = d > 0 ? Math.round(R - Math.sqrt(Math.max(0, R * R - d * d))) : 0;
      this.span(y0 + i, x0 + inset, x0 + pw - inset, c);
    }
  }

  /** A straight line, `t` pixels thick. */
  ln(x0: number, y0: number, x1: number, y1: number, c: Colour, t = 1) {
    const s = this.s;
    const ax = x0 * s + this.ox;
    const ay = y0 * s + this.oy;
    const bx = x1 * s + this.ox;
    const by = y1 * s + this.oy;
    const k = Math.round(t * s);
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(ax + ((bx - ax) * i) / steps);
      const y = Math.round(ay + ((by - ay) * i) / steps);
      for (let j = 0; j < k; j++) this.span(y + j, x, x + k, c);
    }
  }

  /** A round-ended limb from one point to another, `w0` wide at the start and `w1` at the end. */
  limb(x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, c: Colour) {
    const s = this.s;
    const ax = x0 * s + this.ox;
    const ay = y0 * s + this.oy;
    const bx = x1 * s + this.ox;
    const by = y1 * s + this.oy;
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const r = ((w0 + (w1 - w0) * t) / 2) * s;
      this.oval(ax + (bx - ax) * t, ay + (by - ay) * t, r, r, c, 2);
    }
  }

  /** A filled shape through the given corners. */
  poly(pts: number[][], c: Colour) {
    const s = this.s;
    const p = pts.map(([x, y]) => [x * s + this.ox, y * s + this.oy]);
    let lo = Infinity;
    let hi = -Infinity;
    for (const q of p) {
      if (q[1] < lo) lo = q[1];
      if (q[1] > hi) hi = q[1];
    }
    const xs: number[] = [];
    for (let y = Math.floor(lo); y <= Math.ceil(hi); y++) {
      const yc = y + 0.5;
      xs.length = 0;
      for (let i = 0; i < p.length; i++) {
        const [ax, ay] = p[i];
        const [bx, by] = p[(i + 1) % p.length];
        if (ay <= yc !== by <= yc) xs.push(ax + ((yc - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) this.span(y, Math.round(xs[i]), Math.round(xs[i + 1]), c);
    }
  }

  /** A few thin strokes, each [x0, y0, x1, y1]. */
  strokes(lines: number[][], c: Colour, t = 1) {
    for (const [x0, y0, x1, y1] of lines) this.ln(x0, y0, x1, y1, c, t);
  }

  // ----- Finishing -----

  /** Copy one frame onto another. */
  copy(fromX: number, fromY: number, toX: number, toY: number, w: number, h: number) {
    for (let y = 0; y < h; y++) {
      const a = (fromY + y) * this.w + fromX;
      this.px.copyWithin((toY + y) * this.w + toX, a, a + w);
    }
  }

  /** Copy one frame onto another, mirrored left to right. */
  mirror(fromX: number, fromY: number, toX: number, toY: number, w: number, h: number) {
    const px = this.px;
    for (let y = 0; y < h; y++) {
      const a = (fromY + y) * this.w + fromX;
      const b = (toY + y) * this.w + toX;
      for (let x = 0; x < w; x++) px[b + x] = px[a + w - 1 - x];
    }
  }

  /**
   * The dark line round each finished figure, for a picture cut into frames of
   * `fw` by `fh`: every empty pixel beside a painted one takes a darkened
   * shade of that neighbour, so the line is tinted by what it goes round. A
   * line never crosses from one frame into the next.
   */
  outline(fw: number, fh: number, thick = 1) {
    const { px, w, h } = this;
    const found: number[] = [];
    for (let pass = 0; pass < thick; pass++) {
      found.length = 0;
      for (let y = 0; y < h; y++) {
        const top = y % fh === 0;
        const bottom = y % fh === fh - 1;
        for (let x = 0, i = y * w; x < w; x++, i++) {
          if (px[i]) continue;
          const fx = x % fw;
          const n = (fx > 0 && px[i - 1]) || (fx < fw - 1 && px[i + 1]) || (!top && px[i - w]) || (!bottom && px[i + w]) || 0;
          if (n) found.push(i, pass ? n : mix(n, DARK, 0.72));
        }
      }
      for (let j = 0; j < found.length; j += 2) px[found[j]] = found[j + 1];
    }
  }

  /** The finished picture as a canvas. */
  canvas(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = this.w;
    canvas.height = this.h;
    const image = new ImageData(new Uint8ClampedArray(this.px.buffer as ArrayBuffer), this.w, this.h);
    canvas.getContext("2d")!.putImageData(image, 0, 0);
    return canvas;
  }
}
