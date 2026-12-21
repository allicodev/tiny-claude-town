// The village view: camera (zoom and pan), the agents who walk around it,
// the animals, and clicking on an agent. The map layout lives in world.ts
// and every picture comes from sprites.ts.

import { findPath } from "./pathfind.ts";
import { appMemory } from "./memory.ts";
import { Ambience, skyAt, skySymbol, type Sky, type View } from "./ambience.ts";
import { HOST, log } from "./host.ts";
import { onSettings, openSettings } from "./settings.ts";
import { buildSprites, characterFor, drawPart, drawSprite, loadOverrides, portraitFor, sprite, VILLAGER_GESTURES as GESTURE, VILLAGER_ROWS as ROW, WINDOWS, type Mood as Face } from "./sprites.ts";
import { pixelPicture } from "./panel.ts";
import { clamp, hash } from "./util.ts";
import type { Villager } from "./sessions.ts";
import { buildWorld, G, TILE, type AnimalSpec, type Dir, type Home, type Hangout, type Kind, type Spot, type World } from "./world.ts";

export type Mood =
  | "idle"
  | "thinking"
  | "reading"
  | "searching"
  | "typing"
  | "running"
  | "testing"
  | "data"
  | "shipping"
  | "waiting"
  | "done"
  | "sleeping";

const FRAME_MS = 1000 / 30;
const NIGHT_SCALE = 0.5; // the night picture is kept at half size; light is soft anyway
const NIGHT_DARK = 0.62; // how dark the darkest night gets, 0 to 1
// The ground and the baked scenery are kept as pictures this many times finer
// than the village grid, to match the ground tiles (see scripts/make-ground.mjs).
const GROUND_RES = 2;
const CELL = 64; // size in pixels of the squares used to look up nearby scenery
const FAR_TILES = 1500; // with more tiles than this in view, scenery is drawn from the baked picture
const WALK_SPEED = 96; // pixels per second
const MAX_ZOOM = 6;
const FOCUS_ZOOM = 3; // how close the view goes when a villager is picked from the list
/** One village day on the fast cycle lasts this long in real time. */
const DAY_MS = 12 * 60 * 1000;
type ClockMode = "cycle" | "real" | "day" | "night";
type Clock = { mode: ClockMode; hour: number; at: number };
const CLOCK_LABEL: Record<ClockMode, string> = { cycle: "cycle", real: "real time", day: "day", night: "night" };
const SWAY = [0, 1, 0, 2]; // frame order for a swaying tree
// A tree or building a villager walks behind turns see-through, so the
// villager can still be seen: to this much of its full strength, over this
// many milliseconds. Only things at least SEE_THROUGH_TALL pixels high do it.
const SEE_THROUGH = 0.42;
const SEE_THROUGH_MS = 220;
const SEE_THROUGH_TALL = 20;

/** What the agent is doing on the farm for each kind of work. */
const ACTIVITY: Record<Mood, string> = {
  idle: "Taking a break",
  thinking: "Thinking it over",
  reading: "Studying at the library",
  searching: "Foraging in the berry patch",
  typing: "Tending the crops",
  running: "Working the windmill",
  testing: "Feeding the animals",
  data: "Fishing at the pond",
  shipping: "Loading the shipping bin",
  waiting: "Ringing the bell for you",
  done: "Celebrating a finished job",
  sleeping: "Asleep on the porch",
};

/** Moods that mean real work, which is done at the villager's own establishment. */
const WORK_MOODS = new Set<Mood>(["reading", "searching", "typing", "running", "testing", "data", "shipping"]);

/** What working looks like at each kind of establishment. */
const WORK: Record<Kind, { mood: Mood; labels: string[] }> = {
  house: { mood: "running", labels: ["Fixing up the house", "Chopping firewood", "Tidying the yard"] },
  farm: { mood: "typing", labels: ["Tending the crops", "Watering the beds", "Pulling weeds"] },
  livestock: { mood: "testing", labels: ["Feeding the animals", "Checking on the herd", "Mucking out the pen"] },
  lake: { mood: "data", labels: ["Fishing at the lake", "Casting a line", "Waiting for a bite"] },
};

/** Small things to do at home between jobs. */
const AT_HOME: Record<Kind, string[]> = {
  house: ["Pottering about at home", "Sweeping the doorstep", "Checking the mailbox"],
  farm: ["Looking over the garden", "Leaning on the gate"],
  livestock: ["Watching the animals", "Leaning on the fence"],
  lake: ["Skipping stones", "Watching the water"],
};
const STROLL = ["Out for a stroll", "Taking the long way round", "Enjoying the fresh air", "Looking for mushrooms"];
const MARKET_STROLL = ["Wandering round the market", "Window shopping", "Stretching their legs", "Seeing who is about"];

/**
 * Where a villager with nothing to do goes next. One roll is made each time
 * they finish what they were doing (6 to 20 seconds after arriving), not
 * every second. The chances add up to 1.
 */
const ROAM = {
  chat: 0.6, // stand with the others at a stall, the fountain, a bench or the fire
  market: 0.25, // walk to a random spot in or just around the market
  home: 0.1, // go back to their own establishment for a while
  far: 0.05, // a stroll to anywhere in the village
};

const any = <T,>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** What a running session is about, which decides what its villager is seen doing. */
export type Task = "normal" | "bug" | "upgrade";

/** A bug hunt: every kind of establishment has its own pest to fight off. */
const BUG: Record<Kind, { pest: string; labels: string[] }> = {
  house: { pest: "pest-rat", labels: ["Chasing rats out of the house", "Cornering a rat"] },
  farm: { pest: "pest-crow", labels: ["Chasing crows off the crops", "Fighting off the pests"] },
  livestock: { pest: "pest-fox", labels: ["Driving a fox from the pen", "Guarding the animals"] },
  lake: { pest: "pest-pike", labels: ["Wrestling a giant pike", "Fighting the fish thief"] },
};

/** An upgrade: every kind of establishment has its own building job. */
const UPGRADE: Record<Kind, { job: string; labels: string[] }> = {
  house: { job: "up-house", labels: ["Building an extension", "Hammering new boards"] },
  farm: { job: "up-farm", labels: ["Putting in sprinklers", "Improving the beds"] },
  livestock: { job: "up-livestock", labels: ["Raising a new fence", "Driving in fence posts"] },
  lake: { job: "up-lake", labels: ["Extending the dock", "Laying new planks"] },
};

/** One step in the direction an agent faces: down, right, up, left. */
const AHEAD: [number, number][] = [[0, 1], [1, 0], [0, -1], [-1, 0]];
// A villager on a bench is drawn this many pixels up, on the seat.
const SEAT = 11;
// How long a cheer, a wave hello and a wave at a click last, in milliseconds.
const CHEER_MS = 2200;
const GREET_MS = 1500;
const REACT_MS = 1600;
// The face on the card for each mood.
const FACE: Record<Mood, Face> = {
  idle: "calm",
  thinking: "focused",
  reading: "focused",
  searching: "focused",
  typing: "focused",
  running: "focused",
  testing: "focused",
  data: "focused",
  shipping: "happy",
  waiting: "worried",
  done: "happy",
  sleeping: "tired",
};

type Point = { x: number; y: number };

type Drawable = {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sortY: number;
  frame: number;
  flip: boolean;
  anim: number;
  tag: string;
  crop: number;
  agent: Agent | null;
  seen: number; // the last overlap search that found it
  fade: number; // 1 when solid; less while a villager behind it shows through
};

type Agent = {
  id: number;
  name: string;
  role: string;
  x: number; // feet, in world pixels
  y: number;
  path: Point[];
  dir: Dir;
  face: Dir;
  mood: Mood;
  text: string; // what Claude reported, e.g. "Writing scene.ts"
  label: string; // what it looks like on the farm
  icon: string;
  spot: Spot | null;
  arrivedAt: number; // 0 while walking
  next: number; // when to move to another spot
  reactAt: number;
  hang: number;
  leaving: boolean;
  info: string; // extra lines for the card, e.g. a session's title and size
  profile: number; // whose profile to open for this agent (a place in the villager list), or -1
  est: Home | null; // the establishment it belongs to
  home: Spot | null; // its own door or yard spot there
  active: boolean; // its session is running, so it works instead of roaming
  task: Task; // what that running session is about
  inside: boolean; // gone indoors, so not drawn
  look: string; // what the villager looks like (see villager.ts), for the portrait
  greetAt: number; // when it last waved hello to a neighbour
  d: Drawable;
};

type Animal = {
  spec: AnimalSpec;
  x: number;
  y: number;
  tx: number;
  ty: number;
  wait: number;
  speed: number;
  d: Drawable;
};

const ANIMAL_SPEED: Record<string, number> = { cow: 6, sheep: 7, pig: 8, chicken: 13, duck: 7, dog: 18 };

function drawable(key: string, x: number, y: number, sortY: number): Drawable {
  const s = sprite(key);
  return { key, x, y, w: s.w, h: s.h, sortY, frame: 0, flip: false, anim: 0, tag: "", crop: -1, agent: null, seen: 0, fade: 1 };
}

const tileCentre = (t: Point): Point => ({ x: t.x * TILE + 8, y: t.y * TILE + 13 });

