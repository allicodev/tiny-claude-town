// The town's side of the notifier. Hook events become cards: a session that
// is done, one that needs your OK, a question, or one that is waiting. The
// cards are shown in the notifier, a small window of its own in the corner of
// the screen (src/notifier.ts), while the town is in the background; what you
// press there comes back here and is passed on to the session.
//
// A card that asks something (a permission or a question) holds Claude Code's
// PermissionRequest hook open until it is answered. The terminal asks the
// same thing at the same time, and whichever is answered first wins: once the
// session moves on, the card goes away by itself.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { pixelPicture } from "./panel.ts";
import { onSettings, settings } from "./settings.ts";
import { characterFor } from "./sprites.ts";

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
  /** What "Always allow" adds, or "" when there is no such choice. */
  always?: string;
  questions?: Question[];
};

export type CardKind = "done" | "permission" | "question" | "waiting";

/** One card in the notifier. Everything it shows is worked out here. */
export type Card = {
  id: string;
  kind: CardKind;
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
  /** For a permission: what "Always allow" would add. */
  always: string;
  questions: Question[];
  /** Whether a reply can be typed straight into the session. */
  reply: boolean;
};

/** What the notifier sends back when a card is used. */
export type CardAction =
  | { id: string; act: "reply"; text: string }
  | { id: string; act: "allow" | "always" | "dismiss" | "open" }
  | { id: string; act: "deny"; note: string }
  | { id: string; act: "answers"; answers: Record<string, string> };

/** What the notifier is told each time the cards change. */
export type Post = { cards: Card[]; show: boolean; chime: boolean };

/** Who a terminal speaks for, from the terminals panel. */
export type Who = { name: string; place: string; look: string };

/** Cards kept at most; the oldest that only tell something go first. */
const MOST = 6;

const asks = (c: Card) => c.kind === "permission" || c.kind === "question";

const faces = new Map<string, string>();
function faceOf(look: string): string {
  let face = faces.get(look);
  if (!face) {
    face = pixelPicture(characterFor(look), 1, { y: 2, h: 20 }).toDataURL();
    faces.set(look, face);
  }
  return face;
}

