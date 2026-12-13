// The notifier: a small window of its own, always on top in the corner of the
// screen, where the town's cards are shown while you work elsewhere. The cards
// are made by the town (src/notify.ts); this page only shows them and sends
// back what is pressed. A card keeps what you typed in it until it goes.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Card, CardAction, CardKind, Post, Question } from "./notify.ts";

const stack = document.getElementById("stack") as HTMLElement;
const shown = new Map<string, HTMLElement>();
let visible = false;

const TAG: Record<CardKind, string> = {
  done: "Done",
  permission: "Needs OK",
  question: "Question",
  waiting: "Waiting",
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
  head.append(face, who, el("span", "note-tag", TAG[card.kind]), close);

  const body = el("div", "note-body");
  body.append(el("p", "note-title", card.title));
  if (card.text) body.append(foldable(card.text, "note-text"));
  if (card.detail) body.append(el("pre", "note-detail", card.detail));

  const actions = el("div", "note-actions");
  const open = button("Open", "plain", "Bring the town to the front, on this terminal");
  open.addEventListener("click", () => send({ id: card.id, act: "open" }));

  if (card.kind === "question") {
    body.append(questionsFor(card, actions));
  } else if (card.kind === "permission") {
    const allow = button("Allow", "go");
    allow.addEventListener("click", () => send({ id: card.id, act: "allow" }));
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
  } else if (card.reply) {
    const box = replyBox(`Reply to ${card.name}…`, (text) => send({ id: card.id, act: "reply", text }));
    body.append(box);
    const go = button("Send", "go", "Send this to the session (Enter)");
    go.addEventListener("click", () => box.value.trim() && send({ id: card.id, act: "reply", text: box.value }));
    actions.append(go);
  }
  actions.append(open);
  body.append(actions);
  node.append(head, body);
  return node;
}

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

/** Fit the window to the cards, or hide it. */
let lastHeight = -1;
function fit() {
  const height = visible && shown.size ? Math.ceil(document.body.scrollHeight) : 0;
  if (height === lastHeight) return;
  lastHeight = height;
  void invoke("notifier_show", { height });
}
new ResizeObserver(fit).observe(document.body);

void listen<Post>("notifier-cards", ({ payload }) => {
  const ids = new Set(payload.cards.map((c) => c.id));
  for (const [id, node] of shown) {
    if (!ids.has(id)) {
      node.remove();
      shown.delete(id);
    }
  }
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
  visible = payload.show;
  if (payload.chime && visible) chime();
  fit();
});

void emitTo("main", "notifier-ready");
