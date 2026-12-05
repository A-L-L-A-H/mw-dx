<script lang="ts">
  import { onMount } from "svelte";
  import {
    createReviewQueue,
    normalizeReviewEvent,
    type ReviewQueue,
    type ReviewQueueEvent,
    type ReviewQueueSnapshot,
    type ReviewItem,
    type ReviewDecision,
    ReviewUiError,
    REVIEW_QUEUE_CHANNEL,
  } from "../../../../packages/review-ui/src/review-ui";

  let queue: ReviewQueue | null = null;
  let snapshot: ReviewQueueSnapshot = { items: [], selectedTaskId: null };
  let incomingEvent: ReviewQueueEvent | null = null;
  let errorMessage = "";

  // Props that can be passed from parent (or injected via a context)
  interface Props {
    initialEvents?: ReviewQueueEvent[];
    onDecision?: (taskId: string, decision: ReviewDecision, approver: string) => void;
    approver?: string; // defaults to "human" for demo; real app injects authenticated user
  }

  let {
    initialEvents = [],
    onDecision,
    approver = "human",
  }: Props = $props();

  $effect(() => {
    queue = createReviewQueue({
      onEvent: (event) => {
        incomingEvent = event;
      },
    });

    // Subscribe to snapshots
    const unsubscribe = queue.subscribe((s) => {
      snapshot = s;
    });

    // Ingest any initial events
    for (const event of initialEvents) {
      try {
        queue.ingest(event);
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
      }
    }

    return () => {
      unsubscribe();
      queue = null;
    };
  });

  function handleSelect(taskId: string | null) {
    if (!queue) return;
    try {
      queue.select(taskId);
      errorMessage = "";
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
  }

  async function handleDecide(taskId: string, decision: Exclude<ReviewDecision, "pending">) {
    if (!queue) return;
    try {
      queue.decide({ taskId, decision, approver });
      errorMessage = "";
      onDecision?.(taskId, decision, approver);
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
  }

  function formatTimestamp(ts: number): string {
    if (!ts) return "—";
    return new Date(ts).toLocaleString();
  }

  function formatRiskTier(tier: string): string {
    return tier;
  }

  function formatApprovalState(state: ReviewDecision): string {
    const labels: Record<ReviewDecision, string> = {
      pending: "⏳ Pending",
      approved: "✅ Approved",
      rejected: "❌ Rejected",
      changes_requested: "🔁 Changes requested",
    };
    return labels[state] ?? state;
  }

  function formatChallenge(challenge: { id: string; reason: string; challenger: string; createdAtMs: number; resolvedAtMs?: number } | null) {
    if (!challenge) return null;
    return `${challenge.id}: ${challenge.reason} (by ${challenge.challenger}${challenge.resolvedAtMs ? " — resolved" : " — OPEN"})`;
  }

  function getRiskColor(tier: string): string {
    switch (tier) {
      case "R0": return "#4ade80";
      case "R1": return "#fbbf24";
      case "R2": return "#f97316";
      case "R3": return "#f87171";
      default: return "#888";
    }
  }

  function getDecisionButtonsDisabled(item: ReviewItem): boolean {
    if (!item) return true;
    if (item.challenge && item.challenge.resolvedAtMs === undefined) return true;
    return false;
  }

  function renderDiffPreview(diff: string, maxLines = 30): string {
    if (!diff) return "No diff available";
    const lines = diff.split(/\r?\n/);
    if (lines.length <= maxLines) return diff;
    return lines.slice(0, maxLines).join("\n") + "\n… (truncated)";
  }

  function renderEvidence(item: ReviewItem): string {
    const e = item.evidence;
    return [
      `Envelope: ${e.envelopeHash ?? "—"}`,
      `Envelope OK: ${e.envelopeOk ? "✅" : "❌"}`,
      `Task: ${e.taskCode ?? "—"}`,
      `Verified: ${e.verifiedAt ?? "—"}`,
      `Parent hashes: ${e.parentHashes.length > 0 ? e.parentHashes.join(", ") : "—"}`,
      `Command hashes: ${e.commandHashes.length > 0 ? e.commandHashes.join(", ") : "—"}`,
      `Diff files: ${e.diffFiles.length > 0 ? e.diffFiles.join(", ") : "—"}`,
    ].join("\n");
  }
</script>

<section aria-label="Proof review queue" class="review-queue">
  <header class="queue-header">
    <h2>Proof Review Queue</h2>
    <div class="queue-meta">
      <span class="protocol">Protocol: {REVIEW_UI_PROTOCOL_VERSION}</span>
      <span class="count">{snapshot.items.length} item(s)</span>
    </div>
  </header>

  {#if errorMessage}
    <p class="error" role="alert">{errorMessage}</p>
  {/if}

  <div class="queue-layout">
    <aside class="queue-list" aria-label="Review tasks">
      {#if snapshot.items.length === 0}
        <p class="empty">No review tasks. Waiting for <code>review.queue</code> events…</p>
      {:else}
        <ul role="listbox" aria-label="Tasks">
          {#each snapshot.items as item (item.taskId)}
            <li
              class="queue-item {snapshot.selectedTaskId === item.taskId ? 'selected' : ''}"
              role="option"
              aria-selected={snapshot.selectedTaskId === item.taskId}
              tabindex="0"
              onclick={() => handleSelect(item.taskId)}
              onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelect(item.taskId); } }}
            >
              <div class="item-header">
                <span class="task-id">{item.taskId}</span>
                <span class="risk-badge" style="background: {getRiskColor(item.riskTier)}">{formatRiskTier(item.riskTier)}</span>
              </div>
              <div class="item-meta">
                <span class="approval-state">{formatApprovalState(item.approvalState)}</span>
                <span class="timestamp">{formatTimestamp(item.timestamp)}</span>
              </div>
              {#if item.challenge}
                <div class="challenge-badge">⚠️ {formatChallenge(item.challenge)}</div>
              {/if}
              <div class="item-preview">
                <code>{item.diffFiles.join(", ") || "no files"}</code>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </aside>

    <main class="queue-detail" aria-label="Selected task detail">
      {#if snapshot.selectedTaskId && snapshot.items.length > 0}
        {#let selected = snapshot.items.find(i => i.taskId === snapshot.selectedTaskId)}
          {#if selected}
            <div class="detail-header">
              <h3>{selected.taskId}</h3>
              <div class="detail-meta">
                <span class="risk-badge" style="background: {getRiskColor(selected.riskTier)}">{formatRiskTier(selected.riskTier)}</span>
                <span class="approval-state">{formatApprovalState(selected.approvalState)}</span>
                <span class="source">Source: {selected.source}</span>
              </div>
            </div>

            {#if selected.challenge && selected.challenge.resolvedAtMs === undefined}
              <div class="challenge-block" role="alert">
                <strong>Open Challenge:</strong> {formatChallenge(selected.challenge)}
                <p>Decisions are blocked until this challenge is resolved.</p>
              </div>
            {/if}

            <div class="detail-section">
              <h4>Acceptance Criteria</h4>
              <ul>
                {#each selected.acceptanceCriteria as criterion}
                  <li>{criterion}</li>
                {:else}
                  <li class="empty">None specified</li>
                {/each}
              </ul>
            </div>

            <div class="detail-section">
              <h4>Test Results ({selected.testResults.length})</h4>
              <table class="test-table">
                <thead>
                  <tr>
                    <th>Command</th>
                    <th>Exit</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {#each selected.testResults as test}
                    <tr>
                      <td><code>{test.command}</code></td>
                      <td>{test.exitCode === 0 ? "✅" : "❌"} {test.exitCode}</td>
                      <td>{test.output.slice(0, 80) || "—"}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>

            <div class="detail-section">
              <h4>Diff Preview</h4>
              <pre class="diff-preview"><code>{renderDiffPreview(selected.diff)}</code></pre>
              <p class="diff-files">Files: {selected.diffFiles.join(", ") || "—"}</p>
            </div>

            <div class="detail-section">
              <h4>Merkle Evidence</h4>
              <pre class="evidence-block"><code>{renderEvidence(selected)}</code></pre>
            </div>

            <div class="detail-actions">
              <button
                class="action-btn approve"
                onclick={() => handleDecide(selected.taskId, "approved")}
                disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "approved"}
                aria-disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "approved"}
              >
                Approve
              </button>
              <button
                class="action-btn reject"
                onclick={() => handleDecide(selected.taskId, "rejected")}
                disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "rejected"}
                aria-disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "rejected"}
              >
                Reject
              </button>
              <button
                class="action-btn changes"
                onclick={() => handleDecide(selected.taskId, "changes_requested")}
                disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "changes_requested"}
                aria-disabled={getDecisionButtonsDisabled(selected) || selected.approvalState === "changes_requested"}
              >
                Changes Requested
              </button>
            </div>
          {/if}
        {/let}
      {:else}
        <div class="detail-empty">
          <p>Select a task from the queue to review its diff, tests, and evidence.</p>
        </div>
      {/if}
    </main>
  </div>
</section>

<style>
  .review-queue {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: #0a0a12;
    color: #eaeaea;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 0.85rem;
  }

  .queue-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid #0f3460;
  }

  .queue-header h2 {
    margin: 0;
    font-size: 1rem;
    letter-spacing: 0.05em;
  }

  .queue-meta {
    display: flex;
    gap: 1rem;
    font-size: 0.75rem;
    color: #888;
  }

  .protocol {
    background: #1a1a2e;
    padding: 0.15rem 0.4rem;
    border-radius: 0.25rem;
    border: 1px solid #0f3460;
  }

  .error {
    margin: 0.5rem 1rem;
    padding: 0.5rem 0.75rem;
    background: #4a1020;
    color: #ffd5dd;
    border-radius: 0.35rem;
    font-size: 0.8rem;
  }

  .queue-layout {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .queue-list {
    width: 300px;
    min-width: 260px;
    max-width: 400px;
    border-right: 1px solid #0f3460;
    overflow-y: auto;
    padding: 0.75rem;
  }

  .empty {
    padding: 1rem;
    color: #666;
    text-align: center;
    font-size: 0.85rem;
  }

  .queue-item {
    padding: 0.6rem 0.75rem;
    margin-bottom: 0.4rem;
    border-radius: 0.35rem;
    background: #131322;
    border: 1px solid #0f3460;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }

  .queue-item:hover,
  .queue-item:focus {
    border-color: #1a5fb4;
    background: #161632;
    outline: none;
  }

  .queue-item.selected {
    border-color: #4ade80;
    background: #0f2a1a;
  }

  .item-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 0.25rem;
  }

  .task-id {
    font-weight: 600;
    font-size: 0.85rem;
  }

  .risk-badge {
    font-size: 0.65rem;
    font-weight: 700;
    padding: 0.1rem 0.4rem;
    border-radius: 0.2rem;
    color: #0a0a12;
    text-transform: uppercase;
  }

  .item-meta {
    display: flex;
    justify-content: space-between;
    font-size: 0.7rem;
    color: #888;
    margin-bottom: 0.25rem;
  }

  .approval-state {
    font-weight: 500;
  }

  .challenge-badge {
    font-size: 0.7rem;
    color: #fbbf24;
    background: #3a2a00;
    padding: 0.15rem 0.4rem;
    border-radius: 0.2rem;
    border: 1px solid #4a3a00;
  }

  .item-preview code {
    font-size: 0.7rem;
    color: #a5b4fc;
  }

  .queue-detail {
    flex: 1;
    overflow-y: auto;
    padding: 1rem 1.5rem;
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }

  .detail-empty {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #666;
    font-size: 0.9rem;
  }

  .detail-header {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding-bottom: 0.75rem;
    border-bottom: 1px solid #0f3460;
  }

  .detail-header h3 {
    margin: 0;
    font-size: 1.1rem;
  }

  .detail-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    font-size: 0.75rem;
  }

  .source {
    color: #888;
  }

  .challenge-block {
    padding: 0.75rem;
    background: #3a2a00;
    border: 1px solid #4a3a00;
    border-radius: 0.35rem;
    color: #ffe066;
  }

  .challenge-block p {
    margin: 0.25rem 0 0;
    font-size: 0.8rem;
  }

  .detail-section h4 {
    margin: 0 0 0.5rem;
    font-size: 0.85rem;
    font-weight: 600;
    color: #a5b4fc;
  }

  .detail-section ul {
    margin: 0;
    padding-left: 1.25rem;
    font-size: 0.85rem;
  }

  .detail-section li.empty {
    color: #666;
    font-style: italic;
  }

  .test-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.8rem;
  }

  .test-table th,
  .test-table td {
    padding: 0.4rem 0.6rem;
    text-align: left;
    border-bottom: 1px solid #0f3460;
  }

  .test-table th {
    color: #888;
    font-weight: 500;
  }

  .test-table code {
    font-family: inherit;
    background: #1a1a2e;
    padding: 0.1rem 0.3rem;
    border-radius: 0.2rem;
  }

  .diff-preview,
  .evidence-block {
    background: #0d0d1a;
    border: 1px solid #0f3460;
    border-radius: 0.35rem;
    padding: 0.75rem;
    overflow: auto;
    max-height: 300px;
    line-height: 1.5;
  }

  .diff-preview code,
  .evidence-block code {
    font-family: inherit;
    font-size: 0.78rem;
    white-space: pre-wrap;
    word-break: break-all;
  }

  .diff-files {
    margin: 0.5rem 0 0;
    font-size: 0.75rem;
    color: #a5b4fc;
  }

  .detail-actions {
    display: flex;
    gap: 0.5rem;
    padding-top: 0.5rem;
    border-top: 1px solid #0f3460;
  }

  .action-btn {
    flex: 1;
    padding: 0.5rem 1rem;
    border: none;
    border-radius: 0.35rem;
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s, transform 0.05s;
  }

  .action-btn:hover:not(:disabled) {
    opacity: 0.9;
  }

  .action-btn:active:not(:disabled) {
    transform: scale(0.98);
  }

  .action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .action-btn.approve {
    background: #166534;
    color: #86efac;
  }

  .action-btn.reject {
    background: #7f1d1d;
    color: #fca5a5;
  }

  .action-btn.changes {
    background: #78350f;
    color: #fde68a;
  }
</style>