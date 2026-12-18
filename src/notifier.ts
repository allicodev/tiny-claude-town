// The notifier: a small window of its own, always on top in the corner of the
// screen, where the town's cards are shown while you work elsewhere. The cards
// are made by the town (src/notify.ts); this page only shows them and sends
// back what is pressed. A card keeps what you typed in it until it goes.
//
// Cards from one session are stacked: the newest shows, the rest fold behind
// it. After the hotkey, the keyboard works the cards: A allows, D says no,
// Enter replies, O opens, X dismisses, the arrows pick a card, Esc hides.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Card, CardAction, CardKind, Post, Question } from "./notify.ts";

const stack = document.getElementById("stack") as HTMLElement;
const shown = new Map<string, HTMLElement>();
let visible = false;
let force = false;
let quiet = false;
/** Hidden with Esc: stays hidden until a new card comes. */
let hiddenByUser = false;
let order: Card[] = [];
/** Sessions whose older cards are unfolded. */
const unfolded = new Set<string>();
/** The card the keyboard works on, by id. */
let selected: string | null = null;
/** For each card: what the keys reach in it. */
const parts = new Map<string, { card: Card; reply?: HTMLTextAreaElement; first?: HTMLElement; more: HTMLButtonElement; timer?: HTMLElement }>();

const missedStrip = document.createElement("p");
missedStrip.className = "note-missed";
missedStrip.hidden = true;
stack.before(missedStrip);

const TAG: Record<CardKind, string> = {
  done: "Done",
  permission: "Needs OK",
  question: "Question",
  waiting: "Waiting",
  summary: "Today",
  reminder: "Reminder",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(text: string, className: string, title = "") {
  const b = el("button", `note-btn ${className}`, text);
  b.type = "button";
  if (title) b.title = title;
  return b;
}

const send = (action: CardAction) => void emitTo("main", "notifier-action", action);

/** A text box for a reply: Enter sends, Shift+Enter starts a new line. */
function replyBox(placeholder: string, onSend: (text: string) => void) {
  const box = el("textarea", "note-reply");
  box.rows = 2;
  box.placeholder = placeholder;
  box.spellcheck = true;
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (box.value.trim()) onSend(box.value);
    }
  });
  return box;
}

/** Long text is folded to a few lines; a click opens it out. */
function foldable(text: string, className: string) {
  const p = el("p", `${className} folded`, text);
  p.title = "Click to read it all";
  p.addEventListener("click", () => {
    p.classList.toggle("folded");
    p.title = p.classList.contains("folded") ? "Click to read it all" : "Click to fold";
  });
  return p;
}

/** One line of a line diff: kept, taken out or put in; or a gap of kept lines not shown. */
type DiffLine = { op: " " | "-" | "+" | "…"; text: string };

/** The lines that change between two texts (longest common subsequence), with a little context. */
export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  const lines: DiffLine[] = [];
  if (a.length * b.length > 90000) {
    // Too big to compare line by line: all out, then all in.
    return [...a.map((text) => ({ op: "-" as const, text })), ...b.map((text) => ({ op: "+" as const, text }))];
  }
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) lines.push({ op: " ", text: a[i++] }), j++;
    else if (j < b.length && (i >= a.length || lcs[i][j + 1] >= lcs[i + 1][j])) lines.push({ op: "+", text: b[j++] });
    else lines.push({ op: "-", text: a[i++] });
  }
  // Kept lines far from any change fold into a gap.
  const near = lines.map((_, k) => lines.slice(Math.max(0, k - context), k + context + 1).some((l) => l.op !== " "));
  const out: DiffLine[] = [];
  lines.forEach((line, k) => {
    if (line.op !== " " || near[k]) out.push(line);
    else if (out[out.length - 1]?.op !== "…") out.push({ op: "…", text: "" });
  });
  return out;
}

/** A coloured line diff of an edit, or the start of a new file. */
function diffBox(change: NonNullable<Card["change"]>): HTMLElement {
  const box = el("pre", "note-diff folded");
  box.title = "Click to see it all";
  box.addEventListener("click", () => box.classList.toggle("folded"));
  const lines = lineDiff(change.old, change.new);
  const most = 400;
  for (const line of lines.slice(0, most)) {
    const row = el("span", `note-diff-line op-${line.op === " " ? "same" : line.op === "-" ? "out" : line.op === "+" ? "in" : "gap"}`);
    row.textContent = line.op === "…" ? "⋯" : `${line.op} ${line.text}`;
    box.append(row);
  }
  if (lines.length > most) box.append(el("span", "note-diff-line op-gap", `⋯ ${lines.length - most} more lines`));
  return box;
}

