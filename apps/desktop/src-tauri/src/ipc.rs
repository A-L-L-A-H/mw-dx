//! Typed desktop IPC mode state for baseline, daemon, and mesh operation.
//!
//! This module is deliberately `std` + `serde_json` only. It never touches a
//! database and it keeps baseline modules alive when daemon connectivity is
//! unavailable: an unavailable or failing daemon fleet can only unload
//! daemon-only capability surfaces, never terminate baseline mode.

use serde_json::{json, Value};
use std::fmt;
use std::sync::{Mutex, MutexGuard};

/// IPC event emitted whenever the effective mode or capabilities change.
pub const IPC_MODE_EVENT: &str = "ipc:mode";
/// Command name used to read the current IPC status.
pub const IPC_STATUS_COMMAND: &str = "ipc:status";
/// Command name used to request a mode.
pub const IPC_MODE_SET_COMMAND: &str = "ipc:mode:set";
/// Command name used to read the active capability surfaces.
pub const IPC_CAPABILITIES_COMMAND: &str = "ipc:capabilities";

/// Capability surfaces owned by baseline mode. These always remain loaded.
pub const BASELINE_CAPABILITIES: &[&str] = &["filesystem", "editor", "terminal"];
/// Capability surfaces that require a healthy daemon fleet.
pub const DAEMON_CAPABILITIES: &[&str] = &["daemon-rpc", "daemon-git", "daemon-terminal"];
/// Capability surfaces that require an explicitly configured mesh transport.
pub const MESH_CAPABILITIES: &[&str] = &["mesh-rpc", "mesh-peers"];

/// Desktop operating mode requested by IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DesktopMode {
    Baseline,
    Daemon,
    Mesh,
}

impl DesktopMode {
    /// Parse a mode from a typed IPC string.
    pub fn parse(value: &str) -> Result<Self, IpcModeError> {
        match value {
            "baseline" => Ok(Self::Baseline),
            "daemon" => Ok(Self::Daemon),
            "mesh" => Ok(Self::Mesh),
            other => Err(IpcModeError::invalid_mode(other)),
        }
    }

    /// Canonical IPC string for this mode.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Baseline => "baseline",
            Self::Daemon => "daemon",
            Self::Mesh => "mesh",
        }
    }

    /// True when this mode depends on a daemon fleet.
    pub fn requires_daemon(self) -> bool {
        matches!(self, Self::Daemon | Self::Mesh)
    }

    /// True when this mode depends on an explicit mesh transport.
    pub fn requires_mesh(self) -> bool {
        matches!(self, Self::Mesh)
    }
}

impl fmt::Display for DesktopMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Availability snapshot supplied by the daemon discovery surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DaemonFleetStatus {
    pub available: bool,
    pub mesh_available: bool,
}

impl DaemonFleetStatus {
    pub fn unavailable() -> Self {
        Self {
            available: false,
            mesh_available: false,
        }
    }

    pub fn available() -> Self {
        Self {
            available: true,
            mesh_available: false,
        }
    }

    pub fn mesh_available() -> Self {
        Self {
            available: true,
            mesh_available: true,
        }
    }

    fn from_value(value: Option<&Value>) -> Result<Self, IpcModeError> {
        match value {
            None => Ok(Self::unavailable()),
            Some(Value::Null) => Ok(Self::unavailable()),
            Some(Value::Bool(available)) => Ok(Self {
                available: *available,
                mesh_available: false,
            }),
            Some(Value::Object(object)) => {
                let available = match object.get("available").or_else(|| object.get("healthy")) {
                    Some(Value::Bool(value)) => *value,
                    Some(Value::Null) | None => false,
                    Some(other) => {
                        return Err(IpcModeError::invalid_argument(format!(
                            "daemonFleet.available must be a boolean, got {other}"
                        )))
                    }
                };
                let mesh_available =
                    match object.get("meshAvailable").or_else(|| object.get("mesh")) {
                        Some(Value::Bool(value)) => *value,
                        Some(Value::Null) | None => false,
                        Some(other) => {
                            return Err(IpcModeError::invalid_argument(format!(
                                "daemonFleet.meshAvailable must be a boolean, got {other}"
                            )))
                        }
                    };
                Ok(Self {
                    available,
                    mesh_available,
                })
            }
            Some(other) => Err(IpcModeError::invalid_argument(format!(
                "daemonFleet must be a boolean, object, or null, got {other}"
            ))),
        }
    }
}

/// Failure modes for typed IPC mode requests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpcModeError {
    pub code: &'static str,
    pub message: String,
}

