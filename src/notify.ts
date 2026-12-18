// The town's side of the notifier. Hook events become cards: a session that
// is done, one that needs your OK, a question, or one that is waiting. The
// cards are shown in the notifier, a small window of its own in the corner of
// the screen (src/notifier.ts), while the town is in the background; what you
// press there comes back here and is passed on to the session.
//
// A card that asks something (a permission or a question) holds Claude Code's
// PermissionRequest hook open until it is answered. The terminal asks the
// same thing at the same time, and whichever is answered first wins: once the
// session moves on, the card goes away by itself. A hook gives up after 30
// minutes (the card counts down to it), and the terminal's prompt decides.
//
// Also here: which events make a card, quiet hours, the menu bar count, the
// hotkey, the card history and the end-of-day summary card.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { dayName, markSummaryShown, openDaily, summaryDue, summaryText, track } from "./daily.ts";
import { record } from "./history.ts";
import { deleteNote, dueAt, formatRemind, reminders } from "./notes.ts";
import { pixelPicture, refreshNoteBadges } from "./panel.ts";
import { onSettings, settings } from "./settings.ts";
import { portraitFor, type Mood as Face } from "./sprites.ts";

/** A question from AskUserQuestion, as Claude Code sends it. */
export type Question = {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options?: { label: string; description?: string }[];
};

/** A hook event as the backend passes it on (see `for_notifier` in lib.rs). */
export type HookEvent = {
  term: number;
  session: string | null;
  event: string | null;
  tool: string | null;
  input: Record<string, string>;
  message: string | null;
  prompt: string | null;
  /** The notification's type, e.g. idle_prompt or permission_prompt. */
  kind?: string | null;
  /** Claude's last reply, on Stop. */
  last?: string | null;
  /** Set on a permission request whose hook waits for an answer. */
  ask?: number;
  /** When that hook gives up (ms since 1970), and the terminal decides. */
  expires?: number;
  /** What "Always allow" adds, or "" when there is no such choice. */
  always?: string;
  questions?: Question[];
  /** A session started outside the town (through the optional global hook). */
  outside?: boolean;
  cwd?: string | null;
  /** Its title, for an outside session. */
  title?: string | null;
};

export type CardKind = "done" | "permission" | "question" | "waiting" | "summary" | "reminder";

/** One card in the notifier. Everything it shows is worked out here. */
export type Card = {
  id: string;
  kind: CardKind;
  /** The session it is about: `t<terminal>` in the town, `s<session id>` outside it. */
  key: string;
  term: number;
  /** The villager's name (their session's title), and the project. */
  name: string;
  place: string;
  /** The villager's face, as a picture. */
  face: string;
  /** What happened, in a few words, and the longer text below it. */
  title: string;
  text: string;
  /** A command, a file or another exact thing, shown in a box. */
  detail: string;
  /** For an edit or a write: the text before and after, for a line diff. */
  change: { old: string; new: string } | null;
  /** For a permission: what "Always allow" would add. */
  always: string;
  questions: Question[];
  /** Whether a reply can be typed straight into the session. */
  reply: boolean;
  /** How many events this card stands for (a session that finished three times shows one card). */
  count: number;
  /** When a waiting ask falls back to the terminal (ms since 1970), or 0. */
  expires: number;
  /** A session outside the town: there is no terminal here to open. */
  outside: boolean;
  /** For a reminder: the note it comes from, and the project of its session. */
  note?: { session: string; id: string; project: string };
};

/** What the notifier sends back when a card is used. */
export type CardAction =
  | { id: string; act: "reply"; text: string }
  | { id: string; act: "allow" | "always" | "dismiss" | "open" | "delete" }
  | { id: string; act: "deny"; note: string }
  | { id: string; act: "answers"; answers: Record<string, string> };

/** What the notifier is told each time the cards change. */
export type Post = {
  cards: Card[];
  show: boolean;
  chime: boolean;
  /** Show even with the town in front (the hotkey, the menu bar icon). */
  force: boolean;
  /** Take the keyboard, for the card shortcuts (the hotkey). */
  focus: boolean;
  /** Quiet hours: no nudges either. */
  quiet: boolean;
  /** Cards that came in while quiet, now on show. */
  missed: number;
};

/** Who a terminal speaks for, from the terminals panel. */
export type Who = { name: string; place: string; look: string };

