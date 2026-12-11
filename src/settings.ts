// The app's settings: what they are, where they are kept, and the window
// that changes them. To add one, give it a default in DEFAULTS and a row in
// ROWS; anything that cares calls onSettings to hear about changes.

export type Settings = {
  /** Show the frames-per-second readout in the corner of the village. */
  showFps: boolean;
  /** Show how much memory the app is using, beside the frame rate. */
  showMemory: boolean;
  /** Run the tutorial each time a project opens. */
  showTutorial: boolean;
};

const KEY = "village-settings";
const DEFAULTS: Settings = { showFps: true, showMemory: true, showTutorial: true };

/** One line of the settings window: a switch for an on-or-off setting. */
const ROWS: { key: keyof Settings; label: string }[] = [
  { key: "showFps", label: "Show FPS" },
  { key: "showMemory", label: "Show memory" },
  { key: "showTutorial", label: "Show tutorial when a project opens" },
];

/** Lines that do something once, not switch something: a name and a button. */
const actions: { label: string; button: string; run: () => void }[] = [];

/** Add a line with a button to the settings window. The window closes before `run` is called. */
export function addSettingsAction(label: string, button: string, run: () => void) {
  actions.push({ label, button, run });
}

function load(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const out = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
      if (typeof saved?.[key] === typeof DEFAULTS[key]) out[key] = saved[key];
    }
    return out;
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

  for (const row of ROWS) {
    const line = el("label", "settings-row");
    const toggle = el("button", "settings-switch");
    toggle.type = "button";
    toggle.setAttribute("role", "switch");
    const show = () => {
      const on = current[row.key];
      toggle.setAttribute("aria-checked", String(on));
      toggle.textContent = on ? "On" : "Off";
    };
    toggle.addEventListener("click", () => {
      setSetting(row.key, !current[row.key]);
      show();
    });
    show();
    line.append(el("span", "settings-label", row.label), toggle);
    body.append(line);
  }

  for (const action of actions) {
    const line = el("div", "settings-row");
    const press = el("button", "settings-switch", action.button);
    press.type = "button";
    press.addEventListener("click", () => {
      shut();
      action.run();
    });
    line.append(el("span", "settings-label", action.label), press);
    body.append(line);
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
