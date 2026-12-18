// The daily summary: for each session that ran today, what it finished, the
// files it touched, and the time it spent working against the time it spent
// waiting on you. Counted from the hook events as they come in (the town's
// sessions, and outside ones when that hook is installed), kept per day in
// the app's own storage, and shown as an end-of-day card or from the town.

import type { HookEvent } from "./notify.ts";
import { openWindow } from "./history.ts";

type Phase = "idle" | "work" | "wait";

type Tally = {
  name: string;
  place: string;
  /** Turns that ran to the end (Stop events). */
  finished: number;
  /** Claude's last words on the last one. */
  last: string;
  files: string[];
  workMs: number;
  waitMs: number;
  phase: Phase;
  since: number;
};

type Day = { date: string; sessions: Record<string, Tally> };

const PREFIX = "daily-";
const KEEP_DAYS = 14;
const WRITERS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const dateOf = (time: number) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function load(date: string): Day {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFIX + date) ?? "null");
    if (saved?.date === date && saved.sessions) return saved;
  } catch {
    // Unreadable: start the day afresh.
  }
  return { date, sessions: {} };
}

let day = load(dateOf(Date.now()));
let saveTimer = 0;

function save() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(PREFIX + day.date, JSON.stringify(day));
      // Old days go.
      const oldest = dateOf(Date.now() - KEEP_DAYS * 86400000);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith(PREFIX) && /^\d{4}-\d\d-\d\d$/.test(key.slice(PREFIX.length)) && key.slice(PREFIX.length) < oldest) localStorage.removeItem(key);
      }
    } catch {
      // No storage: today's counts last until the app closes.
    }
  }, 1500);
}

/** Today's page; a new one when the date has moved on. */
function today(now: number): Day {
  const date = dateOf(now);
  if (day.date !== date) {
    // Whatever was under way carries on into the new day.
    const carried: Record<string, Tally> = {};
    for (const [key, t] of Object.entries(day.sessions)) {
      if (t.phase !== "idle") carried[key] = { ...t, finished: 0, last: "", files: [], workMs: 0, waitMs: 0, since: now };
    }
    day = { date, sessions: carried };
  }
  return day;
}

/** Move a session to a new phase, adding the time spent in the old one. */
function shift(t: Tally, phase: Phase, now: number) {
  const spent = Math.max(0, now - t.since);
  if (t.phase === "work") t.workMs += spent;
  if (t.phase === "wait") t.waitMs += spent;
  t.phase = phase;
  t.since = now;
}

/** Count one hook event towards today. `key` names its session. */
export function track(key: string, e: HookEvent, who: { name: string; place: string }) {
  const now = Date.now();
  const d = today(now);
  const t = (d.sessions[key] ??= { name: who.name, place: who.place, finished: 0, last: "", files: [], workMs: 0, waitMs: 0, phase: "idle", since: now });
  t.name = who.name;
  t.place = who.place;
  switch (e.event) {
    case "UserPromptSubmit":
    case "PreToolUse":
      shift(t, "work", now);
      break;
    case "PostToolUse": {
      if (t.phase === "wait") shift(t, "work", now);
      const file = e.input?.file_path ?? e.input?.notebook_path;
      if (file && WRITERS.has(e.tool ?? "")) {
        t.files = [file, ...t.files.filter((f) => f !== file)].slice(0, 40);
      }
      break;
    }
    case "PermissionRequest":
      shift(t, "wait", now);
      break;
    case "Notification":
      if (e.kind === "permission_prompt" || /permission|approv/i.test(e.message ?? "")) shift(t, "wait", now);
      else if (t.phase === "work" && (e.kind === "idle_prompt" || /waiting for your input/i.test(e.message ?? ""))) shift(t, "idle", now);
      break;
    case "Stop":
      if (t.phase !== "idle") t.finished++;
      shift(t, "idle", now);
      if (e.last?.trim()) t.last = e.last.trim();
      break;
    case "SessionEnd":
      shift(t, "idle", now);
      break;
    default:
      return;
  }
  save();
}

