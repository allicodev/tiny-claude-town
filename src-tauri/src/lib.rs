//! Backend for Tiny Claude Town.
//!
//! Two jobs:
//! 1. Run the real `claude` CLI inside pseudo-terminals (one per terminal tab
//!    in the window) and shuttle bytes between each and its terminal widget.
//! 2. Listen on a Unix socket for Claude Code hook events and forward a
//!    slimmed-down version to the window, where they drive the character.
//! 3. List the projects and sessions Claude Code has stored on this machine
//!    (read-only), so the window can build a village from them.
//! 4. Keep the notifier: a small always-on-top window in the corner of the
//!    screen where a session that is done, or that needs an answer, can be
//!    replied to without coming back to the town.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

struct AppState {
    /// The terminals that are open, by the id the window knows them by.
    sessions: Mutex<HashMap<u64, Session>>,
    next_id: AtomicU64,
    sock_path: PathBuf,
    settings_path: PathBuf,
    /// Present while the town's notifier is on. Each terminal is told where it
    /// is (TINY_CLAUDE_TOWN_NOTIFIER), so another notifier hook can stay quiet
    /// for the town's sessions while this one handles them.
    notifier_flag: PathBuf,
    /// Permission requests whose hook is waiting for an answer from the
    /// notifier, by the id the window knows them by.
    asks: Mutex<HashMap<u64, Ask>>,
    next_ask: AtomicU64,
}

/// A `PermissionRequest` hook held open until it is answered: the payload it
/// sent (its suggestions and questions are needed for the answer) and where
/// to send the answer. Answering nothing lets the terminal's own prompt decide.
struct Ask {
    hook: Value,
    reply: Sender<Option<String>>,
}

/// How long a permission hook waits for the notifier. The terminal asks the
/// same question at the same time, so answering there works all along.
const ASK_WAIT: Duration = Duration::from_secs(1800);

/// Hook events we ask Claude Code to report. Each one pipes its JSON payload
/// into our socket with `nc`, wrapped with the number of the terminal it came
/// from, so the window knows which session is speaking.
const HOOK_EVENTS: [&str; 8] = [
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "Notification",
    "Stop",
    "SubagentStop",
    "SessionEnd",
];

/// The hook for `PermissionRequest`. It is the same pipe, marked `wait`, and it
/// prints whatever comes back: the decision taken in the notifier, or nothing.
const ASK_COMMAND: &str = "{ printf '{\"term\":%d,\"wait\":true,\"hook\":' \"${TINY_CLAUDE_TOWN_TERM:-0}\"; cat; printf '}'; } | nc -U \"$TINY_CLAUDE_TOWN_SOCK\" 2>/dev/null || true";

fn hook_settings() -> Value {
    let hook = json!({
        "type": "command",
        "command": "{ printf '{\"term\":%d,\"hook\":' \"${TINY_CLAUDE_TOWN_TERM:-0}\"; cat; printf '}'; } | nc -U \"$TINY_CLAUDE_TOWN_SOCK\" 2>/dev/null || true",
        "timeout": 5
    });
    let mut hooks = Map::new();
    for event in HOOK_EVENTS {
        let entry = if event == "PreToolUse" || event == "PostToolUse" {
            json!([{ "matcher": "*", "hooks": [hook] }])
        } else {
            json!([{ "hooks": [hook] }])
        };
        hooks.insert(event.to_string(), entry);
    }
    hooks.insert(
        "PermissionRequest".to_string(),
        json!([{ "matcher": "*", "hooks": [{ "type": "command", "command": ASK_COMMAND, "timeout": ASK_WAIT.as_secs() + 10 }] }]),
    );
    json!({ "hooks": hooks })
}

fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// Keep only the small fields the village needs. Hook payloads can carry
/// whole file contents, which the window has no use for.
fn slim(wrapped: &Value) -> Value {
    // Each payload arrives as {"term": n, "hook": {...}} (see hook_settings).
    let v = wrapped.get("hook").unwrap_or(wrapped);
    let text = |key: &str| v.get(key).and_then(Value::as_str).map(|s| truncate(s, 300));
    let mut input = Map::new();
    if let Some(obj) = v.get("tool_input").and_then(Value::as_object) {
        for key in [
            "file_path",
            "notebook_path",
            "command",
            "pattern",
            "path",
            "url",
            "query",
            "description",
        ] {
            if let Some(s) = obj.get(key).and_then(Value::as_str) {
                input.insert(key.to_string(), Value::String(truncate(s, 200)));
            }
        }
    }
    json!({
        "term": wrapped.get("term").and_then(Value::as_u64).unwrap_or(0),
        "session": text("session_id"),
        "event": text("hook_event_name"),
        "tool": text("tool_name"),
        "input": input,
        "message": text("message"),
        // The start of what was asked, so the village can tell a bug hunt from an upgrade.
        "prompt": text("prompt"),
        "kind": text("notification_type"),
    })
}

