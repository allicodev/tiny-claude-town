import { HOST } from "./host";
import { startMenu } from "./menu";
import "./outside";
import { Scene } from "./scene";
import { startTerminals } from "./terminals";
import { startTitle } from "./title";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const scene = new Scene($<HTMLCanvasElement>("scene"));
scene.start();

/** A side panel can be folded away; the village then takes its room. */
function foldable(side: "left" | "right", remember: boolean, onChange: () => void = () => {}) {
  const key = `panel-${side}`;
  const show = (open: boolean) => {
    document.body.classList.toggle(`${side}-hidden`, !open);
    $(`panel-${side}-show`).hidden = open;
    if (remember) {
      try {
        localStorage.setItem(key, open ? "open" : "hidden");
      } catch {
        // Storage can be unavailable; the choice just will not be remembered.
      }
    }
    onChange();
  };
  $(`panel-${side}-hide`).addEventListener("click", () => show(false));
  $(`panel-${side}-show`).addEventListener("click", () => show(true));
  let remembered: string | null = null;
  try {
    remembered = remember ? localStorage.getItem(key) : "hidden";
  } catch {
    // As above.
  }
  show(remembered !== "hidden");
  return show;
}

/**
 * A side panel's width can be dragged by the grip on its inner edge. It
 * never goes below `min`, and never so wide that the village gets less than
 * 320 px. The width is remembered.
 */
function resizable(side: "left" | "right", min: number) {
  const panel = $(`panel-${side}`);
  const grip = $(`grip-${side}`);
  const key = `panel-${side}-width`;
  const set = (width: number, save: boolean) => {
    const other = $(`panel-${side === "left" ? "right" : "left"}`).offsetWidth;
    const most = Math.max(min, window.innerWidth - other - 320);
    const w = Math.round(Math.min(most, Math.max(min, width)));
    panel.style.flexBasis = `${w}px`;
    if (!save) return;
    try {
      localStorage.setItem(key, String(w));
    } catch {
      // Storage can be unavailable; the width just will not be remembered.
    }
  };
  grip.addEventListener("pointerdown", (down) => {
    down.preventDefault();
    grip.setPointerCapture(down.pointerId);
    grip.classList.add("dragging");
    const from = panel.offsetWidth;
    const move = (e: PointerEvent) => set(from + (side === "left" ? e.clientX - down.clientX : down.clientX - e.clientX), false);
    const up = () => {
      grip.removeEventListener("pointermove", move);
      grip.classList.remove("dragging");
      set(panel.offsetWidth, true);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up, { once: true });
    grip.addEventListener("pointercancel", up, { once: true });
  });
  // Double-click goes back to the width the layout picks by itself.
  grip.addEventListener("dblclick", () => {
    panel.style.flexBasis = "";
    try {
      localStorage.removeItem(key);
    } catch {
      // As above.
    }
  });
  let saved = 0;
  try {
    saved = Number(localStorage.getItem(key)) || 0;
  } catch {
    // As above.
  }
  if (saved) set(saved, false);
  // A narrower window may no longer have room for the remembered width.
  window.addEventListener("resize", () => {
    if (panel.style.flexBasis) set(parseFloat(panel.style.flexBasis), false);
  });
}

document.body.classList.add("visual-only");
resizable("left", 180);
resizable("right", 300);
// The right panel holds the terminals; what runs in them drives the villagers.
// It starts folded away, opens when a session is opened in a terminal, and
// folds again when the last one is closed.
// In VS Code the terminals are VS Code's own, so there is no right panel.
document.body.classList.toggle("host-vscode", HOST === "vscode");
const terminals = startTerminals($("panel-right"), scene, (open) => showRight(open));
const foldRight = foldable("right", false, () => requestAnimationFrame(terminals.refit));
// In VS Code without the town's own terminals there is no right panel to show.
const showRight = (open: boolean) => {
  if (!document.body.classList.contains("vs-terms")) foldRight(open);
};
scene.onTerminal = (index) => terminals.openSession(index);
foldable("left", true);
// The title screen comes first. From it, pick a project, and its stored
// sessions become the villagers.
const menu = startMenu(scene, $("scene-wrap"), $("panel-left"), terminals, () => title.show());
const title = startTitle(menu.show, () => void menu.enter());
// A notifier card for another project brings that project's village on show,
// from the title screen or the project list too.
terminals.onWantProject = async (project) => {
  title.hide();
  await menu.openProject(project);
};
// A reminder card opens its session's Notes tab.
terminals.onWantNotes = (project, session) => {
  title.hide();
  void menu.openNotes(project, session);
};
// VS Code: straight into the village of the open folder (see the extension's
// `town_project`); the project list when the folder has no sessions yet.
if (HOST === "vscode") void menu.openHere();
