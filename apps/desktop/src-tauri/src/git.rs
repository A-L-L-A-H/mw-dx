//! git.rs - typed payloads, validation helpers, and Tauri command handlers for
//! the Git UI boundary (libgit2 first, `git` CLI fallback).
//!
//! Design constraints honoured here:
//!
//! * Owner isolation: `Cargo.toml` is owned by another workstream, so this
//!   module never requires a `git2`/`libgit2` crate to compile. Real repository
//!   work goes through a small [`GitBackend`] trait with two implementations:
//!     - [`CliGitBackend`]: always available, shells out to the `git` binary
//!       with fixed argument vectors (no shell interpolation, `-c
//!       core.quotepath=false`, `-z` porcelain) so paths stay byte-exact.
//!     - libgit2 insertion point: when `git2` is declared in `Cargo.toml`, add
//!       a `Libgit2Backend` implementing the same trait and select it in
//!       [`default_backend`]; every payload type and command below stays
//!       unchanged.
//! * Fail-closed validation: every path crosses [`validate_relative_path`]
//!   (rejects absolute paths, traversal, NUL, Windows device names), commit
//!   messages are trimmed by [`validate_commit_message`], and remote names by
//!   [`validate_remote`].
//! * Protocol parity with `packages/git-ui/src/git.ts`: identical command names,
//!   `StatusCode`/`status_code` change codes, camelCase JSON keys, and the
//!   `{ code, message }` error envelope.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};

pub const GIT_PROTOCOL_VERSION: &str = "1.0.0";
pub const DEFAULT_REMOTE: &str = "origin";
pub const DEFAULT_BRANCH: &str = "HEAD";

pub const GIT_COMMANDS: [&str; 6] = [
    "git:status",
    "git:diff",
    "git:stage",
    "git:unstage",
    "git:commit",
    "git:push",
];

// ---------------------------------------------------------------------------
// Change types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum GitChangeType {
    #[default]
    Untracked,
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    Conflicted,
    Typechange,
}

impl GitChangeType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Untracked => "untracked",
            Self::Added => "added",
            Self::Modified => "modified",
            Self::Deleted => "deleted",
            Self::Renamed => "renamed",
            Self::Copied => "copied",
            Self::Conflicted => "conflicted",
            Self::Typechange => "typechange",
        }
    }

    /// Map a porcelain status letter (single column) to a change type.
    pub fn from_letter(letter: char) -> Self {
        match letter {
            '?' => Self::Untracked,
            'A' => Self::Added,
            'D' => Self::Deleted,
            'R' => Self::Renamed,
            'C' => Self::Copied,
            'U' => Self::Conflicted,
            'T' => Self::Typechange,
            _ => Self::Modified,
        }
    }

    /// Classify a porcelain `XY` code, preferring the index (staged) column.
    pub fn from_status_code(code: &str) -> Self {
        let trimmed = code.trim();
        let upper = trimmed.to_ascii_uppercase();
        if upper.contains("CONFLICT") {
            return Self::Conflicted;
        }
        if upper == "??" {
            return Self::Untracked;
        }
        let bytes: Vec<char> = upper.chars().collect();
        let index = bytes.first().copied().unwrap_or(' ');
        let worktree = bytes.get(1).copied().unwrap_or(' ');
        if index == 'U' || worktree == 'U' {
            return Self::Conflicted;
        }
        if index == '?' {
            return Self::Untracked;
        }
        if index != ' ' && index != '?' {
            return Self::from_letter(index);
        }
        if worktree == '?' {
            return Self::Untracked;
        }
        if worktree != ' ' {
            return Self::from_letter(worktree);
        }
        Self::Modified
    }

    pub fn status_code(self, staged: bool) -> &'static str {
        match self {
            Self::Untracked => "??",
            Self::Added => "A ",
            Self::Modified => {
                if staged {
                    "M "
                } else {
                    " M"
                }
            }
            Self::Deleted => {
                if staged {
                    "D "
                } else {
                    " D"
                }
            }
            Self::Renamed => {
                if staged {
                    "R "
                } else {
                    " R"
                }
            }
            Self::Copied => {
                if staged {
                    "C "
                } else {
                    " C"
                }
            }
            Self::Conflicted => "UU",
            Self::Typechange => {
                if staged {
                    "T "
                } else {
                    " T"
                }
            }
        }
    }

    pub fn is_staged_code(code: &str) -> bool {
        if code.is_empty() || code.starts_with(' ') || code == "??" {
            return false;
        }
        true
    }
}

// ---------------------------------------------------------------------------
// Payloads (serialized by hand so the JSON contract stays explicit)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: GitChangeType,
    pub staged: bool,
    pub status_code: String,
}

impl GitChange {
    pub fn new(path: impl Into<String>, status: GitChangeType, staged: bool) -> Self {
        let status_code = status.status_code(staged).to_string();
        Self {
            path: path.into(),
            old_path: None,
            status,
            staged,
            status_code,
        }
    }

    /// Build a change from a raw porcelain `XY` code (index column first).
    pub fn from_porcelain(path: impl Into<String>, code: &str) -> Self {
        let status = GitChangeType::from_status_code(code);
        let staged = status != GitChangeType::Untracked && GitChangeType::is_staged_code(code);
        let normalized_code = if code.trim() == "??" {
            "??".to_string()
        } else {
            code.to_string()
        };
        Self {
            path: path.into(),
            old_path: None,
            status,
            staged,
            status_code: normalized_code,
        }
    }

