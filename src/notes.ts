// Session notes: short notes and reminders kept per session, in the Notes tab
// of the session's profile. You add and delete them there; Claude adds them
// too when asked in the session ("remind me on June 24, 2027 to…"), since the
// town tells it where at the start of each session (see notes_context in
// lib.rs). A note with a date comes back as a reminder card when it is due.
//
// In the browser preview there is no backend: notes are kept in this
// browser's storage instead.

import { invoke } from "@tauri-apps/api/core";
import { IN_APP } from "./sessions.ts";

export type Note = {
  id: string;
  session: string;
  text: string;
  /** "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", local time. */
  remind: string | null;
  created: string;
  by: "you" | "claude" | string;
};

export type Reminder = { note: Note; project: string; title: string };

// ---------- the browser preview's stand-in ----------

const PREVIEW_KEY = "preview-notes";
const previewAll = (): Note[] => {
  try {
    return JSON.parse(localStorage.getItem(PREVIEW_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const previewSave = (notes: Note[]) => localStorage.setItem(PREVIEW_KEY, JSON.stringify(notes));

// ---------- reading and changing ----------

const listeners = new Set<() => void>();

/** Hear whenever a note is added or deleted here. */
export function onNotesChanged(listener: () => void) {
  listeners.add(listener);
}
const changed = () => listeners.forEach((l) => l());

export async function listNotes(session: string): Promise<Note[]> {
  if (!IN_APP) return previewAll().filter((n) => n.session === session);
  return invoke<Note[]>("notes_list", { session });
}

export async function addNote(session: string, text: string, remind: string | null): Promise<Note> {
  let note: Note;
  if (IN_APP) note = await invoke<Note>("notes_add", { session, text, remind });
  else {
    note = { id: String(Date.now()), session, text: text.trim(), remind, created: new Date().toISOString(), by: "you" };
    previewSave([...previewAll(), note]);
  }
  changed();
  return note;
}

export async function deleteNote(session: string, id: string): Promise<void> {
  if (IN_APP) await invoke("notes_delete", { session, id });
  else previewSave(previewAll().filter((n) => !(n.session === session && n.id === id)));
  changed();
}

/** How many notes each session has, by session id. */
export async function noteCounts(): Promise<Map<string, number>> {
  if (!IN_APP) {
    const counts = new Map<string, number>();
    for (const n of previewAll()) counts.set(n.session, (counts.get(n.session) ?? 0) + 1);
    return counts;
  }
  const counts = await invoke<Record<string, number>>("notes_counts").catch(() => ({}));
  return new Map(Object.entries(counts));
}

/** Every note with a reminder date, across all sessions. */
export async function reminders(): Promise<Reminder[]> {
  if (!IN_APP) return previewAll().filter((n) => n.remind).map((note) => ({ note, project: "", title: "A session" }));
  return invoke<Reminder[]>("notes_reminders").catch(() => []);
}

// ---------- dates ----------

/** When a reminder is due, in ms. A date alone means 9:00 that morning. */
export function dueAt(remind: string): number {
  const [date, time] = remind.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = time ? time.split(":").map(Number) : [9, 0];
  const at = new Date(y, (m || 1) - 1, d || 1, h || 0, min || 0).getTime();
  return Number.isFinite(at) ? at : Infinity;
}

/** "Thu 24 Jun 2027" or "Thu 24 Jun 2027, 15:30". */
export function formatRemind(remind: string): string {
  const at = new Date(dueAt(remind));
  const day = at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return remind.includes("T") ? `${day}, ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : day;
}

// ---------- the Notes tab ----------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

/**
 * The Notes tab for one session: its notes, newest first, each with a
 * Delete, and a form to add one (with an optional reminder date and time).
 */
export function notesSide(session: string): HTMLElement {
  const side = el("div", "profile-side notes-side");
  const list = el("ol", "notes-list");
  const empty = el("p", "profile-note", "");

  // Adding a note.
  const form = el("form", "notes-form");
  const text = el("textarea", "notes-text");
  text.rows = 3;
  text.placeholder = "A note, a reminder, anything to come back to…";
  const when = el("div", "notes-when");
  const remindOn = el("input", "notes-date");
  remindOn.type = "date";
  remindOn.title = "Remind me on this day (optional)";
  const remindAt = el("input", "notes-time");
  remindAt.type = "time";
  remindAt.title = "At this time (optional; a date alone means 9:00)";
  const add = el("button", "notes-add", "Add note");
  add.type = "submit";
  const error = el("p", "notes-error");
  error.hidden = true;
  const label = el("span", "notes-when-label", "Remind me");
  when.append(label, remindOn, remindAt, add);
  form.append(text, when, error);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!text.value.trim()) return text.focus();
    const remind = remindOn.value ? (remindAt.value ? `${remindOn.value}T${remindAt.value}` : remindOn.value) : null;
    add.disabled = true;
    try {
      await addNote(session, text.value, remind);
      text.value = "";
      remindOn.value = "";
      remindAt.value = "";
      error.hidden = true;
      await refresh();
    } catch (err) {
      error.textContent = `Could not add it: ${err}`;
      error.hidden = false;
    }
    add.disabled = false;
  });
  // Cmd+Enter adds, as in a chat box.
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.metaKey) form.requestSubmit();
  });

  const hint = el(
    "p",
    "profile-note",
    "Claude can add notes here too: in this session, ask it to remember something, or say \"remind me on June 24, 2027 to…\". A note with a date shows as a card when it is due.",
  );

  const item = (n: Note) => {
    const li = el("li", "notes-item");
    const due = n.remind ? dueAt(n.remind) : 0;
    if (n.remind && due <= Date.now()) li.classList.add("due");
    const top = el("div", "notes-top");
    const created = n.created ? new Date(n.created) : null;
    const meta = `${n.by === "claude" ? "Added by Claude" : "Added by you"}${created && !isNaN(created.getTime()) ? ` · ${created.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : ""}`;
    top.append(el("span", "notes-meta", meta));
    if (n.remind) {
      const tag = el("span", "notes-remind", due <= Date.now() ? `Due · ${formatRemind(n.remind)}` : `Remind · ${formatRemind(n.remind)}`);
      top.append(tag);
    }
    // Deleting asks once, in place.
    const del = el("button", "notes-delete", "Delete");
    del.type = "button";
    del.title = "Delete this note";
    del.addEventListener("click", async () => {
      if (del.dataset.sure !== "yes") {
        del.dataset.sure = "yes";
        del.textContent = "Sure?";
        window.setTimeout(() => {
          del.dataset.sure = "";
          del.textContent = "Delete";
        }, 3000);
        return;
      }
      del.disabled = true;
      try {
        await deleteNote(session, n.id);
        await refresh();
      } catch (err) {
        del.disabled = false;
        del.textContent = "Could not delete";
        del.title = String(err);
      }
    });
    top.append(del);
    li.append(top, el("p", "notes-body", n.text));
    return li;
  };

  const refresh = async () => {
    let notes: Note[];
    try {
      notes = await listNotes(session);
    } catch (err) {
      empty.textContent = `Could not read the notes: ${err}`;
      empty.hidden = false;
      return;
    }
    list.replaceChildren(...[...notes].reverse().map(item));
    empty.hidden = notes.length > 0;
    empty.textContent = "No notes for this session yet.";
  };

  side.append(form, list, empty, hint);
  void refresh();
  // Claude may add one while the tab is open: look again now and then, until the tab goes.
  let seen = false;
  const timer = window.setInterval(() => {
    if (side.isConnected) seen = true;
    else if (seen) return window.clearInterval(timer);
    if (side.isConnected && !text.value && document.hasFocus()) void refresh();
  }, 5000);
  return side;
}
