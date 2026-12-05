//! Moonwitness Tauri native terminal commands.
//!
//! Typed Tauri v2 command surface for terminal sessions with bounded,
//! fail-closed startup and a process-backed streaming fallback. The baseline
//! build cannot add a PTY crate (Cargo.toml is not owned here), so this module
//! exposes an explicit `terminal:capabilities` contract and uses piped stdio
//! rather than pretending a pseudo-terminal exists.

use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub const TERMINAL_PROTOCOL_VERSION: &str = "1.0.0";
pub const TERMINAL_COMMANDS: [&str; 5] = [
    "terminal:start",
    "terminal:write",
    "terminal:resize",
    "terminal:stop",
    "terminal:capabilities",
];
pub const TERMINAL_EVENTS: [&str; 3] = ["terminal:output", "terminal:exit", "terminal:resized"];

#[derive(Debug, Clone)]
pub struct StartTerminalRequest {
    pub session_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Option<HashMap<String, String>>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone)]
pub struct WriteTerminalRequest {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct ResizeTerminalRequest {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone)]
pub struct StopTerminalRequest {
    pub session_id: String,
}

#[derive(Debug, Clone)]
pub struct TerminalResponse {
    pub success: bool,
    pub session_id: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TerminalOutputEvent {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct TerminalExitEvent {
    pub session_id: String,
    pub code: Option<i32>,
    pub signal: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TerminalResizeEvent {
    pub session_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone)]
pub struct TerminalCapabilities {
    pub protocol_version: &'static str,
    pub pty: bool,
    pub commands: Vec<&'static str>,
    pub events: Vec<&'static str>,
}

struct Session {
    stdin: Option<ChildStdin>,
    child: Option<Child>,
    cols: u16,
    rows: u16,
}

impl Session {
    fn stdin_mut(&mut self) -> Result<&mut ChildStdin, String> {
        self.stdin
            .as_mut()
            .ok_or_else(|| "terminal stdin is closed".to_string())
    }
}

impl StartTerminalRequest {
    fn from_value(value: &Value) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or_else(|| "terminal:start request must be an object".to_string())?;
        let get = |key: &str| {
            let snake = to_snake_case(key);
            object.get(key).or_else(|| object.get(&snake)).cloned()
        };
        let session_id = expect_string(get("sessionId").as_ref(), "sessionId")?;
        let command = expect_string(get("command").as_ref(), "command")?;
        let args = match get("args") {
            Some(Value::Array(values)) => values
                .iter()
                .map(|value| {
                    value
                        .as_str()
                        .map(str::to_string)
                        .ok_or_else(|| "args must contain only strings".to_string())
                })
                .collect::<Result<Vec<String>, String>>()?,
            Some(_) => return Err("args must be an array".to_string()),
            None => Vec::new(),
        };
        let cwd = optional_string(get("cwd").as_ref(), "cwd")?;
        let env = match get("env") {
            None | Some(Value::Null) => None,
            Some(Value::Object(values)) => {
                let mut env = HashMap::new();
                for (key, value) in values {
                    env.insert(
                        key.clone(),
                        value
                            .as_str()
                            .ok_or_else(|| "env values must be strings".to_string())?
                            .to_string(),
                    );
                }
                Some(env)
            }
            Some(_) => return Err("env must be an object".to_string()),
        };
        let cols = expect_u16(get("cols").as_ref(), "cols")?;
        let rows = expect_u16(get("rows").as_ref(), "rows")?;
        Ok(Self {
            session_id,
            command,
            args,
            cwd,
            env,
            cols,
            rows,
        })
    }
}

impl WriteTerminalRequest {
    fn from_value(value: &Value) -> Result<Self, String> {
        let object = require_object(value, "terminal:write")?;
        Ok(Self {
            session_id: expect_string(get_field(object, "sessionId"), "sessionId")?,
            data: expect_string(get_field(object, "data").map(Value::clone).as_ref(), "data")?,
        })
    }
}

impl ResizeTerminalRequest {
    fn from_value(value: &Value) -> Result<Self, String> {
        let object = require_object(value, "terminal:resize")?;
        Ok(Self {
            session_id: expect_string(get_field(object, "sessionId"), "sessionId")?,
            cols: expect_u16(get_field(object, "cols").map(Value::clone).as_ref(), "cols")?,
            rows: expect_u16(get_field(object, "rows").map(Value::clone).as_ref(), "rows")?,
        })
    }
}

impl StopTerminalRequest {
    fn from_value(value: &Value) -> Result<Self, String> {
        let object = require_object(value, "terminal:stop")?;
        Ok(Self {
            session_id: expect_string(get_field(object, "sessionId"), "sessionId")?,
        })
    }
}

impl TerminalResponse {
    fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("success".to_string(), Value::Bool(self.success));
        object.insert(
            "sessionId".to_string(),
            Value::String(self.session_id.clone()),
        );
        match &self.message {
            Some(message) => {
                object.insert("message".to_string(), Value::String(message.clone()));
            }
            None => {
                object.insert("message".to_string(), Value::Null);
            }
        }
        Value::Object(object)
    }
}