export class Scene {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private world: World;
  private ground: HTMLCanvasElement;
  private statics: Drawable[] = [];
  // Zoomed out, thousands of trees and tufts are in view at once. Drawing
  // each one every frame is slow, so the ground and everything that never
  // changes are painted once into `baked`. A frame then draws that one
  // picture, the few things that move or change (`lively`), and the pieces
  // of scenery that stand in front of them (found through `cells`).
  private baked: HTMLCanvasElement = document.createElement("canvas");
  private lively: Drawable[] = [];
  private cells = new Map<number, Drawable[]>();
  private search = 0;
  // Night: a half-size picture of the darkness with a pool of warm light
  // cut into it at every lamp, window and fire. It is drawn over the
  // village more and more strongly as night falls.
  private night: HTMLCanvasElement = document.createElement("canvas");
  private lights: { x: number; y: number; r: number }[] = [];
  private lamps: { d: Drawable; at: number }[] = [];
  private clock: Clock = { mode: "cycle", hour: 0, at: 0 };
  private clockButton!: HTMLButtonElement;
  private light = { hour: 12, dark: 0, warm: 0 };
  // The weather and the small living things of the hour (see ambience.ts).
  private ambience = new Ambience();
  private sky: Sky = skyAt(0, 12);
  private ambienceOn = true;
  // The fast cycle's days start from a different day each launch, so the weather varies.
  private dayBase = Math.floor(Math.random() * 1000);
  // Scenery that is see-through, or on its way back to solid.
  private fading = new Set<Drawable>();
  private fadedAt = 0;
  // For each sprite, which of its village pixels are solid (frame 0), to tell when it hides a villager.
  private solid = new Map<string, Uint8Array>();
  private windows: Point[] = [];
  private chimneys: Point[] = [];
  private stages: Uint8Array;
  private agents: Agent[] = [];
  /** Villagers (by place in the villager list) with a card waiting on you. */
  private alerts = new Set<number>();
  private animals: Animal[] = [];
  private nextId = 1;

  private cam = { x: 0, y: 0, zoom: 1 };
  private lastGrow = 0;
  /** A small readout of frames drawn per second, in the top right corner. */
  readonly fps = Object.assign(document.createElement("span"), { className: "scene-fps", textContent: "– fps" });
  /** How much memory the app is using, shown beside the frame rate. */
  private memory = Object.assign(document.createElement("span"), { className: "scene-fps", textContent: "– MB", title: "Memory the app is using" });
  private memoryTimer = 0;
  /** Whether the memory readout is wanted (settings); it is only read while the village runs. */
  private memoryWanted = false;
  /** While the village is hidden it is not updated or drawn at all (see setPaused). */
  private paused = false;
  private looping = false;
  private loop: (now: number) => void = () => {};
  private frames = 0;
  private fpsSince = 0;
  private view = { w: 1, h: 1, dpr: 1 };
  private minZoom = 0.5;
  private fitted = false;

  private selected: Agent | null = null;
  private selectedHome = -1; // the establishment picked, by index
  private homeOwners: number[] = []; // for each establishment, its owner's place in the villager list
  private placeNames: string[] = []; // what each establishment is called
  private profileButton!: HTMLButtonElement;
  private terminalButton!: HTMLButtonElement;
  private follow = false;
  private card: HTMLElement;
  private cardFace: HTMLElement; // the portrait on the card
  private cardText = "";
  private followButton: HTMLButtonElement;

  private last = performance.now();
  private lastFrame = 0;

  constructor(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d canvas is not available");
    this.canvas = canvas;
    this.ctx = ctx;

    buildSprites();
    this.world = buildWorld([{ kind: "house", level: 3 }]);
    this.ground = document.createElement("canvas");
    this.renderGround();

    this.stages = new Uint8Array(this.world.crops.length);
    this.buildStatics();
    this.buildAnimals();

    const host = canvas.parentElement!;
    this.cardFace = document.createElement("div");
    this.card = document.createElement("div");
    this.card.className = "agent-card";
    this.card.hidden = true;
    this.followButton = document.createElement("button");
    this.buildUi(host);
    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();

    // Real art, if any has been added, replaces the placeholders.
    void loadOverrides().then(() => {
      this.renderGround();
      this.bake();
    });
  }

  private get ww() {
    return this.world.cols * TILE;
  }
  private get wh() {
    return this.world.rows * TILE;
  }

  // ---------- public: driven by Claude's hook events ----------

  /**
   * Rebuild the village for a project: a home and a villager for each
   * session, and farmhands for the agents those sessions sent out. The seed
   * decides the lie of the land, so each project has its own village.
   */
  setVillage(villagers: Villager[], seed = 0) {
    const owners = villagers.filter((v) => v.plan);
    this.world = buildWorld(owners.map((v) => v.plan!), seed);
    log(`village drawn: ${villagers.length} villagers, ${owners.length} establishments`);
    this.statics = [];
    this.lights = [];
    this.lamps = [];
    this.windows = [];
    this.chimneys = [];
    this.animals = [];
    this.stages = new Uint8Array(this.world.crops.length);
    this.renderGround();
    this.buildStatics();
    this.buildAnimals();
    this.select(null);
    this.selectedHome = -1;
    this.homeOwners = owners.map((v) => villagers.indexOf(v));
    this.alerts.clear();
    this.placeNames = owners.map((v) => v.place);

    const waiting = new Map<number, number>(); // agents already placed in each yard
    this.agents = villagers.map((v) => {
      const est = this.world.homes[v.plan ? owners.indexOf(v) : v.parent] ?? null;
      const n = waiting.get(v.parent) ?? 0;
      if (!v.plan) waiting.set(v.parent, n + 1);
      const home = est ? (v.plan ? est.door : est.yard[n % est.yard.length]) : null;
      const agent = this.makeAgent(v.name, v.role, v.look, home ?? this.world.centre);
      agent.info = v.info;
      agent.profile = v.plan ? villagers.indexOf(v) : (this.homeOwners[v.parent] ?? -1);
      agent.est = est;
      agent.home = home;
      return agent;
    });
    // Nobody works until their session is running (see setSession).
    for (const agent of this.agents) this.assign(agent, "idle");
    this.fitted = false;
    this.resize();
    this.cam.x = this.ww / 2;
    this.cam.y = this.wh / 2;
    this.clampCamera();
  }

  /**
   * What a session is doing, which is what its villager and their agents do:
   * - "running": they work at their establishment, in the way `task` says;
   * - "done": the villager cheers, then everyone drifts back to the market;
   * - "idle" (open but not running, or closed): they stroll and socialise.
   * `owner` is the villager's place in the list given to setVillage.
   */
  setSession(owner: number, state: "idle" | "running" | "done", task: Task = "normal") {
    const now = performance.now();
    for (const agent of this.agents) {
      if (agent.profile !== owner || !agent.est) continue;
      const isOwner = this.agents[owner] === agent;
      if (state === "running") {
        const mood = WORK[agent.est.kind].mood;
        if (agent.active && agent.task === task && agent.mood === mood) continue;
        agent.active = true;
        agent.task = task;
        this.assign(agent, mood);
        continue;
      }
      const was = agent.active;
      agent.active = false;
      agent.task = "normal";
      if (state === "done" && isOwner && was) {
        this.assign(agent, "done");
        agent.next = now + 3500; // a short cheer, then off to the market
        if (agent.est.kind === "farm") this.harvest();
      } else if (was || agent.mood !== "idle") this.assign(agent, "idle");
    }
  }

  /**
   * A session's villager has a card waiting on you (a permission, a question,
   * or a "waiting" card): they jump on the spot under a "!" until it is
   * answered. `owner` is the villager's place in the list given to setVillage.
   */
  setAlert(owner: number, on: boolean) {
    if (on === this.alerts.has(owner)) return;
    if (on) this.alerts.add(owner);
    else this.alerts.delete(owner);
    // Someone working indoors steps out to be seen, then gets on again.
    const agent = this.agents[owner];
    if (agent?.inside) {
      agent.inside = false;
      agent.next = performance.now() + 400;
    }
  }

  private alerted(agent: Agent) {
    return this.alerts.has(agent.profile) && this.agents[agent.profile] === agent;
  }

  start() {
    // requestAnimationFrame stops on its own while the window is hidden, so
    // the village costs nothing in the background.
    const loop = (now: number) => {
      if (this.paused) {
        this.looping = false;
        return;
      }
      // A little slack: on a 60 Hz screen every second tick is a hair under
      // 33.3 ms away, and without it those ticks would be skipped.
      if (now - this.lastFrame >= FRAME_MS - 4) {
        this.lastFrame = now;
        this.update(now);
        this.draw(now);
        // Count the frames actually drawn and show the rate twice a second.
        this.frames++;
        if (now - this.fpsSince >= 500) {
          this.fps.textContent = `${Math.round((this.frames * 1000) / (now - this.fpsSince))} fps`;
          this.frames = 0;
          this.fpsSince = now;
        }
      }
      requestAnimationFrame(loop);
    };
    this.loop = loop;
    this.looping = true;
    requestAnimationFrame(loop);
  }

  /**
   * Stop the village entirely while it is hidden: no frames, no walking, no
   * memory readout. Sessions still report in (setSession and the rest only
   * change what each villager will do), so the village is up to date again
   * from its first frame back.
   */
  setPaused(paused: boolean) {
    if (paused === this.paused) return;
    this.paused = paused;
    const wanted = this.memoryWanted;
    this.watchMemory(wanted);
    if (paused || this.looping) return;
    // update() takes at most a tenth of a second per frame, so the time away does not make anyone jump.
    this.looping = true;
    requestAnimationFrame(this.loop);
  }

  // ---------- setup ----------

