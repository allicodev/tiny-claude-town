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
//! 5. Keep a menu bar icon, a global hotkey for the notifier, and (opt-in) a
//!    hook that brings sessions started outside the town to the notifier.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// What the window needs to show it again after a reload (see `pty_list`).
    info: TermInfo,
    /// The latest output, so a reloaded window can redraw the screen.
    output: std::sync::Arc<Mutex<Output>>,
}

/// A terminal as the window knows it.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct TermInfo {
    id: u64,
    project: String,
    /// The session running in it, once known.
    session: Option<String>,
    /// Opened from a villager, to resume their session.
    resumed: bool,
    title: String,
}

/// The tail of a terminal's output, and how many bytes it has sent in all.
#[derive(Default)]
struct Output {
    tail: std::collections::VecDeque<u8>,
    total: u64,
}

/// How much output each terminal keeps for a reloaded window to replay.
const REPLAY_BYTES: usize = 512 * 1024;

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
    /// Test events sent by the hook health check that have come back, by nonce.
    pings: Mutex<Vec<String>>,
    /// Closing the town window only hides it while the menu bar icon is on.
    keep_running: AtomicBool,
    /// The hotkey that brings the notifier forward, while one is set.
    hotkey: Mutex<Option<String>>,
    /// Where session notes are kept: `<app data>/notes/<session id>/<note id>.json`.
    notes_dir: Mutex<PathBuf>,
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

/// The hook for every other event: the payload, wrapped with the terminal's
/// number, piped into the socket.
const HOOK_COMMAND: &str = "{ printf '{\"term\":%d,\"hook\":' \"${TINY_CLAUDE_TOWN_TERM:-0}\"; cat; printf '}'; } | nc -U \"$TINY_CLAUDE_TOWN_SOCK\" 2>/dev/null || true";

