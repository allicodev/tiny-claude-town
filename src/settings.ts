// The app's settings: what they are, where they are kept, and the window
// that changes them. To add one, give it a default in DEFAULTS and a row in
// one of the GROUPS; anything that cares calls onSettings to hear about changes.

export type Settings = {
  /** Show the frames-per-second readout in the corner of the village. */
  showFps: boolean;
  /** Show how much memory the app is using, beside the frame rate. */
  showMemory: boolean;
  /** Weather, cloud shadows, the colour of each hour, birds, butterflies and flickering lamps. */
  ambience: boolean;
  /** Run the tutorial each time a project opens. */
  showTutorial: boolean;
  /** Pop up the notifier in the corner of the screen while the town is in the background. */
  notifier: boolean;
  /** Play a little chime when the notifier gets a new card. */
  notifierSound: boolean;
  /** Show the "Last time…" recap when a project opens. */
  showRecap: boolean;
  /** Which events make a card. */
  notifyDone: boolean;
  notifyWaiting: boolean;
  notifyAsks: boolean;
  /** Skip "done" cards for tasks shorter than this many seconds (0: never skip). */
  shortDone: number;
  /** Quiet hours: from `quietFrom` to `quietTo` (hours, 0 to 23). */
  quiet: boolean;
  quietFrom: number;
  quietTo: number;
  /** Also be quiet while macOS Focus is on. */
  quietFocus: boolean;
  /** While quiet, hold the cards back (otherwise only the chime is muted). */
  quietHold: boolean;
  /** The global hotkey that brings the top card forward, or "" for none. */
  hotkey: string;
  /** The menu bar icon; while it is on, closing the town only hides it. */
  menuBar: boolean;
  /** An end-of-day summary card, at `summaryHour`. */
  dailySummary: boolean;
  summaryHour: number;
};

const KEY = "village-settings";
const DEFAULTS: Settings = {
  showFps: true,
  showMemory: true,
  ambience: true,
  showTutorial: true,
  notifier: true,
  notifierSound: true,
  showRecap: true,
  notifyDone: true,
  notifyWaiting: true,
  notifyAsks: true,
  shortDone: 0,
  quiet: false,
  quietFrom: 22,
  quietTo: 8,
  quietFocus: false,
  quietHold: true,
  hotkey: "Control+Alt+N",
  menuBar: true,
  dailySummary: true,
  summaryHour: 18,
};

/** The parts of the settings window, in order. */
export type Group = "display" | "tutorial" | "notifier" | "cards" | "quiet" | "town";