impl TerminalOutputEvent {
    fn to_value(&self) -> Value {
        serde_json::json!({
            "sessionId": self.session_id,
            "data": self.data,
        })
    }
}

impl TerminalExitEvent {
    fn to_value(&self) -> Value {
        serde_json::json!({
            "sessionId": self.session_id,
            "code": self.code,
            "signal": self.signal,
        })
    }
}

impl TerminalResizeEvent {
    fn to_value(&self) -> Value {
        serde_json::json!({
            "sessionId": self.session_id,
            "cols": self.cols,
            "rows": self.rows,
        })
    }
}

impl TerminalCapabilities {
    fn to_value(&self) -> Value {
        serde_json::json!({
            "protocolVersion": self.protocol_version,
            "pty": self.pty,
            "commands": self.commands,
            "events": self.events,
        })
    }
}

fn to_snake_case(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    for (index, character) in value.chars().enumerate() {
        if character.is_ascii_uppercase() {
            if index > 0 {
                result.push('_');
            }
            result.push(character.to_ascii_lowercase());
        } else {
            result.push(character);
        }
    }
    result
}

fn get_field<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    let snake = to_snake_case(key);
    object.get(key).or_else(|| object.get(&snake))
}

fn require_object<'a>(value: &'a Value, context: &str) -> Result<&'a Map<String, Value>, String> {
    value
        .as_object()
        .ok_or_else(|| format!("{context} request must be an object"))
}

fn expect_string(value: Option<&Value>, field: &str) -> Result<String, String> {
    value
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| format!("{field} must be a string"))
}

fn optional_string(value: Option<&Value>, field: &str) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => expect_string(Some(value), field).map(Some),
    }
}

fn expect_u16(value: Option<&Value>, field: &str) -> Result<u16, String> {
    value
        .and_then(Value::as_u64)
        .and_then(|number| u16::try_from(number).ok())
        .ok_or_else(|| format!("{field} must be an integer between 0 and 65535"))
}

type SessionRegistry = Arc<Mutex<HashMap<String, Session>>>;

fn validate_session_id(session_id: &str) -> Result<(), String> {
    if session_id.is_empty() || session_id.len() > 64 {
        return Err("sessionId must be 1-64 characters".to_string());
    }
    if !session_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("sessionId must be alphanumeric with optional dash/underscore".to_string());
    }
    Ok(())
}

fn validate_command(command: &str) -> Result<(), String> {
    if command.trim().is_empty() {
        return Err("command must not be empty".to_string());
    }
    if command.contains('\0') {
        return Err("command must not contain NUL bytes".to_string());
    }
    Ok(())
}

fn contains_restricted_pattern(value: &str) -> Option<&'static str> {
    const DANGEROUS: [&str; 10] = ["..", "~", "$(", "`", "|", ";", "&", ">", "<", "${"];
    DANGEROUS
        .iter()
        .copied()
        .find(|pattern| value.contains(pattern))
}

fn validate_args(args: &[String]) -> Result<(), String> {
    for arg in args {
        if arg.contains('\0') {
            return Err("arguments must not contain NUL bytes".to_string());
        }
        if let Some(pattern) = contains_restricted_pattern(arg) {
            return Err(format!("argument contains restricted pattern: {pattern}"));
        }
    }
    Ok(())
}

fn validate_dimensions(cols: u16, rows: u16) -> Result<(), String> {
    if cols == 0 || rows == 0 || cols > 500 || rows > 500 {
        return Err("terminal dimensions must be between 1 and 500".to_string());
    }
    Ok(())
}

fn validate_start_request(request: &StartTerminalRequest) -> Result<(), String> {
    validate_session_id(&request.session_id)?;
    validate_command(&request.command)?;
    validate_args(&request.args)?;
    validate_dimensions(request.cols, request.rows)?;
    if let Some(cwd) = request.cwd.as_deref() {
        if cwd.trim().is_empty() || cwd.contains('\0') {
            return Err("cwd must be non-empty and NUL-free".to_string());
        }
    }
    if let Some(env) = request.env.as_ref() {
        let mut keys = HashSet::new();
        for (key, value) in env {
            if key.is_empty() || key.contains('\0') || key.contains('=') || value.contains('\0') {
                return Err("environment entries must be valid".to_string());
            }
            if !keys.insert(key.as_str()) {
                return Err(format!("duplicate environment key: {key}"));
            }
        }
    }
    Ok(())
}