/// What the notifier needs on top of `slim`: Claude's last words when it
/// stops, and for a permission request, what exactly is asked.
fn for_notifier(wrapped: &Value, ask: Option<u64>) -> Value {
    let v = wrapped.get("hook").unwrap_or(wrapped);
    let mut out = slim(wrapped);
    let event = v.get("hook_event_name").and_then(Value::as_str).unwrap_or("");
    if event == "Stop" {
        let last = v
            .get("last_assistant_message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| v.get("transcript_path").and_then(Value::as_str).and_then(last_reply));
        out["last"] = last.map(|t| Value::String(truncate(t.trim(), 700))).unwrap_or(Value::Null);
    }
    if let Some(id) = ask {
        out["ask"] = json!(id);
        out["always"] = Value::String(suggestion_summary(v.get("permission_suggestions")));
        let input = v.get("tool_input");
        if let Some(questions) = input.and_then(|i| i.get("questions")).filter(|q| q.is_array()) {
            out["questions"] = questions.clone();
        }
        // An edit shows what it changes, briefly.
        for key in ["old_string", "new_string", "content", "plan"] {
            if let Some(text) = input.and_then(|i| i.get(key)).and_then(Value::as_str) {
                out["input"][key] = Value::String(truncate(text, 400));
            }
        }
    }
    out
}

/// What "Always allow" would add, in a few words, or "" when the request
/// suggests nothing (then there is no such button).
fn suggestion_summary(suggestions: Option<&Value>) -> String {
    let mut parts = Vec::new();
    for s in suggestions.and_then(Value::as_array).into_iter().flatten() {
        match s.get("type").and_then(Value::as_str) {
            Some("addRules") => {
                for rule in s.get("rules").and_then(Value::as_array).into_iter().flatten() {
                    let text = rule.get("ruleContent").or_else(|| rule.get("toolName")).and_then(Value::as_str);
                    parts.extend(text.map(str::to_string));
                }
            }
            Some("setMode") if s.get("mode").and_then(Value::as_str) == Some("acceptEdits") => {
                parts.push("all edits this session".to_string())
            }
            Some("addDirectories") => {
                for dir in s.get("directories").and_then(Value::as_array).into_iter().flatten() {
                    let name = dir.as_str().map(|d| d.trim_end_matches('/').rsplit('/').next().unwrap_or(d));
                    parts.extend(name.map(|n| format!("the folder {n}")));
                }
            }
            Some(other) => parts.push(other.to_string()),
            None => {}
        }
    }
    truncate(&parts.join("; "), 120)
}

/// The text of Claude's last reply in a transcript. Only transcripts in
/// Claude Code's own projects folder are read.
fn last_reply(transcript: &str) -> Option<String> {
    let path = PathBuf::from(transcript);
    let root = projects_dir().ok()?;
    if !path.starts_with(&root) || path.components().any(|c| c == std::path::Component::ParentDir) {
        return None;
    }
    let tail = read_part(&path, 512 * 1024, true);
    for line in tail.lines().rev() {
        if !line.contains("\"type\":\"assistant\"") {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
        let parts = entry.pointer("/message/content").and_then(Value::as_array)?;
        let text: Vec<&str> = parts
            .iter()
            .filter(|p| p.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|p| p.get("text").and_then(Value::as_str))
            .collect();
        if !text.is_empty() {
            return Some(text.join("\n"));
        }
    }
    None
}

/// The hook's answer for a notifier reply, or None to let the terminal decide.
/// `answer` is what the window chose: {"kind": "allow" | "always" | "deny" |
/// "answers" | "pass", "note": "...", "answers": {question: answer}}. The
/// rules that "always" adds are the ones Claude Code itself suggested.
fn decision_for(hook: &Value, answer: &Value) -> Option<Value> {
    let decision = match answer.get("kind").and_then(Value::as_str)? {
        "allow" => json!({ "behavior": "allow" }),
        "always" => match hook.get("permission_suggestions").filter(|s| s.as_array().is_some_and(|a| !a.is_empty())) {
            Some(rules) => json!({ "behavior": "allow", "updatedPermissions": rules }),
            None => json!({ "behavior": "allow" }),
        },
        "deny" => {
            let note = answer.get("note").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let message = if note.is_empty() {
                "The user said no to this from the Tiny Claude Town notifier.".to_string()
            } else {
                format!("The user said no to this and wrote: {}", truncate(note, 2000))
            };
            json!({ "behavior": "deny", "message": message })
        }
        "answers" => {
            let questions = hook.pointer("/tool_input/questions").and_then(Value::as_array)?;
            let given = answer.get("answers").and_then(Value::as_object)?;
            let mut answers = Map::new();
            // Only questions that were asked, keyed by their exact text.
            for q in questions {
                let Some(text) = q.get("question").and_then(Value::as_str) else { continue };
                if let Some(a) = given.get(text).and_then(Value::as_str).filter(|a| !a.trim().is_empty()) {
                    answers.insert(text.to_string(), Value::String(truncate(a, 2000)));
                }
            }
            if answers.is_empty() {
                return None;
            }
            json!({ "behavior": "allow", "updatedInput": { "questions": questions, "answers": answers } })
        }
        _ => return None,
    };
    Some(json!({ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision } }))
}

fn start_hook_listener(app: AppHandle, path: PathBuf) {
    let _ = std::fs::remove_file(&path);
    let listener = match UnixListener::bind(&path) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("tiny-claude-town: cannot open hook socket {path:?}: {e}");
            return;
        }
    };
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(stream) = stream else { continue };
            let app = app.clone();
            std::thread::spawn(move || {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                // Read exactly one JSON value, then drop the connection so
                // `nc` on the other end exits straight away.
                let mut values =
                    serde_json::Deserializer::from_reader(BufReader::new(&stream))
                        .into_iter::<Value>();
                let Some(Ok(v)) = values.next() else { return };
                let waits = v.get("wait").and_then(Value::as_bool) == Some(true)
                    && v.pointer("/hook/hook_event_name").and_then(Value::as_str) == Some("PermissionRequest");
                if !waits {
                    let _ = app.emit("claude-event", for_notifier(&v, None));
                    return;
                }
                // Hold the hook open until the notifier answers, or gives up.
                let state = app.state::<AppState>();
                let id = state.next_ask.fetch_add(1, Ordering::SeqCst);
                let (reply, answered) = mpsc::channel();
                let hook = v.get("hook").cloned().unwrap_or(Value::Null);
                state.asks.lock().unwrap().insert(id, Ask { hook, reply });
                let _ = app.emit("claude-event", for_notifier(&v, Some(id)));
                let answer = answered.recv_timeout(ASK_WAIT).ok().flatten();
                state.asks.lock().unwrap().remove(&id);
                if let Some(text) = answer {
                    let _ = (&stream).write_all(text.as_bytes());
                    let _ = (&stream).flush();
                }
                let _ = stream.shutdown(std::net::Shutdown::Both);
            });
        }
    });
}

fn kill_all(state: &AppState) {
    for (_, mut old) in state.sessions.lock().unwrap().drain() {
        let _ = old.killer.kill();
    }
}

fn plain_name(s: &str) -> bool {
    !s.is_empty() && !s.contains(['/', '\\']) && !s.contains("..")
}

/// A session id as Claude Code writes them: letters, digits and dashes.
fn session_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The folder a listed project's sessions were run in, worked out from its
/// own transcripts, so the window cannot point a terminal at any path it likes.
fn project_folder(project: &str) -> Result<PathBuf, String> {
    if !plain_name(project) {
        return Err("not a project folder".into());
    }
    let files = transcripts(&projects_dir()?.join(project));
    let newest = files.iter().max_by_key(|(_, m)| millis(m.modified())).ok_or("no sessions")?;
    let folder = PathBuf::from(session_cwd(&newest.0));
    if !folder.is_absolute() || !folder.is_dir() {
        return Err("the project folder is no longer there".into());
    }
    Ok(folder)
}