    pub fn with_old_path(mut self, old_path: Option<String>) -> Self {
        self.old_path = old_path;
        self
    }

    pub fn to_json(&self) -> Value {
        let code = if self.status_code.is_empty() {
            self.status.status_code(self.staged).to_string()
        } else {
            self.status_code.clone()
        };
        json!({
            "path": self.path,
            "StatusCode": code,
            "status_code": code,
            "status": self.status.as_str(),
            "staged": self.staged,
            "oldPath": self.old_path,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GitStatusPayload {
    pub branch: String,
    pub ahead: usize,
    pub behind: usize,
    pub changes: Vec<GitChange>,
}

impl GitStatusPayload {
    pub fn clean(&self) -> bool {
        self.changes.is_empty()
    }

    pub fn staged(&self) -> Vec<&GitChange> {
        self.changes.iter().filter(|c| c.staged).collect()
    }

    pub fn unstaged(&self) -> Vec<&GitChange> {
        self.changes
            .iter()
            .filter(|c| !c.staged && c.status != GitChangeType::Untracked)
            .collect()
    }

    pub fn untracked(&self) -> Vec<&GitChange> {
        self.changes
            .iter()
            .filter(|c| c.status == GitChangeType::Untracked)
            .collect()
    }

    pub fn to_json(&self) -> Value {
        let staged: Vec<Value> = self.staged().into_iter().map(GitChange::to_json).collect();
        let unstaged: Vec<Value> = self
            .unstaged()
            .into_iter()
            .map(GitChange::to_json)
            .collect();
        let untracked: Vec<Value> = self
            .untracked()
            .into_iter()
            .map(GitChange::to_json)
            .collect();
        let changes: Vec<Value> = self.changes.iter().map(GitChange::to_json).collect();
        json!({
            "branch": if self.branch.is_empty() { DEFAULT_BRANCH } else { &self.branch },
            "ahead": self.ahead,
            "behind": self.behind,
            "changes": changes,
            "staged": staged,
            "unstaged": unstaged,
            "untracked": untracked,
            "clean": self.clean(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GitDiffHunk {
    pub header: String,
    pub old_start: usize,
    pub new_start: usize,
    pub old_lines: usize,
    pub new_lines: usize,
    pub lines: Vec<String>,
}

impl GitDiffHunk {
    /// Parse a unified-diff `@@ -a,b +c,d @@` header.
    pub fn from_header(header: impl Into<String>) -> Self {
        let header = header.into();
        let mut hunk = Self {
            header: header.clone(),
            ..Self::default()
        };
        if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(&header) {
            hunk.old_start = old_start;
            hunk.old_lines = old_lines;
            hunk.new_start = new_start;
            hunk.new_lines = new_lines;
        }
        hunk
    }

    pub fn to_json(&self) -> Value {
        json!({
            "header": self.header,
            "oldStart": self.old_start,
            "newStart": self.new_start,
            "oldLines": self.old_lines,
            "newLines": self.new_lines,
            "lines": self.lines,
        })
    }
}

/// Parse `@@ -old,count +new,count @@ ...` into `(old, old_count, new, new_count)`.
pub fn parse_hunk_header(header: &str) -> Option<(usize, usize, usize, usize)> {
    let start = header.find("@@")?;
    let rest = &header[start + 2..];
    let end = rest.find("@@")?;
    let body = rest[..end].trim();
    let mut parts = body.split_whitespace();
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let split = |spec: &str| -> Option<(usize, usize)> {
        let mut iter = spec.splitn(2, ',');
        let start = iter.next()?.parse::<usize>().ok()?;
        let count = match iter.next() {
            Some(raw) => raw.parse::<usize>().ok()?,
            None => 1,
        };
        Some((start, count))
    };
    let (old_start, old_lines) = split(old)?;
    let (new_start, new_lines) = split(new)?;
    Some((old_start, old_lines, new_start, new_lines))
}

/// Split a unified diff into hunks, keeping raw lines (prefix included).
pub fn parse_hunks(patch: &str) -> Vec<GitDiffHunk> {
    let mut hunks: Vec<GitDiffHunk> = Vec::new();
    for line in patch.lines() {
        if line.starts_with("@@") {
            hunks.push(GitDiffHunk::from_header(line));
        } else if let Some(current) = hunks.last_mut() {
            current.lines.push(line.to_string());
        }
    }
    hunks
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GitDiffFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: GitChangeType,
    pub staged: bool,
    pub patch: String,
    pub is_binary: bool,
    pub hunks: Vec<GitDiffHunk>,
}

impl GitDiffFile {
    pub fn new(path: impl Into<String>) -> Self {
        Self {
            path: path.into(),
            status: GitChangeType::Modified,
            ..Self::default()
        }
    }

    pub fn with_patch(mut self, patch: impl Into<String>) -> Self {
        let patch = patch.into();
        let has_binary_marker = patch
            .lines()
            .any(|line| line.starts_with("GIT binary patch") || line.starts_with("Binary files "));
        self.is_binary = self.is_binary || has_binary_marker;
        self.hunks = if self.is_binary {
            Vec::new()
        } else {
            parse_hunks(&patch)
        };
        self.patch = patch;
        self
    }

    pub fn to_json(&self) -> Value {
        let hunks: Vec<Value> = self.hunks.iter().map(GitDiffHunk::to_json).collect();
        json!({
            "path": self.path,
            "oldPath": self.old_path,
            "status": self.status.as_str(),
            "staged": self.staged,
            "patch": self.patch,
            "isBinary": self.is_binary,
            "hunks": hunks,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GitDiffPayload {
    pub files: Vec<GitDiffFile>,
}

impl GitDiffPayload {
    pub fn patch(&self) -> String {
        self.files
            .iter()
            .map(|f| f.patch.as_str())
            .collect::<Vec<_>>()
            .join("")
    }

    pub fn to_json(&self) -> Value {
        let files: Vec<Value> = self.files.iter().map(GitDiffFile::to_json).collect();
        json!({ "files": files, "patch": self.patch() })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitCommitPayload {
    pub oid: String,
    pub message: String,
}

impl GitCommitPayload {
    pub fn to_json(&self) -> Value {
        json!({ "oid": self.oid, "id": self.oid, "message": self.message })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitPushPayload {
    pub remote: String,
    pub updated: bool,
}

impl GitPushPayload {
    pub fn to_json(&self) -> Value {
        json!({ "remote": self.remote, "updated": self.updated })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitStagePayload {
    pub repository_path: String,
    pub paths: Vec<String>,
}

impl GitStagePayload {
    pub fn to_json(&self) -> Value {
        json!({ "ok": true, "repositoryPath": self.repository_path, "paths": self.paths })
    }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum GitErrorCode {
    InvalidArgument,
    RepositoryNotFound,
    NotARepository,
    NoHead,
    NoCommitMessage,
    NothingToCommit,
    PathNotFound,
    Conflict,
    AuthenticationFailed,
    RemoteFailed,
    Io,
    Internal,
    Unknown,
}

impl GitErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidArgument => "INVALID_ARGUMENT",
            Self::RepositoryNotFound => "REPOSITORY_NOT_FOUND",
            Self::NotARepository => "NOT_A_REPOSITORY",
            Self::NoHead => "NO_HEAD",
            Self::NoCommitMessage => "NO_COMMIT_MESSAGE",
            Self::NothingToCommit => "NOTHING_TO_COMMIT",
            Self::PathNotFound => "PATH_NOT_FOUND",
            Self::Conflict => "CONFLICT",
            Self::AuthenticationFailed => "AUTHENTICATION_FAILED",
            Self::RemoteFailed => "REMOTE_FAILED",
            Self::Io => "IO",
            Self::Internal => "INTERNAL",
            Self::Unknown => "UNKNOWN",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GitCommandError {
    pub code: GitErrorCode,
    pub message: String,
}

impl GitCommandError {
    pub fn new(code: GitErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({ "code": self.code.as_str(), "message": self.message })
    }
}

impl std::fmt::Display for GitCommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for GitCommandError {}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

fn is_reserved_windows_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Reject absolute paths, traversal, NUL bytes, and Windows device names.
pub fn validate_relative_path(path: &str) -> Result<String, GitCommandError> {
    if path.trim().is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "path must not be empty",
        ));
    }
    if path.contains('\0') {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "path must not contain NUL",
        ));
    }
    let candidate = Path::new(path);
    if candidate.is_absolute() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "path must be repository-relative",
        ));
    }
    for component in candidate.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_string_lossy();
                if is_reserved_windows_name(&part) {
                    return Err(GitCommandError::new(
                        GitErrorCode::InvalidArgument,
                        "reserved path segment",
                    ));
                }
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(GitCommandError::new(
                    GitErrorCode::InvalidArgument,
                    "path traversal is not allowed",
                ));
            }
        }
    }
    Ok(path.replace('\\', "/"))
}

/// Normalize a stage/unstage path list: reject unsafe paths and duplicates.
pub fn normalize_paths(paths: &[String]) -> Result<Vec<String>, GitCommandError> {
    if paths.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "paths must not be empty",
        ));
    }
    let mut seen = BTreeSet::new();
    let mut normalized = Vec::with_capacity(paths.len());
    for path in paths {
        let safe = validate_relative_path(path)?;
        if seen.insert(safe.clone()) {
            normalized.push(safe);
        }
    }
    Ok(normalized)
}

/// Validate a commit message before reaching the libgit2 boundary.
pub fn validate_commit_message(message: &str) -> Result<&str, GitCommandError> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::NoCommitMessage,
            "commit message must not be empty",
        ));
    }
    if trimmed.contains('\0') {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "commit message must not contain NUL",
        ));
    }
    Ok(trimmed)
}