/** The exact thing a tool is about to touch, for the card's box. */
function detailOf(tool: string, input: Record<string, string>): string {
  const lines: string[] = [];
  const first = input.command ?? input.file_path ?? input.notebook_path ?? input.url ?? input.pattern ?? input.query ?? input.path;
  if (first) lines.push(first);
  if (tool === "Edit" && input.new_string !== undefined) {
    if (input.old_string) lines.push(`- ${input.old_string}`);
    lines.push(`+ ${input.new_string}`);
  } else if (tool === "Write" && input.content) lines.push(input.content);
  else if (tool === "ExitPlanMode" && input.plan) lines.push(input.plan);
  return lines.join("\n");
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

/**
 * Start the town's side of the notifier. `open` brings a terminal into view
 * in the town. Returns what the terminals panel calls on every hook event
 * and when a terminal closes.
 */
export function startPost(open: (term: number) => void) {
  let cards: Card[] = [];
  let focused = document.hasFocus();
  let count = 0;
  let chime = false;
  const answers = new Map<string, number>(); // card id -> the hook waiting on it

  const publish = () => {
    const on = settings().notifier;
    const post: Post = { cards, show: on && !focused && cards.length > 0, chime: chime && settings().notifierSound };
    chime = false;
    void emitTo("notifier", "notifier-cards", post).catch(() => {});
  };

  /** Let a waiting hook go: the terminal's own prompt decides. */
  const release = (card: Card) => {
    const ask = answers.get(card.id);
    answers.delete(card.id);
    if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "pass" } });
  };

  const drop = (which: (c: Card) => boolean) => {
    const going = cards.filter(which);
    if (!going.length) return false;
    going.forEach(release);
    cards = cards.filter((c) => !which(c));
    return true;
  };

  const add = (card: Omit<Card, "id">, ask?: number) => {
    const id = `n${++count}`;
    if (ask !== undefined) answers.set(id, ask);
    cards.unshift({ ...card, id });
    // Too many: the oldest that only tell something go first, then any.
    while (cards.length > MOST) {
      const old = [...cards].reverse().find((c) => !asks(c)) ?? cards[cards.length - 1];
      drop((c) => c === old);
    }
    chime = true;
  };

  const event = (e: HookEvent, who: Who) => {
    const base = { term: e.term, name: who.name, place: who.place, face: faceOf(who.look), detail: "", always: "", questions: [] };
    const mine = (c: Card) => c.term === e.term;
    let changed = false;

    // The session has moved on: whatever it asked has been answered in the terminal.
    if (e.event !== "PermissionRequest" && e.event !== "Notification" && e.event !== "SubagentStop") {
      changed = drop((c) => mine(c) && asks(c)) || changed;
    }
    // Working again: "done" and "waiting" no longer hold.
    if (e.event === "UserPromptSubmit" || e.event === "PreToolUse" || e.event === "SessionEnd") {
      changed = drop((c) => mine(c) && !asks(c)) || changed;
    }

    switch (e.event) {
      case "PermissionRequest": {
        if (e.ask === undefined) break;
        if (!settings().notifier) {
          void invoke("hook_reply", { id: e.ask, answer: { kind: "pass" } });
          break;
        }
        drop((c) => mine(c) && !asks(c));
        const tool = e.tool ?? "a tool";
        if (tool === "AskUserQuestion" && e.questions?.length) {
          const many = e.questions.length > 1;
          add({ ...base, kind: "question", title: many ? `${e.questions.length} questions for you` : "A question for you", text: "", questions: e.questions, reply: false }, e.ask);
        } else {
          const words = TOOL_WORDS[tool] ?? `use ${tool}`;
          add({ ...base, kind: "permission", title: "Needs your OK", text: `Wants to ${words}.${e.input.description ? ` ${e.input.description}` : ""}`, detail: detailOf(tool, e.input), always: e.always ?? "", reply: false }, e.ask);
        }
        changed = true;
        break;
      }
      case "Stop": {
        if (focused || !settings().notifier) break;
        drop((c) => mine(c));
        add({ ...base, kind: "done", title: "Done", text: e.last?.trim() || "Finished, and waiting for what's next.", reply: true });
        changed = true;
        break;
      }
      case "Notification": {
        if (focused || !settings().notifier) break;
        const message = e.message ?? "";
        const permission = e.kind === "permission_prompt" || /permission|approv/i.test(message);
        const idle = e.kind === "idle_prompt" || /waiting for your input/i.test(message);
        // Already on show as a "done" card, or as the request itself.
        if (cards.some((c) => mine(c) && (asks(c) || (idle && c.kind === "done")))) break;
        drop((c) => mine(c) && !asks(c));
        add({ ...base, kind: "waiting", title: permission ? "Needs your OK" : "Waiting for you", text: message || "Waiting for you.", reply: idle });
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
    switch (a.act) {
      case "reply": {
        const text = a.text.trim();
        if (!text) return;
        // The text, then Enter on its own, so it is submitted rather than pasted as a new line.
        void invoke("pty_write", { id: card.term, data: text }).then(() =>
          window.setTimeout(() => void invoke("pty_write", { id: card.term, data: "\r" }), 80),
        );
        break;
      }
      case "allow":
      case "always":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: a.act } });
        answers.delete(card.id);
        break;
      case "deny":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "deny", note: a.note } });
        answers.delete(card.id);
        break;
      case "answers":
        if (ask !== undefined) void invoke("hook_reply", { id: ask, answer: { kind: "answers", answers: a.answers } });
        answers.delete(card.id);
        break;
      case "open":
        open(card.term);
        void invoke("focus_town");
        // A question stays until it is answered, here or in the terminal.
        if (asks(card)) return;
        break;
      case "dismiss":
        break;
    }
    drop((c) => c === card);
    publish();
  };

  void listen<CardAction>("notifier-action", ({ payload }) => act(payload));
  // The notifier window (re)loaded: tell it what there is.
  void listen("notifier-ready", () => publish());
  void getCurrentWindow().onFocusChanged(({ payload }) => {
    focused = payload;
    // Back in the town: what was only news is on show here now.
    if (focused) drop((c) => !asks(c));
    publish();
  });
  onSettings((s) => {
    // Tell other notifier hooks (they read TINY_CLAUDE_TOWN_NOTIFIER) whether this one has the town's sessions.
    void invoke("notifier_enabled", { on: s.notifier }).catch(() => {});
    if (!s.notifier) drop(() => true);
    publish();
  });

  return {
    event,
    /** A terminal closed: its cards go, and any question it asked is let go. */
    gone(term: number) {
      if (drop((c) => c.term === term)) publish();
    },
  };
}