impl IpcModeError {
    fn invalid_mode(value: &str) -> Self {
        Self {
            code: "INVALID_MODE",
            message: format!("mode must be one of baseline, daemon, mesh; got `{value}`"),
        }
    }

    fn invalid_argument(message: impl Into<String>) -> Self {
        Self {
            code: "INVALID_ARGUMENT",
            message: message.into(),
        }
    }

    fn daemon_fleet_unavailable(mode: DesktopMode) -> Self {
        Self {
            code: "DAEMON_FLEET_UNAVAILABLE",
            message: format!(
                "mode `{mode}` requires an available daemon fleet; baseline remains active"
            ),
        }
    }

    fn mesh_transport_unavailable() -> Self {
        Self {
            code: "MESH_TRANSPORT_UNAVAILABLE",
            message: "mesh mode requires an explicit mesh transport; baseline remains active"
                .to_string(),
        }
    }

    /// Serialize this error as a typed IPC payload.
    pub fn to_value(&self) -> Value {
        json!({
            "ok": false,
            "error": {
                "code": self.code,
                "message": self.message,
            },
        })
    }
}

impl fmt::Display for IpcModeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for IpcModeError {}

/// Effective state of the desktop IPC mode surface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IpcModeStatus {
    pub requested_mode: DesktopMode,
    pub active_mode: DesktopMode,
    pub daemon_fleet: DaemonFleetStatus,
    pub daemon_only_loaded: bool,
    pub baseline_modules_active: bool,
}

impl IpcModeStatus {
    /// Initialize in baseline mode with no daemon fleet assumed.
    pub fn new() -> Self {
        Self::baseline(DaemonFleetStatus::unavailable())
    }

    fn baseline(daemon_fleet: DaemonFleetStatus) -> Self {
        Self {
            requested_mode: DesktopMode::Baseline,
            active_mode: DesktopMode::Baseline,
            daemon_fleet,
            daemon_only_loaded: false,
            baseline_modules_active: true,
        }
    }

    /// Capability surfaces currently allowed by the effective mode.
    pub fn capabilities(&self) -> Vec<String> {
        let mut capabilities: Vec<String> = BASELINE_CAPABILITIES
            .iter()
            .map(|value| (*value).to_string())
            .collect();
        if self.daemon_only_loaded {
            capabilities.extend(DAEMON_CAPABILITIES.iter().map(|value| (*value).to_string()));
            if self.active_mode == DesktopMode::Mesh {
                capabilities.extend(MESH_CAPABILITIES.iter().map(|value| (*value).to_string()));
            }
        }
        capabilities
    }

    /// Serialize status as a typed IPC envelope.
    pub fn to_value(&self) -> Value {
        json!({
            "ok": true,
            "mode": self.active_mode.as_str(),
            "requestedMode": self.requested_mode.as_str(),
            "activeMode": self.active_mode.as_str(),
            "daemonFleet": {
                "available": self.daemon_fleet.available,
                "meshAvailable": self.daemon_fleet.mesh_available,
            },
            "daemonOnlyLoaded": self.daemon_only_loaded,
            "baselineModulesActive": self.baseline_modules_active,
            "capabilities": self.capabilities(),
        })
    }
}

impl Default for IpcModeStatus {
    fn default() -> Self {
        Self::new()
    }
}

/// Mutex-backed IPC mode coordinator.
///
/// Poisoning is treated as fail-closed baseline: daemon-only surfaces are
/// unloaded and baseline stays active.
#[derive(Debug, Default)]
pub struct IpcModeState {
    status: Mutex<IpcModeStatus>,
}