/// Start a terminal in a project's folder: `claude` resuming one of its
/// sessions, or (with no session) a plain shell in which nothing is started
/// for the user. Returns the terminal's id; `pty-data` and `pty-exit` events
/// carry the same id, and so do the hook events of that `claude`.
#[tauri::command]
fn pty_spawn(
    app: AppHandle,
    state: State<AppState>,
    project: String,
    session: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<u64, String> {
    let cwd = project_folder(&project)?;
    if let Some(id) = &session {
        if !session_name(id) || !projects_dir()?.join(&project).join(format!("{id}.jsonl")).is_file() {
            return Err("not a session of this project".into());
        }
    }

    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    let id = state.next_id.fetch_add(1, Ordering::SeqCst);

    // Go through the user's login shell so PATH matches their terminal.
    // An app opened from Finder otherwise gets a bare PATH without `claude`.
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut cmd = CommandBuilder::new(&shell);
    if session.is_some() {
        cmd.args(["-l", "-i", "-c", "exec claude --settings \"$TINY_CLAUDE_TOWN_SETTINGS\" --resume \"$TINY_CLAUDE_TOWN_RESUME\""]);
    } else {
        cmd.args(["-l", "-i"]);
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TINY_CLAUDE_TOWN_SOCK", &state.sock_path);
    cmd.env("TINY_CLAUDE_TOWN_SETTINGS", &state.settings_path);
    cmd.env("TINY_CLAUDE_TOWN_TERM", id.to_string());
    cmd.env("TINY_CLAUDE_TOWN_NOTIFIER", &state.notifier_flag);
    if let Some(resume) = &session {
        cmd.env("TINY_CLAUDE_TOWN_RESUME", resume);
    }
    // If the app itself was started from inside a Claude Code session, do not
    // let the embedded one think it is nested.
    cmd.env_remove("CLAUDECODE");
    cmd.env_remove("CLAUDE_CODE_ENTRYPOINT");

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    // In a plain shell, a `claude` the user starts by hand should still report
    // to the village. Their own settings are untouched: the shell is only told
    // to add our hook settings whenever `claude` is run in this terminal.
    // (zsh and bash; in other shells claude runs without the village link.)
    if session.is_none() && (shell.ends_with("zsh") || shell.ends_with("bash")) {
        let _ = writer.write_all(b" claude() { command claude --settings \"$TINY_CLAUDE_TOWN_SETTINGS\" \"$@\"; }; clear\n");
        let _ = writer.flush();
    }

    std::thread::spawn(move || {
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let _ = app.emit("pty-data", json!({ "id": id, "data": b64.encode(&buf[..n]) }));
                }
            }
        }
        let code = child.wait().ok().map(|status| status.exit_code());
        app.state::<AppState>().sessions.lock().unwrap().remove(&id);
        let _ = app.emit("pty-exit", json!({ "id": id, "code": code }));
    });

    state.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer, killer });
    Ok(id)
}

#[tauri::command]
fn pty_write(state: State<AppState>, id: u64, data: String) -> Result<(), String> {
    if let Some(session) = state.sessions.lock().unwrap().get_mut(&id) {
        session
            .writer
            .write_all(data.as_bytes())
            .and_then(|_| session.writer.flush())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Types a reply into a session and then presses Enter on its own, so Claude
/// submits it instead of taking Enter as part of a paste. The pause runs here,
/// not in a page timer: the town's page is in the background when a notifier
/// card is answered, and macOS can hold its timers until the window is shown.
#[tauri::command]
fn pty_submit(app: AppHandle, id: u64, text: String) -> Result<(), String> {
    pty_write(app.state::<AppState>(), id, text)?;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        let _ = pty_write(app.state::<AppState>(), id, "\r".into());
    });
    Ok(())
}

