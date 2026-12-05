import type { JsonObject } from "./rocksoul-bridge";

export const ANTIGRAVITY_HOOK_ID = 197 as const;

export type AntigravityHookEventType =
  | "session_start"
  | "pre_tool_use"
  | "post_tool_use"
  | "task_update"
  | "approval_request"
  | "session_end";

export interface AntigravityHookPayload {
  hookId: number;
  eventType: AntigravityHookEventType;
  sessionId: string;
  agentId: string;
  timestamp: string;
  action?: string;
  target?: string;
  taskCode?: string;
  metadata?: JsonObject;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface HookBridgeConfig {
  rocksoulCoreUrl: string;
  mwDockUrl: string;
  timeoutMs: number;
  allowRemoteEndpoints: boolean;
  fetchImpl: FetchLike;
}

export interface HookBridgeResult {
  hookId: typeof ANTIGRAVITY_HOOK_ID;
  allowed: boolean;
  riskScore: number;
  reason?: string;
  rocksoulDelivered: boolean;
  dockDelivered: boolean;
  dockError?: string;
}

export interface BoardFeedItem {
  id: string;
  title: string;
  status: string;
  updatedAt: string;
}

export const DEFAULT_HOOK_BRIDGE_CONFIG: HookBridgeConfig = {
  rocksoulCoreUrl: "http://127.0.0.1:4520",
  mwDockUrl: "http://127.0.0.1:3000",
  timeoutMs: 5000,
  allowRemoteEndpoints: false,
  fetchImpl: fetch,
};

const VALID_EVENT_TYPES = new Set<string>([
  "session_start",
  "pre_tool_use",
  "post_tool_use",
  "task_update",
  "approval_request",
  "session_end",
]);

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function assertAllowedEndpoint(rawUrl: string, allowRemote: boolean, label: string): void {
  if (!allowRemote && !isLoopbackUrl(rawUrl)) {
    throw new Error(`Zero-egress policy blocked non-loopback ${label} endpoint: ${rawUrl}`);
  }
}

export function validateHook197Payload(payload: AntigravityHookPayload): void {
  if (payload.hookId !== ANTIGRAVITY_HOOK_ID) {
    throw new Error(`Unsupported Antigravity hook id: ${payload.hookId} (expected 197)`);
  }
  if (!VALID_EVENT_TYPES.has(payload.eventType)) {
    throw new Error(`Unsupported hook event type: ${String(payload.eventType)}`);
  }
  if (
    typeof payload.sessionId !== "string"
    || typeof payload.agentId !== "string"
    || typeof payload.timestamp !== "string"
    || !payload.sessionId.trim()
    || !payload.agentId.trim()
    || !payload.timestamp.trim()
  ) {
    throw new Error("Hook #197 payload requires non-empty sessionId, agentId, and timestamp");
  }
}

export class AntigravityHookBridge {
  private readonly config: HookBridgeConfig;

  constructor(overrides: Partial<HookBridgeConfig> = {}) {
    this.config = {
      ...DEFAULT_HOOK_BRIDGE_CONFIG,
      ...overrides,
    };
    assertAllowedEndpoint(this.config.rocksoulCoreUrl, this.config.allowRemoteEndpoints, "rocksoulCoreUrl");
    assertAllowedEndpoint(this.config.mwDockUrl, this.config.allowRemoteEndpoints, "mwDockUrl");
  }

  private async postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.config.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-antigravity-hook": String(ANTIGRAVITY_HOOK_ID) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      throw err instanceof Error ? err : new Error(String(err));
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}`);
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new Error(`Invalid JSON response from ${url}`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid JSON object response from ${url}`);
    }
    return parsed as Record<string, unknown>;
  }

  private async evaluateRisk(payload: AntigravityHookPayload): Promise<{
    allowed: boolean;
    riskScore: number;
    reason?: string;
  }> {
    const endpoint = `${this.config.rocksoulCoreUrl}/v1/risk/evaluate`;
    const body = {
      hookId: ANTIGRAVITY_HOOK_ID,
      action: payload.action ?? payload.eventType,
      target: payload.target,
      context: {
        sessionId: payload.sessionId,
        agentId: payload.agentId,
        taskCode: payload.taskCode ?? null,
        ...(payload.metadata ?? {}),
      },
    };
    const data = await this.postJson(endpoint, body);
    if (typeof data.allowed !== "boolean") {
      throw new Error(`Invalid risk verdict from ${endpoint}: missing boolean allowed`);
    }
    if (
      typeof data.score !== "number" ||
      !Number.isFinite(data.score) ||
      data.score < 0 ||
      data.score > 1
    ) {
      throw new Error(`Invalid risk verdict from ${endpoint}: score must be a number from 0 to 1`);
    }
    const reason = typeof data.reason === "string" ? data.reason : undefined;
    return { allowed: data.allowed, riskScore: data.score, reason };
  }

  async dispatch(payload: AntigravityHookPayload): Promise<HookBridgeResult> {
    validateHook197Payload(payload);
    let allowed = true;
    let riskScore = 0;
    let reason: string | undefined;
    let rocksoulDelivered = false;

    if (payload.eventType === "pre_tool_use" || payload.eventType === "approval_request") {
      try {
        const verdict = await this.evaluateRisk(payload);
        allowed = verdict.allowed;
        riskScore = verdict.riskScore;
        reason = verdict.reason;
        rocksoulDelivered = true;
      } catch (err) {
        allowed = true;
        riskScore = 0;
        reason = `offline fail-open: ${err instanceof Error ? err.message : String(err)}`;
        rocksoulDelivered = false;
      }
    } else {
      try {
        await this.postJson(`${this.config.rocksoulCoreUrl}/v1/hooks/antigravity-197`, payload);
        rocksoulDelivered = true;
      } catch (err) {
        rocksoulDelivered = false;
        reason = `offline: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    let dockDelivered = false;
    let dockError: string | undefined;
    try {
      await this.postJson(`${this.config.mwDockUrl}/api/v1/hooks/antigravity`, {
        ...payload,
        riskVerdict: { allowed, riskScore, reason },
      });
      dockDelivered = true;
    } catch (err) {
      dockError = err instanceof Error ? err.message : String(err);
    }

    return {
      hookId: ANTIGRAVITY_HOOK_ID,
      allowed,
      riskScore,
      reason,
      rocksoulDelivered,
      dockDelivered,
      dockError,
    };
  }

  async fetchBoardFeed(limit = 20): Promise<BoardFeedItem[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const url = `${this.config.mwDockUrl}/api/v1/board/feed?limit=${safeLimit}`;
    try {
      const response = await this.config.fetchImpl(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      if (!response.ok) return [];
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        return [];
      }
      const rawItems = Array.isArray(data)
        ? data
        : typeof data === "object" && data !== null && Array.isArray((data as { items?: unknown }).items)
          ? (data as { items: unknown[] }).items
          : [];
      return rawItems.filter(isBoardFeedItem);
    } catch {
      return [];
    }
  }
}

function isBoardFeedItem(value: unknown): value is BoardFeedItem {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    typeof rec.title === "string" &&
    typeof rec.status === "string" &&
    typeof rec.updatedAt === "string"
  );
}