fn hook_settings() -> Value {
    let hook = json!({ "type": "command", "command": HOOK_COMMAND, "timeout": 5 });
    let mut hooks = Map::new();
    for event in HOOK_EVENTS {
        let entry = if event == "PreToolUse" || event == "PostToolUse" {
            json!([{ "matcher": "*", "hooks": [hook] }])
        } else if event == "SessionStart" {
            // Held for a moment: the town answers with the session's notes,
            // and how Claude can add to them (see `notes_context`).
            json!([{ "hooks": [{ "type": "command", "command": ASK_COMMAND, "timeout": 5 }] }])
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
        // SessionStart may say which model the session starts on.
        "model": text("model"),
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
    // A session started outside the town: where it runs, and its title if the
    // transcript has one, since there is no villager to name it.
    if wrapped.get("outside").and_then(Value::as_bool) == Some(true) {
        out["outside"] = json!(true);
        out["cwd"] = v.get("cwd").and_then(Value::as_str).map(|s| Value::String(truncate(s, 300))).unwrap_or(Value::Null);
        if matches!(event, "Stop" | "Notification" | "PermissionRequest") {
            let title = v.get("transcript_path").and_then(Value::as_str).and_then(transcript_title);
            out["title"] = title.map(Value::String).unwrap_or(Value::Null);
        }
    }
    if let Some(id) = ask {
        out["ask"] = json!(id);
        // When the hook stops waiting and the terminal's own prompt takes over.
        out["expires"] = json!(millis_now() + ASK_WAIT.as_millis() as u64);
        out["always"] = Value::String(suggestion_summary(v.get("permission_suggestions")));
        let input = v.get("tool_input");
        if let Some(questions) = input.and_then(|i| i.get("questions")).filter(|q| q.is_array()) {
            out["questions"] = questions.clone();
        }
        // An edit shows what it changes, enough of it for a line diff.
        for key in ["old_string", "new_string", "content", "plan"] {
            if let Some(text) = input.and_then(|i| i.get(key)).and_then(Value::as_str) {
                out["input"][key] = Value::String(truncate(text, 6000));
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

/// Whether a path is a transcript inside Claude Code's own projects folder.
fn known_transcript(transcript: &str) -> Option<PathBuf> {
    let path = PathBuf::from(transcript);
    let root = projects_dir().ok()?;
    let inside = path.starts_with(&root) && !path.components().any(|c| c == std::path::Component::ParentDir);
    inside.then_some(path)
}

/// A session's title from its transcript, as the session list shows it.
fn transcript_title(transcript: &str) -> Option<String> {
    let tail = read_part(&known_transcript(transcript)?, 256 * 1024, true);
    let title = string_field(&tail, "customTitle", true)
        .or_else(|| string_field(&tail, "aiTitle", true))
        .or_else(|| string_field(&tail, "lastPrompt", true))?;
    Some(truncate(title.lines().next().unwrap_or(""), 80)).filter(|t| !t.is_empty())
}

/// The text of Claude's last reply in a transcript. Only transcripts in
/// Claude Code's own projects folder are read.
fn last_reply(transcript: &str) -> Option<String> {
    let path = known_transcript(transcript)?;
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

/// The made-up hook event the health check sends through the socket.
const PING_EVENT: &str = "TinyClaudeTownPing";

fn millis_now() -> u64 {
    millis(Ok(SystemTime::now()))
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
                // The title screen's health check: note it came through, nothing more.
                if v.pointer("/hook/hook_event_name").and_then(Value::as_str) == Some(PING_EVENT) {
                    if let Some(nonce) = v.pointer("/hook/session_id").and_then(Value::as_str) {
                        app.state::<AppState>().pings.lock().unwrap().push(truncate(nonce, 80));
                    }
                    return;
                }
                let event = v.pointer("/hook/hook_event_name").and_then(Value::as_str).unwrap_or("");
                let wait = v.get("wait").and_then(Value::as_bool) == Some(true);
                // A session starting: tell Claude about its notes, at once.
                if wait && event == "SessionStart" {
                    let term = v.get("term").and_then(Value::as_u64).unwrap_or(0);
                    if let Some(id) = v.pointer("/hook/session_id").and_then(Value::as_str).filter(|id| session_name(id)) {
                        if let Some(s) = app.state::<AppState>().sessions.lock().unwrap().get_mut(&term) {
                            s.info.session = Some(id.to_string());
                        }
                    }
                    let _ = app.emit("claude-event", for_notifier(&v, None));
                    let dir = app.state::<AppState>().notes_dir.lock().unwrap().clone();
                    let session = v.pointer("/hook/session_id").and_then(Value::as_str).unwrap_or("");
                    if let Some(context) = notes_context(&dir, session) {
                        let reply = json!({ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": context } });
                        let _ = (&stream).write_all(reply.to_string().as_bytes());
                        let _ = (&stream).flush();
                    }
                    let _ = stream.shutdown(std::net::Shutdown::Both);
                    return;
                }
                // Which session each terminal runs, kept here too for a reloaded window.
                let term = v.get("term").and_then(Value::as_u64).unwrap_or(0);
                if term > 0 {
                    let state = app.state::<AppState>();
                    let mut sessions = state.sessions.lock().unwrap();
                    if let Some(s) = sessions.get_mut(&term) {
                        let id = v.pointer("/hook/session_id").and_then(Value::as_str).filter(|id| session_name(id));
                        if event == "SessionEnd" && !s.info.resumed {
                            s.info.session = None;
                        } else if let Some(id) = id {
                            s.info.session = Some(id.to_string());
                        }
                    }
                }
                let waits = wait && event == "PermissionRequest";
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
                let answer = match answered.recv_timeout(ASK_WAIT) {
                    Ok(answer) => answer,
                    Err(_) => {
                        // Nobody answered in time: the card goes, the terminal decides.
                        let _ = app.emit("ask-expired", json!({ "ask": id }));
                        None
                    }
                };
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
    title: Option<String>,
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

    let output = std::sync::Arc::new(Mutex::new(Output::default()));
    let kept = output.clone();
    std::thread::spawn(move || {
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    // Kept for a reloaded window; `end` lets it skip what its replay already had.
                    let end = {
                        let mut out = kept.lock().unwrap();
                        out.tail.extend(&buf[..n]);
                        let extra = out.tail.len().saturating_sub(REPLAY_BYTES);
                        out.tail.drain(..extra);
                        out.total += n as u64;
                        out.total
                    };
                    let _ = app.emit("pty-data", json!({ "id": id, "data": b64.encode(&buf[..n]), "end": end }));
                }
            }
        }
        let code = child.wait().ok().map(|status| status.exit_code());
        app.state::<AppState>().sessions.lock().unwrap().remove(&id);
        let _ = app.emit("pty-exit", json!({ "id": id, "code": code }));
    });

    let info = TermInfo { id, project, resumed: session.is_some(), session, title: truncate(title.as_deref().unwrap_or("Shell"), 120) };
    state.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer, killer, info, output });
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

/// Close every terminal.
#[tauri::command]
fn pty_kill_all(state: State<AppState>) {
    kill_all(&state);
}

/// The terminals still running, for a window that has just (re)loaded: it
/// shows them again instead of losing them (a hot reload, or a crash of the page).
#[tauri::command]
fn pty_list(state: State<AppState>) -> Vec<TermInfo> {
    let mut list: Vec<TermInfo> = state.sessions.lock().unwrap().values().map(|s| s.info.clone()).collect();
    list.sort_by_key(|t| t.id);
    list
}

/// A terminal's recent output, to redraw it in a reloaded window. `end` is
/// where it stops: `pty-data` events up to there are already in it.
#[tauri::command]
fn pty_replay(state: State<AppState>, id: u64) -> Result<Value, String> {
    let sessions = state.sessions.lock().unwrap();
    let session = sessions.get(&id).ok_or("no such terminal")?;
    let out = session.output.lock().unwrap();
    let (a, b) = out.tail.as_slices();
    let bytes = [a, b].concat();
    Ok(json!({ "data": base64::engine::general_purpose::STANDARD.encode(bytes), "end": out.total }))
}

/// Let every hook still waiting on the notifier go (the terminals' own
/// prompts decide): a reloaded window has lost the cards that held them.
#[tauri::command]
fn hook_release_all(state: State<AppState>) {
    for (_, ask) in state.asks.lock().unwrap().drain() {
        let _ = ask.reply.send(None);
    }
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
        // The first click on a card acts on it, instead of only bringing the
        // window forward (B2: it used to take two clicks).
        .accept_first_mouse(true)
        .visible(false)
        .build()?;
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    Ok(())
}

/// Show the notifier at this height in the top-right corner of the screen
/// the town is on, or hide it (height 0). It comes up without taking focus
/// from whatever you are working in. While the town is the window in front
/// it stays hidden (B3), unless `force` (the hotkey or the menu bar icon).
#[tauri::command]
fn notifier_show(app: AppHandle, height: f64, force: Option<bool>) -> Result<(), String> {
    let window = app.get_webview_window("notifier").ok_or("no notifier window")?;
    let town_in_front = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if height <= 0.0 || (town_in_front && force != Some(true)) {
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
    let done = if on {
        fs::write(&state.notifier_flag, "on\n").map_err(|e| e.to_string())
    } else {
        match fs::remove_file(&state.notifier_flag) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    };
    sync_outside_flag(&state);
    done
}

/// Give the notifier the keyboard, for its card shortcuts (after the hotkey).
#[tauri::command]
fn notifier_focus(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("notifier").ok_or("no notifier window")?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Whether the town's window is the one in front right now.
#[tauri::command]
fn town_focused(app: AppHandle) -> bool {
    app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

/// Set (or with None, clear) the global hotkey that brings the notifier
/// forward. It is passed to the town as `notifier-hotkey`.
#[tauri::command]
fn set_hotkey(app: AppHandle, state: State<AppState>, keys: Option<String>) -> Result<(), String> {
    let shortcuts = app.global_shortcut();
    let mut current = state.hotkey.lock().unwrap();
    if let Some(old) = current.take() {
        let _ = shortcuts.unregister(old.as_str());
    }
    let Some(keys) = keys.filter(|k| !k.is_empty()) else { return Ok(()) };
    shortcuts.register(keys.as_str()).map_err(|e| format!("could not set {keys}: {e}"))?;
    *current = Some(keys);
    Ok(())
}

// ---------------------------------------------------------------------------
// The menu bar icon
// ---------------------------------------------------------------------------

/// The icon, a tiny pixel villager with a speech bubble: '#' is drawn, the
/// rest is clear. Shown as a template, so macOS colours it for the menu bar.
const TRAY_ART: [&str; 16] = [
    "         ###### ",
    "        #      #",
    "        # #  # #",
    "        #      #",
    "    ###  ## ### ",
    "   #####  #     ",
    "   #   #        ",
    "   # # #        ",
    "   #####        ",
    "    ###         ",
    "  #######       ",
    " # ##### #      ",
    " # ##### #      ",
    "   #####        ",
    "   ## ##        ",
    "   ## ##        ",
];

fn tray_image() -> tauri::image::Image<'static> {
    const SCALE: usize = 2;
    let size = 16 * SCALE;
    let mut rgba = vec![0u8; size * size * 4];
    for (y, row) in TRAY_ART.iter().enumerate() {
        for (x, c) in row.chars().enumerate() {
            if c != '#' {
                continue;
            }
            for dy in 0..SCALE {
                for dx in 0..SCALE {
                    let at = ((y * SCALE + dy) * size + x * SCALE + dx) * 4;
                    rgba[at..at + 4].copy_from_slice(&[0, 0, 0, 255]);
                }
            }
        }
    }
    tauri::image::Image::new_owned(rgba, size as u32, size as u32)
}

fn make_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let status = MenuItem::with_id(app, "status", "Nothing waiting", false, None::<&str>)?;
    let cards = MenuItem::with_id(app, "cards", "Show the notifier", true, None::<&str>)?;
    let town = MenuItem::with_id(app, "town", "Open Tiny Claude Town", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Tiny Claude Town", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&status, &PredefinedMenuItem::separator(app)?, &cards, &town, &PredefinedMenuItem::separator(app)?, &quit])?;
    let tray = tauri::tray::TrayIconBuilder::with_id("town")
        .icon_templated(tray_image())
        .tooltip("Tiny Claude Town")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "cards" => {
                let _ = app.emit_to("main", "notifier-reveal", json!({ "focus": false }));
            }
            "town" => {
                let _ = focus_town(app.clone());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    // Kept so the count can be changed later.
    app.manage(TrayStatus(status, tray));
    Ok(())
}

struct TrayStatus(tauri::menu::MenuItem<tauri::Wry>, tauri::tray::TrayIcon<tauri::Wry>);

/// Show (or hide) the menu bar icon, and the number of sessions waiting on
/// you beside it. While it is on, closing the town only hides its window.
#[tauri::command]
fn tray_update(app: AppHandle, state: State<AppState>, on: bool, waiting: u32) -> Result<(), String> {
    state.keep_running.store(on, Ordering::SeqCst);
    let Some(tray) = app.try_state::<TrayStatus>() else { return Ok(()) };
    tray.1.set_visible(on).map_err(|e| e.to_string())?;
    let title = (waiting > 0).then(|| waiting.to_string());
    tray.1.set_title(title.as_deref()).map_err(|e| e.to_string())?;
    let words = match waiting {
        0 => "Nothing waiting".to_string(),
        1 => "1 session waiting on you".to_string(),
        n => format!("{n} sessions waiting on you"),
    };
    tray.0.set_text(&words).map_err(|e| e.to_string())?;
    tray.1.set_tooltip(Some(format!("Tiny Claude Town: {}", words.to_lowercase()))).map_err(|e| e.to_string())
}

/// Whether macOS Focus (Do Not Disturb) is on, from the file the system keeps
/// it in. None when that cannot be read (newer macOS may need Full Disk Access).
#[tauri::command(async)]
fn focus_mode() -> Option<bool> {
    let file = home_dir()?.join("Library/DoNotDisturb/DB/Assertions.json");
    let data: Value = serde_json::from_str(&fs::read_to_string(file).ok()?).ok()?;
    let records = data.pointer("/data/0/storeAssertionRecords").and_then(Value::as_array);
    Some(records.is_some_and(|r| !r.is_empty()))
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

/// The model a session's replies came from most recently, found near the end
/// of its transcript (a switch with /model shows from the next reply on).
/// Stand-in replies, whose model reads like "<synthetic>", are skipped.
fn last_model(text: &str) -> Option<String> {
    let needle = "\"model\":\"";
    let mut end = text.len();
    while let Some(at) = text[..end].rfind(needle) {
        if let Some(model) = string_field(&text[at..], "model", false) {
            if !model.is_empty() && !model.starts_with('<') {
                return Some(model);
            }
        }
        end = at;
    }
    None
}

/// Whether a link from a terminal may be opened: a web address, nothing else.
fn web_link(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://"))
        && url.len() < 4096
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Open a web link clicked in a terminal, in the default browser.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !web_link(&url) {
        return Err("only web links open".into());
    }
    // The address starts with http, so `open` can never take it for an option.
    std::process::Command::new("open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// The model of one session of a listed project, or None before its first reply. Read-only.
#[tauri::command(async)]
fn session_model(project: String, session: String) -> Result<Option<String>, String> {
    if !plain_name(&project) || !session_name(&session) {
        return Err("not a session".into());
    }
    let file = projects_dir()?.join(&project).join(format!("{session}.jsonl"));
    Ok(last_model(&read_part(&file, 512 * 1024, true)))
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
    /// Something the app can put right itself: for "notifier" the script
    /// (see `quiet_notifier`), for "hook" the word "socket" (see `hook_reopen`).
    #[serde(skip_serializing_if = "Option::is_none")]
    fix: Option<String>,
    /// Why it failed, exactly: the command, file or line involved, to copy.
    #[serde(skip_serializing_if = "Option::is_none")]
    how: Option<String>,
    /// A notifier script the app changed, whose original can be put back
    /// (see `restore_notifier`).
    #[serde(skip_serializing_if = "Option::is_none")]
    restore: Option<String>,
}

impl Check {
    fn new(id: &'static str, ok: bool, detail: impl Into<String>) -> Self {
        Check { id, ok, detail: detail.into(), fix: None, how: None, restore: None }
    }
    fn how(mut self, how: Option<String>) -> Self {
        self.how = how;
        self
    }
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
/// What shows a script has the line for sessions outside the town.
const OUTSIDE_MARK: &str = "tiny-claude-town/outside-on";
/// Ending of the copy kept of a script before the app changes it.
const BACKUP_END: &str = ".bak-tiny-claude-town";

/// The line that keeps another notifier quiet for every session while the
/// town shows cards for sessions outside it too (see `outside_install`).
fn outside_quiet_line() -> Option<String> {
    let flag = outside_dir()?.join("outside-on");
    let flag = flag.to_string_lossy();
    Some(format!("[ -f \"{flag}\" ] && [ -S \"$(cat \"{flag}\" 2>/dev/null)\" ] && exit 0  # Tiny Claude Town shows cards for all sessions while it runs"))
}

fn backup_of(script: &Path) -> PathBuf {
    let mut backup = script.to_path_buf().into_os_string();
    backup.push(BACKUP_END);
    PathBuf::from(backup)
}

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
    let Some(home) = home_dir() else { return Vec::new() };
    let Some(settings) = claude_settings_path().and_then(|p| fs::read_to_string(p).ok()) else { return Vec::new() };
    let Ok(settings) = serde_json::from_str::<Value>(&settings) else { return Vec::new() };
    let outside = outside_installed();
    let mut found: Vec<OtherNotifier> = Vec::new();
    for event in ["Notification", "Stop", "PermissionRequest"] {
        let groups = settings.pointer(&format!("/hooks/{event}")).and_then(Value::as_array);
        for group in groups.into_iter().flatten() {
            for hook in group.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                let Some(command) = hook.get("command").and_then(Value::as_str) else { continue };
                // The town's own hook for outside sessions is not another notifier.
                if command.contains(OUTSIDE_HOOK_MARK) || found.iter().any(|f| f.command == command) {
                    continue;
                }
                let script = script_of(command, &home);
                let text = match &script {
                    Some(path) => fs::read_to_string(path).unwrap_or_default(),
                    None => command.to_string(),
                };
                let quiet = text.contains(QUIET_MARK) && (!outside || text.contains(OUTSIDE_MARK));
                found.push(OtherNotifier { command: command.to_string(), script, quiet });
            }
        }
    }
    found
}

/// A script's text with the quiet line put in, right after its `#!` line.
fn with_quiet_line(text: &str) -> String {
    with_line(text, QUIET_LINE)
}

/// A script's text with a line put in, right after its `#!` line.
fn with_line(text: &str, line: &str) -> String {
    let line = format!("{line}\n");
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
    // Exactly what is in the way, and the line that would fix it, to copy.
    let how = (!loud.is_empty()).then(|| {
        let settings = claude_settings_path().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let mut lines = vec![format!("Hooks in {settings} that notify:")];
        for n in &loud {
            lines.push(format!("  {}", n.command));
        }
        let script = fix.clone().unwrap_or_else(|| "the hook's script".into());
        lines.push(format!("Put this right after the first line of {script}:"));
        lines.push(format!("  {QUIET_LINE}"));
        if outside_installed() {
            lines.extend(outside_quiet_line().map(|l| format!("  {l}")));
        }
        lines.join("\n")
    });
    let restore = all
        .iter()
        .filter_map(|n| n.script.as_ref())
        .find(|p| backup_of(p).is_file())
        .map(|p| p.to_string_lossy().into_owned());
    Check { id: "notifier", ok, detail, fix, how, restore }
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
    let backup = backup_of(&target);
    if !backup.exists() {
        fs::write(&backup, &text).map_err(|e| format!("could not keep a copy first: {e}"))?;
    }
    let mut changed = text.clone();
    if !changed.contains(QUIET_MARK) {
        changed = with_quiet_line(&changed);
    }
    if outside_installed() && !changed.contains(OUTSIDE_MARK) {
        changed = with_line(&changed, &outside_quiet_line().ok_or("HOME is not set")?);
    }
    // Written in place, so the file keeps its permissions.
    fs::write(&target, changed).map_err(|e| e.to_string())
}

/// Undo `quiet_notifier`: put back the copy kept of a notifier script, and
/// remove the copy. Only for a script a notifier hook in the user's Claude
/// settings runs, with a copy beside it.
#[tauri::command(async)]
fn restore_notifier(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    let known = other_notifiers().into_iter().any(|n| n.script.as_deref() == Some(target.as_path()));
    if !known {
        return Err("that is not a notifier script from your Claude settings".into());
    }
    let backup = backup_of(&target);
    let original = fs::read_to_string(&backup).map_err(|e| format!("no copy to put back: {e}"))?;
    // Written in place, so the file keeps its permissions.
    fs::write(&target, original).map_err(|e| e.to_string())?;
    fs::remove_file(&backup).map_err(|e| e.to_string())
}

/// Run a command in the user's login shell, with optional input, giving up
/// after `secs`. Returns what it printed.
fn shell_run(shell: &str, script: &str, envs: &[(&str, &std::ffi::OsStr)], input: Option<&str>, secs: u64) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let mut command = Command::new(shell);
    command
        .args(["-l", "-c", script])
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT");
    for (key, value) in envs {
        command.env(key, value);
    }
    let mut child = command.spawn().map_err(|e| format!("could not start {shell}: {e}"))?;
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let _ = stdin.write_all(text.as_bytes());
    }
    let mut out = child.stdout.take().ok_or("no output from the shell")?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        text
    });
    let until = std::time::Instant::now() + Duration::from_secs(secs);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(Duration::from_millis(30)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("the shell took too long to answer".into());
            }
        }
    }
    Ok(reader.join().unwrap_or_default())
}

/// Send a test event through the socket the way a hook does (the same
/// command, in the login shell), and see whether it arrives.
fn hook_check(shell: &str, sock: &Path, pings: &Mutex<Vec<String>>) -> Check {
    let nc = shell_run(shell, "command -v nc", &[], None, 8).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let Some(nc) = nc else {
        return Check::new("hook", false, "nc is missing").how(Some(format!(
            "The hooks pass events to the town with nc, and {shell} cannot find it:\n  command -v nc\nOn a Mac it is /usr/bin/nc; check that /usr/bin is on your PATH."
        )));
    };
    let socket = sock.to_string_lossy().into_owned();
    let stale = |detail: &str| {
        let mut check = Check::new("hook", false, detail).how(Some(format!("Socket: {socket}\nTest: echo '{{}}' | {nc} -U \"{socket}\"")));
        check.fix = Some("socket".into());
        check
    };
    if !sock.exists() {
        return stale("the socket is gone");
    }
    let nonce = format!("ping-{}-{}", std::process::id(), millis_now());
    let payload = json!({ "hook_event_name": PING_EVENT, "session_id": nonce }).to_string();
    let envs: [(&str, &std::ffi::OsStr); 2] = [("TINY_CLAUDE_TOWN_SOCK", sock.as_os_str()), ("TINY_CLAUDE_TOWN_TERM", std::ffi::OsStr::new("0"))];
    if let Err(e) = shell_run(shell, HOOK_COMMAND, &envs, Some(&payload), 8) {
        return stale(&e);
    }
    let until = std::time::Instant::now() + Duration::from_secs(3);
    while std::time::Instant::now() < until {
        let mut seen = pings.lock().unwrap();
        if let Some(at) = seen.iter().position(|p| *p == nonce) {
            seen.remove(at);
            return Check::new("hook", true, format!("events arrive (through {nc})"));
        }
        drop(seen);
        std::thread::sleep(Duration::from_millis(50));
    }
    stale("the socket did not answer")
}

/// Open the hook socket again, for when the health check finds it stale.
#[tauri::command(async)]
fn hook_reopen(app: AppHandle, state: State<AppState>) {
    start_hook_listener(app.clone(), state.sock_path.clone());
}

// ---------------------------------------------------------------------------
// Cards for sessions started outside the town (opt-in). A small script is put
// in <claude dir>/tiny-claude-town/ and run as a global hook from the user's
// Claude settings. While the town runs with this on, it finds the town's
// socket through the `outside-on` file there; otherwise it does nothing.
// ---------------------------------------------------------------------------

/// What marks the town's outside hook in the user's settings.
const OUTSIDE_HOOK_MARK: &str = "tiny-claude-town/hook.sh";

fn claude_dir() -> Option<PathBuf> {
    projects_dir().ok()?.parent().map(Path::to_path_buf)
}

fn claude_settings_path() -> Option<PathBuf> {
    claude_dir().map(|d| d.join("settings.json"))
}

fn outside_dir() -> Option<PathBuf> {
    claude_dir().map(|d| d.join("tiny-claude-town"))
}

fn outside_script(dir: &Path) -> String {
    let flag = dir.join("outside-on");
    format!(
        r#"#!/bin/sh
# Tiny Claude Town: cards for Claude Code sessions started outside the town.
# Installed and removed from the town's Settings (Notifier). It does nothing
# unless the town is running with this switched on.
[ -n "$TINY_CLAUDE_TOWN_TERM" ] && exit 0  # a town session: the town's own hooks have it
flag="{flag}"
[ -f "$flag" ] || exit 0
sock=$(cat "$flag" 2>/dev/null)
[ -S "$sock" ] || exit 0
if [ "$1" = "wait" ]; then
  {{ printf '{{"term":0,"outside":true,"wait":true,"hook":'; cat; printf '}}'; }} | nc -U "$sock" 2>/dev/null || true
else
  {{ printf '{{"term":0,"outside":true,"hook":'; cat; printf '}}'; }} | nc -U "$sock" 2>/dev/null || true
fi
exit 0
"#,
        flag = flag.to_string_lossy()
    )
}

fn read_settings(path: &Path) -> Result<Value, String> {
    match fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(json!({})),
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{} is not valid JSON ({e}); nothing was changed", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(e.to_string()),
    }
}

fn is_outside_entry(group: &Value) -> bool {
    group.get("hooks").and_then(Value::as_array).into_iter().flatten().any(|h| {
        h.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(OUTSIDE_HOOK_MARK))
    })
}

/// Whether the outside hook is in the user's Claude settings.
fn outside_installed() -> bool {
    let Some(settings) = claude_settings_path().and_then(|p| read_settings(&p).ok()) else { return false };
    settings.get("hooks").and_then(Value::as_object).into_iter().flatten().any(|(_, groups)| {
        groups.as_array().into_iter().flatten().any(is_outside_entry)
    })
}

/// The settings with the outside hook's entries taken out (and with them put
/// back in, when `script` is given).
fn with_outside_hooks(mut settings: Value, script: Option<&Path>) -> Value {
    if !settings.is_object() {
        settings = json!({});
    }
    let hooks = settings.as_object_mut().unwrap().entry("hooks").or_insert_with(|| json!({}));
    if !hooks.is_object() {
        *hooks = json!({});
    }
    let map = hooks.as_object_mut().unwrap();
    for groups in map.values_mut() {
        if let Some(list) = groups.as_array_mut() {
            list.retain(|g| !is_outside_entry(g));
        }
    }
    if let Some(script) = script {
        let path = script.to_string_lossy();
        for event in ["SessionStart", "UserPromptSubmit", "PostToolUse", "Notification", "Stop", "SessionEnd", "PermissionRequest"] {
            // Both wait for the town's answer: a decision, or the session's notes.
            let waits = event == "PermissionRequest" || event == "SessionStart";
            let command = if waits { format!("sh \"{path}\" wait") } else { format!("sh \"{path}\"") };
            let timeout = if event == "PermissionRequest" { ASK_WAIT.as_secs() + 10 } else { 5 };
            let mut group = json!({ "hooks": [{ "type": "command", "command": command, "timeout": timeout }] });
            if matches!(event, "PostToolUse" | "PermissionRequest") {
                group["matcher"] = json!("*");
            }
            let list = map.entry(event).or_insert_with(|| json!([]));
            if let Some(list) = list.as_array_mut() {
                list.push(group);
            }
        }
    }
    map.retain(|_, groups| groups.as_array().is_none_or(|l| !l.is_empty()));
    if map.is_empty() {
        settings.as_object_mut().unwrap().remove("hooks");
    }
    settings
}

fn write_settings(path: &Path, settings: &Value) -> Result<(), String> {
    let backup = backup_of(path);
    if path.exists() && !backup.exists() {
        fs::copy(path, &backup).map_err(|e| format!("could not keep a copy first: {e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(path, text + "\n").map_err(|e| e.to_string())
}

/// Write or remove the `outside-on` file: present while the town is
/// running with its notifier on and the outside hook installed. It holds the
/// socket's path.
fn sync_outside_flag(state: &AppState) {
    let Some(flag) = outside_dir().map(|d| d.join("outside-on")) else { return };
    if state.notifier_flag.exists() && outside_installed() {
        let _ = fs::write(&flag, state.sock_path.to_string_lossy().as_bytes());
    } else {
        let _ = fs::remove_file(&flag);
    }
}

#[tauri::command(async)]
fn outside_status() -> bool {
    outside_installed()
}

/// Install the outside hook: the script, and its entries in the user's
/// Claude settings (a copy of the settings as they were is kept first).
#[tauri::command(async)]
fn outside_install(state: State<AppState>) -> Result<(), String> {
    let dir = outside_dir().ok_or("HOME is not set")?;
    let path = claude_settings_path().ok_or("HOME is not set")?;
    let settings = read_settings(&path)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let script = dir.join("hook.sh");
    fs::write(&script, outside_script(&dir)).map_err(|e| e.to_string())?;
    write_settings(&path, &with_outside_hooks(settings, Some(&script)))?;
    sync_outside_flag(&state);
    Ok(())
}

/// Take the outside hook back out of the user's Claude settings, and remove
/// its script.
#[tauri::command(async)]
fn outside_remove(state: State<AppState>) -> Result<(), String> {
    let path = claude_settings_path().ok_or("HOME is not set")?;
    let settings = read_settings(&path)?;
    write_settings(&path, &with_outside_hooks(settings, None))?;
    sync_outside_flag(&state);
    if let Some(dir) = outside_dir() {
        let _ = fs::remove_file(dir.join("hook.sh"));
        let _ = fs::remove_file(dir.join("outside-on"));
        let _ = fs::remove_dir(dir);
    }
    Ok(())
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

/// Look over what the app needs from this machine. Only the hook check
/// sends anything (a test event, to the app itself); the rest only reads.
#[tauri::command(async)]
fn check_ready(state: State<AppState>) -> Vec<Check> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let shell_ok = Path::new(&shell).is_file();
    let claude = if shell_ok { find_claude(&shell) } else { Err("needs a working shell first".into()) };
    let claude_how = claude.is_err().then(|| {
        let path = if shell_ok { shell_run(&shell, "echo \"$PATH\"", &[], None, 8).unwrap_or_default() } else { String::new() };
        let path = path.trim().replace(':', "\n  ");
        format!("The app asks your login shell, as a terminal tab would:\n  {shell} -l -i -c 'command -v claude'\nPATH in that shell:\n  {path}")
    });
    let sessions = list_projects().map(|projects| {
        let count: usize = projects.iter().map(|p| p.sessions).sum();
        (count, projects.len())
    });
    let sessions_ok = matches!(sessions, Ok((n, _)) if n > 0);
    let projects = projects_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let hook = if shell_ok { hook_check(&shell, &state.sock_path, &state.pings) } else { Check::new("hook", false, "needs a working shell first") };
    vec![
        Check::new("shell", shell_ok, if shell_ok { shell.clone() } else { format!("{shell} does not exist") })
            .how((!shell_ok).then(|| format!("SHELL is set to: {shell}\nThat file does not exist. Terminals start through this shell."))),
        Check::new("claude", claude.is_ok(), claude.unwrap_or_else(|e| e)).how(claude_how),
        Check::new(
            "sessions",
            sessions_ok,
            match sessions {
                Ok((0, _)) => "none stored yet".into(),
                Ok((n, projects)) => format!("{n} in {projects} project{}", if projects == 1 { "" } else { "s" }),
                Err(e) => e,
            },
        )
        .how((!sessions_ok).then(|| format!("Looked for session transcripts (.jsonl) in:\n  {projects}"))),
        hook,
        notifier_check(),
    ]
}

// ---------------------------------------------------------------------------
// Session notes: short notes and reminders kept per session, shown in the
// session's Notes tab. Each note is one small JSON file in the app's own data
// folder, `notes/<session id>/<note id>.json`:
//   {"text": "...", "remind": "2027-06-24" | "2027-06-24T15:30" (optional,
//    local time), "created": "<ISO time>", "by": "you" | "claude"}
// The town adds and deletes them from the Notes tab; Claude adds them too,
// when asked in a session, as `notes_context` tells it to at the session's start.
// ---------------------------------------------------------------------------

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Note {
    id: String,
    session: String,
    text: String,
    /// When to remind: "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM", local time.
    remind: Option<String>,
    created: String,
    /// "you" or "claude".
    by: String,
}

/// A note id as the town and Claude make them: letters, digits, dashes.
fn note_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 60 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn read_note(path: &Path, session: &str) -> Option<Note> {
    let id = path.file_stem()?.to_string_lossy().into_owned();
    if !note_name(&id) {
        return None;
    }
    let v: Value = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
    let text = v.get("text").and_then(Value::as_str)?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let field = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    Some(Note {
        id,
        session: session.to_string(),
        text: truncate(&text, 4000),
        remind: field("remind").map(|r| truncate(&r, 30)),
        created: field("created").unwrap_or_default(),
        by: field("by").unwrap_or_else(|| "claude".into()),
    })
}

/// A session's notes, oldest first.
fn notes_of(dir: &Path, session: &str) -> Vec<Note> {
    if !session_name(session) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir.join(session)) else { return Vec::new() };
    let mut notes: Vec<Note> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| read_note(&p, session))
        .collect();
    notes.sort_by(|a, b| a.created.cmp(&b.created).then(a.id.cmp(&b.id)));
    notes
}

/// What Claude is told when a session starts: where its notes go, how to
/// write one, and the notes it has.
fn notes_context(dir: &Path, session: &str) -> Option<String> {
    if !session_name(session) {
        return None;
    }
    let folder = dir.join(session);
    let mut text = format!(
        "Tiny Claude Town (the app this session runs in) keeps notes for this session, shown in its Notes tab. \
When the user asks you to remember something for later, to remind them of something (for example \"remind me on June 24, 2027 to renew the certificate\"), \
or when something needs their attention later, save it as a note: write a new file {folder}/<unix time in ms>.json (create the folder if needed) containing \
{{\"text\": \"<the note, in plain words>\", \"remind\": \"<YYYY-MM-DD, or YYYY-MM-DDTHH:MM, in the user's local time; leave the key out when there is no date>\", \"created\": \"<now, ISO 8601>\", \"by\": \"claude\"}}. \
One note per file. To remove a note the user no longer wants, delete its file. Keep notes there only, and tell the user briefly when you add or remove one.",
        folder = folder.display()
    );
    let notes = notes_of(dir, session);
    if notes.is_empty() {
        text.push_str(" This session has no notes yet.");
    } else {
        text.push_str(" Its notes now (file name: text):");
        for n in notes.iter().take(12) {
            let remind = n.remind.as_ref().map(|r| format!(" [remind {r}]")).unwrap_or_default();
            text.push_str(&format!("\n- {}.json: {}{remind}", n.id, one_line(&n.text, 200)));
        }
    }
    Some(text)
}

fn notes_dir(state: &AppState) -> PathBuf {
    state.notes_dir.lock().unwrap().clone()
}

#[tauri::command(async)]
fn notes_list(state: State<AppState>, session: String) -> Result<Vec<Note>, String> {
    if !session_name(&session) {
        return Err("not a session".into());
    }
    Ok(notes_of(&notes_dir(&state), &session))
}

/// Add a note to a session, from the Notes tab.
#[tauri::command(async)]
fn notes_add(state: State<AppState>, session: String, text: String, remind: Option<String>) -> Result<Note, String> {
    if !session_name(&session) {
        return Err("not a session".into());
    }
    let text = text.trim();
    if text.is_empty() {
        return Err("the note is empty".into());
    }
    let remind = remind.map(|r| r.trim().to_string()).filter(|r| !r.is_empty());
    if let Some(r) = &remind {
        let ok = r.len() <= 16 && r.chars().all(|c| c.is_ascii_digit() || matches!(c, '-' | 'T' | ':'));
        if !ok {
            return Err("the reminder date is not a date".into());
        }
    }
    let folder = notes_dir(&state).join(&session);
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let mut id = millis_now().to_string();
    while folder.join(format!("{id}.json")).exists() {
        id.push('1');
    }
    let created = iso_now();
    let mut body = json!({ "text": truncate(text, 4000), "created": created, "by": "you" });
    if let Some(r) = &remind {
        body["remind"] = json!(r);
    }
    let file = folder.join(format!("{id}.json"));
    fs::write(&file, serde_json::to_string_pretty(&body).map_err(|e| e.to_string())? + "\n").map_err(|e| e.to_string())?;
    read_note(&file, &session).ok_or_else(|| "could not read the note back".into())
}

#[tauri::command(async)]
fn notes_delete(state: State<AppState>, session: String, id: String) -> Result<(), String> {
    if !session_name(&session) || !note_name(&id) {
        return Err("not a note".into());
    }
    let folder = notes_dir(&state).join(&session);
    match fs::remove_file(folder.join(format!("{id}.json"))) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    let _ = fs::remove_dir(&folder); // only goes when empty
    Ok(())
}

/// How many notes each session has, by session id.
#[tauri::command(async)]
fn notes_counts(state: State<AppState>) -> HashMap<String, usize> {
    let mut counts = HashMap::new();
    let dir = notes_dir(&state);
    let Ok(entries) = fs::read_dir(&dir) else { return counts };
    for entry in entries.flatten() {
        let session = entry.file_name().to_string_lossy().into_owned();
        let n = notes_of(&dir, &session).len();
        if n > 0 {
            counts.insert(session, n);
        }
    }
    counts
}

/// A note with a reminder, with what the notifier needs to show it.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Reminder {
    note: Note,
    /// The project the session belongs to (its folder name), and the session's title.
    project: String,
    title: String,
}

/// Every note that has a reminder date. The town decides which are due (it
/// knows the local time); this only reads.
#[tauri::command(async)]
fn notes_reminders(state: State<AppState>) -> Vec<Reminder> {
    let dir = notes_dir(&state);
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else { return out };
    let projects = projects_dir().ok();
    for entry in entries.flatten() {
        let session = entry.file_name().to_string_lossy().into_owned();
        let notes: Vec<Note> = notes_of(&dir, &session).into_iter().filter(|n| n.remind.is_some()).collect();
        if notes.is_empty() {
            continue;
        }
        // Which project the session is in: the folder that holds its transcript.
        let found = projects.as_ref().and_then(|root| {
            fs::read_dir(root).ok()?.flatten().map(|p| p.path()).find(|p| p.join(format!("{session}.jsonl")).is_file())
        });
        let project = found.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let title = found
            .map(|p| p.join(format!("{session}.jsonl")))
            .and_then(|t| transcript_title(&t.to_string_lossy()))
            .unwrap_or_else(|| "A session".into());
        for note in notes {
            out.push(Reminder { note, project: project.clone(), title: title.clone() });
        }
    }
    out
}

/// The time now as ISO 8601 (UTC), without a date library.
fn iso_now() -> String {
    let secs = millis_now() / 1000;
    let (days, rest) = (secs / 86400, secs % 86400);
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

// ---------------------------------------------------------------------------
// "Last time…": what happened in a project's most recent session, and a
// suggested next step. Worked out from the transcript and the project folder
// each time the project opens, so it never goes stale. Only reads (and runs
// `git status`).
// ---------------------------------------------------------------------------

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct TestRun {
    command: String,
    failed: bool,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct EarlierSession {
    id: String,
    title: String,
    last_active: u64,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
struct Recap {
    session: String,
    title: String,
    branch: String,
    last_active: u64,
    /// Prompts typed, in the part of the transcript read.
    prompts: u64,
    first_prompt: String,
    last_prompt: String,
    last_reply: String,
    /// Files written or edited, most recent first, relative to the project.
    files: Vec<String>,
    files_total: usize,
    /// Messages of commits made, oldest first.
    commits: Vec<String>,
    /// Tasks on Claude's list that were not finished.
    todos: Vec<String>,
    /// The last test run, if there was one.
    tests: Option<TestRun>,
    /// Claude's last reply ended with a question.
    asked: bool,
    /// Uncommitted changes in the folder now, when it is a git repository.
    uncommitted: Option<usize>,
    /// An open item from a TODO file in the project: (file, open count, first).
    todo_file: Option<(String, usize, String)>,
    next: String,
    earlier: Vec<EarlierSession>,
}

/// The text of a message's content: a string, or the text parts of a list.
fn content_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|p| match p.get("type").and_then(Value::as_str) {
                Some("text") => p.get("text").and_then(Value::as_str).map(str::to_string),
                Some("tool_result") => Some(content_text(p.get("content"))),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn one_line(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > max {
        format!("{}…", truncate(&line, max - 1))
    } else {
        line
    }
}

/// Whether a command runs tests.
fn is_test_command(command: &str) -> bool {
    let c = command.trim_start();
    if c.starts_with("git ") {
        return false;
    }
    ["test", "jest", "vitest", "pytest", "rspec", "mocha", "phpunit"].iter().any(|w| c.contains(w))
}

/// Whether a test run's output says something failed.
fn reports_failure(text: &str) -> bool {
    if text.contains("FAILED") || text.contains("FAIL ") || text.contains("Tests failed") {
        return true;
    }
    // "3 failed", but not "0 failed".
    for (at, _) in text.match_indices(" failed") {
        let digits: String = text[..at].chars().rev().take_while(char::is_ascii_digit).collect();
        if !digits.is_empty() && digits.chars().any(|d| d != '0') {
            return true;
        }
    }
    false
}

/// The message of a `git commit` command: its first -m, or the first line of
/// a here-document.
fn commit_message(command: &str) -> Option<String> {
    if !command.contains("git commit") {
        return None;
    }
    if let Some(at) = command.find("<<") {
        let body = command[at..].split_once('\n')?.1;
        return body.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| one_line(l, 90));
    }
    let at = command.find("-m ")? + 3;
    let rest = command[at..].trim_start();
    let quote = rest.chars().next().filter(|c| *c == '"' || *c == '\'')?;
    let body = &rest[1..];
    let end = body.find(quote).unwrap_or(body.len());
    Some(one_line(&body[..end], 90)).filter(|m| !m.is_empty())
}

/// An open item in a TODO file in the folder: its name, how many are open,
/// and the first one.
fn todo_file(folder: &Path) -> Option<(String, usize, String)> {
    for name in ["TODO.md", "todo.md", "TODO.txt", "TODO"] {
        let Ok(text) = fs::read_to_string(folder.join(name)) else { continue };
        let open: Vec<&str> = text
            .lines()
            .map(str::trim_start)
            .filter_map(|l| l.strip_prefix("- [ ]").or_else(|| l.strip_prefix("* [ ]")))
            .map(str::trim)
            .collect();
        if let Some(first) = open.first() {
            return Some((name.to_string(), open.len(), one_line(first, 100)));
        }
    }
    None
}

fn uncommitted(folder: &Path) -> Option<usize> {
    let out = std::process::Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(folder)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).lines().filter(|l| !l.trim().is_empty()).count())
}

/// Read what happened in one transcript (its last few megabytes).
fn recap_of(transcript: &Path, folder: &Path) -> Recap {
    let mut recap = Recap::default();
    let tail = read_part(transcript, 6 * 1024 * 1024, true);
    // Tool calls waiting for their results: id -> (name, command).
    let mut calls: HashMap<String, (String, String)> = HashMap::new();
    let mut files: Vec<String> = Vec::new();
    let mut tasks: Vec<(String, String)> = Vec::new(); // (subject, status)
    let mut todo_list: Option<Vec<(String, String)>> = None;
    for line in tail.lines() {
        let ours = line.contains("\"type\":\"assistant\"") || line.contains("\"type\":\"user\"");
        if !ours {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
        let content = entry.pointer("/message/content");
        if let Some(b) = entry.get("gitBranch").and_then(Value::as_str) {
            recap.branch = b.to_string();
        }
        match entry.get("type").and_then(Value::as_str) {
            Some("user") => {
                for part in content.and_then(Value::as_array).into_iter().flatten() {
                    if part.get("type").and_then(Value::as_str) != Some("tool_result") {
                        continue;
                    }
                    let id = part.get("tool_use_id").and_then(Value::as_str).unwrap_or("");
                    let Some((name, command)) = calls.remove(id) else { continue };
                    let error = part.get("is_error").and_then(Value::as_bool) == Some(true);
                    if name == "Bash" && is_test_command(&command) {
                        let text = content_text(part.get("content"));
                        recap.tests = Some(TestRun { command: one_line(&command, 80), failed: error || reports_failure(&text) });
                    }
                    if name == "Bash" && !error {
                        recap.commits.extend(commit_message(&command));
                    }
                }
                if entry.get("isMeta").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let typed = match content {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(parts)) => parts
                        .iter()
                        .filter(|p| p.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|p| p.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join(" "),
                    _ => String::new(),
                };
                let typed = typed.trim();
                // Slash commands, command output and reminders are not prompts.
                if typed.is_empty() || typed.starts_with('<') || typed.starts_with("Caveat:") {
                    continue;
                }
                recap.prompts += 1;
                if recap.first_prompt.is_empty() {
                    recap.first_prompt = one_line(typed, 160);
                }
                recap.last_prompt = one_line(typed, 160);
            }
            Some("assistant") => {
                let text = content_text(content);
                if !text.trim().is_empty() {
                    recap.last_reply = truncate(text.trim(), 600);
                }
                for part in content.and_then(Value::as_array).into_iter().flatten() {
                    if part.get("type").and_then(Value::as_str) != Some("tool_use") {
                        continue;
                    }
                    let name = part.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                    let input = part.get("input");
                    let field = |k: &str| input.and_then(|i| i.get(k)).and_then(Value::as_str).unwrap_or("").to_string();
                    match name.as_str() {
                        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
                            let f = field("file_path");
                            let f = if f.is_empty() { field("notebook_path") } else { f };
                            if !f.is_empty() {
                                files.retain(|x| *x != f);
                                files.push(f);
                            }
                        }
                        "TodoWrite" => {
                            let list = input.and_then(|i| i.get("todos")).and_then(Value::as_array);
                            todo_list = list.map(|l| {
                                l.iter()
                                    .map(|t| {
                                        let s = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                                        (s("content"), s("status"))
                                    })
                                    .collect()
                            });
                        }
                        "TaskCreate" => {
                            let subject = field("subject");
                            tasks.push((if subject.is_empty() { field("description") } else { subject }, "pending".into()));
                        }
                        "TaskUpdate" => {
                            let id = input.and_then(|i| i.get("taskId")).map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()));
                            let at = id.and_then(|id| id.trim_matches('"').parse::<usize>().ok()).and_then(|n| n.checked_sub(1));
                            if let Some(task) = at.and_then(|n| tasks.get_mut(n)) {
                                let status = field("status");
                                if !status.is_empty() {
                                    task.1 = status;
                                }
                            }
                        }
                        _ => {}
                    }
                    if let Some(id) = part.get("id").and_then(Value::as_str) {
                        calls.insert(id.to_string(), (name.clone(), field("command")));
                    }
                }
            }
            _ => {}
        }
    }
    let open = |(subject, status): &(String, String)| (!matches!(status.as_str(), "completed" | "deleted") && !subject.is_empty()).then(|| one_line(subject, 100));
    recap.todos = todo_list.unwrap_or_default().iter().chain(tasks.iter()).filter_map(open).take(6).collect();
    recap.files_total = files.len();
    recap.files = files
        .iter()
        .rev()
        .take(8)
        .map(|f| Path::new(f).strip_prefix(folder).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| f.clone()))
        .collect();
    let commits = recap.commits.len();
    if commits > 5 {
        recap.commits.drain(..commits - 5);
    }
    recap.asked = recap.last_reply.trim_end().ends_with('?');
    recap.uncommitted = uncommitted(folder);
    recap.todo_file = todo_file(folder);
    recap.next = next_step(&recap);
    recap
}