#[tauri::command]
fn pty_resize(state: State<AppState>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(session) = state.sessions.lock().unwrap().get(&id) {
        session
            .master
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(2),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Close every terminal. The window asks for this when it loads, so that a
/// reloaded window does not leave the previous one's `claude`s running unseen.
#[tauri::command]
fn pty_kill_all(state: State<AppState>) {
    kill_all(&state);
}

/// Close one terminal: its `claude` is stopped.
#[tauri::command]
fn pty_kill(state: State<AppState>, id: u64) {
    if let Some(mut old) = state.sessions.lock().unwrap().remove(&id) {
        let _ = old.killer.kill();
    }
}

/// Answer a permission request that is waiting on the notifier (see
/// `decision_for`). Answering one that is already settled does nothing.
#[tauri::command]
fn hook_reply(state: State<AppState>, id: u64, answer: Value) {
    if let Some(ask) = state.asks.lock().unwrap().remove(&id) {
        let text = decision_for(&ask.hook, &answer).map(|d| d.to_string());
        let _ = ask.reply.send(text);
    }
}

// ---------------------------------------------------------------------------
// The notifier window
// ---------------------------------------------------------------------------

/// Width of the notifier, in points, and its gap from the screen's edges.
const NOTIFIER_WIDTH: f64 = 380.0;
const NOTIFIER_MARGIN: f64 = 14.0;

fn make_notifier(app: &AppHandle) -> tauri::Result<()> {
    let window = tauri::WebviewWindowBuilder::new(app, "notifier", tauri::WebviewUrl::App("notifier.html".into()))
        .title("Tiny Claude Town")
        .inner_size(NOTIFIER_WIDTH, 120.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()?;
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    Ok(())
}

/// Show the notifier at this height in the top-right corner of the screen
/// the town is on, or hide it (height 0). It comes up without taking focus
/// from whatever you are working in.
#[tauri::command]
fn notifier_show(app: AppHandle, height: f64) -> Result<(), String> {
    let window = app.get_webview_window("notifier").ok_or("no notifier window")?;
    if height <= 0.0 {
        return window.hide().map_err(|e| e.to_string());
    }
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or("no screen")?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (left, top) = (area.position.x as f64 / scale, area.position.y as f64 / scale);
    let (w, h) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let height = height.min(h - 2.0 * NOTIFIER_MARGIN).max(40.0);
    window.set_size(tauri::LogicalSize::new(NOTIFIER_WIDTH, height)).map_err(|e| e.to_string())?;
    window
        .set_position(tauri::LogicalPosition::new(left + w - NOTIFIER_WIDTH - NOTIFIER_MARGIN, top + NOTIFIER_MARGIN))
        .map_err(|e| e.to_string())?;
    if !window.is_visible().unwrap_or(false) {
        window.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The town's notifier was switched on or off in Settings: keep the flag file
/// (see `AppState::notifier_flag`) in step.
#[tauri::command]
fn notifier_enabled(state: State<AppState>, on: bool) -> Result<(), String> {
    if on {
        fs::write(&state.notifier_flag, "on\n").map_err(|e| e.to_string())
    } else {
        match fs::remove_file(&state.notifier_flag) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

/// Bring the town's window to the front, from the notifier.
#[tauri::command]
fn focus_town(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("no town window")?;
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Projects and sessions stored by Claude Code. Everything here only reads.
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectInfo {
    /// Folder name under `~/.claude/projects`.
    id: String,
    /// The folder the sessions were run in, when a session records it.
    path: String,
    sessions: usize,
    bytes: u64,
    last_active: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionInfo {
    id: String,
    title: String,
    branch: String,
    /// Size of the transcript plus its subagent transcripts.
    bytes: u64,
    /// Number of subagent transcripts.
    agents: usize,
    started: u64,
    last_active: u64,
}

fn projects_dir() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR") {
        return Ok(PathBuf::from(dir).join("projects"));
    }
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    Ok(PathBuf::from(home).join(".claude").join("projects"))
}

fn millis(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Up to `max` bytes from the start (or the end) of a file, as text.
fn read_part(path: &Path, max: u64, from_end: bool) -> String {
    let Ok(mut file) = File::open(path) else { return String::new() };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if from_end && len > max && file.seek(SeekFrom::Start(len - max)).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = file.take(max).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

/// The string value of the first (or last) `"key":"…"` in a piece of a
/// transcript. Works on a cut-off piece, where whole lines cannot be parsed.
fn string_field(text: &str, key: &str, last: bool) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let at = if last { text.rfind(&needle) } else { text.find(&needle) }?;
    let value = &text[at + needle.len() - 1..];
    serde_json::Deserializer::from_str(value).into_iter::<String>().next()?.ok()
}

/// The `.jsonl` transcripts directly inside a folder.
fn transcripts(dir: &Path) -> Vec<(PathBuf, fs::Metadata)> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|e| e.metadata().ok().filter(|m| m.is_file()).map(|m| (e.path(), m)))
        .collect()
}

/// The folder a session was run in, or "" when the transcript does not say.
fn session_cwd(transcript: &Path) -> String {
    string_field(&read_part(transcript, 256 * 1024, false), "cwd", false).unwrap_or_default()
}

/// The seed that keeps a project's village looking the same on every visit,
/// kept in `<project>/.tiny-claude-town/village.json`. With `create`, a missing
/// one is made, along with a `.gitignore` that keeps the folder out of git.
/// Nothing else in the project is touched.
fn seed_file(folder: &Path, create: bool) -> Result<Option<u32>, String> {
    let dir = folder.join(".tiny-claude-town");
    let file = dir.join("village.json");
    if let Ok(text) = fs::read_to_string(&file) {
        let saved = serde_json::from_str::<Value>(&text).ok();
        if let Some(seed) = saved.and_then(|v| v.get("seed").and_then(Value::as_u64)) {
            return Ok(Some(seed as u32));
        }
    }
    if !create {
        return Ok(None);
    }
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&(SystemTime::now(), std::process::id(), folder), &mut hasher);
    let seed = (std::hash::Hasher::finish(&hasher) as u32).max(1);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        fs::write(&ignore, "# Local to this computer: the village layout for Tiny Claude Town.\n*\n").map_err(|e| e.to_string())?;
    }
    let body = serde_json::to_string_pretty(&json!({ "seed": seed })).map_err(|e| e.to_string())?;
    fs::write(&file, body + "\n").map_err(|e| e.to_string())?;
    Ok(Some(seed))
}

/// Read (or, with `create`, make) the village seed of a listed project. The
/// folder is worked out here from the project's own transcripts, so the
/// window cannot point this at an arbitrary path.
#[tauri::command(async)]
fn village_seed(project: String, create: bool) -> Result<Option<u32>, String> {
    seed_file(&project_folder(&project)?, create)
}

#[tauri::command(async)]
fn list_projects() -> Result<Vec<ProjectInfo>, String> {
    let root = projects_dir()?;
    let Ok(entries) = fs::read_dir(&root) else { return Ok(Vec::new()) };
    let mut projects = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let files = transcripts(&dir);
        let Some((newest, meta)) = files.iter().max_by_key(|(_, m)| millis(m.modified())) else { continue };
        projects.push(ProjectInfo {
            id: entry.file_name().to_string_lossy().into_owned(),
            path: session_cwd(newest),
            sessions: files.len(),
            bytes: files.iter().map(|(_, m)| m.len()).sum(),
            last_active: millis(meta.modified()),
        });
    }
    projects.sort_by_key(|p| std::cmp::Reverse(p.last_active));
    Ok(projects)
}

#[tauri::command(async)]
fn list_sessions(project: String) -> Result<Vec<SessionInfo>, String> {
    if project.is_empty() || project.contains(['/', '\\']) || project.contains("..") {
        return Err("not a project folder".into());
    }
    let dir = projects_dir()?.join(&project);
    let mut sessions = Vec::new();
    for (path, meta) in transcripts(&dir) {
        let id = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let agents = transcripts(&dir.join(&id).join("subagents"));
        let tail = read_part(&path, 256 * 1024, true);
        let title = string_field(&tail, "customTitle", true)
            .or_else(|| string_field(&tail, "aiTitle", true))
            .or_else(|| string_field(&tail, "lastPrompt", true))
            .unwrap_or_default();
        sessions.push(SessionInfo {
            title: truncate(title.lines().next().unwrap_or(""), 120),
            branch: string_field(&tail, "gitBranch", true).unwrap_or_default(),
            bytes: meta.len() + agents.iter().map(|(_, m)| m.len()).sum::<u64>(),
            agents: agents.len(),
            started: millis(meta.created()),
            last_active: millis(meta.modified()),
            id,
        });
    }
    sessions.sort_by_key(|s| std::cmp::Reverse(s.last_active));
    Ok(sessions)
}

/// What went on in one session, counted from its transcript.
#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct SessionStats {
    /// Messages the person typed.
    prompts: u64,
    /// Replies from Claude.
    replies: u64,
    tool_calls: u64,
    /// Tool names with how often each was used, most used first.
    tools: Vec<(String, u64)>,
    input_tokens: u64,
    output_tokens: u64,
    cache_tokens: u64,
    models: Vec<String>,
    /// Messages per day, oldest first, as ("2026-01-31", count).
    days: Vec<(String, u64)>,
    /// Different files written or edited.
    files: u64,
}

/// Count up one transcript. Only reads the file.
fn count_session(path: &Path) -> Result<SessionStats, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut stats = SessionStats::default();
    let mut tools: std::collections::HashMap<String, u64> = Default::default();
    let mut days: std::collections::BTreeMap<String, u64> = Default::default();
    let mut files: std::collections::HashSet<String> = Default::default();
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        // Most lines are bookkeeping, some of them huge: only messages are parsed.
        let ours = line.contains("\"type\":\"assistant\"") || line.contains("\"type\":\"user\"");
        if !ours {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        let kind = entry.get("type").and_then(Value::as_str).unwrap_or("");
        let message = entry.get("message");
        let content = message.and_then(|m| m.get("content"));
        let counted = match kind {
            "user" => {
                // A typed message, not a tool's result coming back.
                let typed = match content {
                    Some(Value::String(_)) => true,
                    Some(Value::Array(parts)) => parts.iter().any(|p| p.get("type").and_then(Value::as_str) == Some("text")),
                    _ => false,
                };
                if typed && entry.get("isMeta").and_then(Value::as_bool) != Some(true) {
                    stats.prompts += 1;
                }
                typed
            }
            "assistant" => {
                stats.replies += 1;
                if let Some(usage) = message.and_then(|m| m.get("usage")) {
                    let n = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
                    stats.input_tokens += n("input_tokens");
                    stats.output_tokens += n("output_tokens");
                    stats.cache_tokens += n("cache_read_input_tokens") + n("cache_creation_input_tokens");
                }
                if let Some(model) = message.and_then(|m| m.get("model")).and_then(Value::as_str) {
                    if !model.starts_with('<') && !stats.models.iter().any(|m| m == model) {
                        stats.models.push(model.to_string());
                    }
                }
                for part in content.and_then(Value::as_array).into_iter().flatten() {
                    if part.get("type").and_then(Value::as_str) != Some("tool_use") {
                        continue;
                    }
                    stats.tool_calls += 1;
                    let name = part.get("name").and_then(Value::as_str).unwrap_or("?");
                    *tools.entry(name.to_string()).or_default() += 1;
                    if matches!(name, "Edit" | "Write" | "MultiEdit" | "NotebookEdit") {
                        if let Some(f) = part.pointer("/input/file_path").and_then(Value::as_str) {
                            files.insert(f.to_string());
                        }
                    }
                }
                true
            }
            _ => false,
        };
        if counted {
            if let Some(day) = entry.get("timestamp").and_then(Value::as_str).and_then(|t| t.get(..10)) {
                *days.entry(day.to_string()).or_default() += 1;
            }
        }
    }
    stats.tools = tools.into_iter().collect();
    stats.tools.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    stats.days = days.into_iter().collect();
    stats.files = files.len() as u64;
    Ok(stats)
}

/// The counts for one session of a listed project. Read-only.
#[tauri::command(async)]
fn session_stats(project: String, session: String) -> Result<SessionStats, String> {
    let bad = |s: &str| s.is_empty() || s.contains(['/', '\\']) || s.contains("..");
    if bad(&project) || bad(&session) {
        return Err("not a session".into());
    }
    count_session(&projects_dir()?.join(&project).join(format!("{session}.jsonl")))
}

/// How much memory the app is using, in bytes: this process plus the WebKit
/// helper processes that draw and run the window. The figure is the one
/// Activity Monitor shows as "Memory". The programs running in the app's
/// terminals are not counted. None where it cannot be measured.
#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn app_memory() -> Option<u64> {
    use std::os::raw::{c_int, c_void};

    /// rusage_info_v0: a uuid, then ten counters; the eighth is the footprint.
    #[repr(C)]
    struct Usage {
        uuid: [u8; 16],
        counters: [u64; 10],
    }
    const FOOTPRINT: usize = 7;

    extern "C" {
        fn proc_listallpids(buffer: *mut c_void, size: c_int) -> c_int;
        fn proc_name(pid: c_int, buffer: *mut c_void, size: u32) -> c_int;
        fn proc_pid_rusage(pid: c_int, flavor: c_int, buffer: *mut c_void) -> c_int;
        /// The app a process is counted under, as Activity Monitor groups them.
        fn responsibility_get_pid_responsible_for_pid(pid: c_int) -> c_int;
    }

    let footprint = |pid: c_int| -> Option<u64> {
        let mut usage = Usage { uuid: [0; 16], counters: [0; 10] };
        // Safety: the buffer is a whole rusage_info_v0, which flavor 0 fills.
        let ok = unsafe { proc_pid_rusage(pid, 0, &mut usage as *mut Usage as *mut c_void) } == 0;
        ok.then_some(usage.counters[FOOTPRINT])
    };

    let me = std::process::id() as c_int;
    let mut total = footprint(me)?;
    // Safety: every call is given a buffer and that buffer's true size.
    unsafe {
        // The helpers are started by the system, not by us, so they are found
        // by who answers for them: the same app that answers for this process.
        let owner = responsibility_get_pid_responsible_for_pid(me);
        let mut pids = vec![0 as c_int; 8192];
        let bytes = (pids.len() * std::mem::size_of::<c_int>()) as c_int;
        let found = proc_listallpids(pids.as_mut_ptr() as *mut c_void, bytes);
        for &pid in pids.iter().take(found.max(0) as usize) {
            if pid == me || pid <= 0 || responsibility_get_pid_responsible_for_pid(pid) != owner {
                continue;
            }
            let mut name = [0u8; 64];
            let len = proc_name(pid, name.as_mut_ptr() as *mut c_void, name.len() as u32);
            if len > 0 && name[..len as usize].starts_with(b"com.apple.WebKit") {
                total += footprint(pid).unwrap_or(0);
            }
        }
    }
    Some(total)
}

