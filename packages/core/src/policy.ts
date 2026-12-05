// Fail-closed R0-R3 policy evaluation for daemon actions.
//
// This module is intentionally dependency-free. Every unknown action, malformed
// input, missing capability, or unverified approval resolves to `deny`; only an
// explicit rule verdict of `allow` can produce `allowed: true`. R1 and above
// additionally require a human approval path backed by signed challenge
// metadata.

export const POLICY_PROTOCOL_VERSION = "2025.12" as const;

export const RISK_TIERS = ["R0", "R1", "R2", "R3"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export type PolicyRuleVerdict = "allow" | "deny" | "unknown";
export type PolicyVerdict = "allow" | "deny";

export const POLICY_DECISION_CODES = [
  "ALLOWED",
  "INVALID_ACTION",
  "POLICY_DENY",
  "UNKNOWN_ACTION",
  "MISSING_CAPABILITY",
  "R1_APPROVAL_REQUIRED",
  "CHALLENGE_VERIFIER_MISSING",
  "SIGNED_CHALLENGE_REQUIRED",
  "INVALID_CHALLENGE",
  "CHALLENGE_SIGNATURE_INVALID",
  "MISSING_APPROVAL",
  "APPROVAL_SCOPE_MISMATCH",
  "APPROVER_REQUIRED",
  "APPROVAL_NOT_YET_VALID",
  "APPROVAL_EXPIRED",
] as const;
export type PolicyDecisionCode = (typeof POLICY_DECISION_CODES)[number];

export interface PolicyAction {
  readonly id: string;
  readonly name: string;
  readonly tier: RiskTier;
  readonly capability: string;
  readonly daemon?: string;
  readonly resource?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null | undefined>>;
}

export interface PolicyMetadataMatch {
  readonly [key: string]: string | number | boolean | null;
}

export interface PolicyRule {
  readonly id: string;
  readonly verdict: PolicyRuleVerdict;
  readonly actionId?: string;
  readonly actionName?: string;
  readonly tier?: RiskTier;
  readonly capability?: string;
  readonly daemon?: string;
  readonly resource?: string;
  readonly metadataMatch?: PolicyMetadataMatch;
  readonly reason?: string;
}

export interface PolicyDocument {
  readonly version: typeof POLICY_PROTOCOL_VERSION;
  readonly defaultVerdict: "deny";
  readonly rules: readonly PolicyRule[];
}

export interface SignedChallengeMetadata {
  readonly id: string;
  readonly nonce: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly signature: string;
  readonly algorithm: "hmac-sha256" | "ed25519" | "rsa-pss-sha256";
  readonly payload: string;
  readonly signer?: string;
}

export interface HumanApproval {
  readonly id: string;
  readonly approver: string;
  readonly approvedAtMs: number;
  readonly expiresAtMs: number;
  readonly actionId: string;
  readonly challengeId: string;
  readonly scope?: string;
}

export type PolicyChallengeVerifier = (
  challenge: SignedChallengeMetadata,
  expectedPayload: string,
) => boolean;

export interface PolicyContext {
  readonly capabilities?: readonly string[];
  readonly approvals?: readonly HumanApproval[];
  readonly challenges?: readonly SignedChallengeMetadata[];
  readonly verifyChallenge?: PolicyChallengeVerifier;
  readonly now?: number;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly verdict: PolicyVerdict;
  readonly tier: RiskTier | null;
  readonly codes: readonly PolicyDecisionCode[];
  readonly reasons: readonly string[];
  readonly matchedRuleId: string | null;
  readonly requiresHumanApproval: boolean;
}

export interface PolicyEngineOptions {
  readonly document?: PolicyDocument;
  readonly verifyChallenge?: PolicyChallengeVerifier;
  readonly now?: () => number;
}

export class PolicyDeniedError extends Error {
  readonly decision: PolicyDecision;

  constructor(action: PolicyAction, decision: PolicyDecision) {
    const codes = decision.codes.length > 0 ? decision.codes.join(", ") : "POLICY_DENY";
    super(`Policy denied ${action.name} (${action.id}): ${codes}`);
    this.name = "PolicyDeniedError";
    this.decision = decision;
  }
}

/** Explicit deny rules and a deny-only implicit default. */
export const FAIL_CLOSED_POLICY: PolicyDocument = Object.freeze({
  version: POLICY_PROTOCOL_VERSION,
  defaultVerdict: "deny",
  rules: Object.freeze([
    Object.freeze({
      id: "r0.daemon.health.read",
      verdict: "allow" as const,
      actionName: "daemon.health",
      tier: "R0" as const,
      capability: "daemon.health.read",
      reason: "Read-only daemon health checks are R0.",
    }),
    Object.freeze({
      id: "r0.daemon.rpc.read",
      verdict: "allow" as const,
      actionName: "daemon.rpc.call",
      tier: "R0" as const,
      capability: "daemon.rpc.read",
      metadataMatch: Object.freeze({ access: "read" as const }),
      reason: "Explicitly marked read-only daemon RPC calls are R0.",
    }),
    Object.freeze({
      id: "r1.shell.command",
      verdict: "allow" as const,
      actionName: "shell.command",
      tier: "R1" as const,
      capability: "shell.execute",
      reason: "Shell commands require a human approval path.",
    }),
    Object.freeze({
      id: "r2.daemon.config.write",
      verdict: "allow" as const,
      actionName: "daemon.config.write",
      tier: "R2" as const,
      capability: "daemon.config.write",
      reason: "Daemon configuration writes require a human approval path.",
    }),
    Object.freeze({
      id: "r3.daemon.resource.delete",
      verdict: "allow" as const,
      actionName: "daemon.resource.delete",
      tier: "R3" as const,
      capability: "daemon.resource.delete",
      reason: "Destructive daemon actions require a human approval path.",
    }),
    Object.freeze({
      id: "deny.daemon.remote.connect",
      verdict: "deny" as const,
      actionName: "daemon.remote.connect",
      reason: "Implicit remote daemon connections are never allowed.",
    }),
  ]),
});

export const DEFAULT_POLICY_DOCUMENT = FAIL_CLOSED_POLICY;

export function riskTierRank(tier: RiskTier): number {
  return RISK_TIERS.indexOf(tier);
}

export function requiresHumanApproval(tier: RiskTier): boolean {
  return riskTierRank(tier) >= riskTierRank("R1");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRiskTier(value: unknown): value is RiskTier {
  return typeof value === "string" && (RISK_TIERS as readonly string[]).includes(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateAction(action: PolicyAction): string[] {
  const issues: string[] = [];
  if (!isRecord(action)) return ["action must be an object"];
  if (!nonEmptyString(action.id)) issues.push("action.id must be a non-empty string");
  if (!nonEmptyString(action.name)) issues.push("action.name must be a non-empty string");
  if (!isRiskTier(action.tier)) issues.push("action.tier must be R0, R1, R2, or R3");
  if (!nonEmptyString(action.capability)) issues.push("action.capability must be a non-empty string");
  if (action.daemon !== undefined && !nonEmptyString(action.daemon)) {
    issues.push("action.daemon must be a non-empty string when present");
  }
  if (action.resource !== undefined && !nonEmptyString(action.resource)) {
    issues.push("action.resource must be a non-empty string when present");
  }
  return issues;
}

function matchesRule(rule: PolicyRule, action: PolicyAction): boolean {
  if (rule.actionId !== undefined && rule.actionId !== action.id) return false;
  if (rule.actionName !== undefined && rule.actionName !== action.name) return false;
  if (rule.tier !== undefined && rule.tier !== action.tier) return false;
  if (rule.capability !== undefined && rule.capability !== action.capability) return false;
  if (rule.daemon !== undefined && rule.daemon !== action.daemon) return false;
  if (rule.resource !== undefined && rule.resource !== action.resource) return false;
  if (rule.metadataMatch !== undefined) {
    const metadata = action.metadata ?? {};
    for (const [key, expected] of Object.entries(rule.metadataMatch)) {
      if (metadata[key] !== expected) return false;
    }
  }
  return true;
}

/** Canonical payload that a signed challenge must cover. */
export function canonicalChallengePayload(
  action: PolicyAction,
  challenge: Pick<SignedChallengeMetadata, "nonce">,
): string {
  return JSON.stringify({
    v: 1,
    actionId: action.id,
    actionName: action.name,
    tier: action.tier,
    capability: action.capability,
    daemon: action.daemon ?? null,
    resource: action.resource ?? null,
    nonce: challenge.nonce,
  });
}

export function validateChallengeMetadata(
  challenge: SignedChallengeMetadata | undefined,
  expectedPayload: string,
  now: number,
): string[] {
  if (!challenge || !isRecord(challenge)) return ["signed challenge metadata is required"];
  const issues: string[] = [];
  if (!nonEmptyString(challenge.id)) issues.push("challenge.id must be a non-empty string");
  if (!nonEmptyString(challenge.nonce)) issues.push("challenge.nonce must be a non-empty string");
  if (!nonEmptyString(challenge.signature)) issues.push("challenge.signature must be a non-empty string");
  if (
    challenge.algorithm !== "hmac-sha256" &&
    challenge.algorithm !== "ed25519" &&
    challenge.algorithm !== "rsa-pss-sha256"
  ) {
    issues.push("challenge.algorithm must be an approved signature algorithm");
  }
  if (!Number.isFinite(challenge.issuedAtMs) || challenge.issuedAtMs <= 0) {
    issues.push("challenge.issuedAtMs must be a positive finite timestamp");
  }
  if (!Number.isFinite(challenge.expiresAtMs) || challenge.expiresAtMs <= challenge.issuedAtMs) {
    issues.push("challenge.expiresAtMs must be after issuedAtMs");
  }
  if (Number.isFinite(challenge.expiresAtMs) && challenge.expiresAtMs <= now) {
    issues.push("challenge has expired");
  }
  if (challenge.payload !== expectedPayload) issues.push("challenge payload does not match the action");
  return issues;
}

function decision(
  allowed: boolean,
  codes: readonly PolicyDecisionCode[],
  reasons: readonly string[],
  tier: RiskTier | null,
  matchedRuleId: string | null,
  approvalRequired: boolean,
): PolicyDecision {
  return {
    allowed,
    verdict: allowed ? "allow" : "deny",
    codes: Object.freeze([...codes]),
    reasons: Object.freeze([...reasons]),
    tier,
    matchedRuleId,
    requiresHumanApproval: approvalRequired,
  };
}

export class PolicyEngine {
  readonly document: PolicyDocument;
  readonly #verifyChallenge: PolicyChallengeVerifier | undefined;
  readonly #now: () => number;

  constructor(options: PolicyEngineOptions = {}) {
    this.document = options.document ?? FAIL_CLOSED_POLICY;
    this.#verifyChallenge = options.verifyChallenge;
    this.#now = options.now ?? (() => Date.now());
  }

  evaluate(action: PolicyAction, context: PolicyContext = {}): PolicyDecision {
    const invalidAction = validateAction(action);
    if (invalidAction.length > 0) {
      return decision(false, ["INVALID_ACTION"], invalidAction, null, null, false);
    }

    const tier = action.tier;
    const approvalRequired = requiresHumanApproval(tier);
    const rule = this.document.rules.find((candidate) => matchesRule(candidate, action));
    if (!rule) {
      return decision(
        false,
        ["UNKNOWN_ACTION"],
        ["No explicit policy rule matched this action."],
        tier,
        null,
        approvalRequired,
      );
    }
    if (rule.verdict !== "allow") {
      const code: PolicyDecisionCode = rule.verdict === "deny" ? "POLICY_DENY" : "UNKNOWN_ACTION";
      return decision(
        false,
        [code],
        [rule.reason ?? `Rule ${rule.id} does not allow this action.`],
        tier,
        rule.id,
        approvalRequired,
      );
    }

    const capabilities = new Set(context.capabilities ?? []);
    if (!capabilities.has(action.capability)) {
      return decision(
        false,
        ["MISSING_CAPABILITY"],
        [`Missing required capability: ${action.capability}`],
        tier,
        rule.id,
        approvalRequired,
      );
    }

    if (!approvalRequired) {
      return decision(true, ["ALLOWED"], ["Explicit R0 policy rule matched."], tier, rule.id, false);
    }

    const approvalIssues = this.#validateApproval(action, context, tier);
    if (approvalIssues.codes.length > 0) {
      return decision(false, approvalIssues.codes, approvalIssues.reasons, tier, rule.id, true);
    }

    return decision(
      true,
      ["ALLOWED"],
      ["Explicit policy rule matched and human approval was verified."],
      tier,
      rule.id,
      true,
    );
  }

  authorize(action: PolicyAction, context: PolicyContext = {}): PolicyAction {
    const result = this.evaluate(action, context);
    if (!result.allowed) throw new PolicyDeniedError(action, result);
    return action;
  }

  #validateApproval(
    action: PolicyAction,
    context: PolicyContext,
    _tier: RiskTier,
  ): { codes: PolicyDecisionCode[]; reasons: string[] } {
    const now = context.now ?? this.#now();
    const approvals = context.approvals ?? [];
    const approval = approvals.find((candidate) => candidate?.actionId === action.id);
    if (!approval) {
      return {
        codes: ["MISSING_APPROVAL", "R1_APPROVAL_REQUIRED"],
        reasons: ["R1 or higher actions require an explicit human approval."],
      };
    }
    if (!nonEmptyString(approval.approver)) {
      return {
        codes: ["APPROVER_REQUIRED"],
        reasons: ["Human approval must identify an approver."],
      };
    }
    if (!Number.isFinite(approval.approvedAtMs) || !Number.isFinite(approval.expiresAtMs)) {
      return {
        codes: ["INVALID_CHALLENGE"],
        reasons: ["Human approval timestamps must be finite."],
      };
    }
    if (approval.approvedAtMs > now) {
      return {
        codes: ["APPROVAL_NOT_YET_VALID"],
        reasons: ["Human approval is not valid yet."],
      };
    }
    if (approval.expiresAtMs <= now) {
      return {
        codes: ["APPROVAL_EXPIRED"],
        reasons: ["Human approval has expired."],
      };
    }

    const challenges = context.challenges ?? [];
    const challenge = challenges.find((candidate) => candidate?.id === approval.challengeId);
    const verifier = context.verifyChallenge ?? this.#verifyChallenge;
    if (!verifier) {
      return {
        codes: ["CHALLENGE_VERIFIER_MISSING"],
        reasons: ["A challenge signature verifier is required for R1 or higher actions."],
      };
    }
    if (!challenge) {
      return {
        codes: ["SIGNED_CHALLENGE_REQUIRED"],
        reasons: ["Human approval must reference signed challenge metadata."],
      };
    }

    const expectedPayload = canonicalChallengePayload(action, challenge);
    const challengeIssues = validateChallengeMetadata(challenge, expectedPayload, now);
    if (challengeIssues.length > 0) {
      return {
        codes: ["INVALID_CHALLENGE"],
        reasons: challengeIssues,
      };
    }

    let signatureValid = false;
    try {
      signatureValid = verifier(challenge, expectedPayload) === true;
    } catch {
      signatureValid = false;
    }
    if (!signatureValid) {
      return {
        codes: ["CHALLENGE_SIGNATURE_INVALID"],
        reasons: ["Signed challenge signature verification failed."],
      };
    }

    return { codes: [], reasons: [] };
  }
}

export function evaluatePolicy(action: PolicyAction, context: PolicyContext = {}): PolicyDecision {
  return new PolicyEngine().evaluate(action, context);
}

export function authorizeDaemonAction(
  action: PolicyAction,
  context: PolicyContext = {},
): PolicyAction {
  return new PolicyEngine().authorize(action, context);
}

export const POLICY_CAPABILITY_DECLARATION = Object.freeze({
  protocolVersion: POLICY_PROTOCOL_VERSION,
  id: "mw-dx.policy",
  name: "policy",
  moduleId: "mw-dx.core",
  description:
    "Fail-closed R0-R3 daemon policy evaluation with human approval and signed challenge enforcement.",
  provides: Object.freeze(["core.policy.evaluate", "core.policy.authorize"]),
  requires: Object.freeze(["core.daemon.discovery"]),
  requiresDaemon: Object.freeze([]),
});