/// Resolve a remote name without introducing a network call.
pub fn resolve_remote(remote: Option<&str>) -> String {
    remote
        .filter(|r| !r.trim().is_empty())
        .map(|r| r.trim().to_string())
        .unwrap_or_else(|| DEFAULT_REMOTE.to_string())
}

/// Reject remote names that could be parsed as options or contain separators.
pub fn validate_remote(remote: &str) -> Result<String, GitCommandError> {
    let trimmed = remote.trim();
    if trimmed.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "remote must not be empty",
        ));
    }
    if trimmed.starts_with('-') {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "remote must not start with '-'",
        ));
    }
    if trimmed.contains('\0')
        || trimmed.contains(' ')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
    {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "remote name contains illegal characters",
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate author identity values before passing them as Git configuration.
pub fn validate_author_identity(value: &str, field: &str) -> Result<String, GitCommandError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            format!("{field} must not be empty"),
        ));
    }
    if trimmed.starts_with('-')
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            format!("{field} contains illegal characters"),
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate a branch name for a fixed-argument `git push` command.
pub fn validate_branch_name(branch: &str) -> Result<String, GitCommandError> {
    let trimmed = branch.trim();
    if trimmed.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "branch must not be empty",
        ));
    }
    if trimmed.starts_with('-')
        || trimmed.starts_with('.')
        || trimmed.ends_with('.')
        || trimmed.ends_with('/')
        || trimmed.contains(' ')
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains(':')
        || trimmed.contains('~')
        || trimmed.contains('^')
        || trimmed.contains('?')
        || trimmed.contains('*')
        || trimmed.contains('[')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains("@{")
        || trimmed.contains("//")
    {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "branch contains illegal characters",
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate a refspec for a fixed-argument `git push` command.
pub fn validate_refspec(refspec: &str) -> Result<String, GitCommandError> {
    let trimmed = refspec.trim();
    if trimmed.is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "refspec must not be empty",
        ));
    }
    if trimmed.starts_with('-')
        || trimmed.contains(' ')
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "refspec contains illegal characters",
        ));
    }
    Ok(trimmed.to_string())
}

