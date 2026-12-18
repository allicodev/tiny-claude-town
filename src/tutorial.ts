// The tutorial: a hands-on tour of the village for someone new. Each step
// lights up the real thing it is about, and most ask the visitor to try it;
// doing so moves the tour on. It comes up each time a project opens until
// "Don't show again" is ticked, and can be run again from the settings.

import { pixelPicture } from "./panel.ts";
import type { Scene } from "./scene.ts";
import { addSettingsAction, setSetting, settings } from "./settings.ts";
import { characterFor, sprite } from "./sprites.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector);

type Step = {
  title: string;
  text: string;
  /** Sprites shown at the top of the card, for steps with nothing to light up. */
  art?: [key: string, frame?: number][];
  /** The part of the window this step is about, lit up while it shows. */
  target?: string;
  /** Something for the visitor to do, shown as "Try it". */
  task?: string;
  /** Get the window ready for this step: open what it talks about, close what is in the way. */
  before?: () => void;
  /**
   * Watch for the task being done and call `done` when it is. Returns how to
   * stop watching. A step with this lets clicks through to its lit part.
   */
  until?: (done: () => void) => () => void;
};

const GUIDE = "person";
const CARD = "#stage .agent-card";

/** The village on show, which the tour needs to pick a villager out. */
let village: Scene | null = null;

/** Call `done` when something matching `selector` is clicked. */
const clicked = (selector: string) => (done: () => void) => {
  const onClick = (e: MouseEvent) => (e.target as Element | null)?.closest?.(selector) && done();
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
};

/** Call `done` when the village has been dragged or zoomed. */
const explored = (done: () => void) => {
  const canvas = find("#scene");
  let from: PointerEvent | null = null;
  const down = (e: PointerEvent) => (from = e);
  const up = (e: PointerEvent) => {
    if (from && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 12) done();
    from = null;
  };
  canvas?.addEventListener("pointerdown", down);
  canvas?.addEventListener("wheel", done, { passive: true });
  window.addEventListener("pointerup", up);
  return () => {
    canvas?.removeEventListener("pointerdown", down);
    canvas?.removeEventListener("wheel", done);
    window.removeEventListener("pointerup", up);
  };
};

const closeProfile = () => find(".profile-veil .profile-close")?.click();

/** Make sure a villager's card is on show: pick the first villager if none is. */
function withVillager() {
  closeProfile();
  const card = find(CARD);
  if (!card || card.hidden || find(`${CARD} .follow`)?.hidden) village?.focus(0);
}

const STEPS: Step[] = [
  {
    title: "Welcome to the village",
    text: "Every Claude Code session in this project lives here as a villager, with a place of their own: a house, a farm, livestock or a lake. This short tour shows you round. You will try things as we go.",
    art: [["tree-apple"], [GUIDE], ["campfire"], ["cottage"]],
    before: closeProfile,
  },
  {
    title: "Look around",
    text: "The village is yours to explore. Drag it to move about. Scroll or pinch to zoom in and out.",
    target: "#scene",
    task: "Drag the village, or zoom it.",
    before: closeProfile,
    until: explored,
  },
  {
    title: "The sessions list",
    text: "Everyone in the village is listed here, grouped by how much history their session has. The Repos tab lists your repos: pick one to go to its village, and terminals keep running in the others.",
    target: ".list-sessions .session-card",
    task: "Click this session to go and find its villager.",
    before: () => {
      closeProfile();
      if (document.body.classList.contains("left-hidden")) find("#panel-left-show")?.click();
      if (find(".list-sessions")?.hidden) find(".panel-tab")?.click();
      find("#panel-left .list-sessions")?.scrollTo?.(0, 0);
    },
    until: clicked(".list-sessions .session-card"),
  },
  {
    title: "A villager's card",
    text: "There they are, ringed in the village, with their card over their head: the session's name, its size and rank, and the place they keep. Clicking a villager in the village brings up the same card.",
    target: CARD,
    before: withVillager,
  },
  {
    title: "Follow",
    text: "The target button keeps the camera on this villager as they walk about. It is lit while following.",
    target: `${CARD} .follow`,
    task: "Click the target to let go of them.",
    before: withVillager,
    until: clicked(`${CARD} .follow`),
  },
  {
    title: "Profile",
    text: "Profile opens everything known about this villager's session.",
    target: '[data-tour="profile"]',
    task: "Click Profile.",
    before: withVillager,
    until: clicked('[data-tour="profile"]'),
  },
  {
    title: "The profile window",
    text: "This side is the session: its rank, how busy it has been, the tools it used. The Notes tab keeps notes and reminders for it; Claude adds to them too when you ask it to remember something. (Click an establishment in the village to see whose it is and how it grows.)",
    target: ".profile",
    task: "Click the Notes tab.",
    before: () => {
      if (find(".profile-veil")) return;
      withVillager();
      find('[data-tour="profile"]')?.click();
    },
    until: clicked(".profile-tab:nth-of-type(2)"),
  },
  {
    title: "Terminal",
    text: "Terminal resumes this villager's session in a real terminal on the right. While Claude is running there, the villager works at their place and their agents come out to help. When it is done they cheer and stroll back to the market.",
    target: '[data-tour="terminal"]',
    before: withVillager,
  },
  {
    title: "Time of day",
    text: "The village has a day and a night. The clock runs a fast cycle, follows your real clock, or stays on day or night.",
    target: '[data-tour="clock"]',
    task: "Click the clock to change it.",
    before: closeProfile,
    until: clicked('[data-tour="clock"]'),
  },
  {
    title: "Zoom, fit and settings",
    text: "Plus and minus zoom in and out, and Fit shows the whole village. The cog opens the settings, where this tour can be run again.",
    target: ".scene-zoom",
    before: closeProfile,
  },
  {
    title: "Other projects",
    text: "This bar names the repo you are in. Title takes you back to the title screen; to go to another repo, use the Repos tab on the left. Sessions left open in terminals keep running.",
    target: ".village-bar",
    before: closeProfile,
  },
  {
    title: "That is the tour",
    text: "You can run it again any time from the settings, under the cog. Enjoy the village.",
    art: [["flower-a"], [GUIDE], ["fountain"], ["flower-b"]],
    before: closeProfile,
  },
];