/// The one thing to do next, from what the recap found, most pressing first.
fn next_step(r: &Recap) -> String {
    if let Some(t) = r.tests.as_ref().filter(|t| t.failed) {
        return format!("Get the tests passing again: {}", t.command);
    }
    if let Some(first) = r.todos.first() {
        return format!("Finish what was left on Claude's list: {first}");
    }
    if r.asked {
        return "Answer Claude's last question: it was waiting on you.".into();
    }
    match r.uncommitted {
        Some(1) => return "Review and commit the 1 uncommitted change.".into(),
        Some(n) if n > 1 => return format!("Review and commit the {n} uncommitted changes."),
        _ => {}
    }
    if let Some((name, _, item)) = &r.todo_file {
        return format!("Next in {name}: {item}");
    }
    if !r.last_prompt.is_empty() {
        return format!("Carry on from: \"{}\"", r.last_prompt);
    }
    "Start a new session.".into()
}

/// "Last time…" for a listed project: its most recent session, and the few
/// before it. The folder is worked out from the project's own transcripts.
#[tauri::command(async)]
fn project_recap(project: String) -> Result<Recap, String> {
    let folder = project_folder(&project)?;
    let mut files = transcripts(&projects_dir()?.join(&project));
    files.sort_by_key(|(_, m)| std::cmp::Reverse(millis(m.modified())));
    let (newest, meta) = files.first().ok_or("no sessions")?;
    let mut recap = recap_of(newest, &folder);
    recap.session = newest.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    recap.title = transcript_title(&newest.to_string_lossy()).unwrap_or_default();
    recap.last_active = millis(meta.modified());
    recap.earlier = files
        .iter()
        .skip(1)
        .take(3)
        .map(|(path, m)| EarlierSession {
            id: path.file_stem().unwrap_or_default().to_string_lossy().into_owned(),
            title: transcript_title(&path.to_string_lossy()).unwrap_or_else(|| "Untitled session".into()),
            last_active: millis(m.modified()),
        })
        .collect();
    Ok(recap)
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let _ = app.emit_to("main", "notifier-reveal", json!({ "focus": true }));
                    }
                })
                .build(),
        )
        .manage(AppState {
            sessions: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            sock_path: sock_path.clone(),
            settings_path,
            notifier_flag,
            asks: Mutex::new(HashMap::new()),
            next_ask: AtomicU64::new(1),
            pings: Mutex::new(Vec::new()),
            keep_running: AtomicBool::new(false),
            hotkey: Mutex::new(None),
            notes_dir: Mutex::new(tmp.join("tiny-claude-town-notes")),
        })
        .setup(move |app| {
            // Notes live in the app's own data folder, never in a project.
            match app.path().app_data_dir() {
                Ok(dir) => *app.state::<AppState>().notes_dir.lock().unwrap() = dir.join("notes"),
                Err(e) => eprintln!("tiny-claude-town: no data folder for notes: {e}"),
            }
            start_hook_listener(app.handle().clone(), sock_path);
            if let Err(e) = make_notifier(app.handle()) {
                eprintln!("tiny-claude-town: cannot make the notifier window: {e}");
            }
            if let Err(e) = make_tray(app.handle()) {
                eprintln!("tiny-claude-town: cannot make the menu bar icon: {e}");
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
            pty_list,
            pty_replay,
            hook_release_all,
            list_projects,
            list_sessions,
            village_seed,
            session_stats,
            session_model,
            open_link,
            app_memory,
            check_ready,
            hook_reply,
            hook_reopen,
            notifier_show,
            notifier_focus,
            notifier_enabled,
            quiet_notifier,
            restore_notifier,
            focus_town,
            town_focused,
            set_hotkey,
            tray_update,
            focus_mode,
            outside_status,
            outside_install,
            outside_remove,
            project_recap,
            notes_list,
            notes_add,
            notes_delete,
            notes_counts,
            notes_reminders
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        // Closing the town closes the notifier with it, unless the menu bar
        // icon is on: then the window only hides, and the sessions in it,
        // the notifier and the icon carry on.
        if let RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { api, .. }, .. } = &event {
            if label == "main" {
                if handle.state::<AppState>().keep_running.load(Ordering::SeqCst) {
                    api.prevent_close();
                    if let Some(w) = handle.get_webview_window("main") {
                        let _ = w.hide();
                    }
                } else {
                    handle.exit(0);
                }
            }
        }
        // The Dock icon was clicked while the town was hidden.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { has_visible_windows: false, .. } = &event {
            let _ = focus_town(handle.clone());
        }
        if let RunEvent::Exit = event {
            let state = handle.state::<AppState>();
            kill_all(&state);
            let _ = std::fs::remove_file(&state.sock_path);
            let _ = std::fs::remove_file(&state.settings_path);
            let _ = std::fs::remove_file(&state.notifier_flag);
            sync_outside_flag(&state);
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
        if let Some(p) = projects.iter().find(|p| project_folder(&p.id).is_ok()) {
            let r = project_recap(p.id.clone()).unwrap();
            println!(
                "recap: prompts {}, files {}, commits {}, todos {}, tests {:?}, asked {}, uncommitted {:?}, earlier {}, next given {}",
                r.prompts, r.files_total, r.commits.len(), r.todos.len(), r.tests.as_ref().map(|t| t.failed), r.asked, r.uncommitted, r.earlier.len(), !r.next.is_empty()
            );
            assert!(!r.next.is_empty());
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
        let tail = r#"{"message":{"model":"claude-opus-5-5"}}
{"message":{"model":"claude-fable-5-2","content":"he said \"model\":\"x\""}}
{"message":{"model":"<synthetic>"}}"#;
        assert_eq!(last_model(tail).as_deref(), Some("claude-fable-5-2"));
        assert_eq!(last_model("{}"), None);
        assert!(web_link("https://example.com/a?b=c"));
        assert!(!web_link("file:///etc/passwd"));
        assert!(!web_link("-a Calculator"));
        assert!(!web_link("https://a b"));
        assert!(session_stats("../x".into(), "y".into()).is_err());
    }

    #[test]
    fn recap_finds_what_was_left() {
        let dir = std::env::temp_dir().join(format!("tiny-claude-town-recap-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("TODO.md"), "# Plan\n- [x] done\n- [ ] ship the thing\n- [ ] more\n").unwrap();
        let file = dir.join("s.jsonl");
        let f = dir.join("src/a.ts").to_string_lossy().into_owned();
        let lines = [
            r#"{"type":"user","gitBranch":"main","message":{"content":"<command-name>/model</command-name>"}}"#.to_string(),
            r#"{"type":"user","gitBranch":"main","message":{"content":"Fix the login bug"}}"#.to_string(),
            format!(r#"{{"type":"assistant","message":{{"content":[{{"type":"tool_use","id":"e1","name":"Edit","input":{{"file_path":"{f}"}}}}]}}}}"#),
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"TodoWrite","input":{"todos":[{"content":"Fix login","status":"completed"},{"content":"Add a test","status":"pending"}]}}]}}"#.to_string(),
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"b1","name":"Bash","input":{"command":"git commit -m \"Fix the login redirect\""}}]}}"#.to_string(),
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b1","content":"[main 1234] Fix"}]}}"#.to_string(),
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"b2","name":"Bash","input":{"command":"npm test"}}]}}"#.to_string(),
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b2","content":"Tests: 2 failed, 10 passed","is_error":true}]}}"#.to_string(),
            r#"{"type":"user","message":{"content":"Now make it faster"}}"#.to_string(),
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Done. Should I also cache it?"}]}}"#.to_string(),
        ];
        fs::write(&file, lines.join("\n")).unwrap();
        let r = recap_of(&file, &dir);
        assert_eq!(r.prompts, 2);
        assert_eq!(r.first_prompt, "Fix the login bug");
        assert_eq!(r.last_prompt, "Now make it faster");
        assert_eq!(r.branch, "main");
        assert_eq!(r.files, vec!["src/a.ts".to_string()]);
        assert_eq!(r.commits, vec!["Fix the login redirect".to_string()]);
        assert_eq!(r.todos, vec!["Add a test".to_string()]);
        assert!(r.tests.as_ref().is_some_and(|t| t.failed && t.command == "npm test"));
        assert!(r.asked);
        assert_eq!(r.todo_file, Some(("TODO.md".to_string(), 2, "ship the thing".to_string())));
        assert!(r.next.starts_with("Get the tests passing again"), "{}", r.next);
        fs::remove_dir_all(&dir).unwrap();

        assert!(reports_failure("test result: FAILED. 1 passed; 2 failed"));
        assert!(!reports_failure("Tests: 0 failed, 12 passed"));
        assert!(is_test_command("cargo test -- --nocapture") && !is_test_command("git commit -m 'add test'"));
        assert_eq!(commit_message("git commit -m 'One line'"), Some("One line".into()));
        assert_eq!(commit_message("git commit -m \"$(cat <<'EOF'\nTitle here\n\nBody\nEOF\n)\""), Some("Title here".into()));
        assert_eq!(commit_message("git status"), None);
    }

    #[test]
    fn outside_hook_goes_in_and_comes_out_cleanly() {
        let before = json!({
            "model": "x",
            "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "bash ~/notify.sh" }] }] },
            "permissions": { "allow": [] }
        });
        let script = Path::new("/home/u/.claude/tiny-claude-town/hook.sh");
        let with = with_outside_hooks(before.clone(), Some(script));
        assert_eq!(with["hooks"]["Stop"].as_array().unwrap().len(), 2);
        assert_eq!(with["hooks"]["PermissionRequest"][0]["hooks"][0]["command"], json!(format!("sh \"{}\" wait", script.display())));
        assert_eq!(with["hooks"]["PostToolUse"][0]["matcher"], "*");
        // Installing twice does not add twice.
        let twice = with_outside_hooks(with.clone(), Some(script));
        assert_eq!(twice, with);
        // Taking it out leaves the settings as they were, key order and all.
        let after = with_outside_hooks(with, None);
        assert_eq!(after, before);
        assert_eq!(serde_json::to_string(&after).unwrap(), serde_json::to_string(&before).unwrap());
        assert_eq!(with_outside_hooks(json!({}), None), json!({}));

        let text = outside_script(Path::new("/x/tiny-claude-town"));
        assert!(text.contains("flag=\"/x/tiny-claude-town/outside-on\"") && text.contains("\"wait\":true") && text.contains("TINY_CLAUDE_TOWN_TERM"));
    }

    #[test]
    fn hook_command_reaches_a_socket() {
        let sock = std::env::temp_dir().join(format!("tct-ping-{}.sock", std::process::id()));
        let _ = fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).unwrap();
        let got = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            serde_json::Deserializer::from_reader(BufReader::new(&stream)).into_iter::<Value>().next().unwrap().unwrap()
        });
        let payload = json!({ "hook_event_name": PING_EVENT, "session_id": "n1" }).to_string();
        let envs: [(&str, &std::ffi::OsStr); 2] = [("TINY_CLAUDE_TOWN_SOCK", sock.as_os_str()), ("TINY_CLAUDE_TOWN_TERM", std::ffi::OsStr::new("3"))];
        shell_run("/bin/sh", HOOK_COMMAND, &envs, Some(&payload), 8).unwrap();
        let v = got.join().unwrap();
        assert_eq!(v["term"], 3);
        assert_eq!(v["hook"]["session_id"], "n1");
        fs::remove_file(&sock).unwrap();
    }

    #[test]
    fn notes_are_read_and_described() {
        let dir = std::env::temp_dir().join(format!("tiny-claude-town-notes-{}", std::process::id()));
        let session = "abc-123";
        fs::create_dir_all(dir.join(session)).unwrap();
        fs::write(dir.join(session).join("100.json"), r#"{"text":"Renew the certificate","remind":"2027-06-24","created":"2026-12-18T10:00:00Z","by":"claude"}"#).unwrap();
        fs::write(dir.join(session).join("200.json"), r#"{"text":"Ask about the API","created":"2026-12-18T11:00:00Z"}"#).unwrap();
        fs::write(dir.join(session).join("bad name.json"), r#"{"text":"x"}"#).unwrap();
        fs::write(dir.join(session).join("300.json"), "not json").unwrap();
        let notes = notes_of(&dir, session);
        assert_eq!(notes.len(), 2);
        assert_eq!(notes[0].remind.as_deref(), Some("2027-06-24"));
        assert_eq!(notes[1].by, "claude");
        let context = notes_context(&dir, session).unwrap();
        assert!(context.contains(&dir.join(session).display().to_string()));
        assert!(context.contains("100.json: Renew the certificate [remind 2027-06-24]"));
        assert!(notes_context(&dir, "../x").is_none());
        assert!(notes_of(&dir, "../x").is_empty());
        assert!(note_name("1734520000000") && !note_name("../a") && !note_name(""));
        let iso = iso_now();
        assert!(iso.len() == 20 && iso.ends_with('Z') && iso.starts_with("20"), "{iso}");
        fs::remove_dir_all(&dir).unwrap();
        // SessionStart waits for the town's answer.
        let settings = hook_settings();
        assert!(settings["hooks"]["SessionStart"][0]["hooks"][0]["command"].as_str().unwrap().contains("\"wait\":true"));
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