#[cfg(not(target_os = "macos"))]
#[tauri::command(async)]
fn app_memory() -> Option<u64> {
    None
}

/// One thing the machine needs for the app to work, and whether it is there.
#[derive(Serialize)]
struct Check {
    /// "shell", "claude", "sessions" or "notifier".
    id: &'static str,
    ok: bool,
    /// What was found, or what went wrong.
    detail: String,
    /// A script the app can put right itself (see `quiet_notifier`).
    #[serde(skip_serializing_if = "Option::is_none")]
    fix: Option<String>,
}

// ---------------------------------------------------------------------------
// Other notifiers. Someone may already have a hook of their own that pops up
// when Claude stops or asks (in ~/.claude/settings.json). Inside the town it
// would pop up as well as the town's notifier, unless its script checks the
// file named by TINY_CLAUDE_TOWN_NOTIFIER, which exists while the town's
// notifier is on. The title screen checks for this and can add that check.
// ---------------------------------------------------------------------------

/// The line that keeps another notifier quiet for the town's sessions.
const QUIET_LINE: &str = "[ -n \"$TINY_CLAUDE_TOWN_NOTIFIER\" ] && [ -f \"$TINY_CLAUDE_TOWN_NOTIFIER\" ] && exit 0  # Tiny Claude Town's own notifier is on: stay quiet for its sessions";
/// What shows a script already has the line (or one like it).
const QUIET_MARK: &str = "TINY_CLAUDE_TOWN_NOTIFIER";

