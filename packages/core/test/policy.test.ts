import { describe, expect, test } from "bun:test";
import {
  FAIL_CLOSED_POLICY,
  POLICY_CAPABILITY_DECLARATION,
  POLICY_DECISION_CODES,
  POLICY_PROTOCOL_VERSION,
  PolicyDeniedError,
  PolicyEngine,
  RISK_TIERS,
  authorizeDaemonAction,
  canonicalChallengePayload,
  evaluatePolicy,
  requiresHumanApproval,
  riskTierRank,
  type HumanApproval,
  type PolicyAction,
  type PolicyContext,
  type SignedChallengeMetadata,
} from "../src/policy";

const action = (overrides: Partial<PolicyAction> = {}): PolicyAction => ({
  id: "action-1",
  name: "daemon.health",
  tier: "R0",
  capability: "daemon.health.read",
  ...overrides,
});

const now = 1_700_000_000_000;

function signedContext(
  target: PolicyAction,
  overrides: Partial<SignedChallengeMetadata> = {},
  approvalOverrides: Partial<HumanApproval> = {},
): PolicyContext {
  const baseChallenge = {
    id: "challenge-1",
    nonce: "nonce-1",
    issuedAtMs: now - 1_000,
    expiresAtMs: now + 60_000,
    signature: "valid-signature",
    algorithm: "hmac-sha256" as const,
    payload: "",
    signer: "key-1",
  };
  const challenge: SignedChallengeMetadata = {
    ...baseChallenge,
    payload: canonicalChallengePayload(target, baseChallenge),
    ...overrides,
  };
  if (overrides.payload !== undefined || overrides.nonce !== undefined) {
    const recomputeBase = { ...challenge, nonce: overrides.nonce ?? baseChallenge.nonce };
    challenge.payload = canonicalChallengePayload(target, recomputeBase);
    if (overrides.payload !== undefined) challenge.payload = overrides.payload;
  }
  const approval: HumanApproval = {
    id: "approval-1",
    approver: "rocksoul",
    approvedAtMs: now - 500,
    expiresAtMs: now + 30_000,
    actionId: target.id,
    challengeId: challenge.id,
    ...approvalOverrides,
  };
  return {
    capabilities: [target.capability],
    approvals: [approval],
    challenges: [challenge],
    verifyChallenge: (candidate, expectedPayload) =>
      candidate.signature === "valid-signature" && candidate.payload === expectedPayload,
    now,
  };
}

describe("Policy types and constants", () => {
  test("defines protocol version and risk tiers", () => {
    expect(POLICY_PROTOCOL_VERSION).toBe("2025.12");
    expect(RISK_TIERS).toEqual(["R0", "R1", "R2", "R3"]);
    expect(riskTierRank("R0")).toBe(0);
    expect(riskTierRank("R3")).toBe(3);
    expect(requiresHumanApproval("R0")).toBe(false);
    expect(requiresHumanApproval("R1")).toBe(true);
    expect(requiresHumanApproval("R2")).toBe(true);
    expect(requiresHumanApproval("R3")).toBe(true);
  });

  test("default policy is explicit deny", () => {
    expect(FAIL_CLOSED_POLICY.version).toBe(POLICY_PROTOCOL_VERSION);
    expect(FAIL_CLOSED_POLICY.defaultVerdict).toBe("deny");
    expect(FAIL_CLOSED_POLICY.rules.length).toBeGreaterThan(0);
    for (const rule of FAIL_CLOSED_POLICY.rules) {
      expect(["allow", "deny", "unknown"]).toContain(rule.verdict);
    }
  });

  test("defines decision codes", () => {
    expect(POLICY_DECISION_CODES).toContain("ALLOWED");
    expect(POLICY_DECISION_CODES).toContain("UNKNOWN_ACTION");
    expect(POLICY_DECISION_CODES).toContain("R1_APPROVAL_REQUIRED");
    expect(POLICY_DECISION_CODES).toContain("CHALLENGE_SIGNATURE_INVALID");
  });

  test("declares policy capability", () => {
    expect(POLICY_CAPABILITY_DECLARATION.protocolVersion).toBe(POLICY_PROTOCOL_VERSION);
    expect(POLICY_CAPABILITY_DECLARATION.id).toBe("mw-dx.policy");
    expect(POLICY_CAPABILITY_DECLARATION.provides).toContain("core.policy.evaluate");
  });
});

