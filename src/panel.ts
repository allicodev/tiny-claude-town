// The left panel: one card per session, most experienced first. Clicking a
// card picks that villager out in the village and zooms in on them.

import type { Scene } from "./scene.ts";
import { formatBytes, KIND_NAME, pictureOf, progressOf, RANKS, tierOf, TIERS, type Villager } from "./sessions.ts";
import { characterFor, sprite } from "./sprites.ts";

/** A picture of a sprite's first frame (or part of it), scaled up with hard pixels. */
export function pixelPicture(key: string, scale: number, crop?: { y: number; h: number }, frame = 0): HTMLCanvasElement {
  const s = sprite(key);
  const fx = (frame % s.cols) * s.w;
  const y = crop?.y ?? 0;
  const h = crop?.h ?? s.h;
  const canvas = document.createElement("canvas");
  canvas.className = "pixel-picture";
  canvas.width = s.w;
  canvas.height = h;
  canvas.style.width = `${s.w * scale}px`;
  canvas.style.height = `${h * scale}px`;
  canvas.getContext("2d")!.drawImage(s.img, fx, y, s.w, h, 0, 0, s.w, h);
  return canvas;
}

/** Whether a session has a terminal open here, and whether it is running. */
export type Live = "open" | "running" | null;
const marks = new Map<number, (live: Live) => void>();

/** Show on a session's card that it is open in a terminal, or running. */
export function markSession(index: number, live: Live) {
  marks.get(index)?.(live);
  if (live) lives.set(index, live);
  else lives.delete(index);
  tally();
}

// A line at the top of the panel: how many of this village's sessions are
// open in terminals, and how many are running right now.
const lives = new Map<number, Live>();
let summary: HTMLElement | null = null;
function tally() {
  if (!summary) return;
  const running = [...lives.values()].filter((l) => l === "running").length;
  summary.hidden = !lives.size;
  summary.classList.toggle("running", running > 0);
  summary.textContent = running
    ? `${running} running now · ${lives.size} in terminals`
    : `${lives.size} open in terminals · none running`;
}

const FOLD_KEY = "session-groups-folded";
const TAB_KEY = "panel-left-tab";