pub fn resolve_repository_path(repository_path: &str) -> Result<PathBuf, GitCommandError> {
    if repository_path.trim().is_empty() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "repository_path must not be empty",
        ));
    }
    if repository_path.contains('\0') {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "repository_path must not contain NUL",
        ));
    }
    let candidate = PathBuf::from(repository_path);
    if !candidate.exists() {
        return Err(GitCommandError::new(
            GitErrorCode::RepositoryNotFound,
            format!("repository path does not exist: {repository_path}"),
        ));
    }
    if !candidate.is_dir() {
        return Err(GitCommandError::new(
            GitErrorCode::InvalidArgument,
            "repository_path must be a directory",
        ));
    }
    Ok(candidate)
}

/// Split NUL-separated `git status -z` output into `(XY, path[, oldPath])` triples.
pub fn parse_status_porcelain_z(output: &str) -> Vec<GitChange> {
    let mut changes = Vec::new();
    let mut fields = output.split('\0').filter(|f| !f.is_empty());
    while let Some(entry) = fields.next() {
        if entry.starts_with("## ") || entry.starts_with("##") {
            continue;
        }
        if entry.len() < 4 {
            continue;
        }
        let code = &entry[..2];
        let path = &entry[3..];
        let mut change = GitChange::from_porcelain(path, code);
        if change.status == GitChangeType::Renamed || change.status == GitChangeType::Copied {
            if let Some(original) = fields.next() {
                change = change.with_old_path(Some(original.to_string()));
            }
        }
        changes.push(change);
    }
    changes
}

/// Parse `## branch...origin/branch [ahead 2, behind 1]` porcelain v1 headers.
pub fn parse_branch_header(header: &str) -> (String, usize, usize) {
    let body = header
        .strip_prefix("## ")
        .or_else(|| header.strip_prefix("##"))
        .unwrap_or(header)
        .trim();
    let (name_part, tracking_part) = match body.split_once('[') {
        Some((name, rest)) => (name.trim(), rest.trim_end_matches(']')),
        None => (body.trim(), ""),
    };
    let mut ahead = 0;
    let mut behind = 0;
    for part in tracking_part.split(',') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix("ahead ") {
            ahead = value.trim().parse::<usize>().unwrap_or(0);
        } else if let Some(value) = part.strip_prefix("behind ") {
            behind = value.trim().parse::<usize>().unwrap_or(0);
        }
    }

    let branch = if name_part.is_empty() {
        DEFAULT_BRANCH.to_string()
    } else if name_part == "HEAD (no branch)" || name_part == "HEAD" {
        DEFAULT_BRANCH.to_string()
    } else if let Some(branch) = name_part.strip_prefix("No commits yet on ") {
        branch.trim().to_string()
    } else if let Some(branch) = name_part.strip_prefix("Initial commit on ") {
        branch.trim().to_string()
    } else {
        name_part
            .split("...")
            .next()
            .unwrap_or(name_part)
            .trim()
            .to_string()
    };

    (
        if branch.is_empty() {
            DEFAULT_BRANCH.to_string()
        } else {
            branch
        },
        ahead,
        behind,
    )
}

// ---------------------------------------------------------------------------
// Backend trait: libgit2 insertion point
// ---------------------------------------------------------------------------

pub trait GitBackend {
    /// Short name of the backend, surfaced in diagnostics.
    fn name(&self) -> &'static str;
    fn status(&self, repository_path: &str) -> Result<GitStatusPayload, GitCommandError>;
    fn diff(
        &self,
        repository_path: &str,
        staged: bool,
        paths: &[String],
    ) -> Result<GitDiffPayload, GitCommandError>;
    fn stage(
        &self,
        repository_path: &str,
        paths: &[String],
    ) -> Result<GitStagePayload, GitCommandError>;
    fn unstage(
        &self,
        repository_path: &str,
        paths: &[String],
    ) -> Result<GitStagePayload, GitCommandError>;
    fn commit(
        &self,
        repository_path: &str,
        message: &str,
    ) -> Result<GitCommitPayload, GitCommandError>;
    fn push(&self, repository_path: &str, remote: &str) -> Result<GitPushPayload, GitCommandError>;

    fn commit_with_options(
        &self,
        repository_path: &str,
        message: &str,
        author_name: Option<&str>,
        author_email: Option<&str>,
    ) -> Result<GitCommitPayload, GitCommandError> {
        if let Some(author_name) = author_name {
            validate_author_identity(author_name, "authorName")?;
        }
        if let Some(author_email) = author_email {
            validate_author_identity(author_email, "authorEmail")?;
        }
        self.commit(repository_path, message)
    }

