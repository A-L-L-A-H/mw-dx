//! Moonwitness Tauri updater publisher bridge.
//!
//! Daemon-mode helper that validates signed updater artifacts before exposing
//! them to the Tauri updater plugin. Uses `serde_json` only so it can compile
//! inside the desktop crate without adding a new direct dependency.

use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub const UPDATER_PROTOCOL_VERSION: &str = "1.0.0";
pub const UPDATER_COMMANDS: [&str; 3] = [
    "updater:manifest",
    "updater:publish",
    "updater:capabilities",
];
pub const UPDATER_EVENTS: [&str; 2] = ["updater:published", "updater:rejected"];
const PLATFORMS: [&str; 4] = [
    "windows-x86_64",
    "linux-x86_64",
    "darwin-aarch64",
    "darwin-x86_64",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdaterArtifact {
    pub platform: String,
    pub url: String,
    pub signature: String,
}

fn is_semver(value: &str) -> bool {
    let core = value.strip_prefix('v').unwrap_or(value);
    let mut parts = core.split('.');
    let major = parts.next().unwrap_or_default();
    let minor = parts.next().unwrap_or_default();
    let patch = parts.next().unwrap_or_default();
    if parts.next().is_some() || [major, minor, patch].iter().any(|part| part.is_empty()) {
        return false;
    }
    [major, minor, patch]
        .iter()
        .all(|part| part.chars().all(|ch| ch.is_ascii_digit()))
}

fn validate_artifact_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.starts_with("https://") {
        let remainder = &trimmed["https://".len()..];
        return if remainder.split('/').next().unwrap_or_default().is_empty() {
            Err(format!("updater artifact URL is missing a host: '{url}'"))
        } else {
            Ok(())
        };
    }
    if trimmed == "http://127.0.0.1" || trimmed.starts_with("http://127.0.0.1:") {
        return Ok(());
    }
    Err(format!(
        "updater artifact URL must use https:// (or local loopback): '{url}'"
    ))
}

fn validate_signature(signature: &str) -> Result<(), String> {
    let trimmed = signature.trim();
    if trimmed.is_empty() {
        return Err("updater artifact signature must not be empty".to_string());
    }
    // Minisign detached signatures decode to a comment line plus a base64 payload.
    let payload = trimmed.lines().nth(1).unwrap_or_default();
    if !payload.starts_with("RW") || payload.len() < 6 {
        return Err("updater artifact signature is not a detached minisign envelope".to_string());
    }
    Ok(())
}

pub fn build_updater_manifest(
    version: &str,
    notes: &str,
    pub_date: &str,
    artifacts: &[UpdaterArtifact],
) -> Result<Value, String> {
    let normalized_version = version.trim();
    if !is_semver(normalized_version) {
        return Err(format!(
            "invalid semantic version for Tauri updater: '{version}'"
        ));
    }
    let version = normalized_version
        .strip_prefix('v')
        .unwrap_or(normalized_version);
    if notes.trim().is_empty() {
        return Err("updater release notes must not be empty".to_string());
    }
    if pub_date.trim().is_empty() || !pub_date.ends_with('Z') || pub_date.len() < 20 {
        return Err(format!("invalid pubDate ISO timestamp: '{pub_date}'"));
    }
    if chrono_like_parse_failure(pub_date) {
        return Err(format!("invalid pubDate ISO timestamp: '{pub_date}'"));
    }
    if artifacts.is_empty() {
        return Err("updater manifest requires at least one signed platform artifact".to_string());
    }
    let allowed: HashSet<&str> = PLATFORMS.iter().copied().collect();
    let mut seen = HashSet::new();
    let mut platforms = Map::new();
    for artifact in artifacts {
        if !allowed.contains(artifact.platform.as_str()) {
            return Err(format!(
                "unsupported updater platform: '{}'",
                artifact.platform
            ));
        }
        if !seen.insert(artifact.platform.as_str()) {
            return Err(format!(
                "duplicate updater platform: '{}'",
                artifact.platform
            ));
        }
        validate_artifact_url(&artifact.url)?;
        validate_signature(&artifact.signature)?;
        platforms.insert(
            artifact.platform.clone(),
            json!({
                "url": artifact.url.trim(),
                "signature": artifact.signature.trim(),
            }),
        );
    }
    Ok(json!({
        "version": version,
        "notes": notes.trim(),
        "pub_date": pub_date.trim(),
        "platforms": platforms,
    }))
}

fn chrono_like_parse_failure(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() < 20 || &bytes[4..5] != b"-" || &bytes[7..8] != b"-" || &bytes[10..11] != b"T" {
        return true;
    }
    if &bytes[13..14] != b":" || &bytes[16..17] != b":" {
        return true;
    }
    bytes[..4]
        .iter()
        .chain(&bytes[5..7])
        .chain(&bytes[8..10])
        .chain(&bytes[11..13])
        .chain(&bytes[14..16])
        .chain(&bytes[17..19])
        .all(|b| b.is_ascii_digit())
        == false
}

pub fn capabilities() -> Value {
    json!({
        "protocolVersion": UPDATER_PROTOCOL_VERSION,
        "commands": UPDATER_COMMANDS,
        "events": UPDATER_EVENTS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn artifact(platform: &str) -> UpdaterArtifact {
        UpdaterArtifact {
            platform: platform.to_string(),
            url: "https://updates.example.test/mw-dx.tar.gz".to_string(),
            signature: "untrusted comment: minisign\nRWAAAAAAAAAAAAAAAAAAAAAAAA".to_string(),
        }
    }

    #[test]
    fn builds_signed_manifest() {
        let manifest = build_updater_manifest(
            "v1.2.3",
            "  signed release  ",
            "2026-12-05T00:00:00Z",
            &[artifact("windows-x86_64")],
        )
        .expect("manifest");
        assert_eq!(manifest["version"], "1.2.3");
        assert_eq!(manifest["notes"], "signed release");
        assert_eq!(
            manifest["platforms"]["windows-x86_64"]["signature"]
                .as_str()
                .unwrap()
                .starts_with("untrusted comment"),
            true
        );
    }

    #[test]
    fn rejects_unsigned_or_bad_input() {
        let mut unsigned = artifact("linux-x86_64");
        unsigned.signature.clear();
        assert!(build_updater_manifest("1.0.0", "n", "2026-12-05T00:00:00Z", &[unsigned]).is_err());
        assert!(build_updater_manifest(
            "nope",
            "n",
            "2026-12-05T00:00:00Z",
            &[artifact("linux-x86_64")]
        )
        .is_err());
        assert!(
            build_updater_manifest("1.0.0", "n", "yesterday", &[artifact("linux-x86_64")]).is_err()
        );
        let mut insecure = artifact("linux-x86_64");
        insecure.url = "http://evil.example/mw-dx.tar.gz".to_string();
        assert!(build_updater_manifest("1.0.0", "n", "2026-12-05T00:00:00Z", &[insecure]).is_err());
    }

    #[test]
    fn rejects_duplicate_and_unknown_platforms() {
        assert!(build_updater_manifest(
            "1.0.0",
            "n",
            "2026-12-05T00:00:00Z",
            &[artifact("linux-x86_64"), artifact("linux-x86_64")],
        )
        .is_err());
        assert!(build_updater_manifest(
            "1.0.0",
            "n",
            "2026-12-05T00:00:00Z",
            &[artifact("unknown")],
        )
        .is_err());
    }
}