type Value = Settings[keyof Settings];
const HOURS: [number, string][] = Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, "0")}:00`]);

/** The hotkeys on offer, as the backend names them, with how a Mac shows them. */
export const HOTKEYS: [string, string][] = [
  ["", "Off"],
  ["Control+Alt+N", "⌃⌥N"],
  ["Control+Alt+Space", "⌃⌥Space"],
  ["Command+Shift+Alt+N", "⇧⌥⌘N"],
];

/**
 * Each part: its heading, a line saying what it is about (optional), and its
 * rows: a switch for an on-or-off setting, or a list to pick from (`choices`).
 */
const GROUPS: { id: Group; title: string; note?: string; rows: { key: keyof Settings; label: string; choices?: [Value, string][] }[] }[] = [
  {
    id: "display",
    title: "Display",
    rows: [
      { key: "showFps", label: "Show FPS" },
      { key: "showMemory", label: "Show memory" },
      { key: "ambience", label: "Weather and ambience" },
    ],
  },
  {
    id: "tutorial",
    title: "When a project opens",
    rows: [
      { key: "showTutorial", label: "Show the tutorial" },
      { key: "showRecap", label: "Show \"Last time…\"" },
    ],
  },
  {
    id: "notifier",
    title: "Notifier",
    note: "Cards in the corner of the screen while the town is in the background. While it is on, your other Claude notifier stays quiet for the town's sessions (see the README).",
    rows: [
      { key: "notifier", label: "Notifier" },
      { key: "notifierSound", label: "Chime" },
    ],
  },
  {
    id: "cards",
    title: "Which events make a card",
    rows: [
      { key: "notifyAsks", label: "Permission asks and questions" },
      { key: "notifyDone", label: "Done" },
      {
        key: "shortDone",
        label: "Done, for tasks of",
        choices: [[0, "any length"], [10, "10 s or more"], [30, "30 s or more"], [60, "1 min or more"], [300, "5 min or more"]],
      },
      { key: "notifyWaiting", label: "Waiting for you" },
    ],
  },
  {
    id: "quiet",
    title: "Quiet hours",
    note: "While quiet, cards are held back (or only the chime is muted), and what came in shows when the quiet ends. Asks still wait in the terminal as usual.",
    rows: [
      { key: "quiet", label: "Quiet hours" },
      { key: "quietFrom", label: "From", choices: HOURS },
      { key: "quietTo", label: "Until", choices: HOURS },
      { key: "quietFocus", label: "Also while macOS Focus is on" },
      { key: "quietHold", label: "Hold cards (off: only mute)" },
    ],
  },
  {
    id: "town",
    title: "Menu bar and shortcuts",
    note: "The hotkey brings the top card forward from any app: then A allows, D says no, Enter replies, ↑ ↓ pick a card, Esc hides. While the menu bar icon is on, closing the town only hides it.",
    rows: [
      { key: "menuBar", label: "Menu bar icon" },
      { key: "hotkey", label: "Notifier hotkey", choices: HOTKEYS },
      { key: "dailySummary", label: "Daily summary card" },
      { key: "summaryHour", label: "Summary at", choices: HOURS },
    ],
  },
];

/** Lines that do something once, not switch something: a name and a button, in one part of the window. */
const actions: { group: Group; label: string | (() => string); button: string | (() => string); run: () => void }[] = [];

/**
 * Add a line with a button to a part of the settings window. The window
 * closes before `run` is called. Label and button can be worked out each
 * time the window opens.
 */
export function addSettingsAction(group: Group, label: string | (() => string), button: string | (() => string), run: () => void) {
  actions.push({ group, label, button, run });
}

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const out: Record<string, unknown> = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      if (typeof saved?.[key] === typeof DEFAULTS[key]) out[key] = saved[key];
    }
    return out as Settings;
  } catch {
    // No storage, or something unreadable in it: start from the defaults.
    return { ...DEFAULTS };
  }
}

const current = load();
const listeners = new Set<(s: Settings) => void>();

/** The settings as they are now. */
export function settings(): Readonly<Settings> {
  return current;
}

/** Call `listener` now and again after every change. */
export function onSettings(listener: (s: Settings) => void) {
  listeners.add(listener);
  listener(current);
}

/** Change one setting, keep it, and tell everyone listening. */
export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  current[key] = value;
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // No storage: the change lasts until the app closes.
  }
  for (const listener of listeners) listener(current);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

let shutOpen: (() => void) | null = null;

/** Show the settings window. Closes with its x, a click outside, or Escape. */
export function openSettings() {
  shutOpen?.();
  const veil = el("div", "profile-veil");
  const box = el("div", "profile settings");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", "Settings");
  const head = el("div", "profile-tabs");
  const close = el("button", "profile-close", "x");
  close.title = "Close (or click outside)";
  head.append(el("span", "settings-title", "Settings"), close);
  const body = el("div", "profile-body settings-body");

  for (const group of GROUPS) {
    const part = el("section", "settings-group");
    part.append(el("h3", "settings-group-title", group.title));
    if (group.note) part.append(el("p", "settings-note", group.note));
    for (const row of group.rows) {
      const line = el("label", "settings-row");
      if (row.choices) {
        const pick = el("select", "settings-select");
        for (const [value, label] of row.choices) {
          const option = el("option", "", label);
          option.value = String(value);
          option.selected = current[row.key] === value;
          pick.append(option);
        }
        pick.addEventListener("change", () => {
          const chosen = row.choices![pick.selectedIndex][0];
          setSetting(row.key, chosen as never);
        });
        line.append(el("span", "settings-label", row.label), pick);
        part.append(line);
        continue;
      }
      const toggle = el("button", "settings-switch");
      toggle.type = "button";
      toggle.setAttribute("role", "switch");
      const show = () => {
        const on = current[row.key];
        toggle.setAttribute("aria-checked", String(on));
        toggle.textContent = on ? "On" : "Off";
      };
      toggle.addEventListener("click", () => {
        setSetting(row.key, !current[row.key] as never);
        show();
      });
      show();
      line.append(el("span", "settings-label", row.label), toggle);
      part.append(line);
    }

    for (const action of actions.filter((a) => a.group === group.id)) {
      const line = el("div", "settings-row");
      const text = (t: string | (() => string)) => (typeof t === "string" ? t : t());
      const press = el("button", "settings-switch", text(action.button));
      press.type = "button";
      press.addEventListener("click", () => {
        shut();
        action.run();
      });
      line.append(el("span", "settings-label", text(action.label)), press);
      part.append(line);
    }
    body.append(part);
  }

  box.append(head, body);
  veil.append(box);
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && shut();
  const shut = () => {
    veil.remove();
    window.removeEventListener("keydown", onKey);
    shutOpen = null;
  };
  veil.addEventListener("pointerdown", (e) => e.target === veil && shut());
  close.addEventListener("click", shut);
  window.addEventListener("keydown", onKey);
  shutOpen = shut;
  document.body.append(veil);
  close.focus();
}