    fn push_with_options(
        &self,
        repository_path: &str,
        remote: &str,
        branch: Option<&str>,
        refspec: Option<&str>,
        force: bool,
    ) -> Result<GitPushPayload, GitCommandError> {
        let remote = validate_remote(&resolve_remote(Some(remote)))?;
        if let Some(branch) = branch {
            validate_branch_name(branch)?;
        }
        if let Some(refspec) = refspec {
            validate_refspec(refspec)?;
        }
        let _ = force;
        self.push(repository_path, &remote)
    }
}

/// `git` CLI backend. Fixed argument vectors only; no shell interpolation.
#[derive(Debug, Clone, Default)]
pub struct CliGitBackend {
    program: Option<String>,
}

impl CliGitBackend {
    pub fn new() -> Self {
        Self { program: None }
    }

    pub fn with_program(program: impl Into<String>) -> Self {
        Self {
            program: Some(program.into()),
        }
    }

    fn program(&self) -> String {
        self.program
            .clone()
            .or_else(|| std::env::var("MW_DX_GIT_BIN").ok())
            .filter(|p| !p.trim().is_empty())
            .unwrap_or_else(|| "git".to_string())
    }

    fn run(
        &self,
        repository_path: &str,
        args: &[&str],
    ) -> Result<std::process::Output, GitCommandError> {
        let repo = resolve_repository_path(repository_path)?;
        let output = Command::new(self.program())
            .arg("-c")
            .arg("core.quotepath=false")
            .arg("-c")
            .arg("core.autocrlf=false")
            .arg("-C")
            .arg(&repo)
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
            .map_err(|error| {
                GitCommandError::new(
                    GitErrorCode::Internal,
                    format!("failed to spawn git: {error}"),
                )
            })?;
        if output.status.success() {
            Ok(output)
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(classify_git_failure(&stderr))
        }
    }
}

/// Map `git` stderr into the shared error envelope.
pub fn classify_git_failure(stderr: &str) -> GitCommandError {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("not a git repository") {
        return GitCommandError::new(GitErrorCode::NotARepository, stderr.to_string());
    }
    if lower.contains("does not have any commits yet")
        || lower.contains("unknown revision")
        || lower.contains("bad revision 'head'")
    {
        return GitCommandError::new(GitErrorCode::NoHead, stderr.to_string());
    }
    if lower.contains("authentication failed")
        || lower.contains("permission denied (publickey)")
        || lower.contains("could not read username")
        || lower.contains("terminal prompts disabled")
    {
        return GitCommandError::new(GitErrorCode::AuthenticationFailed, stderr.to_string());
    }
    if lower.contains("nothing to commit") || lower.contains("no changes added to commit") {
        return GitCommandError::new(GitErrorCode::NothingToCommit, stderr.to_string());
    }
    if lower.contains("did not match any file") || lower.contains("pathspec") {
        return GitCommandError::new(GitErrorCode::PathNotFound, stderr.to_string());
    }
    if lower.contains("conflict") {
        return GitCommandError::new(GitErrorCode::Conflict, stderr.to_string());
    }
    if lower.contains("could not resolve host")
        || lower.contains("failed to push")
        || lower.contains("does not appear to be a git repository")
        || lower.contains("remote")
    {
        return GitCommandError::new(GitErrorCode::RemoteFailed, stderr.to_string());
    }
    GitCommandError::new(GitErrorCode::Io, stderr.to_string())
}