/** "28:41" until a waiting ask falls back to the terminal. */
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
/** How long before the fall-back a card starts to nudge. */
const NUDGE = 2 * 60 * 1000;
const nudged = new Set<string>();

/** The questions of an AskUserQuestion, each with its choices and an "Other" line. */
function questionsFor(card: Card, actions: HTMLElement) {
  const wrap = el("div", "note-questions");
  const picked = card.questions.map(() => new Set<string>());
  const other = card.questions.map(() => "");
  const submit = button(card.questions.length > 1 ? "Send answers" : "Send answer", "go");
  const answerOf = (i: number) => {
    const parts = [...picked[i]];
    if (other[i].trim()) parts.push(other[i].trim());
    return parts.join(", ");
  };
  const check = () => {
    submit.disabled = card.questions.some((_, i) => !answerOf(i));
  };

  card.questions.forEach((q: Question, i) => {
    const block = el("div", "note-q");
    const top = el("div", "note-q-top");
    if (q.header) top.append(el("span", "note-chip", q.header));
    if (q.multiSelect) top.append(el("span", "note-q-hint", "pick any"));
    block.append(top, el("p", "note-q-text", q.question));
    const options = el("div", "note-opts");
    const optionButtons: HTMLButtonElement[] = [];
    for (const o of q.options ?? []) {
      const b = button(o.label, "note-opt", o.description ?? "");
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        if (q.multiSelect) {
          if (picked[i].has(o.label)) picked[i].delete(o.label);
          else picked[i].add(o.label);
        } else {
          picked[i].clear();
          picked[i].add(o.label);
          other[i] = "";
          free.value = "";
        }
        for (const ob of optionButtons) ob.setAttribute("aria-pressed", String(picked[i].has(ob.textContent ?? "")));
        check();
      });
      optionButtons.push(b);
      options.append(b);
    }
    const free = el("input", "note-other");
    free.placeholder = "Other…";
    free.addEventListener("input", () => {
      other[i] = free.value;
      if (!q.multiSelect && free.value.trim()) {
        picked[i].clear();
        for (const ob of optionButtons) ob.setAttribute("aria-pressed", "false");
      }
      check();
    });
    block.append(options, free);
    wrap.append(block);
  });

  submit.addEventListener("click", () => {
    const answers: Record<string, string> = {};
    card.questions.forEach((q, i) => (answers[q.question] = answerOf(i)));
    send({ id: card.id, act: "answers", answers });
  });
  check();
  actions.append(submit);
  return wrap;
}