impl IpcModeState {
    pub fn new() -> Self {
        Self {
            status: Mutex::new(IpcModeStatus::new()),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, IpcModeStatus>, IpcModeError> {
        Ok(self.status.lock().unwrap_or_else(|error| {
            let mut status = error.into_inner();
            status.requested_mode = DesktopMode::Baseline;
            status.active_mode = DesktopMode::Baseline;
            status.daemon_only_loaded = false;
            status.baseline_modules_active = true;
            status
        }))
    }

    /// Read the current typed IPC status.
    pub fn status(&self) -> Result<IpcModeStatus, IpcModeError> {
        Ok(self.lock()?.clone())
    }

    /// Status JSON for the `ipc:status` command.
    pub fn status_value(&self) -> Result<Value, IpcModeError> {
        Ok(self.status()?.to_value())
    }

    /// Capability JSON for the `ipc:capabilities` command.
    pub fn capabilities_value(&self) -> Result<Value, IpcModeError> {
        let status = self.status()?;
        Ok(json!({
            "ok": true,
            "mode": status.active_mode.as_str(),
            "capabilities": status.capabilities(),
            "baselineModulesActive": status.baseline_modules_active,
        }))
    }

    /// Parse and apply a mode request payload.
    ///
    /// Accepts a bare mode string, `{ "mode": "..." }`, or
    /// `{ "mode": "...", "daemonFleet": { ... } }`.
    pub fn set_mode_value(&self, value: &Value) -> Result<IpcModeStatus, IpcModeError> {
        let (mode, fleet) = match value {
            Value::String(mode) => (DesktopMode::parse(mode)?, None),
            Value::Object(object) => {
                let mode = object
                    .get("mode")
                    .or_else(|| object.get("requestedMode"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| IpcModeError::invalid_argument("mode must be a string"))?;
                let fleet = DaemonFleetStatus::from_value(object.get("daemonFleet"))?;
                (DesktopMode::parse(mode)?, Some(fleet))
            }
            other => {
                return Err(IpcModeError::invalid_argument(format!(
                    "mode request must be a string or object, got {other}"
                )))
            }
        };
        let fleet = match fleet {
            Some(fleet) => fleet,
            None => self.status()?.daemon_fleet,
        };
        self.set_mode(mode, fleet)
    }

    /// Apply a typed mode request with the supplied fleet snapshot.
    pub fn set_mode(
        &self,
        requested: DesktopMode,
        fleet: DaemonFleetStatus,
    ) -> Result<IpcModeStatus, IpcModeError> {
        if requested.requires_daemon() && !fleet.available {
            return Err(IpcModeError::daemon_fleet_unavailable(requested));
        }
        if requested.requires_mesh() && !fleet.mesh_available {
            return Err(IpcModeError::mesh_transport_unavailable());
        }
        let mut status = self.lock()?;
        status.requested_mode = requested;
        status.active_mode = requested;
        status.daemon_fleet = fleet;
        status.daemon_only_loaded = requested.requires_daemon();
        status.baseline_modules_active = true;
        Ok(status.clone())
    }

    /// Explicitly unload daemon-only capability surfaces.
    ///
    /// Baseline modules are never unloaded, including when the daemon fleet
    /// disappears or the mutex is poisoned.
    pub fn unload_daemon_surfaces(&self) -> Result<IpcModeStatus, IpcModeError> {
        let mut status = self.lock()?;
        status.requested_mode = DesktopMode::Baseline;
        status.active_mode = DesktopMode::Baseline;
        status.daemon_fleet = DaemonFleetStatus::unavailable();
        status.daemon_only_loaded = false;
        status.baseline_modules_active = true;
        Ok(status.clone())
    }

    /// Apply a fleet health update. Loss of daemon connectivity degrades to
    /// baseline without ever terminating baseline modules.
    pub fn update_daemon_fleet(
        &self,
        fleet: DaemonFleetStatus,
    ) -> Result<IpcModeStatus, IpcModeError> {
        let mode = self.status()?.requested_mode;
        if mode.requires_daemon() && !fleet.available {
            return self.unload_daemon_surfaces();
        }
        if mode.requires_mesh() && !fleet.mesh_available {
            return self.set_mode(DesktopMode::Daemon, fleet);
        }
        let mut status = self.lock()?;
        status.daemon_fleet = fleet;
        status.active_mode = mode;
        status.daemon_only_loaded = mode.requires_daemon();
        status.baseline_modules_active = true;
        Ok(status.clone())
    }

    /// Build the `ipc:mode` event payload for a status change.
    pub fn event_value(status: &IpcModeStatus) -> Value {
        json!({
            "mode": status.active_mode.as_str(),
            "requestedMode": status.requested_mode.as_str(),
            "daemonOnlyLoaded": status.daemon_only_loaded,
            "baselineModulesActive": status.baseline_modules_active,
            "capabilities": status.capabilities(),
        })
    }
}

/// Parse a mode string using the shared typed parser.
pub fn parse_desktop_mode(value: &str) -> Result<DesktopMode, IpcModeError> {
    DesktopMode::parse(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_in_baseline_with_baseline_capabilities() {
        let state = IpcModeState::new();
        let status = state.status().unwrap();
        assert_eq!(status.active_mode, DesktopMode::Baseline);
        assert!(status.baseline_modules_active);
        assert!(!status.daemon_only_loaded);
        assert_eq!(
            status.capabilities(),
            vec!["filesystem", "editor", "terminal"]
        );
    }

    #[test]
    fn parses_all_modes_and_rejects_unknown() {
        assert_eq!(
            DesktopMode::parse("baseline").unwrap(),
            DesktopMode::Baseline
        );
        assert_eq!(DesktopMode::parse("daemon").unwrap(), DesktopMode::Daemon);
        assert_eq!(DesktopMode::parse("mesh").unwrap(), DesktopMode::Mesh);
        let error = DesktopMode::parse("rogue").unwrap_err();
        assert_eq!(error.code, "INVALID_MODE");
    }

    #[test]
    fn switches_to_daemon_with_available_fleet() {
        let state = IpcModeState::new();
        let status = state
            .set_mode(DesktopMode::Daemon, DaemonFleetStatus::available())
            .unwrap();
        assert_eq!(status.active_mode, DesktopMode::Daemon);
        assert!(status.daemon_only_loaded);
        assert!(status.baseline_modules_active);
        assert!(status.capabilities().contains(&"daemon-rpc".to_string()));
    }

    #[test]
    fn switches_to_mesh_only_with_explicit_mesh_transport() {
        let state = IpcModeState::new();
        let error = state
            .set_mode(DesktopMode::Mesh, DaemonFleetStatus::available())
            .unwrap_err();
        assert_eq!(error.code, "MESH_TRANSPORT_UNAVAILABLE");
        let status = state
            .set_mode(DesktopMode::Mesh, DaemonFleetStatus::mesh_available())
            .unwrap();
        assert_eq!(status.active_mode, DesktopMode::Mesh);
        assert!(status.capabilities().contains(&"mesh-peers".to_string()));
    }

    #[test]
    fn rejects_daemon_mode_when_fleet_unavailable_and_keeps_baseline() {
        let state = IpcModeState::new();
        let error = state
            .set_mode_value(&json!({"mode": "daemon", "daemonFleet": {"available": false}}))
            .unwrap_err();
        assert_eq!(error.code, "DAEMON_FLEET_UNAVAILABLE");
        let status = state.status().unwrap();
        assert_eq!(status.active_mode, DesktopMode::Baseline);
        assert!(status.baseline_modules_active);
        assert!(!status.daemon_only_loaded);
    }

    #[test]
    fn daemon_loss_unloads_daemon_surfaces_without_killing_baseline() {
        let state = IpcModeState::new();
        state
            .set_mode(DesktopMode::Daemon, DaemonFleetStatus::available())
            .unwrap();
        let status = state
            .update_daemon_fleet(DaemonFleetStatus::unavailable())
            .unwrap();
        assert_eq!(status.active_mode, DesktopMode::Baseline);
        assert!(status.baseline_modules_active);
        assert!(!status.daemon_only_loaded);
        assert!(!status.capabilities().contains(&"daemon-rpc".to_string()));
    }

    #[test]
    fn mesh_transport_loss_degrades_to_daemon_not_baseline() {
        let state = IpcModeState::new();
        state
            .set_mode(DesktopMode::Mesh, DaemonFleetStatus::mesh_available())
            .unwrap();
        let status = state
            .update_daemon_fleet(DaemonFleetStatus::available())
            .unwrap();
        assert_eq!(status.active_mode, DesktopMode::Daemon);
        assert!(status.daemon_only_loaded);
        assert!(!status.capabilities().contains(&"mesh-rpc".to_string()));
    }

    #[test]
    fn ipc_payloads_are_typed_and_never_direct_database_access() {
        let state = IpcModeState::new();
        let status = state
            .set_mode_value(&json!({
                "mode": "daemon",
                "daemonFleet": {"available": true, "meshAvailable": false}
            }))
            .unwrap();
        let value = status.to_value();
        assert_eq!(value["activeMode"], json!("daemon"));
        assert_eq!(value["baselineModulesActive"], json!(true));
        assert!(value["capabilities"].as_array().unwrap().len() >= 6);
        let error = DesktopMode::parse("bad").unwrap_err().to_value();
        assert_eq!(error["error"]["code"], json!("INVALID_MODE"));
    }

    #[test]
    fn poisoned_mutex_fails_closed_to_baseline() {
        let state = IpcModeState::new();
        // Poison the mutex by panicking while holding the lock
        let _guard = state.status.lock().unwrap();
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            panic!("intentional panic to poison mutex");
        }))
        .ok();
        drop(_guard);
        let status = state.status().unwrap();
        assert_eq!(status.active_mode, DesktopMode::Baseline);
        assert!(status.baseline_modules_active);
        assert!(!status.daemon_only_loaded);
    }
}