  private renderGround() {
    const { ground, cols: COLS, rows: ROWS } = this.world;
    this.ground.width = this.ww * GROUND_RES;
    this.ground.height = this.wh * GROUND_RES;
    const ctx = this.ground.getContext("2d")!;
    ctx.scale(GROUND_RES, GROUND_RES);
    const at = (x: number, y: number) => (x < 0 || y < 0 || x >= COLS || y >= ROWS ? -1 : ground[y * COLS + x]);
    const tileKey = ["", "tile-dirt", "tile-soil", "tile-water", "tile-sand", "tile-stone", "tile-planks"];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const g = at(x, y);
        const key = g === G.grass ? `tile-grass-${Math.floor(hash(x * 13.1 + y * 7.7) * 4)}` : tileKey[g];
        drawSprite(ctx, key, x * TILE, y * TILE);
      }
    }
    // Soften the seams: grass creeps over paths, water gets a darker bank.
    const sides: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const g = at(x, y);
        if (g === G.grass) continue;
        sides.forEach(([dx, dy], side) => {
          const n = at(x + dx, y + dy);
          const px = x * TILE;
          const py = y * TILE;
          const strip = (t: number, color: string) => {
            ctx.fillStyle = color;
            if (side === 0) ctx.fillRect(px, py, TILE, t);
            else if (side === 1) ctx.fillRect(px + TILE - t, py, t, TILE);
            else if (side === 2) ctx.fillRect(px, py + TILE - t, TILE, t);
            else ctx.fillRect(px, py, t, TILE);
          };
          if (g === G.water && n !== G.water && n !== G.planks && n !== -1) {
            strip(3, "#3c84c8");
            strip(1.5, "#6fb6ea");
            strip(0.5, "#d6eefc");
          } else if (g === G.planks && n === G.water) {
            strip(1, "#7a582f");
          } else if (g !== G.water && n === G.grass) {
            if (g === G.soil) strip(1, "#6b422a");
            // Blades of grass, half a village pixel wide, reach in over the edge.
            for (let i = 0; i < 12; i++) {
              const along = Math.floor(hash(x * 3.3 + y * 9.1 + side * 5 + i) * 31) / 2;
              const depth = (1 + Math.floor(hash(x * 1.7 + y * 2.9 + side + i * 3) * 5)) / 2;
              const wide = hash(x * 2.3 + y * 4.1 + side * 3 + i * 7) > 0.6 ? 1 : 0.5;
              ctx.fillStyle = ["#74c053", "#6bb64e", "#84cd60", "#57a040"][Math.floor(hash(x * 5.9 + y * 1.3 + side + i * 11) * 4)];
              if (side === 0) ctx.fillRect(px + along, py, wide, depth);
              else if (side === 1) ctx.fillRect(px + TILE - depth, py + along, depth, wide);
              else if (side === 2) ctx.fillRect(px + along, py + TILE - depth, wide, depth);
              else ctx.fillRect(px, py + along, depth, wide);
            }
          }
        });
      }
    }
  }

  private buildStatics() {
    // Butterflies keep to the flowers and bushes.
    this.ambience.setFlowers(
      this.world.objects.filter((o) => /^(flower|bush)/.test(o.key)).map((o) => ({ x: o.tx * TILE + 8, y: (o.ty + 1) * TILE - 6 })),
    );
    this.fading.clear();
    for (const o of this.world.objects) {
      const s = sprite(o.key);
      const d = drawable(
        o.key,
        o.tx * TILE + Math.round((o.w * TILE - s.w) / 2),
        (o.ty + 1) * TILE - s.h + o.oy,
        (o.ty + 1) * TILE + o.bias,
      );
      d.anim = o.anim;
      d.tag = o.tag;
      if (/^(tree|bush|rock|stump|tallgrass)/.test(o.key)) d.flip = hash(o.tx * 5.1 + o.ty * 3.7) > 0.5;
      // A tree drawn with three frames (still, lean one way, lean the other)
      // sways in the breeze.
      // The forest round the edge stands still.
      const { cols, rows } = this.world;
      const rim = o.tx < 2 || o.ty < 2 || o.tx >= cols - 2 || o.ty >= rows - 2;
      if (/^(tree|bush|flower|reeds|lily|tallgrass)/.test(o.key) && s.cols === 3 && !rim) {
        d.tag = "sway";
        d.anim = o.key.startsWith("tree") ? 520 : 440;
      }
      this.statics.push(d);
      // Lamps do not all come on at the same moment at dusk.
      if (o.key === "lamp") {
        this.lamps.push({ d, at: 0.2 + hash(o.tx * 3.3 + o.ty * 7.7) * 0.35 });
        this.lights.push({ x: d.x + 8, y: d.y + 28, r: 72 });
      }
      if (o.key === "campfire") this.lights.push({ x: d.x + d.w / 2, y: d.y + d.h - 4, r: 56 });
      // Market stalls keep a lantern under the awning, so the square is never dark.
      if (o.key.startsWith("stall")) this.lights.push({ x: d.x + d.w / 2, y: d.y + d.h - 8, r: 50 });
      if (o.key === "farmhouse") this.chimneys.push({ x: d.x + 70, y: d.y + 2 });
      for (const [wx, wy] of WINDOWS[o.key] ?? []) {
        this.windows.push({ x: d.x + wx, y: d.y + wy });
        this.lights.push({ x: d.x + wx + 5, y: d.y + wy + 10, r: 30 });
      }
    }
    this.world.crops.forEach((c, i) => {
      this.stages[i] = Math.floor(hash(i * 2.9) * 4);
      const d = drawable(`crop-${c.type}`, c.tx * TILE, (c.ty + 1) * TILE - 25, (c.ty + 1) * TILE - 4);
      d.crop = i;
      this.statics.push(d);
    });
    // Kept back to front, so nothing has to sort the whole list again.
    this.statics.sort((a, b) => a.sortY - b.sortY);
    this.bake();
  }

  /** Paint the ground and all unchanging scenery into one picture. */
  private bake() {
    this.baked.width = this.ww * GROUND_RES;
    this.baked.height = this.wh * GROUND_RES;
    const ctx = this.baked.getContext("2d")!;
    ctx.scale(GROUND_RES, GROUND_RES);
    ctx.drawImage(this.ground, 0, 0, this.ww, this.wh);
    this.bakeNight();
    this.lively = [];
    this.cells = new Map();
    const across = Math.ceil(this.ww / CELL);
    for (const d of this.statics) {
      if (d.crop >= 0 || d.key === "lamp" || (d.anim && d.tag !== "sway")) {
        this.lively.push(d);
        continue;
      }
      drawSprite(ctx, d.key, d.x, d.y, 0, d.flip);
      for (let cy = Math.max(0, Math.floor(d.y / CELL)); cy <= Math.floor((d.y + d.h - 1) / CELL); cy++) {
        for (let cx = Math.max(0, Math.floor(d.x / CELL)); cx <= Math.floor((d.x + d.w - 1) / CELL); cx++) {
          const cell = this.cells.get(cy * across + cx);
          if (cell) cell.push(d);
          else this.cells.set(cy * across + cx, [d]);
        }
      }
    }
  }

  /** Paint the darkness of night, with a pool of light at each lamp, window and fire. */
  private bakeNight() {
    const k = NIGHT_SCALE;
    this.night.width = Math.ceil(this.ww * k);
    this.night.height = Math.ceil(this.wh * k);
    const ctx = this.night.getContext("2d")!;
    ctx.fillStyle = "rgb(16, 20, 62)";
    ctx.globalAlpha = NIGHT_DARK;
    ctx.fillRect(0, 0, this.night.width, this.night.height);
    ctx.globalAlpha = 1;
    const pool = (l: { x: number; y: number; r: number }, stops: [number, string][]) => {
      const g = ctx.createRadialGradient(l.x * k, l.y * k, 0, l.x * k, l.y * k, l.r * k);
      for (const [at, color] of stops) g.addColorStop(at, color);
      ctx.fillStyle = g;
      ctx.fillRect((l.x - l.r) * k, (l.y - l.r) * k, l.r * 2 * k, l.r * 2 * k);
    };
    // First the light pushes the dark back...
    ctx.globalCompositeOperation = "destination-out";
    for (const l of this.lights) pool(l, [[0, "rgba(0,0,0,0.95)"], [0.45, "rgba(0,0,0,0.7)"], [1, "rgba(0,0,0,0)"]]);
    // ...then it tints what it falls on a warm yellow.
    ctx.globalCompositeOperation = "source-over";
    for (const l of this.lights) pool(l, [[0, "rgba(255, 196, 96, 0.3)"], [0.5, "rgba(255, 176, 80, 0.14)"], [1, "rgba(255, 170, 70, 0)"]]);
  }

  /** Redraw the parts of baked scenery that stand in front of something just drawn in this box. */
  private drawInFront(x: number, y: number, w: number, h: number, sortY: number) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.ceil(x + w);
    const y1 = Math.ceil(y + h);
    const across = Math.ceil(this.ww / CELL);
    const search = ++this.search;
    let found: Drawable[] | null = null;
    for (let cy = Math.floor(y0 / CELL); cy <= Math.floor((y1 - 1) / CELL); cy++) {
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor((x1 - 1) / CELL); cx++) {
        const cell = this.cells.get(cy * across + cx);
        if (!cell) continue;
        for (const s of cell) {
          if (s.seen === search || s.sortY <= sortY) continue;
          s.seen = search;
          if (s.x < x1 && s.x + s.w > x0 && s.y < y1 && s.y + s.h > y0) (found ??= []).push(s);
        }
      }
    }
    if (!found) return;
    if (found.length > 1) found.sort((a, b) => a.sortY - b.sortY);
    for (const s of found) {
      const ix = Math.max(x0, s.x);
      const iy = Math.max(y0, s.y);
      // Scenery a villager is behind is see-through here too.
      if (s.fade < 1) this.ctx.globalAlpha = s.fade;
      drawPart(this.ctx, s.key, s.x, s.y, s.flip, ix - s.x, iy - s.y, Math.min(x1, s.x + s.w) - ix, Math.min(y1, s.y + s.h) - iy);
      this.ctx.globalAlpha = 1;
    }
  }

  private buildAnimals() {
    this.world.animals.forEach((spec, i) => {
      const x = (spec.x0 + hash(i * 3.1) * (spec.x1 - spec.x0 + 1)) * TILE;
      const y = (spec.y0 + hash(i * 7.3) * (spec.y1 - spec.y0 + 1)) * TILE;
      this.animals.push({
        spec,
        x,
        y,
        tx: x,
        ty: y,
        wait: performance.now() + hash(i) * 4000,
        speed: ANIMAL_SPEED[spec.key] ?? 8,
        d: drawable(spec.key, x, y, y),
      });
    });
  }

  private makeAgent(name: string, role: string, look: string, at: Point): Agent {
    const p = tileCentre(at);
    const agent: Agent = {
      id: this.nextId++,
      name,
      role,
      x: p.x,
      y: p.y,
      path: [],
      dir: 0,
      face: 0,
      mood: "idle",
      text: "",
      label: ACTIVITY.idle,
      icon: "note",
      spot: null,
      arrivedAt: performance.now(),
      next: performance.now() + 6000,
      reactAt: -1e9,
      hang: Math.floor(Math.random() * 6),
      leaving: false,
      info: "",
      profile: -1,
      est: null,
      home: null,
      active: false,
      task: "normal",
      inside: false,
      look,
      greetAt: -1e9,
      d: drawable(characterFor(look), p.x, p.y, p.y),
    };
    agent.d.agent = agent;
    return agent;
  }

  // ---------- agents ----------

  /**
   * Give an agent a mood. Work is done at its own establishment; with
   * nothing to do it roams: mostly to the middle of the village to be among
   * the others, sometimes for a walk, sometimes back home.
   */
  private assign(agent: Agent, mood: Mood) {
    agent.mood = mood;
    agent.inside = false;
    agent.label = ACTIVITY[mood];
    agent.icon = mood === "idle" ? "note" : mood === "sleeping" ? "zzz" : mood;
    agent.next = Infinity;
    const est = agent.est;
    const free = <T extends Spot>(spots: T[]) => {
      const open = spots.filter((s) => s !== agent.spot && !this.agents.some((a) => a !== agent && a.spot === s));
      return open.length ? any(open) : spots.length ? any(spots) : null;
    };

    if (WORK_MOODS.has(mood)) {
      const at = est && free(est.work);
      if (!est || !at) return void (agent.arrivedAt ||= performance.now());
      if (agent.task === "bug") {
        agent.label = any(BUG[est.kind].labels);
        agent.icon = "bug";
      } else if (agent.task === "upgrade") {
        agent.label = any(UPGRADE[est.kind].labels);
        agent.icon = "upgrade";
      } else if (est.kind === "house") {
        // An ordinary day at home: go indoors and stay there.
        agent.label = "Indoors";
        agent.icon = "happy";
        return this.sendTo(agent, est.door);
      } else agent.label = any(WORK[est.kind].labels);
      return this.sendTo(agent, at);
    }
    if (mood === "sleeping" || mood === "waiting") {
      if (agent.home) this.sendTo(agent, agent.home);
      else if (!agent.path.length) agent.arrivedAt = performance.now();
      return;
    }
    if (mood !== "idle") {
      // Thinking and celebrating happen wherever the agent already is.
      if (!agent.path.length) agent.arrivedAt = performance.now();
      return;
    }
    // One roll decides where an idle villager goes next (see ROAM).
    const roll = Math.random();
    const meet = roll < ROAM.chat ? free(this.world.social) : null;
    if (meet) {
      agent.label = meet.label;
      agent.icon = meet.icon;
      return this.sendTo(agent, meet);
    }
    const goHome = roll >= ROAM.chat + ROAM.market && roll < ROAM.chat + ROAM.market + ROAM.home && agent.home && est;
    if (!goHome) {
      const far = roll >= ROAM.chat + ROAM.market + ROAM.home;
      const walk = this.somewhere(agent, !far);
      if (walk) {
        agent.label = far ? any(STROLL) : any(MARKET_STROLL);
        agent.icon = "note";
        return this.sendTo(agent, walk);
      }
    }
    if (agent.home && est) {
      agent.label = any(AT_HOME[est.kind]);
      agent.icon = "happy";
      return this.sendTo(agent, Math.random() < 0.5 ? agent.home : any([agent.home, ...est.yard]));
    }
    if (!agent.path.length) agent.arrivedAt = performance.now();
  }

  /** A walkable tile the agent can reach: around the market, or anywhere in the village. */
  private somewhere(agent: Agent, nearMarket: boolean): Spot | null {
    const { cols, rows, blocked, ground, centre } = this.world;
    const from = this.tileOf(agent);
    for (let tries = 0; tries < 8; tries++) {
      const x = nearMarket
        ? clamp(centre.x + Math.round((Math.random() - 0.5) * 24), 3, cols - 4)
        : 3 + Math.floor(Math.random() * (cols - 6));
      const y = nearMarket
        ? clamp(centre.y - 3 + Math.round((Math.random() - 0.5) * 20), 3, rows - 4)
        : 3 + Math.floor(Math.random() * (rows - 6));
      if (blocked[y * cols + x] || ground[y * cols + x] === G.soil) continue;
      if (this.agents.some((a) => a.spot && a.spot.x === x && a.spot.y === y)) continue;
      if (findPath(blocked, cols, rows, from, { x, y })) return { x, y, face: Math.floor(Math.random() * 4) as Dir };
    }
    return null;
  }

  private tileOf(agent: Agent): Point {
    const { cols, rows } = this.world;
    return { x: clamp(Math.floor(agent.x / TILE), 0, cols - 1), y: clamp(Math.floor(agent.y / TILE), 0, rows - 1) };
  }

  private sendTo(agent: Agent, spot: Spot) {
    const tiles = findPath(this.world.blocked, this.world.cols, this.world.rows, this.tileOf(agent), spot);
    agent.path = tiles ? tiles.map(tileCentre) : [tileCentre(spot)];
    agent.spot = spot;
    agent.face = spot.face;
    agent.arrivedAt = agent.path.length ? 0 : performance.now();
  }

  private stepAgent(agent: Agent, now: number, dt: number) {
    let budget = WALK_SPEED * dt;
    while (agent.path.length && budget > 0) {
      const target = agent.path[0];
      const dx = target.x - agent.x;
      const dy = target.y - agent.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= budget) {
        agent.x = target.x;
        agent.y = target.y;
        agent.path.shift();
        budget -= dist;
      } else {
        agent.x += (dx / dist) * budget;
        agent.y += (dy / dist) * budget;
        budget = 0;
      }
      if (dist > 0.01) agent.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 0 : 2;
    }
    if (agent.path.length || agent.arrivedAt) {
      // Still walking, or already settled: maybe it is time to move on.
      // A cheer is short; after it the villager is free again.
      if (!agent.path.length && !agent.leaving && now > agent.next) this.assign(agent, agent.mood === "done" ? "idle" : agent.mood);
      return;
    }
    // Just arrived. Nobody stays put for long: there is always something else to do.
    agent.arrivedAt = now;
    agent.dir = agent.face;
    // A wave to anyone idling close by, and they wave back.
    if (agent.mood === "idle" && !this.seated(agent)) {
      for (const other of this.agents) {
        if (other === agent || other.inside || other.path.length || !other.arrivedAt || other.mood !== "idle" || this.seated(other)) continue;
        if (Math.hypot(other.x - agent.x, other.y - agent.y) > 40) continue;
        agent.greetAt = now;
        other.greetAt = now + 250;
      }
    }
    if (agent.mood === "idle") agent.next = now + 6000 + Math.random() * 14000;
    else if (WORK_MOODS.has(agent.mood)) {
      agent.inside = agent.active && agent.task === "normal" && agent.est?.kind === "house" && !this.alerted(agent);
      agent.next = agent.inside ? Infinity : now + 7000 + Math.random() * 8000;
    }
  }

  private busy(mood: Mood): boolean {
    return this.agents.some((a) => a.mood === mood && a.arrivedAt > 0);
  }

  private growCrops(count: number) {
    for (let n = 0, tries = 0; n < count && tries < 60; tries++) {
      const i = Math.floor(Math.random() * this.stages.length);
      if (this.stages[i] < 3) {
        this.stages[i]++;
        n++;
      }
    }
  }

  private harvest() {
    for (let i = 0; i < this.stages.length; i++) if (this.stages[i] === 3) this.stages[i] = 0;
  }

  // ---------- update ----------

  private update(now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;

    for (const agent of this.agents) this.stepAgent(agent, now, dt);
    // Crops come on while somebody is tending them.
    if (now - this.lastGrow > 5000) {
      this.lastGrow = now;
      if (this.busy("typing")) this.growCrops(2);
    }
    this.agents = this.agents.filter((a) => !(a.leaving && a.arrivedAt));
    if (this.selected && !this.agents.includes(this.selected)) this.select(null);

    const excited = this.busy("testing");
    for (const a of this.animals) {
      const s = sprite(a.spec.key);
      const moving = now > a.wait;
      if (moving) {
        const dx = a.tx - a.x;
        const dy = a.ty - a.y;
        const dist = Math.hypot(dx, dy);
        const step = a.speed * dt * (excited && !a.spec.swim ? 2 : 1);
        if (dist <= step) {
          a.wait = now + 1200 + Math.random() * 5000;
          a.tx = (a.spec.x0 + Math.random() * (a.spec.x1 - a.spec.x0 + 1)) * TILE;
          a.ty = (a.spec.y0 + Math.random() * (a.spec.y1 - a.spec.y0 + 1)) * TILE;
        } else {
          a.x += (dx / dist) * step;
          a.y += (dy / dist) * step;
          a.d.flip = dx < 0;
        }
      }
      const hop = excited && a.spec.key === "chicken" ? Math.floor(now / 130 + a.x) % 2 * 2 : 0;
      a.d.x = a.x - s.w / 2;
      a.d.y = a.y - s.h - hop;
      a.d.sortY = a.y;
      a.d.frame = moving || a.spec.swim ? Math.floor(now / 260) % 2 : 0;
    }

    if (this.follow && this.selected) {
      this.cam.x += (this.selected.x - this.cam.x) * 0.15;
      this.cam.y += (this.selected.y - 14 - this.cam.y) * 0.15;
    }
    this.clampCamera();
  }

  // ---------- camera ----------

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = window.devicePixelRatio || 1;
    this.view = { w: rect.width, h: rect.height, dpr };
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.minZoom = Math.min(rect.width / this.ww, rect.height / this.wh);
    if (!this.fitted) {
      this.fitted = true;
      this.cam.zoom = this.minZoom;
    }
    this.cam.zoom = clamp(this.cam.zoom, this.minZoom, MAX_ZOOM);
    this.clampCamera();
  }

  private clampCamera() {
    const halfW = this.view.w / this.cam.zoom / 2;
    const halfH = this.view.h / this.cam.zoom / 2;
    const WW = this.ww;
    const WH = this.wh;
    this.cam.x = halfW >= WW / 2 ? WW / 2 : clamp(this.cam.x, halfW, WW - halfW);
    this.cam.y = halfH >= WH / 2 ? WH / 2 : clamp(this.cam.y, halfH, WH - halfH);
  }

  private toWorld(clientX: number, clientY: number): Point {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: this.cam.x + (clientX - rect.left - this.view.w / 2) / this.cam.zoom,
      y: this.cam.y + (clientY - rect.top - this.view.h / 2) / this.cam.zoom,
    };
  }

  private toScreen(p: Point): Point {
    return {
      x: (p.x - this.cam.x) * this.cam.zoom + this.view.w / 2,
      y: (p.y - this.cam.y) * this.cam.zoom + this.view.h / 2,
    };
  }

  /** Zoom by a factor, keeping the given screen point over the same spot. */
  private zoomAt(clientX: number, clientY: number, factor: number) {
    const before = this.toWorld(clientX, clientY);
    this.cam.zoom = clamp(this.cam.zoom * factor, this.minZoom, MAX_ZOOM);
    const after = this.toWorld(clientX, clientY);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.clampCamera();
  }

  private zoomCentre(factor: number) {
    const rect = this.canvas.getBoundingClientRect();
    this.zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  // ---------- input ----------

  private agentAt(clientX: number, clientY: number): Agent | null {
    const p = this.toWorld(clientX, clientY);
    const pad = Math.max(2, 6 / this.cam.zoom); // easier to hit when zoomed out
    let hit: Agent | null = null;
    for (const a of this.agents) {
      if (a.inside) continue;
      if (p.x < a.x - 8 - pad || p.x > a.x + 8 + pad || p.y < a.y - 30 - pad || p.y > a.y + 2 + pad) continue;
      if (!hit || a.y > hit.y) hit = a;
    }
    return hit;
  }

  private bindInput() {
    const canvas = this.canvas;
    let down: { x: number; y: number; id: number } | null = null;
    let dragging = false;

    canvas.addEventListener("pointerdown", (e) => {
      down = { x: e.clientX, y: e.clientY, id: e.pointerId };
      dragging = false;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!down) {
        const over = this.agentAt(e.clientX, e.clientY);
        const place = over ? -1 : this.homeAt(e.clientX, e.clientY);
        canvas.style.cursor = over || place >= 0 ? "pointer" : "grab";
        canvas.title = over ? over.name : place >= 0 ? this.placeNames[place] : "";
        return;
      }
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (!dragging && Math.hypot(dx, dy) < 4) return;
      dragging = true;
      this.setFollow(false);
      canvas.style.cursor = "grabbing";
      this.cam.x -= dx / this.cam.zoom;
      this.cam.y -= dy / this.cam.zoom;
      down.x = e.clientX;
      down.y = e.clientY;
      this.clampCamera();
    });
    const up = (e: PointerEvent) => {
      if (!down) return;
      down = null;
      canvas.style.cursor = "grab";
      if (dragging) return;
      // A click picks a villager, else the establishment under it, else nothing
      // (which is also how the little card is closed).
      const agent = this.agentAt(e.clientX, e.clientY);
      this.select(agent);
      this.selectHome(agent ? -1 : this.homeAt(e.clientX, e.clientY));
      if (agent) agent.reactAt = performance.now();
    };
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", () => (down = null));
    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        // Pinch on a trackpad arrives as a wheel event with ctrlKey set.
        this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0018)));
      },
      { passive: false },
    );
  }

  /** Called with the index of the villager picked (in the order given to setVillage), or -1 for none. */
  onSelect: (index: number) => void = () => {};

  /** Pick out one villager: ring them, zoom in on them and follow them about. */
  focus(index: number) {
    const agent = this.agents[index];
    if (!agent) return;
    this.select(agent);
    this.cam.zoom = clamp(Math.max(this.cam.zoom, FOCUS_ZOOM), this.minZoom, MAX_ZOOM);
    this.cam.x = agent.x;
    this.cam.y = agent.y - 14;
    this.setFollow(true);
    this.clampCamera();
  }

  /** Called when Terminal is pressed on a villager's card: the session owner's index. */
  onTerminal: (index: number) => void = () => {};

  /** Called when Profile (or an establishment's Details) is pressed: the villager's index and which side to show. */
  onProfile: (index: number, show: "session" | "place" | "notes") => void = () => {};

  /** Which establishment (by index) is under a point of the window, or -1. */
  private homeAt(clientX: number, clientY: number): number {
    const p = this.toWorld(clientX, clientY);
    const tx = p.x / TILE;
    const ty = p.y / TILE;
    return this.world.homes.findIndex((h) => tx >= h.area.x && ty >= h.area.y && tx < h.area.x + h.area.w && ty < h.area.y + h.area.h);
  }

  private selectHome(index: number) {
    if (index === this.selectedHome) return;
    this.selectedHome = index;
    if (index >= 0) {
      this.selected = null;
      this.setFollow(false);
      // Its owner's card lights up in the list too.
      this.onSelect(this.homeOwners[index] ?? -1);
    }
    this.card.hidden = index < 0 && !this.selected;
    this.cardText = "";
  }

  /** Pick out one establishment (by its owner's place in the villager list) and bring it into view. */
  focusHome(owner: number) {
    const index = this.homeOwners.indexOf(owner);
    const home = this.world.homes[index];
    if (!home) return;
    this.select(null);
    this.selectHome(index);
    // Close enough to see it well, but never so close that it does not fit.
    const fit = Math.min(this.view.w / ((home.area.w + 6) * TILE), this.view.h / ((home.area.h + 8) * TILE));
    this.cam.zoom = clamp(Math.min(FOCUS_ZOOM, fit), this.minZoom, MAX_ZOOM);
    this.cam.x = (home.area.x + home.area.w / 2) * TILE;
    this.cam.y = (home.area.y + home.area.h / 2) * TILE;
    this.clampCamera();
  }

  private select(agent: Agent | null) {
    if (agent) this.selectedHome = -1;
    if (agent !== this.selected) this.onSelect(agent ? this.agents.indexOf(agent) : -1);
    this.selected = agent;
    this.card.hidden = !agent && this.selectedHome < 0;
    this.cardText = "";
    if (!agent) this.setFollow(false);
  }

  private setFollow(on: boolean) {
    this.follow = on && !!this.selected;
    this.followButton.classList.toggle("on", this.follow);
    this.followButton.title = this.follow ? "Following: the camera stays on this villager. Click to stop." : "Follow: keep the camera on this villager";
    this.followButton.setAttribute("aria-pressed", String(this.follow));
  }

  /** Show the memory readout and keep it fresh, or hide it and stop asking. */
  private watchMemory(show: boolean) {
    // VS Code has no figure for the town alone (its webview shares processes).
    if (HOST === "vscode") show = false;
    this.memoryWanted = show;
    // Not asked for while the village is paused; setPaused(false) starts it again.
    if (this.paused) show = false;
    this.memory.hidden = !show;
    window.clearInterval(this.memoryTimer);
    this.memoryTimer = 0;
    if (!show) return;
    const read = async () => {
      const bytes = await appMemory();
      this.memory.textContent = bytes === null ? "– MB" : `${Math.round(bytes / 1048576)} MB`;
    };
    void read();
    this.memoryTimer = window.setInterval(read, 2000);
  }

  private buildUi(host: HTMLElement) {
    const stats = document.createElement("div");
    stats.className = "scene-stats";
    stats.append(this.memory, this.fps);
    host.append(stats);
    const zoom = document.createElement("div");
    zoom.className = "scene-zoom";
    const button = (label: string, title: string, action: () => void) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", action);
      return b;
    };
    const modes: ClockMode[] = ["cycle", "real", "day", "night"];
    let saved: string | null = null;
    try {
      saved = localStorage.getItem("village-clock");
    } catch {
      // No storage: start on the fast cycle.
    }
    this.setClock(modes.find((m) => m === saved) ?? "cycle");
    this.clockButton = button("", "Time of day. Click to switch: fast day and night cycle, your real clock, always day, always night", () =>
      this.setClock(modes[(modes.indexOf(this.clock.mode) + 1) % modes.length]),
    );
    const settingsButton = button("", "Settings", openSettings);
    settingsButton.className = "settings-open";
    settingsButton.setAttribute("aria-label", "Settings");
    // A little pixel cog: eight teeth round a body with a hole in it.
    const cog = document.createElement("canvas");
    cog.width = cog.height = 11;
    const cogPen = cog.getContext("2d")!;
    cogPen.fillStyle = "#3b2616";
    for (const [x, y, w, h] of [[2, 2, 7, 7], [4, 0, 3, 2], [4, 9, 3, 2], [0, 4, 2, 3], [9, 4, 2, 3], [1, 1, 2, 2], [8, 1, 2, 2], [1, 8, 2, 2], [8, 8, 2, 2]]) {
      cogPen.fillRect(x, y, w, h);
    }
    cogPen.clearRect(4, 4, 3, 3);
    settingsButton.append(cog);
    onSettings((s) => {
      this.ambienceOn = s.ambience;
      this.fps.hidden = !s.showFps;
      this.watchMemory(s.showMemory);
    });
    zoom.append(
      this.clockButton,
      button("+", "Zoom in", () => this.zoomCentre(1.5)),
      button("−", "Zoom out", () => this.zoomCentre(1 / 1.5)),
      button("Fit", "Show the whole village", () => {
        this.setFollow(false);
        this.cam.zoom = this.minZoom;
        this.clampCamera();
      }),
      settingsButton,
    );

    // The card: the villager's portrait beside their name, their job and
    // what they are up to, then what Claude last said, then the buttons.
    const head = document.createElement("div");
    head.className = "agent-head";
    this.cardFace.className = "agent-portrait";
    const who = document.createElement("div");
    who.className = "agent-who";
    const name = document.createElement("div");
    name.className = "agent-name";
    const role = document.createElement("div");
    role.className = "agent-role";
    const doing = document.createElement("div");
    doing.className = "agent-doing";
    who.append(name, role, doing);
    head.append(this.cardFace, who);
    const body = document.createElement("div");
    body.className = "agent-body";
    const actions = document.createElement("div");
    actions.className = "agent-actions";
    this.followButton = button("", "Follow: keep the camera on this villager", () => this.setFollow(!this.follow));
    this.followButton.className = "follow";
    // A little pixel target: ring, centre dot and four ticks.
    const target = document.createElement("canvas");
    target.width = target.height = 11;
    const pen = target.getContext("2d")!;
    pen.fillStyle = "#3b2616";
    for (const [x, y, w, h] of [[3, 1, 5, 1], [3, 9, 5, 1], [1, 3, 1, 5], [9, 3, 1, 5], [2, 2, 1, 1], [8, 2, 1, 1], [2, 8, 1, 1], [8, 8, 1, 1], [5, 5, 1, 1], [5, 0, 1, 3], [5, 8, 1, 3], [0, 5, 3, 1], [8, 5, 3, 1]]) {
      pen.fillRect(x, y, w, h);
    }
    this.followButton.append(target);
    this.profileButton = button("Profile", "Everything about this session", () => {
      if (this.selectedHome >= 0) this.onProfile(this.homeOwners[this.selectedHome] ?? -1, "place");
      else if (this.selected) this.onProfile(this.selected.profile, "session");
    });
    this.terminalButton = button("Terminal", "Open this session in a terminal", () => {
      if (this.selected) this.onTerminal(this.selected.profile);
    });
    // Names the tutorial finds these buttons by.
    this.clockButton.dataset.tour = "clock";
    this.profileButton.dataset.tour = "profile";
    this.terminalButton.dataset.tour = "terminal";
    actions.append(this.followButton, this.profileButton, this.terminalButton);
    this.card.append(head, body, actions);
    host.append(zoom, this.card);
  }

  private updateCard() {
    const agent = this.selected;
    const home = this.world.homes[this.selectedHome];
    if (!agent && !home) return;
    const owner = home ? this.agents[this.homeOwners[this.selectedHome]] : null;
    const title = agent ? agent.name : this.placeNames[this.selectedHome];
    const role = agent ? agent.role : owner ? `Belongs to ${owner.name}` : "";
    const doing = agent ? (this.alerted(agent) ? "Needs you" : agent.label) : "";
    const detail = agent ? agent.text : "";
    // The face follows the mood; the owner's face shows on their establishment.
    const face = agent ?? owner;
    const portrait = face ? portraitFor(face.look, agent && this.alerted(agent) ? "worried" : FACE[face.mood]) : "";
    const text = `${title}|${role}|${doing}|${detail}|${portrait}`;
    if (text !== this.cardText) {
      this.cardText = text;
      const [name, roleLine, doingLine] = this.card.querySelectorAll<HTMLElement>(".agent-who > div");
      const body = this.card.querySelector<HTMLElement>(".agent-body")!;
      name.textContent = title.charAt(0).toUpperCase() + title.slice(1);
      roleLine.textContent = role;
      roleLine.hidden = !role;
      doingLine.textContent = doing;
      doingLine.hidden = !doing;
      doingLine.classList.toggle("alert", !!agent && this.alerted(agent));
      body.textContent = detail;
      body.hidden = !detail;
      this.cardFace.hidden = !portrait;
      if (portrait && this.cardFace.dataset.key !== portrait) {
        this.cardFace.dataset.key = portrait;
        this.cardFace.replaceChildren(pixelPicture(portrait, 2));
      }
      this.followButton.hidden = !agent;
      this.profileButton.textContent = agent ? "Profile" : "Details";
      this.profileButton.hidden = agent ? agent.profile < 0 : false;
      this.terminalButton.hidden = !agent || agent.profile < 0;
    }
    // The card floats over the villager's head, or over the establishment.
    const anchor = agent
      ? { x: agent.x, y: agent.y - 56 - (this.seated(agent) ? SEAT : 0) }
      : { x: (home.area.x + home.area.w / 2) * TILE, y: home.area.y * TILE };
    const head = this.toScreen(anchor);
    const w = this.card.offsetWidth;
    const h = this.card.offsetHeight;
    const x = clamp(head.x - w / 2, 6, Math.max(6, this.view.w - w - 6));
    const y = head.y - h - 8 < 6 ? head.y + 66 * this.cam.zoom : head.y - h - 8;
    this.card.style.transform = `translate(${Math.round(x)}px, ${Math.round(clamp(y, 6, this.view.h - h - 6))}px)`;
  }

  // ---------- drawing ----------

  private draw(now: number) {
    const ctx = this.ctx;
    const { w, h, dpr } = this.view;
    const scale = this.cam.zoom * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#24402e";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(
      scale, 0, 0, scale,
      Math.round((w * dpr) / 2 - this.cam.x * scale),
      Math.round((h * dpr) / 2 - this.cam.y * scale),
    );
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.ww, this.wh);
    ctx.clip();

    const x0 = this.cam.x - w / this.cam.zoom / 2;
    const y0 = this.cam.y - h / this.cam.zoom / 2;
    const x1 = x0 + w / this.cam.zoom;
    const y1 = y0 + h / this.cam.zoom;

    // Zoomed out, the scenery comes from the baked picture; close up there
    // is little enough in view to draw it piece by piece, swaying.
    const far = ((x1 - x0) * (y1 - y0)) / (TILE * TILE) > FAR_TILES;
    const vx = Math.max(0, Math.floor(x0));
    const vy = Math.max(0, Math.floor(y0));
    const vw = Math.min(this.ww, Math.ceil(x1)) - vx;
    const vh = Math.min(this.wh, Math.ceil(y1)) - vy;
    if (vw > 0 && vh > 0) ctx.drawImage(far ? this.baked : this.ground, vx * GROUND_RES, vy * GROUND_RES, vw * GROUND_RES, vh * GROUND_RES, vx, vy, vw, vh);

    // A little movement on the water.
    const { ground, cols: COLS, rows: ROWS } = this.world;
    const beat = Math.floor(now / 650);
    for (let ty = Math.max(0, Math.floor(y0 / TILE)); ty <= Math.min(ROWS - 1, Math.floor(y1 / TILE)); ty++) {
      for (let tx = Math.max(0, Math.floor(x0 / TILE)); tx <= Math.min(COLS - 1, Math.floor(x1 / TILE)); tx++) {
        if (ground[ty * COLS + tx] === G.water && (tx * 7 + ty * 13) % 4 === 0) {
          drawSprite(ctx, "water-shine", tx * TILE, ty * TILE, (beat + tx + ty) % 2);
        }
      }
    }

    this.light = this.daylight(now);
    this.sky = skyAt(this.dayNow(now), this.light.hour);
    for (const l of this.lamps) l.d.frame = this.light.dark > l.at ? 1 : 0;
    this.seeThrough(now);

    // Everything that stands up, back to front.
    const milling = this.busy("running");
    const list: Drawable[] = [];
    for (const d of far ? this.lively : this.statics) {
      if (d.x > x1 || d.x + d.w < x0 || d.y > y1 || d.y + d.h < y0) continue;
      if (d.crop >= 0) d.frame = this.stages[d.crop];
      else if (d.tag === "sway") {
        // Each tree keeps its own timing so they do not move in step.
        d.frame = SWAY[Math.floor((now + ((d.x * 37 + d.y * 91) % 2080)) / d.anim) % SWAY.length];
      } else if (d.anim) d.frame = Math.floor(now / (d.tag === "blades" && milling ? 60 : d.anim));
      list.push(d);
    }
    for (const a of this.animals) {
      if (a.d.x > x1 || a.d.x + a.d.w < x0 || a.d.y > y1 || a.d.y + a.d.h < y0) continue;
      list.push(a.d);
    }
    for (const a of this.agents) {
      a.d.sortY = a.y;
      list.push(a.d);
    }
    list.sort((a, b) => a.sortY - b.sortY);
    for (const d of list) {
      if (d.agent) {
        this.drawAgent(d.agent, now);
        if (far) this.drawInFront(d.agent.x - 28, d.agent.y - 46, 56, 50, d.sortY);
      } else {
        if (d.fade < 1) ctx.globalAlpha = d.fade;
        drawSprite(ctx, d.key, d.x, d.y, d.frame, d.flip);
        ctx.globalAlpha = 1;
        if (far) this.drawInFront(d.x, d.y, d.w, d.h, d.sortY);
      }
    }

    this.drawAmbience(now, { x0, y0, x1, y1 });
    this.drawHomeMark(now);

    for (const a of this.agents) this.drawBubble(a, now);
    ctx.restore();
    this.updateCard();
    this.updateClock();
  }

  /**
   * Make tall scenery that stands in front of a villager see-through, as in
   * farm games where you can still see yourself behind a tree, and let it
   * turn solid again once they have walked on. A villager counts as hidden
   * when at least two of four points on their head and body fall on solid
   * pixels of something drawn after them.
   */
  private seeThrough(now: number) {
    const step = Math.min(100, now - this.fadedAt) / SEE_THROUGH_MS;
    this.fadedAt = now;
    const hiding = new Set<Drawable>();
    const across = Math.ceil(this.ww / CELL);
    for (const a of this.agents) {
      if (a.inside) continue;
      const ax = Math.round(a.x);
      const ay = Math.round(a.y);
      const points = [[ax, ay - 24], [ax, ay - 13], [ax - 4, ay - 19], [ax + 4, ay - 19]];
      for (let cy = Math.max(0, Math.floor((ay - 30) / CELL)); cy <= Math.floor(ay / CELL); cy++) {
        for (let cx = Math.max(0, Math.floor((ax - 8) / CELL)); cx <= Math.floor((ax + 8) / CELL); cx++) {
          for (const s of this.cells.get(cy * across + cx) ?? []) {
            if (s.sortY <= a.y || s.h < SEE_THROUGH_TALL || hiding.has(s)) continue;
            const solid = this.solidOf(s.key);
            let covered = 0;
            for (const [px, py] of points) {
              const lx = px - s.x;
              const ly = py - s.y;
              if (lx < 0 || ly < 0 || lx >= s.w || ly >= s.h) continue;
              if (solid[ly * s.w + (s.flip ? s.w - 1 - lx : lx)]) covered++;
            }
            if (covered >= 2) hiding.add(s);
          }
        }
      }
    }
    for (const s of hiding) this.fading.add(s);
    for (const s of this.fading) {
      if (hiding.has(s)) s.fade = Math.max(SEE_THROUGH, s.fade - step);
      else if ((s.fade = Math.min(1, s.fade + step)) === 1) this.fading.delete(s);
    }
  }

  /** Which village pixels of a sprite's first frame are solid. */
  private solidOf(key: string): Uint8Array {
    let solid = this.solid.get(key);
    if (solid) return solid;
    const s = sprite(key);
    const canvas = document.createElement("canvas");
    canvas.width = s.w;
    canvas.height = s.h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    drawSprite(ctx, key, 0, 0);
    const data = ctx.getImageData(0, 0, s.w, s.h).data;
    solid = new Uint8Array(s.w * s.h);
    for (let i = 0; i < solid.length; i++) solid[i] = data[i * 4 + 3] > 140 ? 1 : 0;
    this.solid.set(key, solid);
    return solid;
  }

  /** Corner marks round the establishment that is picked, gently pulsing. */
  private drawHomeMark(now: number) {
    const home = this.world.homes[this.selectedHome];
    if (!home) return;
    const ctx = this.ctx;
    const grow = Math.floor(now / 400) % 2;
    const x0 = home.area.x * TILE - 3 - grow;
    const y0 = home.area.y * TILE - 3 - grow;
    const x1 = (home.area.x + home.area.w) * TILE + 3 + grow;
    const y1 = (home.area.y + home.area.h) * TILE + 3 + grow;
    const arm = 10;
    for (const [color, t, o] of [["#3b2616", 4, -1], ["#fff7e3", 2, 0]] as const) {
      ctx.fillStyle = color;
      for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) {
        const ax = sx > 0 ? cx + o : cx - arm - o - (t - 2) + 2;
        const ay = sy > 0 ? cy + o : cy - t - o + 2;
        ctx.fillRect(ax, ay, arm + (t - 2), t); // the arm along the top or bottom
        const bx = sx > 0 ? cx + o : cx - t - o + 2;
        const by = sy > 0 ? cy + o : cy - arm - o - (t - 2) + 2;
        ctx.fillRect(bx, by, t, arm + (t - 2)); // the arm down the side
      }
    }
  }

  /** The hour of the day (0 to 24) the village is showing. */
  /** Which village day it is: on the fast cycle, days since the app started; on the real clock, the date. */
  private dayNow(now: number): number {
    const c = this.clock;
    if (c.mode === "real") {
      const d = new Date();
      return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / 86400000);
    }
    if (c.mode === "cycle") return this.dayBase + Math.floor((c.hour + ((now - c.at) / DAY_MS) * 24) / 24);
    return this.dayBase;
  }

  private hourNow(now: number): number {
    const c = this.clock;
    if (c.mode === "day") return 12;
    if (c.mode === "night") return 22;
    if (c.mode === "real") {
      const d = new Date();
      return d.getHours() + d.getMinutes() / 60;
    }
    return (c.hour + ((now - c.at) / DAY_MS) * 24) % 24;
  }

  private setClock(mode: ClockMode) {
    const now = performance.now();
    const d = new Date();
    // The fast cycle carries on from whatever hour was showing, or starts in the morning.
    this.clock = { mode, hour: mode === "cycle" ? (this.clock.at ? this.hourNow(now) : 8) : d.getHours(), at: now };
    try {
      localStorage.setItem("village-clock", mode);
    } catch {
      // Storage can be unavailable; the choice just will not be remembered.
    }
  }

  /**
   * Light for the time of day: how dark it is (0 to 1) and how much warm
   * sunrise or sunset glow there is (0 to 1).
   */
  private daylight(now: number): { hour: number; dark: number; warm: number } {
    const h = this.hourNow(now);
    const ramp = (from: number, to: number) => clamp((h - from) / (to - from), 0, 1);
    if (h >= 12) {
      const dark = ramp(18.5, 20);
      return { hour: h, dark, warm: ramp(17, 18.5) * (1 - dark) };
    }
    const dark = 1 - ramp(5, 6.5);
    return { hour: h, dark, warm: ramp(5, 6.5) * (1 - ramp(6.5, 8)) };
  }

  private updateClock() {
    const { hour, dark } = this.light;
    const minutes = Math.floor((hour % 1) * 6) * 10; // ten-minute steps, so the label is calm
    const time = `${String(Math.floor(hour)).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
    const symbol = this.ambienceOn ? skySymbol(this.sky, dark > 0.5) : dark > 0.5 ? "☾" : "☀";
    const text = `${symbol} ${time} · ${CLOCK_LABEL[this.clock.mode]}`;
    if (this.clockButton.textContent !== text) this.clockButton.textContent = text;
  }

  /**
   * Chimney smoke, the weather, the colour of the hour, and the small living
   * things of day and night (see ambience.ts).
   */
  private drawAmbience(now: number, view: View) {
    const ctx = this.ctx;
    const { dark, hour } = this.light;
    const WW = this.ww;
    const WH = this.wh;
    const size = { w: WW, h: WH };
    const sky = this.ambienceOn ? this.sky : { weather: "clear" as const, rain: 0, cloud: 0, mist: 0 };

    for (const chimney of this.chimneys) {
      for (let k = 0; k < 4; k++) {
        const p = (now / 3200 + k / 4) % 1;
        const size = 3 + Math.round(p * 3);
        ctx.fillStyle = `rgba(243, 238, 230, ${0.75 * (1 - p)})`;
        ctx.fillRect(
          Math.round(chimney.x + Math.sin(p * 5 + k) * 3 + p * 6),
          Math.round(chimney.y - p * 30),
          size,
          size,
        );
      }
    }

    if (this.ambienceOn) {
      this.ambience.drawLife(ctx, view, now, sky, dark);
      this.ambience.drawCloudShadows(ctx, view, now, sky, dark, size);
    }

    if (dark < 0.5 && sky.rain < 0.2) {
      // Petals and leaves on the breeze.
      const colors = ["#fbd0dc", "#fff3b0", "#ffffff", "#c9ec9a"];
      for (let i = 0; i < 40; i++) {
        const x = (hash(i) * WW + now * 0.012 * (0.5 + hash(i + 9))) % WW;
        const y = (hash(i + 3) * WH + now * 0.005 + Math.sin(now / 900 + i) * 6) % WH;
        ctx.fillStyle = colors[i % colors.length];
        ctx.fillRect(Math.round(x), Math.round(y), 2, 1);
      }
    }

    if (this.ambienceOn) this.ambience.drawGrade(ctx, view, hour, sky);
    else if (this.light.warm > 0) {
      ctx.fillStyle = `rgba(255, 150, 80, ${0.2 * this.light.warm})`;
      ctx.fillRect(0, 0, WW, WH);
    }
    if (dark > 0) {
      // The darkness, already holding every pool of light.
      const smooth = ctx.imageSmoothingEnabled;
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = dark;
      ctx.drawImage(this.night, 0, 0, WW, WH);
      ctx.globalAlpha = 1;
      ctx.imageSmoothingEnabled = smooth;
    }
    if (dark > 0.3) {
      ctx.fillStyle = "rgba(255, 224, 140, 0.95)";
      for (const p of this.windows) ctx.fillRect(p.x, p.y, 10, 10);
    }
    // The glass of each lit lamp, untouched by the dark.
    for (const { d } of this.lamps) if (d.frame) drawSprite(ctx, "lamp-glow", d.x, d.y);
    if (this.ambienceOn) this.ambience.drawNight(ctx, view, now, dark, this.lights);
    if (dark > 0.5 && sky.rain < 0.2) {
      for (let i = 0; i < 46; i++) {
        const glow = 0.5 + 0.5 * Math.sin(now / 420 + i * 1.7);
        const x = Math.round(hash(i + 20) * WW + Math.sin(now / 1700 + i * 2) * 14);
        const y = Math.round(hash(i + 60) * WH + Math.cos(now / 2100 + i) * 10);
        ctx.fillStyle = `rgba(233, 255, 154, ${0.22 * glow})`;
        ctx.fillRect(x - 1, y - 1, 3, 3);
        ctx.fillStyle = `rgba(245, 255, 190, ${glow})`;
        ctx.fillRect(x, y, 1, 1);
      }
    }
    if (this.ambienceOn) this.ambience.drawWeather(ctx, view, now, sky, dark, size);
  }

  private hop(agent: Agent, now: number): number {
    const sinceReact = now - agent.reactAt;
    if (sinceReact < 700) return Math.round(Math.abs(Math.sin(sinceReact / 110)) * 5);
    if (!agent.arrivedAt) return 0;
    const settled = now - agent.arrivedAt;
    if (agent.mood === "done" && settled < 1400) return Math.round(Math.abs(Math.sin(settled / 140)) * 5);
    if (agent.mood === "waiting") return Math.floor(now / 260) % 2;
    // Waving for attention: a little jump every second or so.
    if (this.alerted(agent)) {
      const beat = (now + agent.id * 130) % 1100;
      return beat < 440 ? Math.round(Math.sin((beat / 440) * Math.PI) * 4) : 0;
    }
    return 0;
  }

  /** Whether the villager is sitting down on a bench. */
  private seated(agent: Agent): boolean {
    return !agent.path.length && agent.arrivedAt > 0 && agent.mood === "idle" && !!(agent.spot as Hangout | null)?.seat;
  }

  /**
   * Which frame of the villager's sheet to draw (see VILLAGER_ROWS in
   * villager.ts), mirrored or not, and how far up to draw it.
   */
  private pose(agent: Agent, now: number, facing: Dir, special: boolean, working: boolean): { frame: number; flip: boolean; lift: number } {
    const at = (row: number, col: number, flip = false, lift = 0) => ({ frame: row * 4 + col, flip, lift });
    const wave = (ms: number) => at(ROW.gesture, Math.floor(now / ms) % 2 ? GESTURE.waveB : GESTURE.waveA);
    if (agent.path.length) return at(agent.dir, Math.floor(now / 110) % 4);
    if (special) return at(ROW.work, Math.floor(now / (agent.task === "bug" ? 150 : 260)) % 4, facing === 3);
    if (now - agent.reactAt < REACT_MS) return wave(170);
    if (this.alerted(agent)) return Math.floor((now + agent.id * 130) / 1100) % 3 ? wave(220) : at(ROW.idle, 0);
    if (!agent.arrivedAt) return at(facing, 0);
    const settled = now - agent.arrivedAt;
    if (agent.mood === "done" && settled < CHEER_MS) return at(ROW.gesture, GESTURE.cheer);
    if (agent.mood === "sleeping") return at(ROW.gesture, GESTURE.asleep);
    if (this.seated(agent)) return at(ROW.sit, agent.face, false, SEAT);
    const greet = now - agent.greetAt;
    if (greet >= 0 && greet < GREET_MS) return wave(200);
    // Waiting for an answer: a small wave now and then.
    if (agent.mood === "waiting") return (now + agent.id * 211) % 3000 < 900 ? wave(220) : at(ROW.idle, 0);
    // At work, a little bob in the direction of the job.
    if (working) return at(facing, Math.floor(now / 320) % 2);
    if (facing !== 0) return at(facing, 0);
    // Standing about facing us: a blink every few seconds, and a slow breath.
    const t = (now + agent.id * 997) % 4300;
    return at(ROW.idle, t < 140 ? 1 : t > 2000 && t < 2900 ? 2 : 0);
  }

  private drawAgent(agent: Agent, now: number) {
    if (agent.inside) return;
    const ctx = this.ctx;
    const y = Math.round(agent.y);
    const hop = this.hop(agent, now);
    // In a fight the villager lunges at the pest; building, they lean into the work.
    const special = agent.active && agent.arrivedAt > 0 && agent.task !== "normal" && WORK_MOODS.has(agent.mood);
    // The pest or the building job is always beside them, never hidden behind or in front.
    const facing: Dir = special && agent.dir % 2 === 0 ? (agent.id % 2 ? 1 : 3) : agent.dir;
    const [ax, ay] = AHEAD[facing];
    const lunge = special ? Math.round(Math.abs(Math.sin(now / (agent.task === "bug" ? 150 : 260) + agent.id)) * (agent.task === "bug" ? 4 : 1)) : 0;
    const x = Math.round(agent.x) + ax * lunge;
    const settled = agent.arrivedAt > 0;
    const working = settled && WORK_MOODS.has(agent.mood);
    const reacting = now - agent.reactAt < REACT_MS;

    if (agent === this.selected) drawSprite(ctx, "ring", x - 11, y - 4);
    if (!this.seated(agent)) drawSprite(ctx, "shadow", x - 7, y - 2);

    const pose = this.pose(agent, now, facing, special, working);
    drawSprite(ctx, agent.d.key, x - 8, y - 30 - hop + ay * lunge - pose.lift, pose.frame, pose.flip);

    if (!settled || reacting) return;
    if (special && agent.est) {
      const bug = agent.task === "bug";
      const key = bug ? BUG[agent.est.kind].pest : UPGRADE[agent.est.kind].job;
      const s = sprite(key);
      // The pest darts about just out of reach; the building job stays put.
      const dodge = bug ? Math.round(Math.sin(now / 210 + agent.id * 2) * 4) : 0;
      const jump = bug ? Math.round(Math.abs(Math.sin(now / 170 + agent.id)) * 3) : 0;
      const px = Math.round(agent.x) + ax * 17 + (ay ? dodge : 0) - s.w / 2;
      const py = Math.round(agent.y) + ay * 13 + (ax ? dodge / 2 : 0) - s.h + 2 - jump;
      drawSprite(ctx, key, Math.round(px), Math.round(py), Math.floor(now / (bug ? 150 : 260)) % s.cols, bug && ax < 0);
      // A flash where each blow lands.
      if (Math.floor(now / (bug ? 300 : 520) + agent.id) % 2 === 0) drawSprite(ctx, "fx-hit", Math.round(px + s.w / 2 - 5), Math.round(py + (bug ? 0 : -4)));
    } else if (agent.mood === "typing") drawSprite(ctx, "fx-can", x + 5, y - 20, Math.floor(now / 200));
    else if (agent.mood === "data") drawSprite(ctx, "fx-rod", x - 27, y - 28, Math.floor(now / 500));
    else if (agent.mood === "testing") drawSprite(ctx, "fx-feed", x + 6, y - 16, Math.floor(now / 160));
    else if (agent.mood === "shipping") {
      const t = (now % 900) / 900;
      drawSprite(ctx, "fx-parcel", x + 4 + t * 22, y - 22 - Math.sin(t * Math.PI) * 10 + t * 8);
    } else if (agent.mood === "done") drawSprite(ctx, "fx-sparkle", x - 14, y - 36, Math.floor(now / 170));
  }

  /** The bubble over an agent's head says what it is up to. */
  private drawBubble(agent: Agent, now: number) {
    if (agent.inside) return;
    if (this.alerted(agent)) {
      const x = Math.round(agent.x) - 10;
      const y = Math.round(agent.y) - 54 - this.hop(agent, now) - (this.seated(agent) ? SEAT : 0);
      drawSprite(this.ctx, "bubble", x, y);
      drawSprite(this.ctx, "icon-waiting", x + 4, y + 3);
      return;
    }
    const reacting = now - agent.reactAt < REACT_MS;
    const fresh = agent.arrivedAt > 0 && now - agent.arrivedAt < 2600;
    const always = agent.mood === "thinking" || agent.mood === "waiting" || agent.mood === "sleeping" || (agent.active && agent.task !== "normal");
    if (!reacting && !always && !fresh && agent.arrivedAt > 0) return;
    const icon = reacting ? "happy" : agent.icon;
    const x = Math.round(agent.x) - 10;
    const y = Math.round(agent.y) - 54 - this.hop(agent, now) - (this.seated(agent) ? SEAT : 0);
    drawSprite(this.ctx, "bubble", x, y);
    drawSprite(this.ctx, `icon-${icon}`, x + 4, y + 3, icon === "thinking" ? Math.floor(now / 320) : 0);
  }
}