function cardFor(card: Card): HTMLElement {
  const node = el("article", `note note-${card.kind}`);
  node.dataset.id = card.id;
  const more = button("", "note-more", "Show the other cards from this session");
  more.hidden = true;
  more.addEventListener("click", () => {
    if (unfolded.has(card.key)) unfolded.delete(card.key);
    else unfolded.add(card.key);
    arrange();
  });
  const own: { card: Card; reply?: HTMLTextAreaElement; first?: HTMLElement; more: HTMLButtonElement; timer?: HTMLElement } = { card, more };
  parts.set(card.id, own);
  node.addEventListener("pointerdown", () => select(card.id, false));

  const head = el("header", "note-head");
  const face = el("span", "note-face");
  const img = el("img", "");
  img.src = card.face;
  img.alt = "";
  face.append(img);
  const who = el("div", "note-who");
  who.append(el("span", "note-name", card.name), el("span", "note-place", card.place));
  const close = button("x", "note-x", card.kind === "permission" || card.kind === "question" ? "Hide (answer in the terminal instead)" : "Dismiss");
  close.addEventListener("click", () => send({ id: card.id, act: "dismiss" }));
  head.append(face, who, el("span", "note-tag", card.count > 1 ? `${TAG[card.kind]} ×${card.count}` : TAG[card.kind]), close);

  const body = el("div", "note-body");
  body.append(el("p", "note-title", card.title));
  if (card.text) body.append(foldable(card.text, "note-text"));
  if (card.detail) body.append(el("pre", "note-detail", card.detail));
  if (card.change) body.append(diffBox(card.change));
  if (card.expires) {
    own.timer = el("p", "note-timer");
    own.timer.dataset.expires = String(card.expires);
    body.append(own.timer);
  }

  const actions = el("div", "note-actions");
  const [openLabel, openTitle] =
    card.kind === "summary"
      ? ["Open in town", "See the whole day in the town"]
      : card.kind === "reminder"
        ? ["Open notes", "Bring the town to the front, on this session's notes"]
        : ["Open", "Bring the town to the front, on this terminal"];
  const open = button(openLabel, "plain", openTitle);
  open.addEventListener("click", () => send({ id: card.id, act: "open" }));

  if (card.kind === "question") {
    body.append(questionsFor(card, actions));
    own.first = body.querySelector<HTMLElement>(".note-opt, .note-other") ?? undefined;
  } else if (card.kind === "permission") {
    const allow = button("Allow", "go");
    allow.addEventListener("click", () => send({ id: card.id, act: "allow" }));
    own.first = allow;
    actions.append(allow);
    if (card.always) {
      const always = button("Always", "go-soft", `Allow, and don't ask again for: ${card.always}`);
      always.addEventListener("click", () => send({ id: card.id, act: "always" }));
      actions.append(always);
      body.append(el("p", "note-always", `Always: ${card.always}`));
    }
    const no = button("No…", "stop", "Say no, with a note for Claude if you like");
    actions.append(no);
    // "No" opens a note: what to do instead.
    no.addEventListener("click", () => {
      const note = replyBox("What should Claude do instead? (optional)", (text) => send({ id: card.id, act: "deny", note: text }));
      const sayNo = button("Say no", "stop");
      sayNo.addEventListener("click", () => send({ id: card.id, act: "deny", note: note.value }));
      const back = button("Back", "plain");
      const row = el("div", "note-actions");
      row.append(sayNo, back);
      back.addEventListener("click", () => {
        note.remove();
        row.remove();
        actions.hidden = false;
      });
      actions.hidden = true;
      actions.after(note, row);
      note.focus();
    });
  } else if (card.kind === "reminder") {
    // Deleting asks once, in place.
    const del = button("Delete note", "stop", "Delete this note: it is done with");
    del.addEventListener("click", () => {
      if (del.dataset.sure === "yes") return send({ id: card.id, act: "delete" });
      del.dataset.sure = "yes";
      del.textContent = "Sure? Delete";
    });
    own.first = del;
    actions.append(del);
  } else if (card.reply) {
    const box = replyBox(`Reply to ${card.name}…`, (text) => send({ id: card.id, act: "reply", text }));
    body.append(box);
    own.reply = box;
    const go = button("Send", "go", "Send this to the session (Enter)");
    go.addEventListener("click", () => box.value.trim() && send({ id: card.id, act: "reply", text: box.value }));
    actions.append(go);
  }
  // A session outside the town has no terminal here to open.
  if (!card.outside) actions.append(open);
  body.append(actions, el("p", "note-keys", keysFor(card)), more);
  node.append(head, body);
  return node;
}

/** The keys that work on a card, for the line shown on the selected one. */
function keysFor(card: Card): string {
  const keys = [];
  if (card.kind === "permission") keys.push("A allow", "D no");
  if (card.reply) keys.push("Enter reply");
  if (card.kind === "question") keys.push("Enter answer");
  if (card.kind === "reminder") keys.push("O open notes");
  if (!card.outside && card.kind !== "reminder") keys.push("O open");
  keys.push("X dismiss", "↑↓", "Esc hide");
  return keys.join(" · ");
}

/** Stack each session's cards: the newest shows, older ones fold behind it. */
function arrange() {
  const seen = new Map<string, Card[]>();
  for (const card of order) seen.set(card.key, [...(seen.get(card.key) ?? []), card]);
  for (const [key, group] of seen) {
    const open = unfolded.has(key);
    group.forEach((card, i) => {
      const node = shown.get(card.id);
      const own = parts.get(card.id);
      if (!node || !own) return;
      node.hidden = i > 0 && !open;
      node.classList.toggle("note-under", i > 0);
      own.more.hidden = i > 0 || group.length < 2;
      own.more.textContent = open ? "Fold the others" : `+${group.length - 1} more from this session`;
    });
  }
  if (selected && shown.get(selected)?.hidden) select(order.find((c) => c.key === parts.get(selected!)?.card.key)?.id ?? null, false);
}

/** Pick out a card for the keys (`keys`: show their hints). */
function select(id: string | null, keys: boolean) {
  selected = id && shown.has(id) ? id : null;
  if (keys) document.body.classList.add("keys");
  for (const [cid, node] of shown) node.classList.toggle("note-selected", cid === selected);
  if (selected) shown.get(selected)?.scrollIntoView({ block: "nearest" });
}

/** The cards on show, in order. */
const onShow = () => order.filter((c) => !shown.get(c.id)?.hidden);

