// The title screen: the first thing shown. A picture of the town, the way
// in ("Enter the town", on the repo used last, or "Choose a repo" for the
// full list), and a check that this machine has what the app needs.

import { invoke } from "./host.ts";
import { relaunch } from "@tauri-apps/plugin-process";
import { check as checkUpdate } from "@tauri-apps/plugin-updater";
import { version } from "../package.json";
import { HOST } from "./host.ts";
import { IN_APP } from "./sessions.ts";
import { buildSprites, characterFor, drawSprite, sprite } from "./sprites.ts";
import { hash } from "./util.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------

/** The town along the horizon, left to right: a sprite and the gap after it. */
const TOWN: [key: string, gap: number][] = [
  ["tent", 10], ["tree-pine", 2], ["silo", -4], ["barn", 6], ["tree-oak", 0], ["windmill", 10], ["farmhouse", 4],
  ["tree-apple", 2], ["library", 8], ["well", 6], ["cottage", 2], ["tree-maple", 4], ["coop", 8], ["tree-fruit", 0],
];
const TOWN_WIDTH = TOWN.reduce((sum, [key, gap]) => sum + sprite0(key).w + gap, 0);
const SKY = ["#6fb7ee", "#84c4f2", "#9bd1f6", "#b4def9", "#cdeafb", "#e4f3f6", "#f8efd2", "#fde2b0"];
const BACK_TREES = ["tree-pine", "tree-oak", "tree-pine", "tree-maple", "tree-willow", "tree-pine"];

/** A sprite's size, before the sprites are painted: looked up when first needed. */
function sprite0(key: string) {
  buildSprites();
  return sprite(key);
}

/**
 * Paint the town at time `now` on a canvas of w by h picture pixels: sky,
 * hills, a row of buildings on the horizon, and a meadow with people in it.
 */
