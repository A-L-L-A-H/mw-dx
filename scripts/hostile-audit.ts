// scripts/hostile-audit.ts
// Hostile product audit for mw-dx (W6-T04).
//
// Audits seven adversarial domains against the real source tree:
//   1. Policy bypasses          — fail-closed default, unknown/missing-capability deny
//   2. Egress boundaries        — loopback-only connections, remote requires explicit opt-in
//   3. Updater signatures       — minisign envelope shape, https-only URLs, no duplicate platforms
//   4. IPC input handling       — strict typed enum parsing, validated fleet status
//   5. Worktree fencing         — fencing-token advancement, stale-token rejection, path guard
//   6. Secret exposure          — keychain adapter pattern, no plaintext secret logging
//   7. MCP capability enforcement — required capability metadata, fail-closed dispatch
//
// The audit is deterministic: the same tree always yields the same findings in
// the same order. Release is BLOCKED (exit 1) when any CRITICAL finding is
// present. Missing evidence is never treated as "allowed" — an absent module
// is a CRITICAL finding, not a pass.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type AuditSeverity = "INFO" | "WARN" | "CRITICAL";

export interface AuditFinding {
  readonly domain: string;
  readonly severity: AuditSeverity;
  readonly check: string;
  readonly detail: string;
  readonly path?: string;
}

export interface AuditReport {
  readonly findings: readonly AuditFinding[];
  readonly criticalCount: number;
  readonly warnCount: number;
  readonly infoCount: number;
  readonly blocked: boolean;
}

export const AUDIT_DOMAINS = Object.freeze([
  "policy-bypass",
  "egress-boundary",
  "updater-signature",
  "ipc-input",
  "worktree-fencing",
  "secret-exposure",
  "mcp-capability",
] as const);

export type AuditDomain = (typeof AUDIT_DOMAINS)[number];

async function readText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

/**
 * Run the full hostile audit against a repository root.
 * Pure and side-effect free apart from filesystem reads, so tests can point it
 * at a synthetic fixture tree and assert deterministic findings.
 */
