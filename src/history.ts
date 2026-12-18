// Card history: the last cards the notifier showed and what became of each
// (answered, dismissed, timed out…), so a dismissed card isn't lost. Kept in
// the app's own storage; opened from the village bar or the project list.

import type { CardKind } from "./notify.ts";
import { formatAgo } from "./sessions.ts";

export type Entry = {
  at: number;
  kind: CardKind;
  name: string;
  place: string;
  title: string;
  /** The card's text or detail, shortened. */
  text: string;
  /** What became of it, e.g. "Allowed" or "Dismissed". */
  outcome: string;
};

const KEY = "card-history";
const MOST = 20;

function load(): Entry[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.slice(0, MOST) : [];
  } catch {
    return [];
  }
}

let entries = load();

/** Note what became of a card. The newest is kept first. */
export function record(entry: Entry) {
  entries = [entry, ...entries].slice(0, MOST);
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // No storage: the history lasts until the app closes.
  }
}

export function recent(): readonly Entry[] {
  return entries;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/**
 * A window over the town: a title, and a body to fill. Closes with its x,
 * a click outside, or Escape. Used by the history and the daily summary.
 */
export function openWindow(title: string, className = ""): { body: HTMLElement; close: () => void } {
  document.querySelector(".profile-veil")?.remove();
  const veil = el("div", "profile-veil");
  const box = el("div", `profile settings ${className}`);
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", title);
  const head = el("div", "profile-tabs");
  const close = el("button", "profile-close", "x");
  close.title = "Close (or click outside)";
  head.append(el("span", "settings-title", title), close);
  const body = el("div", "profile-body settings-body");
  box.append(head, body);
  veil.append(box);
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && shut();
  const shut = () => {
    veil.remove();
    window.removeEventListener("keydown", onKey);
  };
  veil.addEventListener("pointerdown", (e) => e.target === veil && shut());
  close.addEventListener("click", shut);
  window.addEventListener("keydown", onKey);
  document.body.append(veil);
  close.focus();
  return { body, close: shut };
}

const KIND_WORD: Record<CardKind, string> = {
  done: "Done",
  permission: "Needs OK",
  question: "Question",
  waiting: "Waiting",
  summary: "Summary",
  reminder: "Reminder",
};

/** Show the recent cards, newest first. */
export function openHistory() {
  const { body } = openWindow("Recent cards", "recent");
  if (!entries.length) {
    body.append(el("p", "settings-note", "No cards yet. Cards the notifier shows, and what became of them, are listed here."));
    return;
  }
  body.append(el("p", "settings-note", `The last ${entries.length} card${entries.length === 1 ? "" : "s"}, newest first.`));
  const list = el("ol", "recent-list");
  for (const e of entries) {
    const item = el("li", `recent-item recent-${e.kind}`);
    const top = el("div", "recent-top");
    const when = el("span", "recent-when", formatAgo(e.at));
    when.title = new Date(e.at).toLocaleString();
    top.append(el("span", "recent-tag", KIND_WORD[e.kind] ?? e.kind), el("span", "recent-name", e.name), when);
    item.append(top, el("span", "recent-place", e.place), el("p", "recent-title", e.title));
    if (e.text) item.append(el("p", "recent-text", e.text));
    item.append(el("p", "recent-outcome", e.outcome));
    list.append(item);
  }
  body.append(list);
}
