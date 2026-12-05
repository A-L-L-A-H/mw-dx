# mw-dx 2025–2026 IDE Research Notes

**Scope:** official framework/tool documentation and 2025 agentic-IDE patterns; research for `mw-dx/BLUEPRINT.md` revision.

## Executive call

mw-dx should **reuse small proven primitives and compete on workflow**, not on another editor implementation:

1. **Tauri 2 + Svelte 5** for a native-hosted, OS-WebView shell.
2. **CodeMirror 6** for the escape-hatch editor, with lazy language packages.
3. **xterm.js** plus native PTY for a portable terminal surface.
4. **Ephemeral git worktrees** for isolation and fast context switching.
5. **Plan-TaskOS/MCP plus a PR-style review queue** for proof-first agent work.
6. **No Electron, Monaco, mandatory daemon, mandatory sidecar, or mandatory spec** in the baseline.

The result should feel like: **“I start with intent; agents work in isolated leases; I review one proof-carrying queue; merged work disappears cleanly.”**

> Performance claim: Tauri removes the Chromium/Node bundle, but official docs do not guarantee a fixed RAM or cold-start number. The blueprint is right to require P50/P95 measurements by OS and to keep <500 ms / <100 MB as gates rather than facts.

## Framework evidence and action

| Area | Key finding | URL | Adopt / reject |
|---|---|---|---|
| Tauri 2 | Rust core + OS WebView; frontend-agnostic; IPC via invoke/events; capability and plugin model. | [Architecture](https://v2.tauri.app/concept/architecture/) · [App size](https://v2.tauri.app/concept/size/) · [Plugins](https://v2.tauri.app/develop/plugins/) · [Capabilities](https://v2.tauri.app/security/capabilities/) | **Adopt** Tauri as the shell and host boundary. **Reject** Electron runtime and broad IPC permissions. |
| Svelte 5 | Compiler/rune model; fine-grained `$state`, `$derived`, `$effect`; suitable for small, reactive surfaces. | [Runes](https://svelte.dev/docs/svelte/what-are-runes) · [Reactivity](https://svelte.dev/docs/svelte/reactivity) | **Adopt** Svelte for the three-pane UI and lazy panels. **Reject** a framework-heavy, all-at-startup app shell. |
| CodeMirror 6 | Modular state/view/extensions architecture; language services stay optional; transaction/facet/view plugins are clear extension seams. | [Guide](https://codemirror.net/docs/guide/) · [Extensions](https://codemirror.net/docs/extensions/) · [Reference](https://codemirror.net/docs/ref/) | **Adopt** for baseline raw editing. Lazy-load syntax/LSP integrations. **Reject** Monaco/full VS Code editor services as core. |
| Monaco | Rich IDE semantics and VS Code-shaped behavior, but heavier and much more coupled to the VS Code model. | [Monaco API](https://microsoft.github.io/monaco-editor/typedoc/index.html) | **Reject** in baseline; it recreates VS Code where mw-dx should preserve flexibility. |
| xterm.js | Browser terminal emulator with addons and APIs; pair with native PTY/process management. | [xterm.js docs](https://xtermjs.org/docs/) · [Addons](https://xtermjs.org/docs/addons/) | **Adopt** for the terminal drawer. **Reject** a terminal-only product UX or browser-only process assumptions. |
| Alternatives | Zed is native Rust/GPUI and MCP-capable; Ace is a mature smaller editor. | [Zed](https://zed.dev/) · [Zed AI/MCP](https://zed.dev/docs/ai/mcp) · [Ace](https://ace.c9.io/) | Use Zed as a speed/UX benchmark and Ace as a contingency. Do not port Zed’s architecture into mw-dx unless native UI later proves necessary. |

### Correct baseline budget strategy

- Tauri/Svelte/CodeMirror/xterm can be very lean when selectively packaged.
- WebView and Tauri runtime process cost varies by OS and is not a framework-wide fixed number.
- Keep a baseline CI gate instead of using marketing targets:
  - binary: phase-gated per platform;
  - RSS P50/P95 after idle and after representative work;
  - cold-start P50/P95 from process launch to first usable frame;
  - separate core and daemon-enhanced measurements.
- Bun/Node sidecar is opt-in infrastructure, not a startup dependency.

## Counter-trend patterns to adopt

### 1. Agent work becomes a review queue, not a chat thread

GitHub’s coding agent executes repository tasks and produces pull requests; Cursor Bugbot turns agent findings into PR review; OpenAI describes isolated repo sandboxes for parallel coding work.

- [GitHub Copilot coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent)
- [GitHub Copilot code review](https://docs.github.com/copilot/using-github-copilot/code-review/using-copilot-code-review)
- [Cursor Bugbot](https://cursor.com/docs/bugbot)
- [OpenAI Codex](https://openai.com/index/introducing-codex/)

**mw-dx twist:** the review queue is the primary mesh UI and includes diff, verification commands, risk tier, provenance, and proof. Chat remains an escape hatch, not the operating model.

### 2. Every write is isolated and disposable

Git worktrees have built-in add/remove/prune semantics; agent platforms increasingly run coding work in isolated environments.

- [Git worktree](https://git-scm.com/docs/git-worktree)

**Adopt:** acquire lease → change in worktree → verify → merge/denied → release lease. **Reject:** persistent “open workspace” state as the default unit of work.

### 3. Tools become capabilities, not hardcoded integrations

MCP defines tools with typed schemas and structured results; Tauri defines granular plugin permissions and capabilities.

- [MCP Tools specification](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)
- [Tauri plugin security](https://v2.tauri.app/security/capabilities/)

**Adopt:** capability manifests, versioned contracts, MCP tool providers, least-privilege grants. **Reject:** direct vendor SDK imports in core/domain and hardcoded service ports.

### 4. Proof precedes “done”

Mainstream chat IDEs make answers fast; senior review still requires a diff, tests, blast radius, and provenance.

**Adopt:** evidence cards with intent → plan/task → patch → verification → proof; human approval for side effects and merge/push. **Reject:** confidence language, summaries without commands, or auto-merge without proof.

## 2025–2026 trend read

These are official-direction signals, not a guaranteed market forecast:

1. **Native or native-hosted shells continue to gain ground**: Zed shows the Rust/GPUI native path; Tauri shows the native host + OS WebView path.
2. **Agent interfaces move from chat to task and review surfaces**: coding agents produce branches/PRs and review agents evaluate diffs.
3. **Sandboxed work becomes normal**: isolated environments, worktrees, and permissioned tool execution reduce blast radius.
4. **MCP is a common tool-provider layer**: Cursor, Claude Code, and Codex expose MCP-oriented configurations or server integration.
5. **Desktop apps become modular**: Tauri plugins/capabilities and typed capability registries replace monolith-only extension models.

## What makes mw-dx unique and “nendang”

The differentiated product unit is not “an AI model inside an IDE.” It is:

> **Cross-repo intent → isolated worktree leases → Plan-TaskOS DAG → proof-carrying review queue → clean disposal.**

This is stronger than VS Code/Cursor/Windsurf if delivered as a daily senior workflow:

- **Five-second context switch:** choose intent, not open project folders and tabs.
- **One review surface:** judge evidence across multiple repos, not chase chat replies.
- **Background execution:** agents continue in bounded leases while the terminal remains available.
- **Traceable outcome:** spec/plan, diff, verification, risk, and provenance stay linked.
- **Fleet native:** 43 repos are one ecosystem graph, but unrelated repositories remain independently usable.

## Deliberate rejection list

- **Electron as runtime** — copy of mainstream bloat; not useful to mw-dx’s lightweight promise.
- **Monaco as baseline core** — VS Code-shaped semantics create coupling and bundle weight.
- **VS Code/Cursor fork** — upgrades, extension API, Electron/Monaco assumptions, and vendor UX become the road map.
- **Chat sidebar as the product** — high prompt churn, weak review queue, and no proof default.
- **Mandatory cloud/daemon/sidecar** — breaks the offline-first baseline and makes the ecosystem more rigid.
- **Mandatory living-spec ceremony** — executable specs are excellent for high-risk/cross-repo work, but intimidating for simple edits.
- **Auto-merge “agent victory”** — unsupported without independent verification and human policy.
- **Permanent workspace by default** — tab/state churn is the problem being removed.
- **Full WASM plugin runtime in baseline** — useful for sandboxed third-party plugins; costly and unnecessary as the core distribution mechanism.

## Ship order

1. **Baseline:** Tauri 2 + Svelte 5 + CodeMirror 6 + xterm + Git/local chat provider.
2. **Proof loop:** work intent → worktree lease → diff/test/evidence card → explicit approve/deny.
3. **Fleet loop:** Plan-TaskOS DAG, MCP tools, capability manifests, cross-repo impact map.
4. **Mesh loop:** RID, Dock, Corpus, Nexus, and other adapters behind versioned ports.
5. **Extension loop:** WASM/embed API only after contracts and host lifecycle are stable.
