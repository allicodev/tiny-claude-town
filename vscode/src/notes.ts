// Session notes, as the Mac app keeps them (see "Session notes" in
// src-tauri/src/lib.rs): one small JSON file per note in
// `<app data>/notes/<session id>/<note id>.json`. The folder is the Mac app's
// own, so the app and the extension share the same notes.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { projectsDir, sessionName, transcriptTitle, truncate } from "./data";

/** The Mac app's identifier (src-tauri/tauri.conf.json), which names its data folder. */
const APP_ID = "com.cuteprogrammer.tiny-claude-town";

/** Where Tauri keeps the app's data on each system, and the notes in it. */
export function notesDir(): string {
  const home = os.homedir();
  const data =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? (process.env.APPDATA ?? path.join(home, "AppData", "Roaming"))
        : (process.env.XDG_DATA_HOME ?? path.join(home, ".local", "share"));
  return path.join(data, APP_ID, "notes");
}

export type Note = { id: string; session: string; text: string; remind: string | null; created: string; by: string };

const noteName = (s: string) => !!s && s.length <= 60 && /^[A-Za-z0-9_-]+$/.test(s);

function readNote(file: string, session: string): Note | null {
  const id = path.basename(file, ".json");
  if (!noteName(id)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8"));
    const text = typeof v?.text === "string" ? v.text.trim() : "";
    if (!text) return null;
    const field = (k: string) => (typeof v[k] === "string" && v[k].trim() ? (v[k] as string).trim() : null);
    return { id, session, text: truncate(text, 4000), remind: field("remind") && truncate(field("remind")!, 30), created: field("created") ?? "", by: field("by") ?? "claude" };
  } catch {
    return null;
  }
}

/** A session's notes, oldest first. */
export function notesOf(session: string): Note[] {
  if (!sessionName(session)) return [];
  const dir = path.join(notesDir(), session);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => readNote(path.join(dir, n), session))
    .filter((n): n is Note => !!n)
    .sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
}

/** What Claude is told when a session starts: where its notes go, how to write one, and the notes it has. */
export function notesContext(session: string): string | null {
  if (!sessionName(session)) return null;
  const folder = path.join(notesDir(), session);
  let text =
    `Tiny Claude Town (the app this session runs in) keeps notes for this session, shown in its Notes tab. ` +
    `When the user asks you to remember something for later, to remind them of something (for example "remind me on June 24, 2027 to renew the certificate"), ` +
    `or when something needs their attention later, save it as a note: write a new file ${folder}/<unix time in ms>.json (create the folder if needed) containing ` +
    `{"text": "<the note, in plain words>", "remind": "<YYYY-MM-DD, or YYYY-MM-DDTHH:MM, in the user's local time; leave the key out when there is no date>", "created": "<now, ISO 8601>", "by": "claude"}. ` +
    `One note per file. To remove a note the user no longer wants, delete its file. Keep notes there only, and tell the user briefly when you add or remove one.`;
  const notes = notesOf(session);
  if (!notes.length) return text + " This session has no notes yet.";
  text += " Its notes now (file name: text):";
  for (const n of notes.slice(0, 12)) {
    const line = n.text.split(/\s+/).join(" ");
    text += `\n- ${n.id}.json: ${[...line].length > 200 ? truncate(line, 199) + "…" : line}${n.remind ? ` [remind ${n.remind}]` : ""}`;
  }
  return text;
}

export function addNote(session: string, text: string, remind: string | null): Note {
  if (!sessionName(session)) throw new Error("not a session");
  const body = text.trim();
  if (!body) throw new Error("the note is empty");
  const when = remind?.trim() || null;
  if (when && !(when.length <= 16 && /^[0-9T:-]+$/.test(when))) throw new Error("the reminder date is not a date");
  const folder = path.join(notesDir(), session);
  fs.mkdirSync(folder, { recursive: true });
  let id = String(Date.now());
  while (fs.existsSync(path.join(folder, `${id}.json`))) id += "1";
  const note: Record<string, string> = { text: truncate(body, 4000), created: new Date().toISOString().replace(/\.\d+Z$/, "Z"), by: "you" };
  if (when) note.remind = when;
  const file = path.join(folder, `${id}.json`);
  fs.writeFileSync(file, JSON.stringify(note, null, 2) + "\n");
  const back = readNote(file, session);
  if (!back) throw new Error("could not read the note back");
  return back;
}

export function deleteNote(session: string, id: string) {
  if (!sessionName(session) || !noteName(id)) throw new Error("not a note");
  const folder = path.join(notesDir(), session);
  fs.rmSync(path.join(folder, `${id}.json`), { force: true });
  try {
    fs.rmdirSync(folder); // only goes when empty
  } catch {
    // Other notes are still there.
  }
}

export function noteCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  let sessions: string[];
  try {
    sessions = fs.readdirSync(notesDir());
  } catch {
    return counts;
  }
  for (const s of sessions) {
    const n = notesOf(s).length;
    if (n) counts[s] = n;
  }
  return counts;
}

export function reminders(): { note: Note; project: string; title: string }[] {
  const out: { note: Note; project: string; title: string }[] = [];
  let sessions: string[];
  try {
    sessions = fs.readdirSync(notesDir());
  } catch {
    return out;
  }
  let projects: string[] = [];
  try {
    projects = fs.readdirSync(projectsDir());
  } catch {
    // No projects to look in.
  }
  for (const session of sessions) {
    const notes = notesOf(session).filter((n) => n.remind);
    if (!notes.length) continue;
    const project = projects.find((p) => fs.existsSync(path.join(projectsDir(), p, `${session}.jsonl`))) ?? "";
    const title = (project && transcriptTitle(path.join(projectsDir(), project, `${session}.jsonl`))) || "A session";
    for (const note of notes) out.push({ note, project, title });
  }
  return out;
}
