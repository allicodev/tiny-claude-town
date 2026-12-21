// The town's notifier cards as VS Code notifications. In the Mac app the
// cards go to a small window in the corner of the screen; here the town sends
// the same list (see `publish` in src/notify.ts) and each new card pops up as
// a notification with buttons. What is pressed goes back to the town as a
// "notifier-action", exactly as the Mac notifier sends it.

import * as vscode from "vscode";

type Question = { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] };
type Card = {
  id: string;
  kind: "done" | "permission" | "question" | "waiting" | "summary" | "reminder";
  name: string;
  title: string;
  text: string;
  detail: string;
  always: string;
  questions: Question[];
  reply: boolean;
};
type Post = { cards: Card[]; show: boolean };

const short = (s: string, max: number) => {
  const line = s.split(/\s+/).filter(Boolean).join(" ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export class Cards {
  /** Cards already popped up, so each shows once. */
  private shown = new Set<string>();

  constructor(private act: (action: Record<string, unknown>) => void) {}

  post(post: Post) {
    const live = new Set(post.cards.map((c) => c.id));
    for (const id of this.shown) if (!live.has(id)) this.shown.delete(id);
    if (!post.show) return;
    for (const card of post.cards) {
      if (this.shown.has(card.id)) continue;
      this.shown.add(card.id);
      void this.pop(card);
    }
  }

  private async pop(card: Card) {
    const what = [card.title, card.text, card.detail && `\`${short(card.detail, 160)}\``].filter(Boolean).join(" — ");
    const message = `${card.name}: ${short(what, 400)}`;
    const buttons: string[] =
      card.kind === "permission"
        ? ["Allow", ...(card.always ? ["Always allow"] : []), "No…", "Open"]
        : card.kind === "question"
          ? ["Answer…", "Open"]
          : card.kind === "reminder"
            ? ["Open", "Delete note"]
            : card.reply
              ? ["Reply…", "Open"]
              : ["Open"];
    const asks = card.kind === "permission" || card.kind === "question" || card.kind === "waiting";
    const pick = await (asks ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(message, ...buttons);
    const id = card.id;
    switch (pick) {
      case "Allow":
        return this.act({ id, act: "allow" });
      case "Always allow":
        return this.act({ id, act: "always" });
      case "No…": {
        const note = await vscode.window.showInputBox({ title: "Say no", prompt: "Tell Claude why, or what to do instead (optional)", placeHolder: "Leave empty to just say no" });
        if (note !== undefined) this.act({ id, act: "deny", note });
        return;
      }
      case "Reply…": {
        const text = await vscode.window.showInputBox({ title: `Reply to ${card.name}`, prompt: "Typed into the session and sent" });
        if (text?.trim()) this.act({ id, act: "reply", text });
        return;
      }
      case "Answer…": {
        const answers = await this.answer(card.questions);
        if (answers) this.act({ id, act: "answers", answers });
        return;
      }
      case "Delete note":
        return this.act({ id, act: "delete" });
      case "Open":
        return this.act({ id, act: "open" });
    }
  }

  /** Each question in turn: pick from its options, or type an answer. */
  private async answer(questions: Question[]): Promise<Record<string, string> | null> {
    const answers: Record<string, string> = {};
    for (const q of questions) {
      const other = "Type an answer…";
      const items = [...(q.options ?? []).map((o) => ({ label: o.label, detail: o.description })), { label: other }];
      const picked = await vscode.window.showQuickPick(items, { title: q.header || "Claude asks", placeHolder: q.question, canPickMany: !!q.multiSelect, ignoreFocusOut: true });
      if (!picked) return null;
      const chosen = (Array.isArray(picked) ? picked : [picked]).map((p) => p.label);
      let text = chosen.filter((l) => l !== other).join(", ");
      if (chosen.includes(other)) {
        const typed = await vscode.window.showInputBox({ title: q.header || "Claude asks", prompt: q.question, ignoreFocusOut: true });
        if (typed === undefined) return null;
        text = [text, typed.trim()].filter(Boolean).join(", ");
      }
      if (text) answers[q.question] = text;
    }
    return Object.keys(answers).length ? answers : null;
  }
}