/// A hook in the user's Claude settings that tells them about a session.
#[derive(Debug)]
struct OtherNotifier {
    command: String,
    /// The shell script it runs, when it runs one.
    script: Option<PathBuf>,
    /// Already quiet for the town's sessions.
    quiet: bool,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// The shell script a hook command runs, if it is one: the first word that
/// is a file ending in .sh, .bash or .zsh, or starting with a shell's `#!`.
fn script_of(command: &str, home: &Path) -> Option<PathBuf> {
    for word in command.split_whitespace() {
        let word = word.trim_matches(|c| c == '"' || c == '\'' || c == ';');
        let path = ["~/", "$HOME/", "${HOME}/"]
            .iter()
            .find_map(|start| word.strip_prefix(start).map(|rest| home.join(rest)))
            .unwrap_or_else(|| PathBuf::from(word));
        if !path.is_absolute() || !path.is_file() {
            continue;
        }
        let named = path.extension().is_some_and(|x| x == "sh" || x == "bash" || x == "zsh");
        let first = read_part(&path, 200, false);
        let shebang = first.lines().next().is_some_and(|l| l.starts_with("#!") && l.contains("sh"));
        let interpreter = path.starts_with("/bin") || path.starts_with("/usr") || path.starts_with("/opt");
        if !interpreter && (named || shebang) {
            return Some(path);
        }
    }
    None
}

/// The hooks in the user's Claude settings that fire when a session stops,
/// asks for permission or waits: the ones that notify. Read-only.
fn other_notifiers() -> Vec<OtherNotifier> {
    let (Ok(projects), Some(home)) = (projects_dir(), home_dir()) else { return Vec::new() };
    let Some(dir) = projects.parent() else { return Vec::new() };
    let Ok(text) = fs::read_to_string(dir.join("settings.json")) else { return Vec::new() };
    let Ok(settings) = serde_json::from_str::<Value>(&text) else { return Vec::new() };
    let mut found: Vec<OtherNotifier> = Vec::new();
    for event in ["Notification", "Stop", "PermissionRequest"] {
        let groups = settings.pointer(&format!("/hooks/{event}")).and_then(Value::as_array);
        for group in groups.into_iter().flatten() {
            for hook in group.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                let Some(command) = hook.get("command").and_then(Value::as_str) else { continue };
                if found.iter().any(|f| f.command == command) {
                    continue;
                }
                let script = script_of(command, &home);
                let quiet = match &script {
                    Some(path) => fs::read_to_string(path).is_ok_and(|t| t.contains(QUIET_MARK)),
                    None => command.contains(QUIET_MARK),
                };
                found.push(OtherNotifier { command: command.to_string(), script, quiet });
            }
        }
    }
    found
}

/// A script's text with the quiet line put in, right after its `#!` line.
fn with_quiet_line(text: &str) -> String {
    let line = format!("{QUIET_LINE}\n");
    match text.split_once('\n') {
        Some((first, rest)) if first.starts_with("#!") => format!("{first}\n{line}{rest}"),
        _ if text.starts_with("#!") => format!("{text}\n{line}"),
        _ => format!("{line}{text}"),
    }
}

/// How the user's own notifiers stand with the town's.
fn notifier_check() -> Check {
    let all = other_notifiers();
    let name = |n: &OtherNotifier| match &n.script {
        Some(p) => p.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(),
        None => truncate(&n.command, 40),
    };
    let loud: Vec<&OtherNotifier> = all.iter().filter(|n| !n.quiet).collect();
    let (ok, detail) = if all.is_empty() {
        (true, "only the town's".to_string())
    } else if loud.is_empty() {
        let names: Vec<String> = all.iter().map(name).collect();
        (true, format!("{} stays quiet for town sessions", names.join(", ")))
    } else {
        let names: Vec<String> = loud.iter().map(|n| name(n)).collect();
        (false, format!("{} would pop up too", names.join(", ")))
    };
    let fix = loud.iter().find_map(|n| n.script.as_ref()).map(|p| p.to_string_lossy().into_owned());
    Check { id: "notifier", ok, detail, fix }
}