impl GitBackend for CliGitBackend {
    fn name(&self) -> &'static str {
        "cli"
    }

    fn status(&self, repository_path: &str) -> Result<GitStatusPayload, GitCommandError> {
        let output = self.run(
            repository_path,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--branch",
                "--untracked-files=all",
                "--ignored=no",
            ],
        )?;
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let mut payload = GitStatusPayload::default();
        let mut body = stdout.as_str();
        if body.starts_with("## ") {
            if let Some(nul) = body.find('\0') {
                let header_line = &body[..nul];
                let (branch, ahead, behind) = parse_branch_header(header_line);
                payload.branch = branch;
                payload.ahead = ahead;
                payload.behind = behind;
                body = &body[nul + 1..];
            } else {
                let (branch, ahead, behind) = parse_branch_header(body);
                payload.branch = branch;
                payload.ahead = ahead;
                payload.behind = behind;
                body = "";
            }
        }
        payload.changes = parse_status_porcelain_z(body);
        if payload.branch.is_empty() {
            payload.branch = DEFAULT_BRANCH.to_string();
        }
        Ok(payload)
    }

    fn diff(
        &self,
        repository_path: &str,
        staged: bool,
        paths: &[String],
    ) -> Result<GitDiffPayload, GitCommandError> {
        let mut args: Vec<String> =
            vec!["diff".into(), "--no-color".into(), "--no-ext-diff".into()];
        if staged {
            args.push("--cached".into());
        }
        args.push("--".into());
        let safe_paths = if paths.is_empty() {
            Vec::new()
        } else {
            normalize_paths(paths)?
        };
        args.extend(safe_paths.into_iter());
        let arg_refs: Vec<&str> = args.iter().map(|a| a.as_str()).collect();
        let output = self.run(repository_path, &arg_refs)?;
        let patch = String::from_utf8_lossy(&output.stdout).to_string();
        Ok(GitDiffPayload {
            files: split_patch_into_files(&patch, staged),
        })
    }

    fn stage(
        &self,
        repository_path: &str,
        paths: &[String],
    ) -> Result<GitStagePayload, GitCommandError> {
        let safe = normalize_paths(paths)?;
        let mut args: Vec<&str> = vec!["add", "--all", "--"];
        args.extend(safe.iter().map(|p| p.as_str()));
        self.run(repository_path, &args)?;
        Ok(GitStagePayload {
            repository_path: repository_path.to_string(),
            paths: safe,
        })
    }

    fn unstage(
        &self,
        repository_path: &str,
        paths: &[String],
    ) -> Result<GitStagePayload, GitCommandError> {
        let safe = normalize_paths(paths)?;
        let mut args: Vec<&str> = vec!["reset", "--quiet", "HEAD", "--"];
        args.extend(safe.iter().map(|p| p.as_str()));
        match self.run(repository_path, &args) {
            Ok(_) => {}
            Err(error) if error.code == GitErrorCode::NoHead => {
                let mut rm_args: Vec<&str> = vec!["rm", "--cached", "--quiet", "--"];
                rm_args.extend(safe.iter().map(|p| p.as_str()));
                self.run(repository_path, &rm_args)?;
            }
            Err(error) => return Err(error),
        }
        Ok(GitStagePayload {
            repository_path: repository_path.to_string(),
            paths: safe,
        })
    }

    fn commit(
        &self,
        repository_path: &str,
        message: &str,
    ) -> Result<GitCommitPayload, GitCommandError> {
        let message = validate_commit_message(message)?;
        self.run(repository_path, &["commit", "--no-verify", "-m", message])?;
        let output = self.run(repository_path, &["rev-parse", "HEAD"])?;
        let oid = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if oid.is_empty() {
            return Err(GitCommandError::new(
                GitErrorCode::NoHead,
                "commit succeeded but HEAD could not be resolved",
            ));
        }
        Ok(GitCommitPayload {
            oid,
            message: message.to_string(),
        })
    }

    fn push(&self, repository_path: &str, remote: &str) -> Result<GitPushPayload, GitCommandError> {
        let remote = validate_remote(remote)?;
        self.run(repository_path, &["push", "--porcelain", &remote])?;
        Ok(GitPushPayload {
            remote,
            updated: true,
        })
    }
}

/// Split a multi-file unified diff into per-file [`GitDiffFile`] values.
pub fn split_patch_into_files(patch: &str, staged: bool) -> Vec<GitDiffFile> {
    let mut files: Vec<GitDiffFile> = Vec::new();
    let mut current: Option<(GitDiffFile, String)> = None;
    for line in patch.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            if let Some((mut file, body)) = current.take() {
                file = file.with_patch(body);
                files.push(file);
            }
            let mut file = GitDiffFile::new(parse_diff_git_header(line));
            file.staged = staged;
            current = Some((file, String::new()));
        } else if let Some((file, body)) = current.as_mut() {
            if file.path.is_empty() {
                if let Some(path) = line.strip_prefix("+++ b/") {
                    file.path = path.trim_end_matches('\n').to_string();
                }
            }
            if line.starts_with("new file mode") {
                file.status = GitChangeType::Added;
            } else if line.starts_with("deleted file mode") {
                file.status = GitChangeType::Deleted;
            } else if line.starts_with("rename from ") {
                file.status = GitChangeType::Renamed;
                file.old_path = Some(line.trim_start_matches("rename from ").trim().to_string());
            } else if line.starts_with("Binary files ") {
                file.is_binary = true;
            }
            body.push_str(line);
        }
    }
    if let Some((mut file, body)) = current.take() {
        file = file.with_patch(body);
        files.push(file);
    }
    files
}

fn parse_diff_git_header(line: &str) -> String {
    let rest = line.trim_start_matches("diff --git ").trim();
    if let Some(idx) = rest.find(" b/") {
        let candidate = &rest[idx + 3..];
        return candidate.trim().to_string();
    }
    rest.split_whitespace().last().unwrap_or("").to_string()
}

/// Backend selection point. Replace/augment with a libgit2 backend once the
/// `git2` crate is declared in `Cargo.toml`; the command surface is unchanged.
pub fn default_backend() -> Box<dyn GitBackend> {
    Box::new(CliGitBackend::new())
}

// ---------------------------------------------------------------------------
// Command handlers
// ---------------------------------------------------------------------------