let shut: (() => void) | null = null;

/** Run the tutorial now, from the first step. */
export function startTutorial() {
  shut?.();
  const veil = el("div", "tutorial");
  const shade = el("div", "tutorial-shade");
  const light = el("div", "tutorial-light");
  const card = el("div", "tutorial-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Tutorial");
  const art = el("div", "tutorial-art");
  const count = el("span", "tutorial-count");
  const heading = el("h2", "tutorial-title");
  const text = el("p", "tutorial-text");
  const task = el("p", "tutorial-task");
  const never = el("label", "tutorial-never");
  const tick = el("input", "");
  tick.type = "checkbox";
  tick.checked = !settings().showTutorial;
  never.append(tick, el("span", "", "Don't show again"));
  const skip = el("button", "tutorial-skip", "Skip");
  const back = el("button", "", "Back");
  const next = el("button", "tutorial-next");
  const buttons = el("div", "tutorial-buttons");
  buttons.append(skip, back, next);
  const foot = el("div", "tutorial-foot");
  foot.append(never, buttons);
  card.append(art, count, heading, text, task, foot);
  veil.append(shade, light, card);

  let at = 0;
  let stopWatching = () => {};
  let moveOn = 0;
  let frame = 0;
  let lit = ""; // where the light was last put, so the card moves only when it must

  /** The lit part's edges on screen, or null when the step has nothing on show to light. */
  const box = () => {
    const found = STEPS[at].target ? find(STEPS[at].target!) : null;
    const b = found?.getBoundingClientRect();
    if (!b || b.width < 8 || b.height < 8) return null;
    const pad = 6;
    return {
      l: Math.max(0, Math.round(b.left - pad)),
      t: Math.max(0, Math.round(b.top - pad)),
      r: Math.min(window.innerWidth, Math.round(b.right + pad)),
      b: Math.min(window.innerHeight, Math.round(b.bottom + pad)),
    };
  };

  /** Put the card beside the lit part, on the side with the most room. */
  const placeCard = (at: ReturnType<typeof box>) => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const clamp = (v: number, most: number) => Math.round(Math.max(12, Math.min(most - 12, v)));
    let x = (W - cw) / 2;
    let y = (H - ch) / 2;
    if (at) {
      const gap = 18;
      const sides = [
        { spare: W - at.r - cw, x: at.r + gap, y: (at.t + at.b - ch) / 2 },
        { spare: at.l - cw, x: at.l - gap - cw, y: (at.t + at.b - ch) / 2 },
        { spare: at.t - ch, x: (at.l + at.r - cw) / 2, y: at.t - gap - ch },
        { spare: H - at.b - ch, x: (at.l + at.r - cw) / 2, y: at.b + gap },
      ].filter((s) => s.spare >= gap * 2);
      // With no room on any side the lit part is most of the window: the
      // card then sits at its foot, leaving the middle free to try things in.
      const side = sides.sort((p, q) => q.spare - p.spare)[0] ?? { x: (at.l + at.r - cw) / 2, y: at.b - ch - 28 };
      x = side.x;
      y = side.y;
    }
    Object.assign(card.style, { left: `${clamp(x, W - cw)}px`, top: `${clamp(y, H - ch)}px` });
  };

  /**
   * Keep the light on its target, which may be walking about. The shade
   * dims everything else and takes the clicks meant for it; in a step with
   * something to try, a hole is cut in it over the lit part.
   */
  const follow = () => {
    frame = requestAnimationFrame(follow);
    const b = box();
    const key = b ? `${b.l},${b.t},${b.r},${b.b}` : "";
    if (key === lit) return;
    const first = lit === "?";
    lit = key;
    light.hidden = !b;
    if (!b) {
      shade.style.clipPath = "";
      placeCard(null);
      return;
    }
    Object.assign(light.style, { left: `${b.l}px`, top: `${b.t}px`, width: `${b.r - b.l}px`, height: `${b.b - b.t}px` });
    const hole = `0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${b.l}px ${b.t}px, ${b.l}px ${b.b}px, ${b.r}px ${b.b}px, ${b.r}px ${b.t}px, ${b.l}px ${b.t}px`;
    shade.style.clipPath = `polygon(evenodd, ${hole})`;
    shade.classList.toggle("open", !!STEPS[at].until);
    const c = card.getBoundingClientRect();
    const covered = c.left < b.r + 8 && c.right > b.l - 8 && c.top < b.b + 8 && c.bottom > b.t - 8;
    if (first || covered) placeCard(b);
  };

  const show = (to: number) => {
    stopWatching();
    window.clearTimeout(moveOn);
    at = to;
    const step = STEPS[at];
    step.before?.();
    art.hidden = !step.art;
    art.replaceChildren(
      ...(step.art ?? []).map(([key, frame]) =>
        key === GUIDE ? pixelPicture(characterFor("tutorial:guide"), 3, { y: 0, h: 32 }) : pixelPicture(key, pictureScale(key), undefined, frame ?? 0),
      ),
    );
    count.textContent = `${at + 1} of ${STEPS.length}`;
    heading.textContent = step.title;
    text.textContent = step.text;
    task.hidden = !step.task;
    task.textContent = step.task ? `Try it: ${step.task}` : "";
    task.classList.remove("done");
    back.disabled = at === 0;
    skip.hidden = at === STEPS.length - 1;
    next.textContent = at === STEPS.length - 1 ? "Done" : "Next";
    // Doing the task ticks it off and, after a moment to see the result, moves on.
    stopWatching = step.until?.(() => {
      if (task.classList.contains("done")) return;
      task.classList.add("done");
      task.textContent = `Done: ${step.task}`;
      moveOn = window.setTimeout(() => at === to && show(to + 1), 1100);
    }) ?? (() => {});
    lit = "?";
    next.focus({ preventScroll: true });
  };

  const close = () => {
    stopWatching();
    window.clearTimeout(moveOn);
    cancelAnimationFrame(frame);
    veil.remove();
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", onResize);
    shut = null;
  };
  const onResize = () => (lit = "?");
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight" && at < STEPS.length - 1) show(at + 1);
    else if (e.key === "ArrowLeft" && at > 0) show(at - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  tick.addEventListener("change", () => setSetting("showTutorial", !tick.checked));
  skip.addEventListener("click", close);
  back.addEventListener("click", () => show(at - 1));
  next.addEventListener("click", () => (at === STEPS.length - 1 ? close() : show(at + 1)));
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", onResize);
  shut = close;
  document.body.append(veil);
  show(0);
  frame = requestAnimationFrame(follow);
}

/** Big sprites are shown at their own size, small ones enlarged, so a row of them sits well together. */
function pictureScale(key: string): number {
  const tall = sprite(key).h;
  return tall >= 44 ? 1 : tall >= 28 ? 2 : 3;
}

/** Run the tutorial as a project opens in `scene`, unless it has been turned off. */
export function offerTutorial(scene: Scene) {
  village = scene;
  if (settings().showTutorial) startTutorial();
}

addSettingsAction("tutorial", "Play it now", "Replay", startTutorial);