/// Add the quiet line to one of the user's notifier scripts. Only a script
/// that a notifier hook in their Claude settings runs, and that does not
/// have the line yet. A copy of it as it was is kept beside it first
/// (`<name>.bak-tiny-claude-town`), unless one is there already.
#[tauri::command(async)]
fn quiet_notifier(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let known = other_notifiers().into_iter().any(|n| !n.quiet && n.script.as_deref() == Some(target.as_path()));
    if !known {
        return Err("that is not a notifier script from your Claude settings".into());
    }
    let text = fs::read_to_string(&target).map_err(|e| e.to_string())?;
    let mut backup = target.clone().into_os_string();
    backup.push(".bak-tiny-claude-town");
    let backup = PathBuf::from(backup);
    if !backup.exists() {
        fs::write(&backup, &text).map_err(|e| format!("could not keep a copy first: {e}"))?;
    }
    // Written in place, so the file keeps its permissions.
    fs::write(&target, with_quiet_line(&text)).map_err(|e| e.to_string())
}

/// Ask the login shell whether it can find `claude`, the same way a terminal
/// tab starts it, and which version it is. Gives up after a few seconds.
fn find_claude(shell: &str) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", "command -v claude >/dev/null 2>&1 && { echo TCT_FOUND; claude --version 2>/dev/null | head -n 1; }"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .spawn()
        .map_err(|e| format!("could not start {shell}: {e}"))?;
    let mut out = child.stdout.take().ok_or("no output from the shell")?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        text
    });
    let until = std::time::Instant::now() + Duration::from_secs(12);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("the shell took too long to answer".into());
            }
        }
    }
    let text = reader.join().unwrap_or_default();
    let mut lines = text.lines().skip_while(|l| l.trim() != "TCT_FOUND");
    if lines.next().is_none() {
        return Err("not found on your PATH".into());
    }
    Ok(lines.next().map(|v| truncate(v.trim(), 60)).filter(|v| !v.is_empty()).unwrap_or_else(|| "found".into()))
}