fn response(session_id: impl Into<String>, message: impl Into<String>) -> TerminalResponse {
    TerminalResponse {
        success: true,
        session_id: session_id.into(),
        message: Some(message.into()),
    }
}

fn emit_reader<R: Runtime, S: Read + Send + 'static>(
    app: AppHandle<R>,
    session_id: String,
    reader: S,
) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buffer = [0_u8; 4096];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    let data = String::from_utf8_lossy(&buffer[..count]).into_owned();
                    let _ = app.emit(
                        "terminal:output",
                        TerminalOutputEvent {
                            session_id: session_id.clone(),
                            data,
                        }
                        .to_value(),
                    );
                }
                Err(_) => break,
            }
        }
    });
}

fn emit_wait<R: Runtime>(app: AppHandle<R>, session_id: String, mut child: Child) {
    std::thread::spawn(move || {
        let code = match child.wait() {
            Ok(status) => status.code(),
            Err(_) => Some(-1),
        };
        let signal = if code == Some(-1) {
            Some("wait_failed".to_string())
        } else {
            None
        };
        let _ = app.emit(
            "terminal:exit",
            TerminalExitEvent {
                session_id,
                code,
                signal,
            }
            .to_value(),
        );
    });
}

#[tauri::command(rename = "terminal:start")]
pub async fn terminal_start<R: Runtime>(
    app: AppHandle<R>,
    request: Value,
) -> Result<Value, String> {
    let request = StartTerminalRequest::from_value(&request)?;
    validate_start_request(&request)?;

    let registry: State<'_, SessionRegistry> = app.state();
    let mut sessions = registry
        .lock()
        .map_err(|_| "terminal registry poisoned".to_string())?;
    if sessions.contains_key(&request.session_id) {
        return Err(format!("session '{}' already exists", request.session_id));
    }

    let mut cmd = Command::new(&request.command);
    cmd.args(&request.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(cwd) = request.cwd.as_deref() {
        cmd.current_dir(cwd);
    }
    if let Some(env) = request.env.as_ref() {
        cmd.envs(env);
    }

    let mut child = cmd
        .spawn()
        .map_err(|error| format!("failed to spawn process: {error}"))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "failed to capture stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "failed to capture stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "failed to capture stderr".to_string())?;

    emit_reader(app.clone(), request.session_id.clone(), stdout);
    emit_reader(app.clone(), request.session_id.clone(), stderr);
    let app_clone = app.clone();
    emit_wait(app_clone, request.session_id.clone(), child);

    sessions.insert(
        request.session_id.clone(),
        Session {
            stdin: Some(stdin),
            child: None,
            cols: request.cols,
            rows: request.rows,
        },
    );

    Ok(response(
        request.session_id,
        "Terminal session started (piped stdio fallback)",
    )
    .to_value())
}

#[tauri::command(rename = "terminal:write")]
pub async fn terminal_write<R: Runtime>(
    app: AppHandle<R>,
    request: Value,
) -> Result<Value, String> {
    let request = WriteTerminalRequest::from_value(&request)?;
    validate_session_id(&request.session_id)?;
    let registry: State<'_, SessionRegistry> = app.state();
    let mut sessions = registry
        .lock()
        .map_err(|_| "terminal registry poisoned".to_string())?;
    let session = sessions
        .get_mut(&request.session_id)
        .ok_or_else(|| format!("session '{}' not found", request.session_id))?;
    session
        .stdin_mut()?
        .write_all(request.data.as_bytes())
        .map_err(|error| format!("write failed: {error}"))?;
    session
        .stdin_mut()?
        .flush()
        .map_err(|error| format!("flush failed: {error}"))?;
    Ok(response(request.session_id, "Input written").to_value())
}

#[tauri::command(rename = "terminal:resize")]
pub async fn terminal_resize<R: Runtime>(
    app: AppHandle<R>,
    request: Value,
) -> Result<Value, String> {
    let request = ResizeTerminalRequest::from_value(&request)?;
    validate_session_id(&request.session_id)?;
    validate_dimensions(request.cols, request.rows)?;
    let registry: State<'_, SessionRegistry> = app.state();
    let mut sessions = registry
        .lock()
        .map_err(|_| "terminal registry poisoned".to_string())?;
    let session = sessions
        .get_mut(&request.session_id)
        .ok_or_else(|| format!("session '{}' not found", request.session_id))?;
    session.cols = request.cols;
    session.rows = request.rows;
    let _ = app.emit(
        "terminal:resized",
        TerminalResizeEvent {
            session_id: request.session_id.clone(),
            cols: request.cols,
            rows: request.rows,
        }
        .to_value(),
    );
    Ok(response(request.session_id, "Resize recorded (piped stdio fallback)").to_value())
}

