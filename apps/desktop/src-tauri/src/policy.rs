//! Fail-closed R0-R3 policy evaluation for daemon actions.
//!
//! Only an explicit rule verdict of `allow` can produce an allowed decision.
//! R1 and above additionally require a human approval path with signed challenge
//! metadata. This module depends only on `std` and `serde_json`.

use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub const POLICY_PROTOCOL_VERSION: &str = "2025.12";
pub const RISK_TIERS: [&str; 4] = ["R0", "R1", "R2", "R3"];

pub fn risk_tier_rank(tier: &str) -> Option<usize> {
    RISK_TIERS.iter().position(|candidate| *candidate == tier)
}

pub fn requires_human_approval(tier: &str) -> Option<bool> {
    risk_tier_rank(tier).map(|rank| rank >= 1)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyAction {
    pub id: String,
    pub name: String,
    pub tier: String,
    pub capability: String,
    pub daemon: Option<String>,
    pub resource: Option<String>,
    pub metadata: Option<Value>,
}

impl PolicyAction {
    pub fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        let id = non_empty_string(object.get("id")?)?;
        let name = non_empty_string(object.get("name")?)?;
        let tier = non_empty_string(object.get("tier")?)?;
        if risk_tier_rank(&tier).is_none() {
            return None;
        }
        let capability = non_empty_string(object.get("capability")?)?;
        let daemon = match object.get("daemon") {
            None | Some(Value::Null) => None,
            Some(value) => Some(non_empty_string(value)?),
        };
        let resource = match object.get("resource") {
            None | Some(Value::Null) => None,
            Some(value) => Some(non_empty_string(value)?),
        };
        let metadata = object.get("metadata").cloned();
        Some(Self {
            id,
            name,
            tier,
            capability,
            daemon,
            resource,
            metadata,
        })
    }

    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("id".to_string(), Value::String(self.id.clone()));
        object.insert("name".to_string(), Value::String(self.name.clone()));
        object.insert("tier".to_string(), Value::String(self.tier.clone()));
        object.insert(
            "capability".to_string(),
            Value::String(self.capability.clone()),
        );
        insert_optional_string(&mut object, "daemon", &self.daemon);
        insert_optional_string(&mut object, "resource", &self.resource);
        if let Some(metadata) = &self.metadata {
            object.insert("metadata".to_string(), metadata.clone());
        }
        Value::Object(object)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RuleVerdict {
    Allow,
    Deny,
    Unknown,
}

impl RuleVerdict {
    fn parse(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "allow" => Some(Self::Allow),
            "deny" => Some(Self::Deny),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyRule {
    pub id: String,
    pub verdict: RuleVerdict,
    pub action_id: Option<String>,
    pub action_name: Option<String>,
    pub tier: Option<String>,
    pub capability: Option<String>,
    pub daemon: Option<String>,
    pub resource: Option<String>,
    pub metadata_match: Option<Value>,
    pub reason: Option<String>,
}

impl PolicyRule {
    pub fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        Some(Self {
            id: non_empty_string(object.get("id")?)?,
            verdict: RuleVerdict::parse(object.get("verdict")?)?,
            action_id: optional_string(object.get("actionId"))?,
            action_name: optional_string(object.get("actionName"))?,
            tier: match optional_string(object.get("tier"))? {
                Some(tier) if risk_tier_rank(&tier).is_some() => Some(tier),
                None => None,
                Some(_) => return None,
            },
            capability: optional_string(object.get("capability"))?,
            daemon: optional_string(object.get("daemon"))?,
            resource: optional_string(object.get("resource"))?,
            metadata_match: match object.get("metadataMatch") {
                None | Some(Value::Null) => None,
                Some(Value::Object(_)) => Some(object.get("metadataMatch").cloned()?),
                Some(_) => return None,
            },
            reason: optional_string(object.get("reason"))?,
        })
    }

    fn matches(&self, action: &PolicyAction) -> bool {
        if self
            .action_id
            .as_deref()
            .is_some_and(|value| value != action.id)
        {
            return false;
        }
        if self
            .action_name
            .as_deref()
            .is_some_and(|value| value != action.name)
        {
            return false;
        }
        if self
            .tier
            .as_deref()
            .is_some_and(|value| value != action.tier)
        {
            return false;
        }
        if self
            .capability
            .as_deref()
            .is_some_and(|value| value != action.capability)
        {
            return false;
        }
        if self
            .daemon
            .as_deref()
            .is_some_and(|value| Some(value) != action.daemon.as_deref())
        {
            return false;
        }
        if self
            .resource
            .as_deref()
            .is_some_and(|value| Some(value) != action.resource.as_deref())
        {
            return false;
        }
        if let Some(expected) = &self.metadata_match {
            let Some(expected) = expected.as_object() else {
                return false;
            };
            let actual = action.metadata.as_ref().and_then(Value::as_object);
            for (key, value) in expected {
                if actual.and_then(|map| map.get(key)) != Some(value) {
                    return false;
                }
            }
        }
        true
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDocument {
    pub version: String,
    pub default_verdict: String,
    pub rules: Vec<PolicyRule>,
}

impl PolicyDocument {
    pub fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        let version = non_empty_string(object.get("version")?)?;
        let default_verdict = non_empty_string(object.get("defaultVerdict")?)?;
        if default_verdict != "deny" {
            return None;
        }
        let rules = object.get("rules")?.as_array()?;
        let rules = rules
            .iter()
            .map(PolicyRule::from_value)
            .collect::<Option<Vec<_>>>()?;
        Some(Self {
            version,
            default_verdict,
            rules,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedChallenge {
    pub id: String,
    pub nonce: String,
    pub issued_at_ms: i64,
    pub expires_at_ms: i64,
    pub signature: String,
    pub algorithm: String,
    pub payload: String,
    pub signer: Option<String>,
}

impl SignedChallenge {
    pub fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        let algorithm = non_empty_string(object.get("algorithm")?)?;
        if !matches!(
            algorithm.as_str(),
            "hmac-sha256" | "ed25519" | "rsa-pss-sha256"
        ) {
            return None;
        }
        Some(Self {
            id: non_empty_string(object.get("id")?)?,
            nonce: non_empty_string(object.get("nonce")?)?,
            issued_at_ms: object.get("issuedAtMs")?.as_i64()?,
            expires_at_ms: object.get("expiresAtMs")?.as_i64()?,
            signature: non_empty_string(object.get("signature")?)?,
            algorithm,
            payload: object.get("payload")?.as_str()?.to_string(),
            signer: optional_string(object.get("signer"))?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HumanApproval {
    pub id: String,
    pub approver: String,
    pub approved_at_ms: i64,
    pub expires_at_ms: i64,
    pub action_id: String,
    pub challenge_id: String,
    pub scope: Option<String>,
}

impl HumanApproval {
    pub fn from_value(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        Some(Self {
            id: non_empty_string(object.get("id")?)?,
            approver: non_empty_string(object.get("approver")?)?,
            approved_at_ms: object.get("approvedAtMs")?.as_i64()?,
            expires_at_ms: object.get("expiresAtMs")?.as_i64()?,
            action_id: non_empty_string(object.get("actionId")?)?,
            challenge_id: non_empty_string(object.get("challengeId")?)?,
            scope: optional_string(object.get("scope"))?,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyContext {
    pub capabilities: HashSet<String>,
    pub approvals: Vec<HumanApproval>,
    pub challenges: Vec<SignedChallenge>,
    pub now_ms: i64,
}

impl Default for PolicyContext {
    fn default() -> Self {
        Self {
            capabilities: HashSet::new(),
            approvals: Vec::new(),
            challenges: Vec::new(),
            now_ms: 0,
        }
    }
}

impl PolicyContext {
    pub fn from_value(value: &Value, now_ms: i64) -> Self {
        let mut context = Self {
            now_ms,
            ..Self::default()
        };
        let Some(object) = value.as_object() else {
            return context;
        };
        if let Some(Value::Array(values)) = object.get("capabilities") {
            for value in values {
                if let Some(capability) = value.as_str() {
                    context.capabilities.insert(capability.to_string());
                }
            }
        }
        if let Some(Value::Array(values)) = object.get("approvals") {
            context.approvals = values
                .iter()
                .filter_map(HumanApproval::from_value)
                .collect();
        }
        if let Some(Value::Array(values)) = object.get("challenges") {
            context.challenges = values
                .iter()
                .filter_map(SignedChallenge::from_value)
                .collect();
        }
        context
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyDecision {
    pub allowed: bool,
    pub verdict: String,
    pub tier: Option<String>,
    pub codes: Vec<String>,
    pub reasons: Vec<String>,
    pub matched_rule_id: Option<String>,
    pub requires_human_approval: bool,
}

impl PolicyDecision {
    fn deny(code: &str, reason: impl Into<String>, tier: Option<&str>, approval: bool) -> Self {
        Self {
            allowed: false,
            verdict: "deny".to_string(),
            tier: tier.map(str::to_string),
            codes: vec![code.to_string()],
            reasons: vec![reason.into()],
            matched_rule_id: None,
            requires_human_approval: approval,
        }
    }

    pub fn to_value(&self) -> Value {
        json!({
            "allowed": self.allowed,
            "verdict": self.verdict,
            "tier": self.tier,
            "codes": self.codes,
            "reasons": self.reasons,
            "matchedRuleId": self.matched_rule_id,
            "requiresHumanApproval": self.requires_human_approval,
        })
    }
}

fn non_empty_string(value: &Value) -> Option<String> {
    let text = value.as_str()?.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn optional_string(value: Option<&Value>) -> Option<Option<String>> {
    match value {
        None | Some(Value::Null) => Some(None),
        Some(value) => non_empty_string(value).map(Some),
    }
}

fn insert_optional_string(map: &mut Map<String, Value>, key: &str, value: &Option<String>) {
    match value {
        Some(value) => {
            map.insert(key.to_string(), Value::String(value.clone()));
        }
        None => {
            map.insert(key.to_string(), Value::Null);
        }
    }
}

pub fn canonical_challenge_payload(action: &PolicyAction, challenge: &SignedChallenge) -> String {
    let mut canonical = action.to_value();
    if let Some(object) = canonical.as_object_mut() {
        object.insert("nonce".to_string(), Value::String(challenge.nonce.clone()));
        object.insert("v".to_string(), Value::from(1));
    }
    serde_json::to_string(&canonical).unwrap_or_default()
}

pub fn fail_closed_document() -> PolicyDocument {
    let rules = vec![
        json!({
            "id": "r0.daemon.health.read",
            "verdict": "allow",
            "actionName": "daemon.health",
            "tier": "R0",
            "capability": "daemon.health.read"
        }),
        json!({
            "id": "r0.daemon.rpc.read",
            "verdict": "allow",
            "actionName": "daemon.rpc.call",
            "tier": "R0",
            "capability": "daemon.rpc.read",
            "metadataMatch": { "access": "read" }
        }),
        json!({
            "id": "r1.shell.command",
            "verdict": "allow",
            "actionName": "shell.command",
            "tier": "R1",
            "capability": "shell.execute"
        }),
        json!({
            "id": "r2.daemon.config.write",
            "verdict": "allow",
            "actionName": "daemon.config.write",
            "tier": "R2",
            "capability": "daemon.config.write"
        }),
        json!({
            "id": "r3.daemon.resource.delete",
            "verdict": "allow",
            "actionName": "daemon.resource.delete",
            "tier": "R3",
            "capability": "daemon.resource.delete"
        }),
        json!({
            "id": "deny.daemon.remote.connect",
            "verdict": "deny",
            "actionName": "daemon.remote.connect"
        }),
    ];
    PolicyDocument::from_value(&json!({
        "version": POLICY_PROTOCOL_VERSION,
        "defaultVerdict": "deny",
        "rules": rules,
    }))
    .expect("built-in policy must parse")
}

pub trait ChallengeVerifier: Send + Sync {
    fn verify(&self, challenge: &SignedChallenge, expected_payload: &str) -> bool;
}

pub struct PolicyEngine {
    document: PolicyDocument,
}

impl PolicyEngine {
    pub fn new(document: PolicyDocument) -> Self {
        Self { document }
    }

    pub fn default_document() -> Self {
        Self::new(fail_closed_document())
    }

    pub fn evaluate(
        &self,
        action: &PolicyAction,
        context: &PolicyContext,
        verifier: Option<&dyn ChallengeVerifier>,
    ) -> PolicyDecision {
        let approval_required = requires_human_approval(&action.tier).unwrap_or(false);
        let rule = self.document.rules.iter().find(|rule| rule.matches(action));
        let Some(rule) = rule else {
            return PolicyDecision::deny(
                "UNKNOWN_ACTION",
                "No explicit policy rule matched this action.",
                Some(&action.tier),
                approval_required,
            );
        };
        if rule.verdict != RuleVerdict::Allow {
            let code = if rule.verdict == RuleVerdict::Deny {
                "POLICY_DENY"
            } else {
                "UNKNOWN_ACTION"
            };
            return PolicyDecision::deny(
                code,
                rule.reason
                    .clone()
                    .unwrap_or_else(|| format!("Rule {} does not allow this action.", rule.id)),
                Some(&action.tier),
                approval_required,
            );
        }
        if !context.capabilities.contains(&action.capability) {
            return PolicyDecision::deny(
                "MISSING_CAPABILITY",
                format!("Missing required capability: {}", action.capability),
                Some(&action.tier),
                approval_required,
            );
        }
        if !approval_required {
            return PolicyDecision {
                allowed: true,
                verdict: "allow".to_string(),
                tier: Some(action.tier.clone()),
                codes: vec!["ALLOWED".to_string()],
                reasons: vec!["Explicit R0 policy rule matched.".to_string()],
                matched_rule_id: Some(rule.id.clone()),
                requires_human_approval: false,
            };
        }
        match self.validate_approval(action, context, verifier) {
            Ok(()) => PolicyDecision {
                allowed: true,
                verdict: "allow".to_string(),
                tier: Some(action.tier.clone()),
                codes: vec!["ALLOWED".to_string()],
                reasons: vec!["Policy rule matched and human approval was verified.".to_string()],
                matched_rule_id: Some(rule.id.clone()),
                requires_human_approval: true,
            },
            Err((code, reason)) => PolicyDecision {
                allowed: false,
                verdict: "deny".to_string(),
                tier: Some(action.tier.clone()),
                codes: vec![code.to_string(), "R1_APPROVAL_REQUIRED".to_string()],
                reasons: vec![reason],
                matched_rule_id: Some(rule.id.clone()),
                requires_human_approval: true,
            },
        }
    }

    pub fn authorize(
        &self,
        action: &PolicyAction,
        context: &PolicyContext,
        verifier: Option<&dyn ChallengeVerifier>,
    ) -> Result<(), PolicyDecision> {
        let decision = self.evaluate(action, context, verifier);
        if decision.allowed {
            Ok(())
        } else {
            Err(decision)
        }
    }

    fn validate_approval(
        &self,
        action: &PolicyAction,
        context: &PolicyContext,
        verifier: Option<&dyn ChallengeVerifier>,
    ) -> Result<(), (&'static str, String)> {
        let approval = context
            .approvals
            .iter()
            .find(|approval| approval.action_id == action.id)
            .ok_or_else(|| {
                (
                    "MISSING_APPROVAL",
                    "R1 or higher actions require an explicit human approval.".to_string(),
                )
            })?;
        if approval.approved_at_ms > context.now_ms {
            return Err((
                "APPROVAL_NOT_YET_VALID",
                "Human approval is not valid yet.".to_string(),
            ));
        }
        if approval.expires_at_ms <= context.now_ms {
            return Err((
                "APPROVAL_EXPIRED",
                "Human approval has expired.".to_string(),
            ));
        }
        let challenge = context
            .challenges
            .iter()
            .find(|challenge| challenge.id == approval.challenge_id)
            .ok_or_else(|| {
                (
                    "SIGNED_CHALLENGE_REQUIRED",
                    "Human approval must reference signed challenge metadata.".to_string(),
                )
            })?;
        let verifier = verifier.ok_or_else(|| {
            (
                "CHALLENGE_VERIFIER_MISSING",
                "A challenge signature verifier is required for R1 or higher actions.".to_string(),
            )
        })?;
        if challenge.issued_at_ms <= 0 || challenge.expires_at_ms <= challenge.issued_at_ms {
            return Err((
                "INVALID_CHALLENGE",
                "Challenge timestamps are invalid.".to_string(),
            ));
        }
        if challenge.expires_at_ms <= context.now_ms {
            return Err(("INVALID_CHALLENGE", "Challenge has expired.".to_string()));
        }
        let expected_payload = canonical_challenge_payload(action, challenge);
        if challenge.payload != expected_payload {
            return Err((
                "INVALID_CHALLENGE",
                "Challenge payload does not match the action.".to_string(),
            ));
        }
        if !verifier.verify(challenge, &expected_payload) {
            return Err((
                "CHALLENGE_SIGNATURE_INVALID",
                "Signed challenge signature verification failed.".to_string(),
            ));
        }
        Ok(())
    }
}

pub struct FixedVerifier {
    pub valid_signature: String,
}

impl ChallengeVerifier for FixedVerifier {
    fn verify(&self, challenge: &SignedChallenge, _expected_payload: &str) -> bool {
        challenge.signature == self.valid_signature
    }
}

pub const POLICY_CAPABILITY_DECLARATION: &str = r#"{
  "protocolVersion": "2025.12",
  "id": "mw-dx.policy",
  "name": "policy",
  "moduleId": "mw-dx.core",
  "description": "Fail-closed R0-R3 daemon policy evaluation with human approval and signed challenge enforcement.",
  "provides": ["core.policy.evaluate", "core.policy.authorize"],
  "requires": ["core.daemon.discovery"],
  "requiresDaemon": []
}"#;

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_700_000_000_000;

    fn action(overrides: &Value) -> PolicyAction {
        let base = json!({
            "id": "action-1",
            "name": "daemon.health",
            "tier": "R0",
            "capability": "daemon.health.read"
        });
        let merged = match (base.as_object(), overrides.as_object()) {
            (Some(base), Some(overrides)) => {
                let mut merged = base.clone();
                for (key, value) in overrides {
                    merged.insert(key.clone(), value.clone());
                }
                Value::Object(merged)
            }
            _ => overrides.clone(),
        };
        PolicyAction::from_value(&merged).expect("valid test action")
    }

    fn context(target: &PolicyAction) -> PolicyContext {
        let challenge = SignedChallenge {
            id: "challenge-1".to_string(),
            nonce: "nonce-1".to_string(),
            issued_at_ms: NOW - 1_000,
            expires_at_ms: NOW + 60_000,
            signature: "valid-signature".to_string(),
            algorithm: "hmac-sha256".to_string(),
            payload: String::new(),
            signer: Some("key-1".to_string()),
        };
        let expected_payload = canonical_challenge_payload(target, &challenge);
        let challenge = SignedChallenge {
            payload: expected_payload,
            ..challenge
        };
        PolicyContext {
            capabilities: HashSet::from([target.capability.clone()]),
            approvals: vec![HumanApproval {
                id: "approval-1".to_string(),
                approver: "rocksoul".to_string(),
                approved_at_ms: NOW - 500,
                expires_at_ms: NOW + 30_000,
                action_id: target.id.clone(),
                challenge_id: challenge.id.clone(),
                scope: None,
            }],
            challenges: vec![challenge],
            now_ms: NOW,
        }
    }

    #[test]
    fn test_risk_tiers_and_approval_gate() {
        assert_eq!(RISK_TIERS, ["R0", "R1", "R2", "R3"]);
        assert_eq!(risk_tier_rank("R0"), Some(0));
        assert_eq!(risk_tier_rank("R9"), None);
        assert_eq!(requires_human_approval("R0"), Some(false));
        assert_eq!(requires_human_approval("R1"), Some(true));
    }

    #[test]
    fn test_r0_allows_with_capability() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({}));
        let mut ctx = context(&target);
        ctx.approvals.clear();
        let decision = engine.evaluate(&target, &ctx, None);
        assert!(decision.allowed);
        assert_eq!(decision.codes, vec!["ALLOWED"]);
    }

    #[test]
    fn test_unknown_action_denies() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({
            "name": "mystery.action",
            "capability": "mystery.capability"
        }));
        let decision = engine.evaluate(&target, &context(&target), None);
        assert!(!decision.allowed);
        assert!(decision.codes.contains(&"UNKNOWN_ACTION".to_string()));
    }

    #[test]
    fn test_missing_capability_denies() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({}));
        let mut ctx = context(&target);
        ctx.capabilities.clear();
        let decision = engine.evaluate(&target, &ctx, None);
        assert!(!decision.allowed);
        assert!(decision.codes.contains(&"MISSING_CAPABILITY".to_string()));
    }

    #[test]
    fn test_r1_requires_signed_approval() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({
            "name": "shell.command",
            "tier": "R1",
            "capability": "shell.execute"
        }));
        let verifier = FixedVerifier {
            valid_signature: "valid-signature".to_string(),
        };
        let decision = engine.evaluate(&target, &context(&target), Some(&verifier));
        assert!(decision.allowed);
        assert!(decision.requires_human_approval);

        let mut bad_context = context(&target);
        bad_context.challenges[0].signature = "tampered".to_string();
        let decision = engine.evaluate(&target, &bad_context, Some(&verifier));
        assert!(!decision.allowed);
        assert!(decision
            .codes
            .contains(&"CHALLENGE_SIGNATURE_INVALID".to_string()));
    }

    #[test]
    fn test_no_verifier_denies_r1() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({
            "name": "shell.command",
            "tier": "R1",
            "capability": "shell.execute"
        }));
        let decision = engine.evaluate(&target, &context(&target), None);
        assert!(!decision.allowed);
        assert!(decision
            .codes
            .contains(&"CHALLENGE_VERIFIER_MISSING".to_string()));
    }

    #[test]
    fn test_explicit_deny_rule() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({
            "name": "daemon.remote.connect",
            "capability": "daemon.remote.connect"
        }));
        let decision = engine.evaluate(&target, &context(&target), None);
        assert!(!decision.allowed);
        assert!(decision.codes.contains(&"POLICY_DENY".to_string()));
    }

    #[test]
    fn test_authorize_returns_decision_on_deny() {
        let engine = PolicyEngine::default_document();
        let target = action(&json!({
            "name": "daemon.remote.connect",
            "capability": "daemon.remote.connect"
        }));
        let decision = engine
            .authorize(&target, &context(&target), None)
            .unwrap_err();
        assert!(!decision.allowed);
        assert!(decision.codes.contains(&"POLICY_DENY".to_string()));
    }
}
