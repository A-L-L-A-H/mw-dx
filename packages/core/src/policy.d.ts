export declare const POLICY_PROTOCOL_VERSION: "2025.12";
export declare const RISK_TIERS: readonly ["R0", "R1", "R2", "R3"];
export type RiskTier = (typeof RISK_TIERS)[number];
export type PolicyRuleVerdict = "allow" | "deny" | "unknown";
export type PolicyVerdict = "allow" | "deny";
export declare const POLICY_DECISION_CODES: readonly ["ALLOWED", "INVALID_ACTION", "POLICY_DENY", "UNKNOWN_ACTION", "MISSING_CAPABILITY", "R1_APPROVAL_REQUIRED", "CHALLENGE_VERIFIER_MISSING", "SIGNED_CHALLENGE_REQUIRED", "INVALID_CHALLENGE", "CHALLENGE_SIGNATURE_INVALID", "MISSING_APPROVAL", "APPROVAL_SCOPE_MISMATCH", "APPROVER_REQUIRED", "APPROVAL_NOT_YET_VALID", "APPROVAL_EXPIRED"];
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
export type PolicyChallengeVerifier = (challenge: SignedChallengeMetadata, expectedPayload: string) => boolean;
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
export declare class PolicyDeniedError extends Error {
    readonly decision: PolicyDecision;
    constructor(action: PolicyAction, decision: PolicyDecision);
}
/** Explicit deny rules and a deny-only implicit default. */
export declare const FAIL_CLOSED_POLICY: PolicyDocument;
export declare const DEFAULT_POLICY_DOCUMENT: PolicyDocument;
export declare function riskTierRank(tier: RiskTier): number;
export declare function requiresHumanApproval(tier: RiskTier): boolean;
/** Canonical payload that a signed challenge must cover. */
export declare function canonicalChallengePayload(action: PolicyAction, challenge: Pick<SignedChallengeMetadata, "nonce">): string;
export declare function validateChallengeMetadata(challenge: SignedChallengeMetadata | undefined, expectedPayload: string, now: number): string[];
export declare class PolicyEngine {
    #private;
    readonly document: PolicyDocument;
    constructor(options?: PolicyEngineOptions);
    evaluate(action: PolicyAction, context?: PolicyContext): PolicyDecision;
    authorize(action: PolicyAction, context?: PolicyContext): PolicyAction;
}
export declare function evaluatePolicy(action: PolicyAction, context?: PolicyContext): PolicyDecision;
export declare function authorizeDaemonAction(action: PolicyAction, context?: PolicyContext): PolicyAction;
export declare const POLICY_CAPABILITY_DECLARATION: Readonly<{
    protocolVersion: "2025.12";
    id: "mw-dx.policy";
    name: "policy";
    moduleId: "mw-dx.core";
    description: "Fail-closed R0-R3 daemon policy evaluation with human approval and signed challenge enforcement.";
    provides: readonly string[];
    requires: readonly string[];
    requiresDaemon: readonly never[];
}>;