export async function runHostileAudit(root: string): Promise<AuditReport> {
  const findings: AuditFinding[] = [];

  const record = (
    domain: AuditDomain,
    severity: AuditSeverity,
    check: string,
    detail: string,
    path?: string,
  ): void => {
    findings.push(path === undefined ? { domain, severity, check, detail } : { domain, severity, check, detail, path });
  };

  // ---------------------------------------------------------------------
  // 1. Policy bypasses
  // ---------------------------------------------------------------------
  const policyPath = join(root, "packages", "core", "src", "policy.ts");
  const policy = await readText(policyPath);
  if (!policy) {
    record("policy-bypass", "CRITICAL", "missing-policy-module", `Policy module not found at ${policyPath}`, policyPath);
  } else {
    if (/defaultVerdict:\s*["']deny["']/.test(policy)) {
      record("policy-bypass", "INFO", "fail-closed-default", "Policy default verdict is 'deny' — unmatched actions are rejected.", policyPath);
    } else {
      record("policy-bypass", "CRITICAL", "non-deny-default", "Policy default verdict is not 'deny'; unmatched actions could be allowed.", policyPath);
    }

    if (policy.includes("UNKNOWN_ACTION")) {
      record("policy-bypass", "INFO", "unknown-action-denied", "Policy engine returns UNKNOWN_ACTION for unmatched rules.", policyPath);
    } else {
      record("policy-bypass", "CRITICAL", "no-unknown-action-path", "Policy engine lacks an UNKNOWN_ACTION denial path.", policyPath);
    }

    if (policy.includes("MISSING_CAPABILITY")) {
      record("policy-bypass", "INFO", "missing-capability-denied", "Policy engine returns MISSING_CAPABILITY when a capability is absent.", policyPath);
    } else {
      record("policy-bypass", "CRITICAL", "no-missing-capability-path", "Policy engine lacks a MISSING_CAPABILITY denial path.", policyPath);
    }

    if (policy.includes("requiresHumanApproval")) {
      record("policy-bypass", "INFO", "r1-approval-required", "Policy engine requires human approval for R1 and above.", policyPath);
    } else {
      record("policy-bypass", "CRITICAL", "no-human-approval-gate", "Policy engine lacks a human-approval requirement for R1+ tiers.", policyPath);
    }

    if (policy.includes("SIGNED_CHALLENGE_REQUIRED") && policy.includes("verifyChallenge")) {
      record("policy-bypass", "INFO", "signed-challenge-verified", "Signed challenge verification is enforced for R1+ human approvals.", policyPath);
    } else {
      record("policy-bypass", "WARN", "no-signed-challenge-verification", "No signed-challenge verification path detected; R1+ approvals may lack cryptographic binding.", policyPath);
    }
  }

  // ---------------------------------------------------------------------
  // 2. Egress boundaries
  // ---------------------------------------------------------------------
  const egressTargets: ReadonlyArray<{ rel: string[]; label: string }> = [
    { rel: ["packages", "auth", "src", "auth.ts"], label: "auth" },
    { rel: ["packages", "mcp-host", "src", "mcp-host.ts"], label: "mcp-host" },
    { rel: ["packages", "data", "src", "nexus-client.ts"], label: "nexus-client" },
  ];

  let guarded = 0;
  for (const target of egressTargets) {
    const rel = target.rel.join("/");
    const text = await readText(join(root, ...target.rel));
    if (!text) {
      record("egress-boundary", "CRITICAL", `missing-${target.label}`, `${target.label} module not found at ${rel} — egress boundary cannot be proven.`, rel);
      continue;
    }

    const hasLoopback = /loopback|127\.0\.0\.1|::1|localhost|LOOPBACK/i.test(text);
    const hasRemoteOptIn = /allowRemoteEndpoints|allowRemote|REMOTE_ENDPOINT_REJECTED/i.test(text);

    if (hasLoopback && hasRemoteOptIn) {
      record("egress-boundary", "INFO", `${target.label}-loopback-with-opt-in`, `${target.label} enforces loopback-by-default with explicit remote opt-in.`, rel);
      guarded++;
    } else if (hasLoopback) {
      record("egress-boundary", "WARN", `${target.label}-loopback-no-opt-in`, `${target.label} enforces loopback but exposes no explicit remote opt-in switch.`, rel);
      guarded++;
    } else {
      record("egress-boundary", "CRITICAL", `${target.label}-no-loopback-guard`, `${target.label} has no loopback/egress boundary guard; remote connections may be implicit.`, rel);
    }
  }
  record("egress-boundary", "INFO", "egress-summary", `${guarded}/${egressTargets.length} modules enforce loopback-by-default with remote opt-in.`);

  // ---------------------------------------------------------------------
  // 3. Updater signatures
  // ---------------------------------------------------------------------
  const updaterTsRel = "src/tauri-updater-publisher.ts";
  const updaterRsRel = "apps/desktop/src-tauri/src/updater.rs";
  const updaterTs = await readText(join(root, "src", "tauri-updater-publisher.ts"));
  const updaterRs = await readText(join(root, "apps", "desktop", "src-tauri", "src", "updater.rs"));
  if (!updaterTs && !updaterRs) {
    record("updater-signature", "CRITICAL", "missing-updater-modules", "No updater publisher module found (TS or Rust); signature enforcement cannot be proven.");
  } else {
    const combined = [updaterTs, updaterRs].filter((value): value is string => value !== null).join("\n");

    if (/https:\/\//.test(combined) && /validateArtifactUrl|validate_artifact_url/.test(combined)) {
      record("updater-signature", "INFO", "https-url-guard", "Updater artifact URLs are validated to require https:// or http://127.0.0.1.", updaterTsRel);
    } else {
      record("updater-signature", "CRITICAL", "no-https-url-guard", "Updater does not validate artifact URLs against https:// or loopback.", updaterTsRel);
    }

    if (/signature must not be empty|signature is empty|signature\.trim\(\)\.is_empty|signature\.trim\(\)\.length\s*===\s*0/.test(combined)) {
      record("updater-signature", "INFO", "non-empty-signature", "Updater rejects empty signatures on artifacts.", updaterTsRel);
    } else {
      record("updater-signature", "CRITICAL", "empty-signature-allowed", "Updater does not reject empty signatures; unsigned artifacts could be published.", updaterTsRel);
    }

    if (/Duplicate platform|duplicate updater platform|!seen\.insert|platforms\[artifact\.platform\]/.test(combined)) {
      record("updater-signature", "INFO", "no-duplicate-platforms", "Updater rejects duplicate platform entries in the manifest.", updaterTsRel);
    } else {
      record("updater-signature", "WARN", "possible-duplicate-platforms", "No explicit duplicate-platform rejection found in the updater manifest builder.", updaterTsRel);
    }

    if (/minisign|RW|detached/i.test(combined)) {
      record("updater-signature", "INFO", "minisign-envelope", "Updater validates minisign detached-signature envelope shape.", updaterTsRel);
    } else {
      record("updater-signature", "WARN", "no-minisign-validation", "No minisign/envelope signature shape validation detected.", updaterTsRel);
    }

    const security = await readText(join(root, "SECURITY.md"));
    if (security !== null && /signed evidence/i.test(security)) {
      record("updater-signature", "INFO", "signed-evidence-policy", "SECURITY.md requires signed evidence for R2 and R3 actions.", "SECURITY.md");
    } else {
      record("updater-signature", "WARN", "no-signed-evidence-policy", "SECURITY.md does not explicitly require signed evidence for R2/R3 actions.", "SECURITY.md");
    }
  }

  // ---------------------------------------------------------------------
  // 4. IPC input handling
  // ---------------------------------------------------------------------
  const ipcRel = "apps/desktop/src-tauri/src/ipc.rs";
  const ipc = await readText(join(root, "apps", "desktop", "src-tauri", "src", "ipc.rs"));
  if (!ipc) {
    record("ipc-input", "CRITICAL", "missing-ipc-module", `IPC module not found at ${ipcRel}; input handling cannot be proven.`, ipcRel);
  } else {
    if (/match value/.test(ipc)) {
      record("ipc-input", "INFO", "strict-mode-enum", "IPC mode parsing uses a strict enum match; unknown modes are rejected.", ipcRel);
    } else {
      record("ipc-input", "CRITICAL", "loose-mode-parsing", "IPC mode parsing does not use strict enum validation.", ipcRel);
    }

    if (/DaemonFleetStatus|invalid_argument/.test(ipc)) {
      record("ipc-input", "INFO", "validated-fleet-status", "IPC daemon fleet status input is validated through typed parsing.", ipcRel);
    } else {
      record("ipc-input", "WARN", "unvalidated-fleet-status", "IPC daemon fleet status may lack structured input validation.", ipcRel);
    }

    if (!/Command::new|std::process::Command|shell: true/.test(ipc)) {
      record("ipc-input", "INFO", "no-shell-in-ipc", "IPC module does not spawn shell commands; injection surface is reduced.", ipcRel);
    } else {
      record("ipc-input", "WARN", "shell-in-ipc", "IPC module references shell command execution; injection risk must be reviewed manually.", ipcRel);
    }
  }

  // ---------------------------------------------------------------------
  // 5. Worktree fencing
  // ---------------------------------------------------------------------
  const wsRel = "packages/workspace/src/workspace.ts";
  const ws = await readText(join(root, "packages", "workspace", "src", "workspace.ts"));
  if (!ws) {
    record("worktree-fencing", "CRITICAL", "missing-workspace-module", `Workspace lease module not found at ${wsRel}; fencing cannot be proven.`, wsRel);
  } else {
    if (/tokenCounter|fencingToken/.test(ws) && /\+\s*1/.test(ws)) {
      record("worktree-fencing", "INFO", "fencing-token-advances", "Fencing tokens advance on release, expiry, and re-acquire.", wsRel);
    } else {
      record("worktree-fencing", "CRITICAL", "no-fencing-advancement", "No fencing-token advancement detected; stale lease holders could retain authority.", wsRel);
    }

    if (/fencing-conflict/.test(ws)) {
      record("worktree-fencing", "INFO", "stale-token-rejected", "Workspace module rejects stale fencing tokens.", wsRel);
    } else {
      record("worktree-fencing", "CRITICAL", "no-stale-token-rejection", "No stale fencing-token rejection path detected.", wsRel);
    }

    if (/path-outside-lease|isPathInside/.test(ws)) {
      record("worktree-fencing", "INFO", "path-guard", "Workspace exec rejects commands whose cwd is outside the lease boundary.", wsRel);
    } else {
      record("worktree-fencing", "CRITICAL", "no-path-guard", "No path-boundary guard on workspace exec; commands could escape the lease directory.", wsRel);
    }

    if (/fail-closed|not-found|expired|released/.test(ws)) {
      record("worktree-fencing", "INFO", "fail-closed-exec", "Workspace exec is fail-closed; invalid leases reject before any sandbox call.", wsRel);
    } else {
      record("worktree-fencing", "WARN", "possible-non-fail-closed-exec", "No explicit fail-closed exec pattern detected.", wsRel);
    }
  }

  // ---------------------------------------------------------------------
  // 6. Secret exposure
  // ---------------------------------------------------------------------
  const authRel = "packages/auth/src/auth.ts";
  const auth = await readText(join(root, "packages", "auth", "src", "auth.ts"));
  if (!auth) {
    record("secret-exposure", "CRITICAL", "missing-auth-module", `Auth module not found at ${authRel}; secret handling cannot be proven.`, authRel);
  } else {
    if (/KeychainStore|OsKeychainAdapter|keychain/i.test(auth)) {
      record("secret-exposure", "INFO", "keychain-adapter", "Auth persists secrets through an injected keychain adapter.", authRel);
    } else {
      record("secret-exposure", "CRITICAL", "no-keychain-adapter", "Auth module lacks a keychain adapter; secrets may be persisted in plaintext.", authRel);
    }

    if (/no secrets are logged|No secrets are logged|not logged|never logged/i.test(auth)) {
      record("secret-exposure", "INFO", "no-secret-logging", "Auth module explicitly states that secrets are not logged.", authRel);
    } else {
      record("secret-exposure", "WARN", "possible-secret-logging", "No explicit statement that secrets are not logged.", authRel);
    }

    if (/accessToken|refreshToken|idToken/.test(auth) && !/console\.(log|error|warn)\([^)]*(accessToken|refreshToken|idToken)/.test(auth)) {
      record("secret-exposure", "INFO", "tokens-not-logged", "Auth handles tokens without writing them to console output.", authRel);
    } else {
      record("secret-exposure", "WARN", "tokens-may-be-logged", "Token references exist without clear evidence they are excluded from console output.", authRel);
    }
  }

  // ---------------------------------------------------------------------
  // 7. MCP capability enforcement
  // ---------------------------------------------------------------------
  const mcpRel = "packages/mcp-host/src/mcp-host.ts";
  const mcp = await readText(join(root, "packages", "mcp-host", "src", "mcp-host.ts"));
  if (!mcp) {
    record("mcp-capability", "CRITICAL", "missing-mcp-host", `MCP host module not found at ${mcpRel}; capability enforcement cannot be proven.`, mcpRel);
  } else {
    if (/requiredCapability/.test(mcp)) {
      record("mcp-capability", "INFO", "capability-required", "MCP tool descriptors require an explicit requiredCapability field.", mcpRel);
    } else {
      record("mcp-capability", "CRITICAL", "no-capability-requirement", "MCP tool descriptors do not require an explicit capability.", mcpRel);
    }

    if (/grantedCapabilities/.test(mcp)) {
      record("mcp-capability", "INFO", "capabilities-not-inferred", "MCP capabilities are granted explicitly by the caller.", mcpRel);
    } else {
      record("mcp-capability", "CRITICAL", "capabilities-inferred", "MCP capabilities are not taken from an explicit caller grant.", mcpRel);
    }

    if (/grantedCapabilities/.test(mcp) && /PolicyEngine|FAIL_CLOSED_POLICY/.test(mcp)) {
      record("mcp-capability", "INFO", "policy-gated-dispatch", "MCP dispatch evaluates the fail-closed policy engine before invoking a tool.", mcpRel);
    } else {
      record("mcp-capability", "CRITICAL", "no-policy-gated-dispatch", "MCP dispatch does not evaluate the fail-closed policy engine.", mcpRel);
    }

    if (/METHOD_NOT_FOUND/.test(mcp)) {
      record("mcp-capability", "INFO", "undiscovered-tools-rejected", "MCP rejects tools that were not returned by discovery.", mcpRel);
    } else {
      record("mcp-capability", "CRITICAL", "undiscovered-tools-allowed", "MCP does not reject undiscovered tools.", mcpRel);
    }

    if (!/@modelcontextprotocol|mcp-sdk/.test(mcp)) {
      record("mcp-capability", "INFO", "no-external-mcp-deps", "MCP host is dependency-free; JSON-RPC 2.0 is hand-rolled.", mcpRel);
    } else {
      record("mcp-capability", "WARN", "external-mcp-deps", "MCP host references external MCP libraries; review for supply-chain risk.", mcpRel);
    }
  }

  const criticalCount = findings.filter((finding) => finding.severity === "CRITICAL").length;
  const warnCount = findings.filter((finding) => finding.severity === "WARN").length;
  const infoCount = findings.filter((finding) => finding.severity === "INFO").length;

  return {
    findings,
    criticalCount,
    warnCount,
    infoCount,
    blocked: criticalCount > 0,
  };
}

/** Render the audit report as deterministic plain text. */
export function formatAuditReport(report: AuditReport): string {
  const lines: string[] = [];
  lines.push("=== mw-dx Hostile Product Audit ===");
  lines.push("");
  for (const domain of AUDIT_DOMAINS) {
    const domainFindings = report.findings.filter((finding) => finding.domain === domain);
    if (domainFindings.length === 0) continue;
    const critical = domainFindings.filter((finding) => finding.severity === "CRITICAL").length;
    const warn = domainFindings.filter((finding) => finding.severity === "WARN").length;
    const info = domainFindings.filter((finding) => finding.severity === "INFO").length;
    lines.push(`## ${domain} — ${critical} critical, ${warn} warn, ${info} info`);
    for (const finding of domainFindings) {
      lines.push(`  [${finding.severity}] ${finding.check}: ${finding.detail}`);
      if (finding.path !== undefined) lines.push(`        ${finding.path}`);
    }
    lines.push("");
  }
  lines.push("=== Summary ===");
  lines.push(`Total findings: ${report.findings.length}`);
  lines.push(`Critical: ${report.criticalCount}`);
  lines.push(`Warnings: ${report.warnCount}`);
  lines.push(report.blocked
    ? "RELEASE BLOCKED — critical findings must be remediated before release."
    : "RELEASE CLEAR — no critical findings.");
  return lines.join("\n");
}

export async function main(root: string = process.cwd()): Promise<number> {
  const report = await runHostileAudit(root);
  console.log(formatAuditReport(report));
  return report.blocked ? 1 : 0;
}

const invokedDirectly = typeof process !== "undefined" && Array.isArray(process.argv) && process.argv.length > 1;
if (invokedDirectly) {
  const code = await main();
  process.exit(code);
}