/** Cards kept at most; the oldest that only tell something go first. */
const MOST = 8;

const asks = (c: Card) => c.kind === "permission" || c.kind === "question";
/** Cards that are not about what a session is doing right now: they stay until dealt with. */
const lasting = (c: Card) => c.kind === "summary" || c.kind === "reminder";

/** Reminders already shown as cards, as "<session>/<note id>", so each comes once. */
const SHOWN_KEY = "reminders-shown";
const shownReminders = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(SHOWN_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
};
const markReminderShown = (key: string) => {
  const all = [...shownReminders(), key].slice(-500);
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify(all));
  } catch {
    // It may come again.
  }
};

const faces = new Map<string, string>();
/** The villager's portrait as a picture the notifier window can show, with the mood of the card. */
function faceOf(look: string, mood: Face = "calm"): string {
  const key = portraitFor(look, mood);
  let face = faces.get(key);
  if (!face) {
    face = pixelPicture(key, 1).toDataURL();
    faces.set(key, face);
  }
  return face;
}

/** The exact thing a tool is about to touch, for the card's box. */
function detailOf(tool: string, input: Record<string, string>): string {
  const first = input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.pattern ?? input.query ?? input.path ?? "";
  if (tool === "ExitPlanMode" && input.plan) return [first, input.plan].filter(Boolean).join("\n");
  return first;
}

/** What an edit or a write changes, for the line diff. */
function changeOf(tool: string, input: Record<string, string>): Card["change"] {
  if ((tool === "Edit" || tool === "MultiEdit") && input.new_string !== undefined) return { old: input.old_string ?? "", new: input.new_string };
  if (tool === "Write" && input.content !== undefined) return { old: "", new: input.content };
  return null;
}

const TOOL_WORDS: Record<string, string> = {
  Bash: "run a command",
  Edit: "edit a file",
  Write: "write a file",
  MultiEdit: "edit a file",
  NotebookEdit: "edit a notebook",
  WebFetch: "open a web page",
  WebSearch: "search the web",
  ExitPlanMode: "start on its plan",
};

const short = (text: string, max = 160) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** A project's name from its folder name under ~/.claude/projects ("-Users-me-code-app" -> "code-app"). */
const projectLabel = (id: string) => id.replace(/^-/, "").split("-").slice(-2).join("-");

/** Which session an event is about: its terminal in the town, or its id outside it. */
export const keyOf = (e: HookEvent) => (e.outside ? `s${e.session ?? "outside"}` : `t${e.term}`);

/** Who an outside session is, with no villager to go by. */
export function outsideWho(e: HookEvent): Who {
  const folder = (e.cwd ?? "").replace(/\/+$/, "").split("/").pop();
  return { name: e.title || "Terminal session", place: folder ? `${folder} · outside the town` : "Outside the town", look: e.session ?? "outside" };
}