function paint(ctx: CanvasRenderingContext2D, w: number, h: number, now: number) {
  const ground = Math.round(h * 0.6); // where the buildings stand
  const t = now / 1000;

  // Sky in flat bands, lightest at the horizon, with the sun low on the right.
  const band = Math.ceil(ground / SKY.length);
  SKY.forEach((colour, i) => {
    ctx.fillStyle = colour;
    ctx.fillRect(0, i * band, w, band);
  });
  const disc = (cx: number, cy: number, r: number, colour: string) => {
    ctx.fillStyle = colour;
    for (let dy = -r; dy <= r; dy++) {
      const half = Math.round(Math.sqrt(r * r - dy * dy));
      ctx.fillRect(cx - half, cy + dy, half * 2, 1);
    }
  };
  const sunX = Math.round(w * 0.8);
  const sunY = Math.round(ground * 0.42);
  disc(sunX, sunY, 17, "#fff1c4");
  disc(sunX, sunY, 13, "#ffe08a");
  disc(sunX, sunY, 10, "#ffd15c");

  // Clouds drift slowly and come round again.
  for (let i = 0; i < 6; i++) {
    const span = w + 80;
    const x = Math.round(((hash(i + 1) * span + t * (3 + hash(i + 7) * 3)) % span) - 60);
    const y = Math.round(6 + hash(i + 3) * ground * 0.45);
    const size = 1 + Math.floor(hash(i + 5) * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y + 4 * size, 40 * size, 5 * size);
    ctx.fillRect(x + 6 * size, y, 14 * size, 5 * size);
    ctx.fillRect(x + 18 * size, y + size, 14 * size, 4 * size);
    ctx.fillStyle = "#dcecf7";
    ctx.fillRect(x + 2 * size, y + 8 * size, 36 * size, size);
  }

  // Two lines of hills behind the town.
  const hills = (colour: string, base: number, height: number, length: number, shift: number) => {
    ctx.fillStyle = colour;
    for (let x = 0; x < w; x++) {
      const top = Math.round(base - height * (0.5 + 0.5 * Math.sin((x + shift) / length)) - 5 * Math.sin((x + shift) / (length * 0.37)));
      ctx.fillRect(x, top, 1, ground - top);
    }
  };
  hills("#a9d6a0", ground - 24, 30, 61, 40);
  hills("#86c383", ground - 8, 22, 43, 170);

  // The meadow, in the village's own grass tiles, with a dirt road through it.
  for (let y = ground - 8; y < h; y += 16) {
    for (let x = 0; x < w; x += 16) drawSprite(ctx, `tile-grass-${Math.floor(hash(x * 13.1 + y * 7.7) * 4)}`, x, y);
  }
  const road = ground + 22;
  for (let x = 0; x < w; x += 16) drawSprite(ctx, "tile-dirt", x, road);

  // A line of trees behind the buildings, swaying now and then.
  const sway = (i: number) => (Math.floor(t * 2 + hash(i) * 9) % 9 === 0 ? 1 + (i % 2) : 0);
  for (let i = 0, x = -20 + Math.round(((w % 37) - 37) / 2); x < w; i++) {
    const tree = sprite0(BACK_TREES[i % BACK_TREES.length]);
    drawSprite(ctx, BACK_TREES[i % BACK_TREES.length], x, ground - 12 - tree.h + Math.round(hash(i * 3.3) * 6), sway(i), hash(i * 5.1) > 0.5);
    x += tree.w - 12 + Math.round(hash(i * 1.7) * 10);
  }

  // The town itself, centred, standing on the horizon.
  let x = Math.round((w - TOWN_WIDTH) / 2);
  TOWN.forEach(([key, gap], i) => {
    const s = sprite0(key);
    const top = ground - s.h + (key.startsWith("tree") ? 4 : 0);
    drawSprite(ctx, key, x, top, s.cols === 3 ? sway(i + 40) : 0);
    if (key === "windmill") drawSprite(ctx, "windmill-blades", x - 12, ground - 100, Math.floor(now / 160));
    x += s.w + gap;
  });

  // The meadow in front: a fire with company, animals, flowers, people out walking.
  const mid = Math.round(w / 2);
  const near = road + 16; // top of the grass below the road
  for (let i = 0; i < Math.ceil(w / 26); i++) {
    const fx = Math.round(hash(i * 2.3) * w);
    const fy = near + 6 + Math.round(hash(i * 4.1) * (h - near - 20));
    drawSprite(ctx, ["flower-a", "flower-b", "flower-c", "tallgrass", "bush"][i % 5], fx, fy, sway(i + 80));
  }
  for (let fx = mid - 232; fx < mid - 136; fx += 16) drawSprite(ctx, "fence-h", fx, ground + 2);
  drawSprite(ctx, "lamp", mid - 118, road - 36, 0);
  drawSprite(ctx, "lamp", mid + 104, road - 36, 0);
  drawSprite(ctx, "bench", mid + 126, road - 14);
  drawSprite(ctx, "mailbox", mid - 20, ground - 6);
  const beat = Math.floor(t * 2) % 2;
  drawSprite(ctx, "cow", mid - 210, ground + 4, beat);
  drawSprite(ctx, "sheep", mid - 172, ground + 8, 1 - beat, true);
  drawSprite(ctx, "chicken", mid + 190, ground + 6, beat);
  drawSprite(ctx, "chicken", mid + 214, ground + 10, 1 - beat, true);
  drawSprite(ctx, "dog", mid + 140, near + 20, beat, true);

  const person = (who: string, px: number, py: number, frame: number) => {
    drawSprite(ctx, "shadow", px + 1, py + 28);
    drawSprite(ctx, characterFor(`title:${who}`), px, py, frame);
  };
  // Two stand by the fire, facing it, to the left of where the panel sits;
  // the rest walk the road, some each way.
  const fire = near + 18;
  const camp = mid - 150;
  drawSprite(ctx, "log", camp - 34, fire + 8);
  person("ada", camp - 30, fire - 14, 4);
  drawSprite(ctx, "campfire", camp - 8, fire, Math.floor(t * 6));
  person("lin", camp + 14, fire - 14, 12);
  const step = Math.floor(t * 6) % 4;
  for (let i = 0; i < 4; i++) {
    const right = i % 2 === 0;
    const span = w + 40;
    const along = (hash(i + 11) * span + t * (9 + i * 2)) % span;
    person(`walker${i}`, Math.round(right ? along - 20 : w + 20 - along), road - 20 + (i % 2) * 6, (right ? 4 : 12) + step);
  }
}

// ---------------------------------------------------------------------------
// What the machine needs
// ---------------------------------------------------------------------------

/**
 * `fix`: something the app can put right itself, with the button under the
 * row. `how`: exactly what is in the way, to copy. `restore`: a script the
 * app changed, whose original it can put back.
 */
type Check = { id: string; ok: boolean; detail: string; fix?: string; how?: string; restore?: string };

