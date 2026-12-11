// How much memory the app is using right now.

import { invoke } from "@tauri-apps/api/core";
import { IN_APP } from "./sessions.ts";

/**
 * The app's memory in bytes, or null where it cannot be measured. In the
 * app this is the whole of it: the window's processes and the backend. In a
 * plain browser it is only the page's script memory, where the browser tells.
 */
export async function appMemory(): Promise<number | null> {
  if (IN_APP) {
    try {
      return await invoke<number | null>("app_memory");
    } catch {
      return null;
    }
  }
  const heap = (performance as { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
  return typeof heap === "number" ? heap : null;
}