/// Look over what the app needs from this machine. Read-only.
#[tauri::command(async)]
fn check_ready() -> Vec<Check> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let shell_ok = Path::new(&shell).is_file();
    let claude = if shell_ok { find_claude(&shell) } else { Err("needs a working shell first".into()) };
    let sessions = list_projects().map(|projects| {
        let count: usize = projects.iter().map(|p| p.sessions).sum();
        (count, projects.len())
    });
    vec![
        Check { id: "shell", ok: shell_ok, detail: if shell_ok { shell.clone() } else { format!("{shell} does not exist") }, fix: None },
        Check { id: "claude", ok: claude.is_ok(), detail: claude.unwrap_or_else(|e| e), fix: None },
        Check {
            id: "sessions",
            ok: matches!(sessions, Ok((n, _)) if n > 0),
            detail: match sessions {
                Ok((0, _)) => "none stored yet".into(),
                Ok((n, projects)) => format!("{n} in {projects} project{}", if projects == 1 { "" } else { "s" }),
                Err(e) => e,
            },
            fix: None,
        },
        notifier_check(),
    ]
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let pid = std::process::id();
    let tmp = std::env::temp_dir();
    let sock_path = tmp.join(format!("tiny-claude-town-{pid}.sock"));
    let settings_path = tmp.join(format!("tiny-claude-town-{pid}.json"));
    let notifier_flag = tmp.join(format!("tiny-claude-town-{pid}.notifier"));

    if let Err(e) = std::fs::write(&settings_path, hook_settings().to_string()) {
        eprintln!("tiny-claude-town: cannot write hook settings: {e}");
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            sock_path: sock_path.clone(),
            settings_path,
            notifier_flag,
            asks: Mutex::new(HashMap::new()),
            next_ask: AtomicU64::new(1),
        })
        .setup(move |app| {
            start_hook_listener(app.handle().clone(), sock_path);
            if let Err(e) = make_notifier(app.handle()) {
                eprintln!("tiny-claude-town: cannot make the notifier window: {e}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_spawn,
            pty_write,
            pty_submit,
            pty_resize,
            pty_kill,
            pty_kill_all,
            list_projects,
            list_sessions,
            village_seed,
            session_stats,
            app_memory,
            check_ready,
            hook_reply,
            notifier_show,
            notifier_enabled,
            quiet_notifier,
            focus_town
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        // Closing the town closes the notifier with it.
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } = &event {
            if label == "main" {
                handle.exit(0);
            }
        }
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            kill_all(&state);
            let _ = std::fs::remove_file(&state.sock_path);
            let _ = std::fs::remove_file(&state.settings_path);
            let _ = std::fs::remove_file(&state.notifier_flag);
            // Any hook still waiting lets the terminal decide.
            for (_, ask) in state.asks.lock().unwrap().drain() {
                let _ = ask.reply.send(None);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Prints counts only, never transcript text. Run with `cargo test -- --nocapture`.
    #[test]
    fn lists_local_projects() {
        let projects = list_projects().unwrap();
        println!("{} projects", projects.len());
        for p in projects.iter().take(4) {
            let sessions = list_sessions(p.id.clone()).unwrap();
            let titled = sessions.iter().filter(|s| !s.title.is_empty()).count();
            let agents: usize = sessions.iter().map(|s| s.agents).sum();
            let biggest = sessions.iter().map(|s| s.bytes).max().unwrap_or(0);
            println!(
                "path found: {}, sessions {} (listed {}), titled {}, agents {}, biggest {} MB",
                !p.path.is_empty(), p.sessions, sessions.len(), titled, agents, biggest / 1_000_000
            );
            assert_eq!(p.sessions, sessions.len());
        }
        let notifier = notifier_check();
        println!("notifier check: ok {}, {}, can fix: {}", notifier.ok, notifier.detail, notifier.fix.is_some());
        assert!(list_sessions("../x".into()).is_err());
        assert!(village_seed("../x".into(), false).is_err());
    }

    #[test]
    fn hook_events_are_slimmed_and_keep_their_terminal() {
        let wrapped = json!({ "term": 7, "hook": {
            "hook_event_name": "UserPromptSubmit", "session_id": "abc-1", "prompt": "fix the bug",
            "tool_input": { "file_path": "/a.ts", "content": "a whole file" }
        }});
        let out = slim(&wrapped);
        assert_eq!(out["term"], 7);
        assert_eq!(out["event"], "UserPromptSubmit");
        assert_eq!(out["session"], "abc-1");
        assert_eq!(out["prompt"], "fix the bug");
        assert_eq!(out["input"]["file_path"], "/a.ts");
        assert!(out["input"].get("content").is_none());
        // The hook command the app hands to claude wraps each payload this way.
        let command = hook_settings()["hooks"]["Stop"][0]["hooks"][0]["command"].as_str().unwrap().to_string();
        assert!(command.contains("TINY_CLAUDE_TOWN_TERM") && command.contains("nc -U"));
        assert!(session_name("0a1b-22") && !session_name("../x") && !session_name("a b"));
    }

    #[test]
    fn notifier_answers_become_hook_decisions() {
        let hook = json!({
            "hook_event_name": "PermissionRequest", "tool_name": "Bash",
            "tool_input": { "command": "npm test" },
            "permission_suggestions": [{ "type": "addRules", "rules": [{ "toolName": "Bash", "ruleContent": "npm test:*" }], "behavior": "allow", "destination": "localSettings" }]
        });
        let d = |a: Value| decision_for(&hook, &a).map(|v| v["hookSpecificOutput"]["decision"].clone());
        assert_eq!(d(json!({ "kind": "allow" })).unwrap(), json!({ "behavior": "allow" }));
        assert_eq!(d(json!({ "kind": "always" })).unwrap()["updatedPermissions"], hook["permission_suggestions"]);
        let no = d(json!({ "kind": "deny", "note": "use pnpm" })).unwrap();
        assert_eq!(no["behavior"], "deny");
        assert!(no["message"].as_str().unwrap().contains("use pnpm"));
        assert!(d(json!({ "kind": "pass" })).is_none());
        assert_eq!(suggestion_summary(hook.get("permission_suggestions")), "npm test:*");

        let ask = json!({ "tool_name": "AskUserQuestion", "tool_input": { "questions": [
            { "question": "Which colour?", "header": "Colour", "multiSelect": false, "options": [{ "label": "Red" }, { "label": "Blue" }] }
        ]}});
        let out = decision_for(&ask, &json!({ "kind": "answers", "answers": { "Which colour?": "Blue", "Not asked?": "x" } })).unwrap();
        let decision = &out["hookSpecificOutput"]["decision"];
        assert_eq!(decision["updatedInput"]["answers"], json!({ "Which colour?": "Blue" }));
        assert_eq!(decision["updatedInput"]["questions"], ask["tool_input"]["questions"]);
        assert!(decision_for(&ask, &json!({ "kind": "answers", "answers": {} })).is_none());

        let settings = hook_settings();
        let command = settings["hooks"]["PermissionRequest"][0]["hooks"][0]["command"].as_str().unwrap();
        assert!(command.contains("\"wait\":true") && command.contains("nc -U"));
        assert!(last_reply("/etc/passwd").is_none());
    }

    #[test]
    fn other_notifiers_are_found_and_quietened() {
        let dir = std::env::temp_dir().join(format!("tiny-claude-town-quiet-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let script = dir.join("notify.sh");
        fs::write(&script, "#!/bin/bash\necho hi\n").unwrap();
        assert_eq!(script_of(&format!("bash {}", script.display()), &dir), Some(script.clone()));
        assert_eq!(script_of("bash ~/notify.sh --flag", &dir), Some(script.clone()));
        assert_eq!(script_of("osascript -e 'display notification'", &dir), None);
        assert_eq!(script_of("/bin/bash", &dir), None);

        let quiet = with_quiet_line("#!/bin/bash\necho hi\n");
        assert!(quiet.starts_with("#!/bin/bash\n[ -n \"$TINY_CLAUDE_TOWN_NOTIFIER\" ]"));
        assert!(quiet.ends_with("exit 0  # Tiny Claude Town's own notifier is on: stay quiet for its sessions\necho hi\n"));
        assert!(with_quiet_line("echo hi\n").starts_with("[ -n "));
        assert!(with_quiet_line("#!/bin/sh").starts_with("#!/bin/sh\n[ -n "));
        // Only scripts that a notifier hook in the user's settings runs.
        assert!(quiet_notifier(script.display().to_string()).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn counts_a_transcript() {
        let path = std::env::temp_dir().join(format!("tiny-claude-town-count-{}.jsonl", std::process::id()));
        let lines = [
            r#"{"type":"user","timestamp":"2026-01-02T10:00:00Z","message":{"content":"hello"}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-02T10:00:05Z","message":{"model":"m-1","usage":{"input_tokens":10,"output_tokens":20,"cache_read_input_tokens":5},"content":[{"type":"text","text":"hi"},{"type":"tool_use","name":"Edit","input":{"file_path":"/a.ts"}},{"type":"tool_use","name":"Bash","input":{"command":"ls"}}]}}"#,
            r#"{"type":"user","timestamp":"2026-01-02T10:00:06Z","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-03T09:00:00Z","message":{"model":"m-1","usage":{"input_tokens":1,"output_tokens":2},"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/a.ts"}}]}}"#,
            r#"{"type":"ai-title","aiTitle":"not a message with \"type\":\"user\" inside"}"#,
            "not json",
        ];
        fs::write(&path, lines.join("\n")).unwrap();
        let stats = count_session(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!((stats.prompts, stats.replies, stats.tool_calls, stats.files), (1, 2, 3, 1));
        assert_eq!((stats.input_tokens, stats.output_tokens, stats.cache_tokens), (11, 22, 5));
        assert_eq!(stats.tools, vec![("Edit".to_string(), 2), ("Bash".to_string(), 1)]);
        assert_eq!(stats.days, vec![("2026-01-02".to_string(), 2), ("2026-01-03".to_string(), 1)]);
        assert_eq!(stats.models, vec!["m-1".to_string()]);
        assert!(session_stats("../x".into(), "y".into()).is_err());
    }

    #[test]
    fn seed_is_made_once_and_kept() {
        let folder = std::env::temp_dir().join(format!("tiny-claude-town-seed-test-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        assert_eq!(seed_file(&folder, false).unwrap(), None);
        assert!(!folder.join(".tiny-claude-town").exists());
        let seed = seed_file(&folder, true).unwrap();
        assert!(seed.is_some());
        assert_eq!(seed_file(&folder, false).unwrap(), seed);
        assert_eq!(seed_file(&folder, true).unwrap(), seed);
        assert_eq!(fs::read_to_string(folder.join(".tiny-claude-town/.gitignore")).unwrap().lines().last(), Some("*"));
        fs::remove_dir_all(&folder).unwrap();
    }
}