/** For each check: its name, and what to do when it fails. */
const CHECKS: Record<string, { label: string; fix: string }> = {
  claude: { label: "Claude Code", fix: "Install Claude Code and check that `claude` runs in your terminal. Until then, terminals here cannot start." },
  shell: { label: "Login shell", fix: "Set SHELL to a shell that exists, such as /bin/zsh." },
  sessions: { label: "Stored sessions", fix: "Run `claude` in a project once. Its sessions then show up here as villagers." },
  hook: {
    label: "Hook link",
    fix: "Claude's hooks send events to the town through a socket, with nc. A test event did not get through, so villagers and cards will not follow the sessions.",
  },
  notifier: {
    label: "Notifier",
    fix: "Your own notifier hook would pop up as well as the town's cards. Add the line from the README to the top of its script, so it stays quiet for the town's sessions.",
  },
};
const ORDER = ["claude", "shell", "sessions", "hook", "notifier"];

/** What the notifier row says when the app can add that line itself. */
const QUIET_FIX = "Your own notifier would pop up as well as the town's cards. The town can add one line to the top of its script, so it stays quiet for the town's sessions and works as before everywhere else. A copy of the script as it is now is kept beside it.";

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

/**
 * Put up the title screen. `enter` is called when "Enter the town" is
 * pressed, `openList` for "Choose a repo", after the screen has been taken
 * down; `show` brings it back.
 */