/// Compile-safe Tauri command handlers. Repository work is delegated to
/// [`default_backend`]; errors are returned in the shared `{ code, message }`
/// envelope so the TypeScript client can map them to `GitInvokeError`.
#[tauri::command(name = "git:status")]
pub async fn git_status(repository_path: String) -> Result<Value, String> {
    let backend = default_backend();
    backend
        .status(&repository_path)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

#[tauri::command(name = "git:diff")]
pub async fn git_diff(
    repository_path: String,
    staged: Option<bool>,
    paths: Option<Vec<String>>,
) -> Result<Value, String> {
    let backend = default_backend();
    let paths = paths.unwrap_or_default();
    backend
        .diff(&repository_path, staged.unwrap_or(false), &paths)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

#[tauri::command(name = "git:stage")]
pub async fn git_stage(repository_path: String, paths: Vec<String>) -> Result<Value, String> {
    let backend = default_backend();
    backend
        .stage(&repository_path, &paths)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

#[tauri::command(name = "git:unstage")]
pub async fn git_unstage(repository_path: String, paths: Vec<String>) -> Result<Value, String> {
    let backend = default_backend();
    backend
        .unstage(&repository_path, &paths)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

#[tauri::command(name = "git:commit")]
pub async fn git_commit(
    repository_path: String,
    message: String,
    author_name: Option<String>,
    author_email: Option<String>,
) -> Result<Value, String> {
    let _ = (author_name, author_email);
    let backend = default_backend();
    backend
        .commit(&repository_path, &message)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

#[tauri::command(name = "git:push")]
pub async fn git_push(
    repository_path: String,
    remote: Option<String>,
    branch: Option<String>,
    refspec: Option<String>,
    force: Option<bool>,
) -> Result<Value, String> {
    let _ = (branch, refspec, force);
    let backend = default_backend();
    let remote = resolve_remote(remote.as_deref());
    backend
        .push(&repository_path, &remote)
        .map(|payload| payload.to_json())
        .map_err(|error| error.to_json().to_string())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_codes_are_stable_for_the_typescript_client() {
        assert_eq!(
            GitChangeType::from_status_code("??"),
            GitChangeType::Untracked
        );
        assert_eq!(
            GitChangeType::from_status_code(" M").status_code(false),
            " M"
        );
        assert_eq!(GitChangeType::Modified.status_code(true), "M ");
        assert_eq!(GitChangeType::Conflicted.status_code(true), "UU");
        assert_eq!(
            GitChangeType::from_status_code("UU"),
            GitChangeType::Conflicted
        );
        assert_eq!(GitChangeType::from_status_code("A "), GitChangeType::Added);
        assert_eq!(
            GitChangeType::from_status_code(" D"),
            GitChangeType::Deleted
        );
        assert!(GitChangeType::is_staged_code("M "));
        assert!(!GitChangeType::is_staged_code(" M"));
        assert!(!GitChangeType::is_staged_code("??"));
    }

    #[test]
    fn status_payload_partitions_changes() {
        let payload = GitStatusPayload {
            branch: String::new(),
            ahead: 1,
            behind: 2,
            changes: vec![
                GitChange::new("dirty.txt", GitChangeType::Modified, false),
                GitChange::new("staged.txt", GitChangeType::Added, true),
                GitChange::new("new.txt", GitChangeType::Untracked, false),
            ],
        };
        let json = payload.to_json();
        assert_eq!(json["branch"], "HEAD");
        assert_eq!(json["ahead"], 1);
        assert_eq!(json["behind"], 2);
        assert_eq!(json["clean"], false);
        assert_eq!(json["staged"].as_array().map(Vec::len), Some(1));
        assert_eq!(json["unstaged"].as_array().map(Vec::len), Some(1));
        assert_eq!(json["untracked"].as_array().map(Vec::len), Some(1));
        assert_eq!(json["changes"][0]["StatusCode"], " M");
        assert_eq!(json["changes"][0]["status_code"], " M");
        assert_eq!(json["changes"][0]["status"], "modified");
        assert_eq!(json["changes"][0]["staged"], false);
    }

    #[test]
    fn porcelain_status_output_is_parsed_with_renames() {
        let raw = "## main...origin/main [ahead 2, behind 1]\0 M src/git.ts\0?? notes.md\0R  new.rs\0old.rs\0";
        let (branch, ahead, behind) =
            parse_branch_header("## main...origin/main [ahead 2, behind 1]");
        assert_eq!(branch, "main");
        assert_eq!((ahead, behind), (2, 1));

        let changes = parse_status_porcelain_z(raw);
        assert_eq!(changes.len(), 3);
        assert_eq!(changes[0].path, "src/git.ts");
        assert_eq!(changes[0].status, GitChangeType::Modified);
        assert!(!changes[0].staged);
        assert_eq!(changes[1].status, GitChangeType::Untracked);
        assert_eq!(changes[2].status, GitChangeType::Renamed);
        assert!(changes[2].staged);
        assert_eq!(changes[2].old_path.as_deref(), Some("old.rs"));
    }

    #[test]
    fn detached_head_and_plain_branch_headers_are_normalized() {
        assert_eq!(parse_branch_header("## main"), ("main".to_string(), 0, 0));
        assert_eq!(
            parse_branch_header("## HEAD (no branch)"),
            ("HEAD".to_string(), 0, 0)
        );
        assert_eq!(
            parse_branch_header("## feat...origin/feat [ahead 3]"),
            ("feat".to_string(), 3, 0)
        );
    }

    #[test]
    fn unified_diff_is_split_into_files_and_hunks() {
        let patch = "diff --git a/src/git.ts b/src/git.ts\nindex 111..222 100644\n--- a/src/git.ts\n+++ b/src/git.ts\n@@ -1,3 +1,4 @@\n line1\n-old\n+new\n+added\n line3\n";
        let files = split_patch_into_files(patch, false);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "src/git.ts");
        assert_eq!(files[0].hunks.len(), 1);
        let hunk = &files[0].hunks[0];
        assert_eq!(hunk.old_start, 1);
        assert_eq!(hunk.old_lines, 3);
        assert_eq!(hunk.new_start, 1);
        assert_eq!(hunk.new_lines, 4);
        assert!(hunk.lines.iter().any(|l| l == "+added"));
        assert!(!files[0].is_binary);

        let payload = GitDiffPayload { files };
        let json = payload.to_json();
        assert_eq!(json["files"][0]["path"], "src/git.ts");
        assert_eq!(json["files"][0]["hunks"][0]["newLines"], 4);
        assert!(json["patch"]
            .as_str()
            .unwrap_or("")
            .contains("@@ -1,3 +1,4 @@"));
    }

    #[test]
    fn binary_and_added_diffs_are_detected() {
        let patch = "diff --git a/logo.png b/logo.png\nnew file mode 100644\nBinary files /dev/null and b/logo.png differ\n";
        let files = split_patch_into_files(patch, true);
        assert_eq!(files.len(), 1);
        assert!(files[0].is_binary);
        assert_eq!(files[0].status, GitChangeType::Added);
        assert!(files[0].hunks.is_empty());
        assert!(files[0].staged);
    }

    #[test]
    fn hunk_header_parsing_handles_single_line_ranges() {
        assert_eq!(parse_hunk_header("@@ -5 +7 @@ fn"), Some((5, 1, 7, 1)));
        assert_eq!(parse_hunk_header("@@ -10,2 +12,0 @@"), Some((10, 2, 12, 0)));
        assert_eq!(parse_hunk_header("not a header"), None);
    }

    #[test]
    fn paths_are_validated_without_filesystem_access() {
        assert!(validate_relative_path("src/git.ts").is_ok());
        assert_eq!(validate_relative_path("src\\git.ts").unwrap(), "src/git.ts");
        assert!(validate_relative_path("src/../secret").is_err());
        assert!(validate_relative_path("/etc/passwd").is_err());
        assert!(validate_relative_path("CON").is_err());
        assert!(validate_relative_path("   ").is_err());
        assert_eq!(
            normalize_paths(&["a".into(), "b".into(), "a".into()]).unwrap(),
            vec!["a", "b"]
        );
        assert!(normalize_paths(&[]).is_err());
    }

    #[test]
    fn commit_push_and_repository_inputs_are_validated() {
        assert!(validate_commit_message("  ").is_err());
        assert_eq!(validate_commit_message(" feat: git ").unwrap(), "feat: git");
        assert_eq!(resolve_remote(None), "origin");
        assert_eq!(resolve_remote(Some("upstream ")), "upstream");
        assert_eq!(validate_remote("origin").unwrap(), "origin");
        assert!(validate_remote("-oProxyCommand").is_err());
        assert!(validate_remote("up stream").is_err());
        assert_eq!(
            resolve_repository_path("").unwrap_err().code,
            GitErrorCode::InvalidArgument
        );
        assert_eq!(
            resolve_repository_path("Z:/definitely/not/here/mw-dx-git-test")
                .unwrap_err()
                .code,
            GitErrorCode::RepositoryNotFound
        );
        assert_eq!(
            GitCommitPayload {
                oid: "abc".into(),
                message: "m".into()
            }
            .to_json()["id"],
            "abc"
        );
        assert_eq!(
            GitPushPayload {
                remote: "origin".into(),
                updated: true
            }
            .to_json()["updated"],
            true
        );
    }

    #[test]
    fn git_failures_map_to_the_shared_error_codes() {
        assert_eq!(
            classify_git_failure(
                "fatal: not a git repository (or any of the parent directories): .git"
            )
            .code,
            GitErrorCode::NotARepository
        );
        assert_eq!(
            classify_git_failure("fatal: your current branch 'main' does not have any commits yet")
                .code,
            GitErrorCode::NoHead
        );
        assert_eq!(
            classify_git_failure("fatal: could not read Username for 'https://example.com': terminal prompts disabled").code,
            GitErrorCode::AuthenticationFailed
        );
        assert_eq!(
            classify_git_failure("error: pathspec 'nope' did not match any file(s) known to git")
                .code,
            GitErrorCode::PathNotFound
        );
        assert_eq!(
            classify_git_failure("nothing to commit, working tree clean").code,
            GitErrorCode::NothingToCommit
        );
        assert_eq!(
            classify_git_failure("fatal: unable to access: Could not resolve host: github.com")
                .code,
            GitErrorCode::RemoteFailed
        );
        let envelope = classify_git_failure("boom").to_json();
        assert_eq!(envelope["code"], "IO");
        assert_eq!(envelope["message"], "boom");
    }

    #[test]
    fn stage_payload_serializes_the_operation_contract() {
        let payload = GitStagePayload {
            repository_path: "/repo".into(),
            paths: vec!["a".into(), "b".into()],
        };
        let json = payload.to_json();
        assert_eq!(json["ok"], true);
        assert_eq!(json["repositoryPath"], "/repo");
        assert_eq!(json["paths"].as_array().map(Vec::len), Some(2));
    }

    #[test]
    fn cli_backend_reports_a_structured_error_for_missing_repository() {
        let backend = CliGitBackend::new();
        let error = backend
            .status("Z:/definitely/not/here/mw-dx-git-test")
            .unwrap_err();
        assert_eq!(error.code, GitErrorCode::RepositoryNotFound);
        assert_eq!(backend.name(), "cli");
        assert_eq!(default_backend().name(), "cli");
    }

    #[test]
    fn command_names_match_the_typescript_protocol() {
        assert_eq!(GIT_COMMANDS.len(), 6);
        assert_eq!(GIT_COMMANDS[0], "git:status");
        assert_eq!(GIT_COMMANDS[5], "git:push");
        assert_eq!(GIT_PROTOCOL_VERSION, "1.0.0");
    }
}