#[tauri::command(rename = "terminal:stop")]
pub async fn terminal_stop<R: Runtime>(app: AppHandle<R>, request: Value) -> Result<Value, String> {
    let request = StopTerminalRequest::from_value(&request)?;
    validate_session_id(&request.session_id)?;
    let registry: State<'_, SessionRegistry> = app.state();
    let mut sessions = registry
        .lock()
        .map_err(|_| "terminal registry poisoned".to_string())?;
    let mut session = sessions
        .remove(&request.session_id)
        .ok_or_else(|| format!("session '{}' not found", request.session_id))?;
    session.stdin.take();
    if let Some(child) = session.child.as_mut() {
        let _ = child.kill();
    }
    Ok(response(request.session_id, "Terminal session stopped").to_value())
}

#[tauri::command(rename = "terminal:capabilities")]
pub async fn terminal_capabilities() -> Value {
    TerminalCapabilities {
        protocol_version: TERMINAL_PROTOCOL_VERSION,
        pty: false,
        commands: TERMINAL_COMMANDS.to_vec(),
        events: TERMINAL_EVENTS.to_vec(),
    }
    .to_value()
}

pub fn init_terminal_state<R: Runtime>(app: &AppHandle<R>) {
    app.manage(SessionRegistry::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_session_id() {
        assert!(validate_session_id("valid-id_1").is_ok());
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("invalid id").is_err());
        assert!(validate_session_id(&"a".repeat(65)).is_err());
    }

    #[test]
    fn validates_startup_fail_closed() {
        assert!(validate_command("cmd").is_ok());
        assert!(validate_command("   ").is_err());
        assert!(validate_command("cmd\0").is_err());
        assert!(validate_args(&["arg1".into(), "relative/path".into()]).is_ok());
        assert!(validate_args(&["arg\0".into()]).is_err());
        assert!(validate_args(&["../etc/passwd".into()]).is_err());
        assert!(validate_args(&["$(id)".into()]).is_err());
        assert!(validate_args(&["${HOME}".into()]).is_err());
        assert!(validate_dimensions(1, 1).is_ok());
        assert!(validate_dimensions(500, 500).is_ok());
        assert!(validate_dimensions(0, 24).is_err());
        assert!(validate_dimensions(501, 24).is_err());
    }

    #[test]
    fn validates_environment_entries() {
        let request = StartTerminalRequest {
            session_id: "s1".into(),
            command: "cmd".into(),
            args: vec![],
            cwd: None,
            env: Some(HashMap::from([("TERM".into(), "xterm".into())])),
            cols: 80,
            rows: 24,
        };
        assert!(validate_start_request(&request).is_ok());

        let bad = StartTerminalRequest {
            env: Some(HashMap::from([("BAD=KEY".into(), "x".into())])),
            ..request
        };
        assert!(validate_start_request(&bad).is_err());
    }

    #[test]
    fn serializes_protocol_contract() {
        let capabilities = TerminalCapabilities {
            protocol_version: TERMINAL_PROTOCOL_VERSION,
            pty: false,
            commands: TERMINAL_COMMANDS.to_vec(),
            events: TERMINAL_EVENTS.to_vec(),
        };
        let json = capabilities.to_value();
        assert_eq!(json["protocolVersion"], "1.0.0");
        assert_eq!(json["pty"], false);
        assert!(json["commands"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("terminal:start")));

        let event = TerminalOutputEvent {
            session_id: "s1".into(),
            data: "hello\n".into(),
        };
        let json = event.to_value();
        assert_eq!(json["sessionId"], "s1");
        assert_eq!(json["data"], "hello\n");

        let response = response("s1", "ok");
        assert_eq!(response.to_value()["sessionId"], "s1");
    }

    #[test]
    fn deserializes_camel_case_start_request() {
        let json = r#"{
            "sessionId": "test-1",
            "command": "bash",
            "args": [],
            "cwd": "/tmp",
            "env": {"TERM": "xterm-256color"},
            "cols": 80,
            "rows": 24
        }"#;
        let request_value: Value = serde_json::from_str(json).unwrap();
        let request = StartTerminalRequest::from_value(&request_value).unwrap();
        assert_eq!(request.session_id, "test-1");
        assert_eq!(request.cols, 80);
        assert_eq!(request.rows, 24);
    }
}