/** Whether `hour` (0 to 23) is within quiet hours from `from` to `to`. */
export function inQuietHours(hour: number, from: number, to: number): boolean {
  if (from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

/**
 * Start the town's side of the notifier. `goTo` brings a terminal into view
 * in the town, on its own project, and with `focus` brings the town to the
 * front. Returns what the terminals panel calls on every hook event and when
 * a terminal closes.
 */
export function startPost(goTo: (term: number, focus: boolean) => void, openNotes: (project: string, session: string) => void) {
  let cards: Card[] = [];
  let focused = document.hasFocus();
  let count = 0;
  let chime = false;
  let held = 0; // cards that came in while quiet
  let missed = 0;
  let wasQuiet = false;
  let focusOn = false; // macOS Focus, as last read
  const answers = new Map<string, number>(); // card id -> the hook waiting on it
  const started = new Map<string, number>(); // session key -> when its current task began
  const listeners = new Set<(cards: readonly Card[]) => void>();

  const quietNow = () => {
    const s = settings();
    return s.quiet && (inQuietHours(new Date().getHours(), s.quietFrom, s.quietTo) || (s.quietFocus && focusOn));
  };

  const publish = (how: { force?: boolean; focus?: boolean } = {}) => {
    const s = settings();
    const quiet = quietNow();
    const hold = quiet && s.quietHold;
    // The quiet is over: what came in during it is on show now.
    if (wasQuiet && !quiet && held > 0) {
      missed = held;
      chime = true;
    }
    if (!quiet) held = 0;
    wasQuiet = quiet;
    if (!cards.length || focused) missed = 0;
    const force = !!how.force && cards.length > 0;
    const post: Post = {
      cards,
      show: s.notifier && cards.length > 0 && (force || (!focused && !hold)),
      chime: chime && s.notifierSound && !quiet,
      force,
      focus: force && !!how.focus,
      quiet,
      missed,
    };
    chime = false;
    void emitTo("notifier", "notifier-cards", post).catch(() => {});
    // The menu bar: how many sessions are waiting on you.
    const waiting = new Set(cards.filter((c) => c.kind !== "summary").map((c) => c.key)).size;
    void invoke("tray_update", { on: s.menuBar, waiting }).catch(() => {});
    for (const listener of listeners) listener(cards);
  };

  const remember = (card: Card, outcome: string) => {
    const text = card.detail || card.text;
    record({ at: Date.now(), kind: card.kind, name: card.name, place: card.place, title: card.count > 1 ? `${card.title} (×${card.count})` : card.title, text: short(text, 200), outcome });
  };

  /** Let a waiting hook go: the terminal's own prompt decides. */
  const release = (card: Card) => {
    const ask = answers.get(card.id);
    answers.delete(card.id);
    if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "pass" } });
  };

  /** Take cards away, noting in the history what became of them (unless `outcome` is null). */
  const drop = (which: (c: Card) => boolean, outcome: string | null) => {
    const going = cards.filter(which);
    if (!going.length) return false;
    for (const card of going) {
      release(card);
      if (outcome) remember(card, outcome);
    }
    cards = cards.filter((c) => !which(c));
    return true;
  };

  const add = (card: Omit<Card, "id" | "count">, ask?: number) => {
    const id = `n${++count}`;
    if (ask !== undefined) answers.set(id, ask);
    // Several finishes or waits from one session make one card, with a count.
    const before = asks(card as Card) || lasting(card as Card) ? undefined : cards.find((c) => c.key === card.key && !asks(c) && !lasting(c));
    if (before) drop((c) => c === before, null);
    cards.unshift({ ...card, id, count: (before?.count ?? 0) + 1 });
    // Too many: the oldest that only tell something go first, then any.
    while (cards.length > MOST) {
      const old = [...cards].reverse().find((c) => !asks(c) && c.kind !== "reminder") ?? cards[cards.length - 1];
      drop((c) => c === old, "Pushed out by newer cards");
    }
    chime = true;
    if (quietNow() && settings().quietHold) held++;
  };

  const event = (e: HookEvent, who: Who) => {
    const key = keyOf(e);
    const base = {
      key,
      term: e.term,
      name: who.name,
      place: who.place,
      face: faceOf(who.look),
      detail: "",
      change: null,
      always: "",
      questions: [],
      expires: 0,
      outside: !!e.outside,
    };
    const mine = (c: Card) => c.key === key;
    const s = settings();
    let changed = false;
    track(e.session ?? key, e, who);

    // The session has moved on: whatever it asked has been answered in the terminal.
    if (e.event !== "PermissionRequest" && e.event !== "Notification" && e.event !== "SubagentStop") {
      changed = drop((c) => mine(c) && asks(c), "Answered in the terminal") || changed;
    }
    // Working again: "done" and "waiting" no longer hold.
    if (e.event === "UserPromptSubmit" || e.event === "PreToolUse" || e.event === "SessionEnd") {
      changed = drop((c) => mine(c) && !asks(c) && !lasting(c), "Picked up in the terminal") || changed;
    }
    if (e.event === "UserPromptSubmit") started.set(key, Date.now());

    switch (e.event) {
      case "PermissionRequest": {
        if (e.ask === undefined) break;
        if (!s.notifier || !s.notifyAsks) {
          void invoke("hook_reply", { id: e.ask, answer: { kind: "pass" } });
          break;
        }
        drop((c) => mine(c) && !asks(c) && !lasting(c), null);
        const tool = e.tool ?? "a tool";
        const expires = e.expires ?? 0;
        if (tool === "AskUserQuestion" && e.questions?.length) {
          const many = e.questions.length > 1;
          add({ ...base, face: faceOf(who.look, "worried"), kind: "question", title: many ? `${e.questions.length} questions for you` : "A question for you", text: "", questions: e.questions, reply: false, expires }, e.ask);
        } else {
          const words = TOOL_WORDS[tool] ?? `use ${tool}`;
          add(
            {
              ...base,
              face: faceOf(who.look, "worried"),
              kind: "permission",
              title: "Needs your OK",
              text: `Wants to ${words}.${e.input.description ? ` ${e.input.description}` : ""}`,
              detail: detailOf(tool, e.input),
              change: changeOf(tool, e.input),
              always: e.always ?? "",
              reply: false,
              expires,
            },
            e.ask,
          );
        }
        changed = true;
        break;
      }
      case "Stop": {
        const began = started.get(key);
        started.delete(key);
        if (focused || !s.notifier || !s.notifyDone) break;
        // A quick task is not worth a card.
        if (s.shortDone > 0 && began !== undefined && Date.now() - began < s.shortDone * 1000) break;
        add({ ...base, face: faceOf(who.look, "happy"), kind: "done", title: "Done", text: e.last?.trim() || "Finished, and waiting for what's next.", reply: !e.outside });
        changed = true;
        break;
      }
      case "Notification": {
        if (focused || !s.notifier) break;
        const message = e.message ?? "";
        const permission = e.kind === "permission_prompt" || /permission|approv/i.test(message);
        const idle = e.kind === "idle_prompt" || /waiting for your input/i.test(message);
        if (permission ? !s.notifyAsks : !s.notifyWaiting) break;
        // Already on show as a "done" card, or as the request itself.
        if (cards.some((c) => mine(c) && (asks(c) || (idle && c.kind === "done")))) break;
        add({ ...base, kind: "waiting", title: permission ? "Needs your OK" : "Waiting for you", text: message || "Waiting for you.", reply: idle && !e.outside });
        changed = true;
        break;
      }
    }
    if (changed) publish();
  };

  const act = (a: CardAction) => {
    const card = cards.find((c) => c.id === a.id);
    if (!card) return;
    const ask = answers.get(card.id);
    let outcome = "Dismissed";
    switch (a.act) {
      case "reply": {
        const text = a.text.trim();
        if (!text) return;
        // The backend types it and presses Enter: timers here can stall while the town is in the background.
        void invoke("pty_submit", { id: card.term, text });
        outcome = `Replied: "${short(text, 120)}"`;
        break;
      }
      case "allow":
      case "always":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: a.act } });
        answers.delete(card.id);
        outcome = a.act === "always" ? `Always allowed: ${card.always}` : "Allowed";
        break;
      case "deny":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "deny", note: a.note } });
        answers.delete(card.id);
        outcome = a.note.trim() ? `Said no: "${short(a.note, 120)}"` : "Said no";
        break;
      case "answers":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "answers", answers: a.answers } });
        answers.delete(card.id);
        outcome = `Answered: ${short(Object.values(a.answers).join(" · "), 140)}`;
        break;
      case "delete":
        if (card.note) {
          const { session, id } = card.note;
          void deleteNote(session, id).catch((e) => console.warn(`could not delete the note: ${e}`));
        }
        outcome = "Note deleted";
        break;
      case "open":
        if (card.kind === "reminder" && card.note) {
          void invoke("focus_town");
          openNotes(card.note.project, card.note.session);
          outcome = "Opened in the town";
          break;
        }
        if (card.kind === "summary") {
          void invoke("focus_town");
          openDaily(summaryDay || undefined);
          outcome = "Opened in the town";
          break;
        }
        if (!card.outside) goTo(card.term, true);
        // A question stays until it is answered, here or in the terminal.
        if (asks(card)) return;
        outcome = "Opened in the town";
        break;
      case "dismiss":
        if (asks(card)) outcome = "Hidden: left to the terminal";
        break;
    }
    // Answered: the town comes forward on that card's project and terminal.
    if (a.act !== "open" && a.act !== "dismiss" && a.act !== "delete" && !card.outside) goTo(card.term, true);
    drop((c) => c === card, outcome);
    publish();
  };

  // The summary of a day's work: today's at the chosen hour, or the last
  // day with work that has not been seen yet (see summaryDue). Each comes once.
  let summaryDay = "";
  const summaryCheck = () => {
    const s = settings();
    const date = s.dailySummary ? summaryDue(s.summaryHour) : null;
    if (!date) return;
    markSummaryShown(date);
    if (focused) return openDaily(date);
    drop((c) => c.kind === "summary", null);
    summaryDay = date;
    add({
      key: "summary",
      term: 0,
      kind: "summary",
      name: "Your day in town",
      place: dayName(date),
      face: pixelPicture("campfire", 1).toDataURL(),
      title: dayName(date) === "Today" ? "Daily summary" : `Summary of ${dayName(date)}`,
      text: summaryText(date),
      detail: "",
      change: null,
      always: "",
      questions: [],
      reply: false,
      expires: 0,
      outside: false,
    });
    publish();
  };

  // Notes whose reminder has come: a card each, once.
  const reminderCheck = async () => {
    const now = Date.now();
    const seen = shownReminders();
    let added = false;
    for (const r of await reminders()) {
      const key = `${r.note.session}/${r.note.id}`;
      if (!r.note.remind || dueAt(r.note.remind) > now || seen.has(key)) continue;
      markReminderShown(key);
      add({
        key: `n${r.note.session}`,
        term: 0,
        kind: "reminder",
        name: r.title,
        place: r.project ? projectLabel(r.project) : "A session's note",
        face: faceOf(r.note.session),
        title: `Reminder · ${formatRemind(r.note.remind)}`,
        text: r.note.text,
        detail: "",
        change: null,
        always: "",
        questions: [],
        reply: false,
        expires: 0,
        outside: !r.project,
        note: { session: r.note.session, id: r.note.id, project: r.project },
      });
      added = true;
    }
    if (added) {
      publish();
      void refreshNoteBadges();
    }
  };

  // Every half minute: quiet hours may have begun or ended, macOS Focus may
  // have changed, and the daily summary or a reminder may be due.
  const tick = async () => {
    const s = settings();
    if (s.quiet && s.quietFocus) focusOn = (await invoke<boolean | null>("focus_mode").catch(() => null)) ?? false;
    if (quietNow() !== wasQuiet) publish();
    summaryCheck();
    await reminderCheck().catch(() => {});
  };
  window.setInterval(() => void tick(), 30000);
  window.setTimeout(() => void tick(), 3000);

  void listen<CardAction>("notifier-action", ({ payload }) => act(payload));
  // The notifier window (re)loaded: tell it what there is.
  void listen("notifier-ready", () => publish());
  // The hotkey or the menu bar icon: show the cards whatever else holds them back.
  void listen<{ focus: boolean }>("notifier-reveal", ({ payload }) => publish({ force: true, focus: payload.focus }));
  // A hook stopped waiting: its terminal's prompt decides now.
  void listen<{ ask: number }>("ask-expired", ({ payload }) => {
    const card = cards.find((c) => answers.get(c.id) === payload.ask);
    if (!card) return;
    answers.delete(card.id);
    drop((c) => c === card, "Timed out: left to the terminal");
    publish();
  });
  void getCurrentWindow().onFocusChanged(({ payload }) => {
    focused = payload;
    // Back in the town: what was only news is on show here now.
    if (focused) drop((c) => !asks(c) && !lasting(c), "Seen in the town");
    publish();
  });
  // The window may have been in front before the page was ready to hear so.
  void invoke<boolean>("town_focused").then((f) => {
    if (f === focused) return;
    focused = f;
    publish();
  }, () => {});

  let hotkey: string | null = null;
  onSettings((s) => {
    // Tell other notifier hooks (they read TINY_CLAUDE_TOWN_NOTIFIER) whether this one has the town's sessions.
    void invoke("notifier_enabled", { on: s.notifier }).catch(() => {});
    if (!s.notifier) drop(() => true, "Notifier switched off");
    if (s.hotkey !== hotkey) {
      hotkey = s.hotkey;
      void invoke("set_hotkey", { keys: s.hotkey || null }).catch((e) => console.warn(`notifier hotkey: ${e}`));
    }
    publish();
  });

  return {
    event,
    /** A terminal closed: its cards go, and any question it asked is let go. */
    gone(term: number) {
      if (drop((c) => !c.outside && c.term === term && !lasting(c), "Terminal closed")) publish();
    },
    /** Hear about the cards whenever they change. */
    onCards(listener: (cards: readonly Card[]) => void) {
      listeners.add(listener);
      listener(cards);
    },
  };
}
