// Where the town is running, and how it talks to what runs it.
//
// The same front end runs in three places:
//   - "tauri":   the Mac app; the backend is src-tauri/src/lib.rs.
//   - "vscode":  a webview of the VS Code extension; the backend is the
//                extension (vscode/src), reached by messages.
//   - "browser": a plain page (the Vite dev server), with sample projects.
// Everything that calls the backend imports invoke, listen and emitTo from
// here, never from @tauri-apps directly, so it works in the first two alike.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { emitTo as tauriEmitTo, listen as tauriListen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

type VsCodeApi = { postMessage(message: unknown): void };
declare function acquireVsCodeApi(): VsCodeApi;

export type Host = "tauri" | "vscode" | "browser";
export const HOST: Host =
  "__TAURI_INTERNALS__" in window ? "tauri" : typeof acquireVsCodeApi === "function" ? "vscode" : "browser";
/** Whether there is a real backend: the Mac app or VS Code. */
export const IN_APP = HOST !== "browser";

// ---------- VS Code: calls and events as messages ----------

// Messages to the extension:
//   { type: "invoke", id, cmd, args }      a backend call; answered by a "result"
//   { type: "emit", target, event, payload }  an event for the extension (the notifier)
//   { type: "storage", key, value }        what the page keeps (value null: removed)
// Messages from it:
//   { type: "result", id, ok, value }      the answer to a call (value is the error when !ok)
//   { type: "event", event, payload }      a backend event, as Tauri's `listen` gets them

const vscode: VsCodeApi | null = HOST === "vscode" ? acquireVsCodeApi() : null;
let nextCall = 1;
const calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
const handlers = new Map<string, Set<(e: { payload: unknown }) => void>>();

if (vscode) {
  window.addEventListener("message", (e: MessageEvent) => {
    const m = e.data as { type?: string; id?: number; ok?: boolean; value?: unknown; event?: string; payload?: unknown };
    if (m?.type === "result" && typeof m.id === "number") {
      const call = calls.get(m.id);
      calls.delete(m.id);
      if (call) (m.ok ? call.resolve : call.reject)(m.value);
    } else if (m?.type === "event" && m.event) {
      for (const handler of handlers.get(m.event) ?? []) handler({ payload: m.payload });
    }
  });
  keepStorage(vscode);
  // Errors on the page go to the extension's output ("Tiny Claude Town"), where they can be read.
  window.addEventListener("error", (e) => log(`error: ${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener("unhandledrejection", (e) => log(`unhandled: ${e.reason}`));
}

/** A line for the extension's output, in VS Code; nothing elsewhere. */
export function log(text: string) {
  vscode?.postMessage({ type: "log", text: String(text).slice(0, 2000) });
}

/** Call the backend: a Tauri command, or the extension's handler of the same name. */
export function invoke<T = unknown>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!vscode) return tauriInvoke<T>(cmd, args);
  return new Promise<T>((resolve, reject) => {
    const id = nextCall++;
    calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
    vscode.postMessage({ type: "invoke", id, cmd, args });
  });
}

/** Hear a backend event. Resolves to a function that stops listening. */
export async function listen<T>(event: string, handler: (e: { payload: T }) => void): Promise<() => void> {
  if (!vscode) return tauriListen<T>(event, handler);
  const set = handlers.get(event) ?? new Set();
  handlers.set(event, set);
  const h = handler as (e: { payload: unknown }) => void;
  set.add(h);
  return () => set.delete(h);
}

/** Send an event to another window (the notifier). In VS Code the extension shows it. */
export async function emitTo(target: string, event: string, payload: unknown): Promise<void> {
  if (!vscode) return tauriEmitTo(target, event, payload);
  vscode.postMessage({ type: "emit", target, event, payload });
}

/** Hear the town's window (or the VS Code view) gain or lose the focus. */
export function onFocusChanged(handler: (focused: boolean) => void) {
  if (HOST === "tauri") void getCurrentWindow().onFocusChanged(({ payload }) => handler(payload));
  else if (vscode) void listen<boolean>("focus-changed", ({ payload }) => handler(payload));
}

/**
 * A VS Code webview's own storage does not last: each time the view opens it
 * may start empty. So the page's localStorage is kept by the extension
 * instead: what it had is put in the page (the element #town-storage), and
 * every change is sent back to be kept.
 */
function keepStorage(api: VsCodeApi) {
  let saved: Record<string, string> = {};
  try {
    saved = JSON.parse(document.getElementById("town-storage")?.textContent || "{}");
  } catch {
    // Start empty.
  }
  const items = new Map(Object.entries(saved));
  const send = (key: string, value: string | null) => api.postMessage({ type: "storage", key, value });
  const storage: Storage = {
    get length() {
      return items.size;
    },
    key: (i) => [...items.keys()][i] ?? null,
    getItem: (key) => items.get(key) ?? null,
    setItem(key, value) {
      const text = String(value);
      if (items.get(key) === text) return;
      items.set(key, text);
      send(key, text);
    },
    removeItem(key) {
      if (!items.delete(key)) return;
      send(key, null);
    },
    clear() {
      for (const key of items.keys()) send(key, null);
      items.clear();
    },
  };
  try {
    Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  } catch {
    // The page's own storage, then: it may not last.
  }
}
