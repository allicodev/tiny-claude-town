// The left panel: one card per session, most experienced first. Clicking a
// card picks that villager out in the village and zooms in on them.

import { dueAt, noteCounts, onNotesChanged, reminders } from "./notes.ts";
import type { Scene } from "./scene.ts";
import { formatAgo, formatBytes, progressOf, projectName, RANKS, tierOf, TIERS, type Project, type Villager } from "./sessions.ts";
import { characterFor, sprite } from "./sprites.ts";

/** A picture of a sprite's first frame (or part of it), scaled up with hard pixels. */
export function pixelPicture(key: string, scale: number, crop?: { y: number; h: number }, frame = 0): HTMLCanvasElement {
  const s = sprite(key);
  const fx = (frame % s.cols) * s.w;
  const y = crop?.y ?? 0;
  const h = crop?.h ?? s.h;
  const k = s.res; // a finer sprite keeps its finer pixels
  const canvas = document.createElement("canvas");
  canvas.className = "pixel-picture";
  canvas.width = s.w * k;
  canvas.height = h * k;
  canvas.style.width = `${s.w * scale}px`;
  canvas.style.height = `${h * scale}px`;
  canvas.getContext("2d")!.drawImage(s.img, fx * k, y * k, s.w * k, h * k, 0, 0, s.w * k, h * k);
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

// Each session card can say how many notes its session has, and whether a
// reminder among them is due. Looked up again whenever notes change.
const noteBadges = new Map<string, HTMLElement>(); // session id -> its badge
export async function refreshNoteBadges() {
  const [counts, all] = await Promise.all([noteCounts(), reminders()]);
  const due = new Set(all.filter((r) => r.note.remind && dueAt(r.note.remind) <= Date.now()).map((r) => r.note.session));
  for (const [session, badge] of noteBadges) {
    const n = counts.get(session) ?? 0;
    badge.hidden = n === 0;
    badge.classList.toggle("due", due.has(session));
    badge.textContent = due.has(session) ? "Reminder due" : `${n} note${n === 1 ? "" : "s"}`;
    badge.title = due.has(session) ? "A reminder in this session's notes is due: open its profile, Notes" : "Notes for this session: open its profile, Notes";
  }
}
onNotesChanged(() => void refreshNoteBadges());

const FOLD_KEY = "session-groups-folded";
const TAB_KEY = "panel-left-tab";

/** The repos, for the panel's second list: which is on show, and how to go to another. */
export type Repos = {
  current: Project;
  list: () => Promise<Project[]>;
  open: (project: Project) => void;
  counts: () => Map<string, { open: number; running: number }>;
};

// Each repo row says how many of its sessions are open in terminals, and
// whether any is running. Updated whenever a terminal changes.
const repoBadges = new Map<string, HTMLElement>();
let repoCounts: () => Map<string, { open: number; running: number }> = () => new Map();
export function refreshRepoBadges() {
  const counts = repoCounts();
  for (const [id, badge] of repoBadges) {
    const c = counts.get(id);
    badge.hidden = !c;
    badge.textContent = c ? (c.running ? `${c.running} running` : `${c.open} open`) : "";
    badge.title = c ? `${c.open} open in terminals${c.running ? `, ${c.running} running` : ""}` : "";
    badge.classList.toggle("running", !!c?.running);
  }
}

/** A repo's picture: a bigger repo gets a grander one. */
export function repoPicture(p: Project): [string, number] {
  const home = p.sessions < 3 ? "tent" : p.sessions < 9 ? "cottage" : p.sessions < 20 ? "library" : "farmhouse";
  return [home, home === "tent" ? 1 : 0.5];
}

/** What a repo's village amounts to, by how many sessions it has. */
const repoSize = (p: Project) => (p.sessions < 3 ? "Camp" : p.sessions < 9 ? "Hamlet" : p.sessions < 20 ? "Village" : "Town");

/** Each repo keeps a colour of its own, picked from its name. */
const REPO_COLOURS = ["#4f8f58", "#c9892b", "#7a62b3", "#3f6fa8", "#b0457a", "#2a9d8f", "#b5452f", "#6b7d2a"];
function repoColour(p: Project): string {
  let n = 0;
  for (const c of p.path || p.id) n = (Math.imul(n, 31) + c.charCodeAt(0)) >>> 0;
  return REPO_COLOURS[n % REPO_COLOURS.length];
}

export function showSessions(host: HTMLElement, villagers: Villager[], scene: Scene, repos: Repos) {
  // Two lists share the panel: the sessions, and the repos to go to.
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
  host.querySelector(".list-places")?.remove(); // the establishments' list, before 1.1
  const places = listFor("list-repos");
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
  for (const [key, label] of [["sessions", "Sessions"], ["places", "Repos"]]) {
    const b = document.createElement("button");
    b.className = "panel-tab";
    b.textContent = label;
    b.title = key === "sessions" ? "The sessions, grouped by standing" : "Your repos: pick one to go to its village. Terminals keep running.";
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
  noteBadges.clear();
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
      if (v.session) {
        const notes = make("span", "session-notes");
        notes.hidden = true;
        badges.append(notes);
        noteBadges.set(v.session.id, notes);
      }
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
  // The repos: every project, most recently active first. Picking one puts
  // its village on show; the terminals of the others keep running.
  repoBadges.clear();
  repoCounts = repos.counts;
  places.append(make("p", "repo-loading", "Looking for repos…"));
  void repos.list().then(
    (projects) => {
      places.replaceChildren();
      for (const p of projects) {
        const here = p.id === repos.current.id;
        const card = make("button", `repo-card${here ? " on" : ""}`);
        card.style.setProperty("--repo", repoColour(p));
        card.title = `${p.path || p.id}${here ? "\nYou are here" : "\nClick to go to this village"}`;
        // The repo's home, standing in a little landscape.
        const scene = make("span", "repo-scene");
        const [key, scale] = repoPicture(p);
        const s = sprite(key);
        scene.append(pixelPicture(key, Math.min(scale, 50 / s.w, 46 / s.h)));
        const info = make("span", "repo-info");
        const top = make("span", "repo-top");
        top.append(make("span", "repo-name", projectName(p)));
        if (here) scene.append(make("span", "repo-here", "Here"));
        const kind = make("span", "repo-kind", `${repoSize(p)} · ${p.sessions} session${p.sessions === 1 ? "" : "s"}`);
        const chips = make("span", "repo-chips");
        const live = make("span", "repo-live");
        live.hidden = true;
        repoBadges.set(p.id, live);
        chips.append(live, make("span", "repo-chip", formatBytes(p.bytes)), make("span", "repo-chip", formatAgo(p.lastActive)));
        info.append(top, kind, chips);
        card.append(scene, info);
        card.addEventListener("click", () => {
          if (here) return showTab("sessions");
          card.disabled = true;
          card.classList.add("going");
          repos.open(p);
        });
        places.append(card);
      }
      refreshRepoBadges();
    },
    (e) => places.replaceChildren(make("p", "repo-loading", `Could not list the repos: ${e}`)),
  );

  let remembered = "sessions";
  try {
    remembered = localStorage.getItem(TAB_KEY) ?? "sessions";
  } catch {
    // Start on the sessions.
  }
  showTab(remembered === "places" ? "places" : "sessions");
  void refreshNoteBadges();

  scene.onSelect = (index) => {
    // Someone picked in the village is shown even if their group was folded away.
    unfold.get(tierOfCard.get(index) ?? "")?.();
    for (const [i, card] of cards) card.classList.toggle("on", i === index);
    cards.get(index)?.scrollIntoView({ block: "nearest" });
  };
}