export function startTitle(openList: () => void, enter: () => void): { show: () => void; hide: () => void } {
  const screen = el("div", "title");
  const art = el("canvas", "title-art");
  const ctx = art.getContext("2d")!;
  const top = el("div", "title-top");
  top.append(el("h1", "title-name", "Tiny Claude Town"), el("p", "title-tag", "Your Claude Code sessions, living in a pixel village"));
  const panel = el("div", "title-panel");
  const openButton = el("button", "title-open", "Enter the town");
  openButton.title = "Straight into the village of the repo you used last. The left panel's Repos tab goes to the others.";
  const listButton = el("button", "title-again title-list", "Choose a repo");
  listButton.title = "All your repos, to pick one";
  const ways = el("div", "title-ways");
  ways.append(openButton, listButton);
  const checks = el("div", "title-checks");
  const verdict = el("p", "title-verdict");
  const again = el("button", "title-again", "Check again");
  const foot = el("div", "title-foot");
  foot.append(verdict, again);
  const update = el("div", "title-update");
  update.hidden = true;
  panel.append(ways, checks, foot, update);
  screen.append(art, top, panel, el("span", "title-version", `v${version.split(".").slice(0, 2).join(".")}`));
  document.body.append(screen);

  // The picture is painted small and shown large, a whole number of screen
  // pixels to each picture pixel, about ten times a second while on show.
  let frame = 0;
  let last = 0;
  const draw = (now: number) => {
    frame = requestAnimationFrame(draw);
    if (now - last < 95) return;
    last = now;
    const scale = Math.max(1, Math.round(window.innerHeight / 290));
    const w = Math.ceil(window.innerWidth / scale);
    const h = Math.ceil(window.innerHeight / scale);
    // The sprites are painted up to four times finer than the picture's own
    // grid, so the canvas holds as many of those finer pixels as the screen
    // can show; otherwise they would be averaged down and look blurred.
    const onScreen = scale * (window.devicePixelRatio || 1);
    const fine = onScreen > 2 ? 4 : onScreen > 1 ? 2 : 1;
    if (art.width !== w * fine || art.height !== h * fine) {
      art.width = w * fine;
      art.height = h * fine;
      art.style.width = `${w * scale}px`;
      art.style.height = `${h * scale}px`;
    }
    ctx.setTransform(fine, 0, 0, fine, 0, 0);
    ctx.imageSmoothingEnabled = false;
    paint(ctx, w, h, now);
  };

  const check = async () => {
    again.disabled = true;
    checks.replaceChildren(el("p", "title-check", "Checking this machine…"));
    verdict.textContent = "";
    let found: Check[] | null = null;
    if (IN_APP) {
      try {
        found = await invoke<Check[]>("check_ready");
      } catch (e) {
        checks.replaceChildren(el("p", "title-check", `Could not check this machine: ${e}`));
      }
    } else {
      checks.replaceChildren(el("p", "title-check", "Browser preview: sample projects, no terminals. Open the app window for the real thing."));
    }
    again.disabled = false;
    again.hidden = !IN_APP;
    if (!found) return;
    checks.replaceChildren();
    /** Exactly what is in the way, in a box, with a button to copy it. */
    const how = (text: string) => {
      const box = el("div", "title-how");
      const pre = el("pre", "title-how-text", text);
      const copy = el("button", "title-again title-how-copy", "Copy");
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(text).then(
          () => (copy.textContent = "Copied"),
          () => (copy.textContent = "Could not copy"),
        );
      });
      box.append(pre, copy);
      return box;
    };
    /** A button under a row that runs a command, then checks again. */
    const fixButton = (label: string, title: string, run: () => Promise<unknown>, into: HTMLElement) => {
      const go = el("button", "title-again title-fix-go", label);
      go.title = title;
      go.addEventListener("click", async () => {
        go.disabled = true;
        try {
          await run();
          void check();
        } catch (e) {
          go.disabled = false;
          into.append(el("p", "title-fix-error", `Could not change it: ${e}`));
        }
      });
      return go;
    };
    for (const id of ORDER) {
      const result = found.find((c) => c.id === id);
      if (!result) continue;
      const row = el("div", `title-check ${result.ok ? "ok" : "bad"}`);
      row.append(el("span", "title-mark", result.ok ? "OK" : "!"), el("span", "title-what", CHECKS[id].label), el("span", "title-detail", result.detail));
      checks.append(row);
      // A script the app changed can be put back as it was, whether or not the check passes.
      if (result.restore) {
        const back = el("div", "title-fix title-restore");
        const script = result.restore;
        back.append(
          el("p", "title-fix-text", `The town added a line to ${script.split("/").pop()}. Its original is kept beside it.`),
          fixButton("Restore original", script, () => invoke("restore_notifier", { path: script }), back),
        );
        checks.append(back);
      }
      if (result.ok) continue;
      if (id === "hook") {
        const fix = el("div", "title-fix");
        fix.append(el("p", "title-fix-text", CHECKS[id].fix));
        if (result.how) fix.append(how(result.how));
        if (result.fix === "socket") fix.append(fixButton("Reopen the socket", "Open the town's hook socket again", () => invoke("hook_reopen"), fix));
        checks.append(fix);
        continue;
      }
      if (!result.fix) {
        checks.append(el("p", "title-fix", CHECKS[id].fix));
        if (result.how) checks.append(how(result.how));
        continue;
      }
      // The app can put this one right: say what it would change, and offer to.
      const script = result.fix;
      const fix = el("div", "title-fix");
      const go = el("button", "title-again title-fix-go", "Make it quiet in town");
      go.title = script;
      go.addEventListener("click", async () => {
        go.disabled = true;
        try {
          await invoke("quiet_notifier", { path: script });
          void check();
        } catch (e) {
          go.disabled = false;
          fix.append(el("p", "title-fix-error", `Could not change it: ${e}`));
        }
      });
      fix.append(el("p", "title-fix-text", QUIET_FIX), go);
      if (result.how) fix.append(how(result.how));
      checks.append(fix);
    }
    const missing = found.filter((c) => !c.ok).length;
    verdict.textContent = missing ? `${missing} thing${missing === 1 ? "" : "s"} to sort out. You can still look around.` : "This machine is ready.";
    verdict.classList.toggle("bad", missing > 0);
  };

  // A newer version on GitHub: offer it, once a launch. Nothing is said when
  // there is none, or when the check cannot be made (offline, no release yet).
  let looked = false;
  const lookForUpdate = async () => {
    // VS Code updates the extension itself.
    if (HOST !== "tauri" || looked || import.meta.env.DEV) return;
    looked = true;
    try {
      const found = await checkUpdate();
      if (!found) return;
      const go = el("button", "title-again title-fix-go", "Update and restart");
      update.replaceChildren(el("p", "title-update-text", `Version ${found.version} is out (you have ${version}).`), go);
      update.hidden = false;
      go.addEventListener("click", async () => {
        go.disabled = true;
        go.textContent = "Downloading…";
        try {
          await found.downloadAndInstall();
          await relaunch();
        } catch (e) {
          go.disabled = false;
          go.textContent = "Try again";
          update.append(el("p", "title-fix-error", `Could not update: ${e}`));
        }
      });
    } catch {
      // No update information: carry on with this version.
    }
  };

  const hide = () => {
    screen.hidden = true;
    cancelAnimationFrame(frame);
  };

  const show = () => {
    screen.hidden = false;
    void lookForUpdate();
    cancelAnimationFrame(frame);
    last = 0;
    frame = requestAnimationFrame(draw);
    void check();
    openButton.focus();
  };
  openButton.addEventListener("click", () => {
    hide();
    enter();
  });
  listButton.addEventListener("click", () => {
    hide();
    openList();
  });
  again.addEventListener("click", () => void check());
  // In VS Code there is no title screen: the town opens on the folder's village.
  if (HOST === "vscode") hide();
  else show();
  return { show, hide };
}