document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  const typing = target.tagName === "TEXTAREA" || target.tagName === "INPUT";
  if (typing) {
    if (e.key === "Escape") target.blur();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const list = onShow();
  const own = selected ? parts.get(selected) : undefined;
  const card = own?.card;
  const move = (by: number) => {
    const at = list.findIndex((c) => c.id === selected);
    const next = list[Math.max(0, Math.min(list.length - 1, at + by))] ?? list[0];
    select(next?.id ?? null, true);
  };
  switch (e.key) {
    case "ArrowDown":
    case "j":
      move(1);
      break;
    case "ArrowUp":
    case "k":
      move(-1);
      break;
    case "a":
    case "A":
      if (card?.kind === "permission") send({ id: card.id, act: "allow" });
      break;
    case "d":
    case "D":
      if (card?.kind === "permission") send({ id: card.id, act: "deny", note: "" });
      break;
    case "o":
    case "O":
      if (card && !card.outside) send({ id: card.id, act: "open" });
      break;
    case "x":
    case "X":
      if (card) send({ id: card.id, act: "dismiss" });
      break;
    case "Enter":
      if (own?.reply) own.reply.focus();
      else if (card?.kind === "question") own?.first?.focus();
      else if (card?.kind === "summary") send({ id: card.id, act: "open" });
      else return;
      break;
    case "Escape":
      hiddenByUser = true;
      document.body.classList.remove("keys");
      fit(true);
      break;
    default:
      return;
  }
  e.preventDefault();
});

// The countdown on asks, and a nudge (a chime, a red edge) when little time is left.
window.setInterval(() => {
  const now = Date.now();
  for (const [id, own] of parts) {
    if (!own.timer) continue;
    const left = own.card.expires - now;
    own.timer.textContent = left > 0 ? `Falls back to the terminal in ${clock(left)}` : "Left to the terminal";
    const urgent = left < NUDGE;
    shown.get(id)?.classList.toggle("note-urgent", urgent);
    if (urgent && left > 0 && !nudged.has(id)) {
      nudged.add(id);
      if (visible && !quiet) chime();
    }
  }
}, 1000);

/** A short two-note chime, made on the spot: no sound files. */
let audio: AudioContext | null = null;
function chime() {
  try {
    audio ??= new AudioContext();
    const t = audio.currentTime;
    [659, 988].forEach((freq, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      osc.type = "square";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.05, t + i * 0.09 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.14);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t + i * 0.09);
      osc.stop(t + i * 0.09 + 0.15);
    });
  } catch {
    // No sound here: the card still shows.
  }
}

/** Fit the window to the cards, or hide it. `again`: even at the same height (the town decides whether it may show). */
let lastHeight = -1;
function fit(again = false) {
  const height = visible && !hiddenByUser && shown.size ? Math.ceil(document.body.scrollHeight) : 0;
  if (height === lastHeight && !again) return Promise.resolve();
  lastHeight = height;
  return invoke("notifier_show", { height, force }).catch(() => {});
}
new ResizeObserver(() => void fit()).observe(document.body);

void listen<Post>("notifier-cards", async ({ payload }) => {
  const ids = new Set(payload.cards.map((c) => c.id));
  for (const [id, node] of shown) {
    if (!ids.has(id)) {
      node.remove();
      shown.delete(id);
      parts.delete(id);
      nudged.delete(id);
    }
  }
  // Something new (or the hotkey): Esc's hiding is over.
  if (payload.force || payload.cards.some((c) => !shown.has(c.id))) hiddenByUser = false;
  // Newest at the top; cards already on show keep what was typed in them.
  let before: Element | null = stack.firstElementChild;
  for (const card of payload.cards) {
    let node = shown.get(card.id);
    if (!node) {
      node = cardFor(card);
      shown.set(card.id, node);
    }
    if (node !== before) stack.insertBefore(node, before);
    before = node.nextElementSibling;
  }
  order = payload.cards;
  arrange();
  visible = payload.show;
  force = payload.force;
  quiet = payload.quiet;
  missedStrip.hidden = !payload.missed;
  missedStrip.textContent = payload.missed ? `${payload.missed} card${payload.missed === 1 ? "" : "s"} came in during quiet hours` : "";
  if (payload.chime && visible) chime();
  if (!selected || !shown.has(selected)) select(onShow()[0]?.id ?? null, false);
  await fit(true);
  // The hotkey: take the keyboard, on the top card.
  if (payload.focus && visible) {
    select(onShow()[0]?.id ?? null, true);
    void invoke("notifier_focus").catch(() => {});
  }
});
// Without the keyboard, the key hints go.
window.addEventListener("blur", () => document.body.classList.remove("keys"));

void emitTo("main", "notifier-ready");