/** "1 h 20 min", "12 min" or "under a minute". */
export function formatSpan(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

type Line = { name: string; place: string; finished: number; files: string[]; workMs: number; waitMs: number; last: string };

/** The page for a day: today's as it is now, or an earlier one as it was kept. */
function dayOf(date: string | undefined, now: number): Day {
  const current = today(now);
  return !date || date === current.date ? current : load(date);
}

/** A day's sessions with their totals (today: so far), busiest first. Today if no date is given. */
export function summary(date?: string, now = Date.now()): { date: string; lines: Line[] } {
  const d = dayOf(date, now);
  const live = d.date === dateOf(now);
  const lines = Object.values(d.sessions)
    .map((t) => {
      // Today, what is under way now counts too.
      const open = live ? Math.max(0, now - t.since) : 0;
      return {
        name: t.name,
        place: t.place,
        finished: t.finished,
        files: t.files,
        workMs: t.workMs + (t.phase === "work" ? open : 0),
        waitMs: t.waitMs + (t.phase === "wait" ? open : 0),
        last: t.last,
      };
    })
    .filter((l) => l.finished || l.files.length || l.workMs > 30000)
    .sort((a, b) => b.workMs - a.workMs);
  return { date: d.date, lines };
}

/** A day's summary in a few lines, for the notifier card. */
export function summaryText(date?: string): string {
  const { lines } = summary(date);
  const work = lines.reduce((sum, l) => sum + l.workMs, 0);
  const wait = lines.reduce((sum, l) => sum + l.waitMs, 0);
  const head = `${lines.length} session${lines.length === 1 ? "" : "s"} · working ${formatSpan(work)} · waiting on you ${formatSpan(wait)}`;
  const each = lines.map(
    (l) => `${l.name} (${l.place}): ${l.finished} finished, ${l.files.length} file${l.files.length === 1 ? "" : "s"}, worked ${formatSpan(l.workMs)}, waited ${formatSpan(l.waitMs)}`,
  );
  return [head, ...each].join("\n");
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

const baseName = (file: string) => file.split("/").pop() || file;

/** Show a day's summary (today's if no date is given) in a window over the town. */
export function openDaily(day?: string) {
  const { date, lines } = summary(day);
  const when = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const { body } = openWindow(`Your day · ${when}`, "daily");
  if (!lines.length) {
    body.append(el("p", "settings-note", "Nothing yet today. Sessions that run in the town (or outside it, with that hook installed) are counted here as they work."));
    return;
  }
  const work = lines.reduce((sum, l) => sum + l.workMs, 0);
  const wait = lines.reduce((sum, l) => sum + l.waitMs, 0);
  const done = lines.reduce((sum, l) => sum + l.finished, 0);
  const tiles = el("div", "stats");
  const tile = (label: string, value: string, note = "") => {
    const box = el("div", "stat");
    box.append(el("span", "stat-value", value), el("span", "stat-label", label));
    if (note) box.title = note;
    tiles.append(box);
  };
  tile("Finished", String(done), "Turns that ran to the end");
  tile("Working", formatSpan(work), "Time sessions spent running");
  tile("Waiting on you", formatSpan(wait), "Time sessions spent waiting for an OK or an answer");
  body.append(tiles);
  // A bar for each session: working, then waiting.
  const most = Math.max(1, ...lines.map((l) => l.workMs + l.waitMs));
  const list = el("ol", "recent-list");
  for (const l of lines) {
    const item = el("li", "recent-item daily-item");
    const top = el("div", "recent-top");
    top.append(el("span", "recent-name", l.name), el("span", "recent-when", `${l.finished} finished`));
    const bar = el("div", "daily-bar");
    const working = el("span", "daily-work");
    working.style.width = `${(l.workMs / most) * 100}%`;
    working.title = `Working ${formatSpan(l.workMs)}`;
    const waiting = el("span", "daily-wait");
    waiting.style.width = `${(l.waitMs / most) * 100}%`;
    waiting.title = `Waiting on you ${formatSpan(l.waitMs)}`;
    bar.append(working, waiting);
    item.append(top, el("span", "recent-place", l.place), bar, el("p", "recent-text", `Worked ${formatSpan(l.workMs)} · waited on you ${formatSpan(l.waitMs)}`));
    if (l.files.length) {
      const names = l.files.slice(0, 6).map(baseName).join(", ");
      const files = el("p", "recent-text", `Files: ${names}${l.files.length > 6 ? ` and ${l.files.length - 6} more` : ""}`);
      files.title = l.files.join("\n");
      item.append(files);
    }
    if (l.last) item.append(el("p", "recent-outcome", l.last.length > 220 ? `${l.last.slice(0, 219)}…` : l.last));
    list.append(item);
  }
  body.append(list);
}

// Which summaries you have seen: every day up to and including this date.
const READ_KEY = "daily-read-through";

function readThrough(): string {
  try {
    return localStorage.getItem(READ_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The days kept, newest first. */
function keptDays(): string[] {
  const days: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const date = localStorage.key(i)?.slice(PREFIX.length) ?? "";
      if (localStorage.key(i)?.startsWith(PREFIX) && /^\d{4}-\d\d-\d\d$/.test(date)) days.push(date);
    }
  } catch {
    // Nothing kept.
  }
  return days.sort().reverse();
}

/**
 * The day whose summary should be shown now, if any. Each is shown once:
 * - today's, from the chosen hour, when there was work today;
 * - otherwise the last day that had work, when it has not been seen: work
 *   on Monday, nothing on Tuesday or Wednesday, and Monday's summary comes
 *   on Thursday when the town is opened (and not again on Friday).
 */
export function summaryDue(hour: number): string | null {
  const now = Date.now();
  const todayDate = dateOf(now);
  const read = readThrough();
  if (new Date(now).getHours() >= hour && todayDate > read && summary(todayDate, now).lines.length) return todayDate;
  const last = keptDays().find((d) => d < todayDate && summary(d, now).lines.length > 0);
  return last && last > read ? last : null;
}

/** A day's summary has been seen: it, and every day before it, will not come again. */
export function markSummaryShown(date: string) {
  if (date <= readThrough()) return;
  try {
    localStorage.setItem(READ_KEY, date);
  } catch {
    // It may be shown again.
  }
}

/** "Today", "Yesterday" or "Monday 15 Dec", for a summary's heading. */
export function dayName(date: string): string {
  const todayDate = dateOf(Date.now());
  if (date === todayDate) return "Today";
  if (date === dateOf(Date.now() - 86400000)) return "Yesterday";
  return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" });
}