export function showSessions(host: HTMLElement, villagers: Villager[], scene: Scene) {
  // Two lists share the panel: the sessions, and the establishments they keep.
  const listFor = (name: string) => {
    let node = host.querySelector<HTMLElement>(`.${name}`);
    if (!node) {
      node = document.createElement("div");
      node.className = `session-list ${name}`;
      host.append(node);
    }
    node.replaceChildren();
    return node;
  };
  const list = listFor("list-sessions");
  const places = listFor("list-places");
  let tabs = host.querySelector<HTMLElement>(".panel-tabs");
  if (!tabs) {
    tabs = document.createElement("div");
    tabs.className = "panel-tabs";
    host.querySelector(".panel-title")?.replaceWith(tabs);
  }
  tabs.replaceChildren();
  const tabButtons = new Map<string, HTMLButtonElement>();
  const showTab = (which: string) => {
    list.hidden = which !== "sessions";
    places.hidden = which !== "places";
    for (const [key, b] of tabButtons) b.classList.toggle("on", key === which);
    try {
      localStorage.setItem(TAB_KEY, which);
    } catch {
      // Storage can be unavailable; the choice just will not be remembered.
    }
  };
  for (const [key, label] of [["sessions", "Sessions"], ["places", "Places"]]) {
    const b = document.createElement("button");
    b.className = "panel-tab";
    b.textContent = label;
    b.title = key === "sessions" ? "The sessions, grouped by standing" : "Their establishments, the most experienced owner first";
    b.addEventListener("click", () => showTab(key));
    tabButtons.set(key, b);
    tabs.append(b);
  }
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const cards = new Map<number, HTMLButtonElement>();
  marks.clear();
  lives.clear();
  summary = host.querySelector<HTMLElement>(".panel-live");
  if (!summary) {
    summary = document.createElement("div");
    summary.className = "panel-live";
    host.querySelector(".panel-head")?.after(summary);
  }
  tally();
  const sessions = villagers
    .map((v, index) => ({ v, index }))
    .filter(({ v }) => v.plan)
    .sort((a, b) => b.v.bytes - a.v.bytes);

  const tierOfCard = new Map<number, string>();
  const unfold = new Map<string, () => void>();
  let folded: Record<string, boolean> = {};
  try {
    folded = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}");
  } catch {
    // Nothing remembered.
  }

  let place = 0;
  for (const tier of TIERS) {
    const members = sessions.filter(({ v }) => tierOf(v.level) === tier);
    if (!members.length) continue;
    const group = make("section", `session-group tier-${tier.id}`);
    // The heading folds its group away and opens it again; the choice is remembered.
    const head = make("button", "session-group-head");
    const arrow = make("span", "session-group-arrow");
    const fold = (shut: boolean) => {
      group.classList.toggle("collapsed", shut);
      arrow.textContent = shut ? "+" : "-";
      head.title = `${tier.note}. Click to ${shut ? "show" : "hide"} them.`;
      head.setAttribute("aria-expanded", String(!shut));
      folded[tier.id] = shut;
      try {
        localStorage.setItem(FOLD_KEY, JSON.stringify(folded));
      } catch {
        // Storage can be unavailable; the choice just will not be remembered.
      }
    };
    head.addEventListener("click", () => fold(!group.classList.contains("collapsed")));
    head.append(arrow, make("span", "session-group-name", tier.name), make("span", "session-group-count", String(members.length)));
    group.append(head);
    fold(!!folded[tier.id]);
    unfold.set(tier.id, () => fold(false));

    for (const { v, index } of members) {
      place++;
      const rank = RANKS[v.level - 1].rank;
      const card = make("button", "session-card");
      card.title = `${v.name}\n${v.role}\n${v.info}`;

      // Head and shoulders of the villager, as they look in the village.
      const face = make("span", "session-face");
      face.append(pixelPicture(characterFor(v.look), 3, { y: 2, h: 20 }));
      face.append(make("span", "session-busy"));

      const text = make("span", "session-text");
      const top = make("span", "session-top");
      top.append(make("span", "session-name", v.name), make("span", "session-rank", `#${place}`));
      const badges = make("span", "session-badges");
      badges.append(make("span", "session-level", `Lv ${v.level} ${rank}`), make("span", "session-size", formatBytes(v.bytes)));
      // How far this session is towards its next level.
      const bar = make("span", "session-bar");
      const fill = make("span", "session-bar-fill");
      const progress = progressOf(v.bytes);
      fill.style.width = `${Math.round(progress * 100)}%`;
      bar.title = v.level < RANKS.length ? `${Math.round(progress * 100)}% of the way to ${RANKS[v.level].rank}` : "Top level";
      bar.append(fill);
      const keeps = v.info.split("\n")[0].replace(/^Keeps /, "");
      const where = make("span", "session-place", keeps);
      text.append(top, badges, bar, where);
      marks.set(index, (live) => {
        card.classList.toggle("working", live === "running");
        card.classList.toggle("opened", live !== null);
        where.textContent = `${live === "running" ? "At work · " : live ? "In a terminal · " : ""}${keeps}`;
      });

      card.append(face, text);
      card.addEventListener("click", () => scene.focus(index));
      cards.set(index, card);
      tierOfCard.set(index, tier.id);
      group.append(card);
    }
    list.append(group);
  }
  // The establishments: one list, no groups, in the order of their owners' experience.
  const placeCards = new Map<number, HTMLButtonElement>();
  sessions.forEach(({ v, index }, i) => {
    const { kind, level } = v.plan!;
    const [key, scale, frame] = pictureOf(kind, level);
    const card = make("button", `session-card place-card tier-${tierOf(v.level).id}`);
    card.title = `${v.place}\nBelongs to: ${v.name}`;
    const picture = make("span", "session-face place-picture");
    // Fitted into the same frame as a portrait.
    const s = sprite(key);
    picture.append(pixelPicture(key, Math.min(scale, 52 / s.w, 60 / s.h), undefined, frame));
    const text = make("span", "session-text");
    const top = make("span", "session-top");
    top.append(make("span", "session-name", v.place.charAt(0).toUpperCase() + v.place.slice(1)), make("span", "session-rank", `#${i + 1}`));
    const badges = make("span", "session-badges");
    badges.append(make("span", "session-level", `${KIND_NAME[kind]} Lv ${level}`));
    text.append(top, badges, make("span", "session-place", v.name));
    card.append(picture, text);
    card.addEventListener("click", () => scene.focusHome(index));
    placeCards.set(index, card);
    places.append(card);
  });

  let remembered = "sessions";
  try {
    remembered = localStorage.getItem(TAB_KEY) ?? "sessions";
  } catch {
    // Start on the sessions.
  }
  showTab(remembered === "places" ? "places" : "sessions");

  scene.onSelect = (index) => {
    for (const [i, card] of placeCards) card.classList.toggle("on", i === index);
    if (!places.hidden) placeCards.get(index)?.scrollIntoView({ block: "nearest" });
    // Someone picked in the village is shown even if their group was folded away.
    unfold.get(tierOfCard.get(index) ?? "")?.();
    for (const [i, card] of cards) card.classList.toggle("on", i === index);
    cards.get(index)?.scrollIntoView({ block: "nearest" });
  };
}