describe("R0 policy evaluation", () => {
  const engine = new PolicyEngine({ now: () => now });

  test("allows explicit R0 rule with capability", () => {
    const result = engine.evaluate(action(), { capabilities: ["daemon.health.read"], now });
    expect(result.allowed).toBe(true);
    expect(result.verdict).toBe("allow");
    expect(result.codes).toContain("ALLOWED");
    expect(result.matchedRuleId).toBe("r0.daemon.health.read");
    expect(result.requiresHumanApproval).toBe(false);
  });

  test("denies R0 without capability", () => {
    const result = engine.evaluate(action(), { capabilities: [], now });
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("MISSING_CAPABILITY");
  });

  test("denies unknown action", () => {
    const result = engine.evaluate(
      action({ name: "mystery.action", capability: "mystery.capability" }),
      { capabilities: ["mystery.capability"], now },
    );
    expect(result.allowed).toBe(false);
    expect(result.verdict).toBe("deny");
    expect(result.codes).toContain("UNKNOWN_ACTION");
    expect(result.matchedRuleId).toBeNull();
  });

  test("denies explicit deny rule", () => {
    const result = engine.evaluate(
      action({
        name: "daemon.remote.connect",
        capability: "daemon.remote.connect",
        resource: "https://example.com",
      }),
      { capabilities: ["daemon.remote.connect"], now },
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("POLICY_DENY");
  });

  test("denies malformed action", () => {
    const result = engine.evaluate(
      action({ id: "", name: "", tier: "R9" as never, capability: "" }),
      { now },
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("INVALID_ACTION");
    expect(result.tier).toBeNull();
  });

  test("metadata match is fail closed", () => {
    const rpcAction = action({
      name: "daemon.rpc.call",
      capability: "daemon.rpc.read",
      metadata: { access: "read" },
    });
    expect(engine.evaluate(rpcAction, { capabilities: ["daemon.rpc.read"], now }).allowed).toBe(true);
    const writeLike = action({
      name: "daemon.rpc.call",
      capability: "daemon.rpc.read",
      metadata: { access: "write" },
    });
    expect(engine.evaluate(writeLike, { capabilities: ["daemon.rpc.read"], now }).allowed).toBe(false);
  });
});

describe("R1+ human approval", () => {
  const engine = new PolicyEngine({ now: () => now });

  test("denies R1 without approval", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
      resource: "echo hi",
    });
    const result = engine.evaluate(target, {
      capabilities: ["shell.execute"],
      now,
    });
    expect(result.allowed).toBe(false);
    expect(result.requiresHumanApproval).toBe(true);
    expect(result.codes).toContain("R1_APPROVAL_REQUIRED");
    expect(result.codes).toContain("MISSING_APPROVAL");
  });

  test("denies R1 without verifier", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const context = signedContext(target);
    delete (context as { verifyChallenge?: unknown }).verifyChallenge;
    const result = engine.evaluate(target, context);
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("CHALLENGE_VERIFIER_MISSING");
  });

  test("allows R1 with verified signed challenge and approval", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
      resource: "echo hi",
    });
    const result = engine.evaluate(target, signedContext(target));
    expect(result.allowed).toBe(true);
    expect(result.codes).toEqual(["ALLOWED"]);
    expect(result.requiresHumanApproval).toBe(true);
  });

  test("denies invalid challenge signature", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const result = engine.evaluate(
      target,
      signedContext(target, { signature: "tampered" }),
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("CHALLENGE_SIGNATURE_INVALID");
  });

  test("denies expired challenge", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const result = engine.evaluate(
      target,
      signedContext(target, { expiresAtMs: now - 1 }),
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("INVALID_CHALLENGE");
  });

  test("denies approval for another action", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const result = engine.evaluate(
      target,
      signedContext(target, {}, { actionId: "different-action" }),
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("MISSING_APPROVAL");
  });

  test("denies expired approval", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const result = engine.evaluate(
      target,
      signedContext(target, {}, { expiresAtMs: now - 1 }),
    );
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("APPROVAL_EXPIRED");
  });

  test("denies approval without approver identity", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const result = engine.evaluate(target, signedContext(target, {}, { approver: "" }));
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("APPROVER_REQUIRED");
  });

  test("R2 and R3 remain gated", () => {
    const r2 = action({
      name: "daemon.config.write",
      tier: "R2",
      capability: "daemon.config.write",
    });
    const r3 = action({
      name: "daemon.resource.delete",
      tier: "R3",
      capability: "daemon.resource.delete",
    });
    expect(engine.evaluate(r2, { capabilities: ["daemon.config.write"], now }).allowed).toBe(false);
    expect(engine.evaluate(r3, { capabilities: ["daemon.resource.delete"], now }).allowed).toBe(false);
    expect(engine.evaluate(r2, signedContext(r2)).allowed).toBe(true);
    expect(engine.evaluate(r3, signedContext(r3)).allowed).toBe(true);
  });

  test("verifier exceptions fail closed", () => {
    const target = action({
      name: "shell.command",
      tier: "R1",
      capability: "shell.execute",
    });
    const context = signedContext(target);
    const result = engine.evaluate(target, {
      ...context,
      verifyChallenge: () => {
        throw new Error("verifier down");
      },
    });
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("CHALLENGE_SIGNATURE_INVALID");
  });
});

describe("authorization helpers", () => {
  test("authorize returns the action when allowed", () => {
    const target = action();
    const context: PolicyContext = { capabilities: ["daemon.health.read"], now };
    expect(authorizeDaemonAction(target, context)).toBe(target);
    expect(() => evaluatePolicy(target, context)).not.toThrow();
  });

  test("authorize throws typed denial for denied action", () => {
    const target = action({
      name: "daemon.remote.connect",
      capability: "daemon.remote.connect",
    });
    expect(() => authorizeDaemonAction(target, { capabilities: ["daemon.remote.connect"], now })).toThrow(
      PolicyDeniedError,
    );
    try {
      authorizeDaemonAction(target, { capabilities: ["daemon.remote.connect"], now });
    } catch (error) {
      expect(error).toBeInstanceOf(PolicyDeniedError);
      expect((error as PolicyDeniedError).decision.codes).toContain("POLICY_DENY");
    }
  });

  test("custom document cannot default allow", () => {
    const engine = new PolicyEngine({
      document: {
        version: POLICY_PROTOCOL_VERSION,
        defaultVerdict: "deny",
        rules: [],
      },
      now: () => now,
    });
    const result = engine.evaluate(action(), { capabilities: ["daemon.health.read"], now });
    expect(result.allowed).toBe(false);
    expect(result.codes).toContain("UNKNOWN_ACTION");
  });
});
