/** Provider-neutral, read-only Plan-TaskOS adapter. */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export interface PlanTask {
  readonly urn: string;
  readonly code: string;
  readonly title: string;
  readonly lifecycle: { readonly status?: string };
  readonly governance: { readonly owner_files?: readonly string[]; readonly owner_globs?: readonly string[] };
  readonly graph: { readonly depends_on?: readonly string[] };
  readonly knowledge: { readonly adr_files?: readonly string[] };
}
export interface LoadedPlanBundle {
  readonly planId: string;
  readonly title: string;
  readonly format: string;
  readonly manifest: { readonly plan_id: string; readonly title: string };
  readonly waves: readonly { readonly wave_id: string; readonly title: string; readonly tasks: readonly PlanTask[] }[];
}
export interface BrainStorageDriver {
  all(sql: string, ...params: readonly unknown[]): readonly Record<string, unknown>[];
  close(): void;
}
export interface PlanBrainContext {
  readonly repoRoot?: string;
  readonly dbPath?: string;
  readonly openStore?: (dbPath: string) => Promise<BrainStorageDriver | null>;
  readonly discover?: (repoRoot: string) => Promise<readonly LoadedPlanBundle[]>;
  readonly fetchFn?: typeof fetch;
}
export interface PlanStatusResult {
  readonly plans: ReadonlyArray<{ readonly id: string; readonly title: string; readonly format: string; readonly totalTasks: number; readonly doneTasks: number; readonly waves: ReadonlyArray<{ readonly id: string; readonly title: string; readonly done: number; readonly total: number }>; readonly criticalPath: readonly string[]; readonly merkleRoot: string | null }>;
  readonly activeLeases: readonly { readonly taskUrn: string; readonly agentRuntime: string; readonly modelTier: string; readonly expiresAt: string }[];
  readonly brainAvailable: boolean;
}
export interface PlanRecallResult {
  readonly mode: 'lexical_only' | 'hybrid';
  readonly results: ReadonlyArray<{ readonly urn: string; readonly planId: string; readonly title: string; readonly snippet: string; readonly score: number; readonly matchType: string }>;
}
export interface PlanImpactTask { readonly urn: string; readonly code: string; readonly title: string; readonly owner_files: readonly string[]; readonly status: string }
export interface PlanImpactResult {
  readonly target: string;
  readonly impactedTasks: readonly PlanImpactTask[];
  readonly criticalPathNodes: readonly string[];
  readonly linkedAdrs: readonly { readonly urn: string; readonly title: string }[];
  readonly linkedWaves: readonly string[];
  readonly docRegenerationFlags: readonly string[];
  readonly failureEpisodes: readonly { readonly urn: string; readonly summary: string }[];
}

const REPO_ROOT = findRepoRoot(path.resolve(path.dirname(fileURLToPath(import.meta.url))));
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function findRepoRoot(startDir: string): string {
  let current = startDir;
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml')) || existsSync(path.join(current, 'bun.lock'))) return current;
    const parent = path.dirname(current); if (parent === current) break; current = parent;
  }
  return path.resolve(startDir, '../../..');
}
function resolveRepoRoot(raw: string | undefined): string { return raw ? path.resolve(raw) : REPO_ROOT; }
function redact(value: string): string {
  return value.replace(/(password|secret|token|api[_-]?key|hash)\s*[:=]\s*[^\s,;]+/giu, '$1=[REDACTED]').replace(/\b(?:sk|pk|bearer)[-_][A-Za-z0-9_-]{8,}\b/giu, '[REDACTED]');
}
async function parseJson(filePath: string): Promise<unknown | undefined> {
  try { return JSON.parse(await readFile(filePath, 'utf8')) as unknown; } catch { return undefined; }
}
function strings(value: unknown): readonly string[] { return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []; }
function taskFromJson(value: unknown): PlanTask | null {
  if (!isRecord(value)) return null;
  const urn = typeof value.urn === 'string' ? value.urn : '';
  const code = typeof value.code === 'string' ? value.code : (urn.split('/').at(-1) ?? urn);
  const title = typeof value.title === 'string' ? value.title : code;
  const lifecycle = isRecord(value.lifecycle) ? value.lifecycle : {};
  const governance = isRecord(value.governance) ? value.governance : {};
  const graph = isRecord(value.graph) ? value.graph : {};
  const knowledge = isRecord(value.knowledge) ? value.knowledge : {};
  return { urn, code, title,
    lifecycle: { status: typeof lifecycle.status === 'string' ? lifecycle.status : 'todo' },
    governance: { owner_files: strings(governance.owner_files), owner_globs: strings(governance.owner_globs) },
    graph: { depends_on: strings(graph.depends_on) },
    knowledge: { adr_files: strings(knowledge.adr_files) } };
}
async function discoverCanonicalPlans(repoRoot: string): Promise<readonly LoadedPlanBundle[]> {
  const planRoot = path.join(repoRoot, '.plan'); if (!existsSync(planRoot)) return [];
  const bundles: LoadedPlanBundle[] = [];
  async function walk(dir: string): Promise<void> {
    let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (entry.name !== 'manifest.json') continue;
      const manifestValue = await parseJson(full);
      if (!isRecord(manifestValue) || typeof manifestValue.plan_id !== 'string') continue;
      const planId = manifestValue.plan_id;
      const title = typeof manifestValue.title === 'string' ? manifestValue.title : planId;
      const planDir = path.dirname(full); const wavesOut: { wave_id: string; title: string; tasks: readonly PlanTask[] }[] = [];
      const manifestWaves = Array.isArray(manifestValue.waves) ? manifestValue.waves : [];
      for (const manifestWaveValue of manifestWaves) {
        if (!isRecord(manifestWaveValue)) continue;
        const waveId = typeof manifestWaveValue.id === 'string' ? manifestWaveValue.id : '';
        const waveTitle = typeof manifestWaveValue.title === 'string' ? manifestWaveValue.title : waveId;
        const waveFile = typeof manifestWaveValue.wave_file === 'string' ? manifestWaveValue.wave_file : '';
        let resolved = '';
        if (waveFile) resolved = path.isAbsolute(waveFile) ? waveFile : (waveFile.replace(/\\/gu, '/').startsWith('.plan/') ? path.join(repoRoot, waveFile) : path.join(planDir, waveFile));
        if (!resolved) continue;
        const waveValue = await parseJson(resolved); if (!isRecord(waveValue)) continue;
        const actualId = typeof waveValue.wave_id === 'string' ? waveValue.wave_id : waveId;
        const actualTitle = typeof waveValue.title === 'string' ? waveValue.title : waveTitle;
        const tasks = (Array.isArray(waveValue.tasks) ? waveValue.tasks : []).map(taskFromJson).filter((task): task is PlanTask => task !== null);
        wavesOut.push({ wave_id: actualId, title: actualTitle, tasks });
      }
      if (wavesOut.length === 0) {
        const waveDir = path.join(planDir, 'waves');
        if (existsSync(waveDir)) {
          const waveEntries = await readdir(waveDir, { withFileTypes: true }).catch(() => []);
          for (const waveEntry of waveEntries) {
            if (!waveEntry.isFile() || !waveEntry.name.endsWith('.json')) continue;
            const waveValue = await parseJson(path.join(waveDir, waveEntry.name)); if (!isRecord(waveValue)) continue;
            const waveId = typeof waveValue.wave_id === 'string' ? waveValue.wave_id : path.basename(waveEntry.name, '.json');
            const waveTitle = typeof waveValue.title === 'string' ? waveValue.title : waveId;
            const tasks = (Array.isArray(waveValue.tasks) ? waveValue.tasks : []).map(taskFromJson).filter((task): task is PlanTask => task !== null);
            if (tasks.length > 0) wavesOut.push({ wave_id: waveId, title: waveTitle, tasks });
          }
        }
      }
      bundles.push({ planId, title, format: 'plan-taskos/v1', manifest: { plan_id: planId, title }, waves: wavesOut });
    }
  }
  await walk(planRoot); return bundles.sort((a, b) => a.planId.localeCompare(b.planId));
}
async function openReadOnlyStore(dbPath: string, context: PlanBrainContext): Promise<BrainStorageDriver | null> {
  if (!existsSync(dbPath)) return null;
  if (context.openStore) {
    try { return await context.openStore(dbPath); } catch { return null; }
  }
  try {
    const mod = await import('bun:sqlite') as unknown as { Database?: new (filename: string, options: { readonly: true; create: false }) => { query(sql: string): { all(...params: readonly unknown[]): readonly Record<string, unknown>[] }; close(): void } };
    if (mod.Database) { const db = new mod.Database(dbPath, { readonly: true, create: false }); return { all(sql, ...params) { return db.query(sql).all(...params); }, close() { db.close(); } }; }
  } catch { /* try Node SQLite */ }
  try {
    const mod = await import('node:sqlite') as unknown as { DatabaseSync?: new (filename: string, options: { readOnly: true }) => { prepare(sql: string): { all(...params: readonly unknown[]): readonly Record<string, unknown>[] }; close(): void } };
    if (mod.DatabaseSync) { const db = new mod.DatabaseSync(dbPath, { readOnly: true }); return { all(sql, ...params) { return db.prepare(sql).all(...params); }, close() { db.close(); } }; }
  } catch { return null; }
  return null;
}
function criticalPath(tasks: readonly PlanTask[]): readonly string[] {
  const byCode = new Map<string, PlanTask>(); for (const task of tasks) if (task.code) byCode.set(task.code, task);
  const memo = new Map<string, readonly string[]>(); const visiting = new Set<string>();
  const longest = (task: PlanTask): readonly string[] => {
    const cached = memo.get(task.code); if (cached) return cached; if (visiting.has(task.code)) return [task.code]; visiting.add(task.code);
    let best: readonly string[] = [task.code];
    for (const dep of task.graph.depends_on ?? []) { const parent = byCode.get(dep); if (!parent) continue; const candidate = [...longest(parent), task.code]; if (candidate.length > best.length) best = candidate; }
    visiting.delete(task.code); memo.set(task.code, best); return best;
  };
  let best: readonly string[] = []; for (const task of tasks) { const candidate = longest(task); if (candidate.length > best.length) best = candidate; } return best;
}
function merkleRoot(leaves: readonly string[]): string | null {
  if (leaves.length === 0) return null; if (leaves.length === 1) return leaves[0] ?? null;
  let level = [...leaves];
  while (level.length > 1) { const next: string[] = []; for (let i = 0; i < level.length; i += 2) { const left = level[i] ?? ''; const right = level[i + 1] ?? left; next.push(createHash('sha256').update(left + right).digest('hex')); } level = next; }
  return level[0] ?? null;
}
async function readMerkleRoots(store: BrainStorageDriver): Promise<Readonly<Record<string, string>>> {
  try { const rows = store.all('SELECT plan_id, merkle_root FROM proof_ledger ORDER BY recorded_at DESC;'); const roots: Record<string, string> = {}; for (const row of rows) if (typeof row.plan_id === 'string' && typeof row.merkle_root === 'string') roots[row.plan_id] ??= row.merkle_root; return roots; } catch { return {}; }
}
export async function readPlanStatus(context: PlanBrainContext = {}): Promise<PlanStatusResult> {
  const repoRoot = resolveRepoRoot(context.repoRoot); const dbPath = context.dbPath ?? path.join(repoRoot, '.plan', '.brain', 'taskos.sqlite');
  const bundles = await (context.discover ?? discoverCanonicalPlans)(repoRoot); const store = await openReadOnlyStore(dbPath, context);
  let leases: readonly Record<string, unknown>[] = []; let roots: Readonly<Record<string, string>> = {};
  if (store) { try { leases = store.all('SELECT task_urn, agent_runtime, model_tier, expires_at FROM leases WHERE expires_at IS NOT NULL ORDER BY expires_at ASC;'); } catch { leases = []; } roots = await readMerkleRoots(store); }
  try {
    const now = Date.now();
    const activeLeases = leases.flatMap((lease) => { const taskUrn = typeof lease.task_urn === 'string' ? lease.task_urn : ''; const agentRuntime = typeof lease.agent_runtime === 'string' ? lease.agent_runtime : ''; const modelTier = typeof lease.model_tier === 'string' ? lease.model_tier : ''; const expiresAt = typeof lease.expires_at === 'string' ? lease.expires_at : ''; if (!taskUrn || !expiresAt) return []; const expiry = Date.parse(expiresAt); if (Number.isFinite(expiry) && expiry <= now) return []; return [{ taskUrn: redact(taskUrn), agentRuntime: redact(agentRuntime), modelTier: redact(modelTier), expiresAt }]; });
    const plans = bundles.map((bundle) => { const tasks = bundle.waves.flatMap((wave) => [...wave.tasks]); const leaves: string[] = []; if (store) { try { const rows = store.all('SELECT envelope_sha256 FROM proof_ledger WHERE plan_id = ? ORDER BY recorded_at DESC;', bundle.manifest.plan_id); for (const row of rows) if (typeof row.envelope_sha256 === 'string') leaves.push(row.envelope_sha256); } catch {} } const computed = merkleRoot(leaves);
      return { id: bundle.manifest.plan_id, title: bundle.manifest.title, format: bundle.format, totalTasks: tasks.length, doneTasks: tasks.filter((task) => task.lifecycle.status === 'done').length, waves: bundle.waves.map((wave) => ({ id: wave.wave_id, title: wave.title, done: wave.tasks.filter((task) => task.lifecycle.status === 'done').length, total: wave.tasks.length })), criticalPath: criticalPath(tasks), merkleRoot: computed ?? roots[bundle.manifest.plan_id] ?? null };
    }); return { plans, activeLeases, brainAvailable: Boolean(store) };
  } finally { store?.close(); }
}
export async function readPlanRecall(query: string, context: PlanBrainContext = {}): Promise<PlanRecallResult> {
  if (!query.trim()) throw new Error("Missing required argument: 'query'");
  const repoRoot = resolveRepoRoot(context.repoRoot); const dbPath = context.dbPath ?? path.join(repoRoot, '.plan', '.brain', 'taskos.sqlite');
  const store = await openReadOnlyStore(dbPath, context);
  if (!store) return { mode: 'lexical_only', results: [] };
  const scored: PlanRecallResult['results'][number][] = [];
  try {
    try { const tables = store.all("SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name;"); for (const tableRow of tables) { if (typeof tableRow.name !== 'string') continue; const tableName = tableRow.name.replace(/"/gu, '""'); let rows: readonly Record<string, unknown>[]; try { rows = store.all(`SELECT * FROM "${tableName}" LIMIT 500;`); } catch { continue; }
      for (const row of rows) { const urnValue = row.urn ?? row.task_urn; const planValue = row.plan_id ?? row.planId; const titleValue = row.title ?? row.task_title; const snippetValue = row.snippet ?? row.content ?? row.body ?? row.text; const urn = typeof urnValue === 'string' ? urnValue : (typeof titleValue === 'string' ? titleValue : ''); const title = typeof titleValue === 'string' ? titleValue : urn; const snippet = typeof snippetValue === 'string' ? snippetValue : JSON.stringify(row); const terms = query.toLowerCase().split(/\s+/u).filter(Boolean); const haystack = `${urn} ${title} ${snippet}`.toLowerCase(); const matches = terms.filter((term) => haystack.includes(term)).length; if (matches === 0) continue; scored.push({ urn: redact(urn), planId: typeof planValue === 'string' ? planValue : 'unknown', title: redact(title), snippet: redact(snippet), score: matches / Math.max(1, terms.length), matchType: 'lexical' }); }
    } } catch { /* Brain query failure is fail-closed: never synthesize recall hits. */ }
    scored.sort((a, b) => b.score - a.score || a.urn.localeCompare(b.urn)); return { mode: 'lexical_only', results: scored.slice(0, 20) };
  } finally { store.close(); }
}
function matchesOwner(ownerFiles: readonly string[], ownerGlobs: readonly string[], target: string): boolean {
  const normalized = target.replace(/\\/gu, '/').replace(/^\.\//u, '');
  for (const candidate of [...ownerFiles, ...ownerGlobs]) { const value = candidate.replace(/\\/gu, '/').replace(/^\.\//u, ''); if (normalized === value) return true; if (value.endsWith('/**')) { const prefix = value.slice(0, -3).replace(/\/$/u, ''); if (normalized === prefix || normalized.startsWith(`${prefix}/`)) return true; } } return false;
}
export async function readPlanImpact(target: string, context: PlanBrainContext = {}): Promise<PlanImpactResult> {
  if (!target.trim()) throw new Error("Missing required argument: 'target'");
  const repoRoot = resolveRepoRoot(context.repoRoot);
  const dbPath = context.dbPath ?? path.join(repoRoot, '.plan', '.brain', 'taskos.sqlite');
  const store = await openReadOnlyStore(dbPath, context);
  const bundles = await (context.discover ?? discoverCanonicalPlans)(repoRoot);
  if (!store) return { target: redact(target), impactedTasks: [], criticalPathNodes: [], linkedAdrs: [], linkedWaves: [], docRegenerationFlags: [], failureEpisodes: [] };
  const impacted: PlanImpactTask[] = []; const impactedUrns = new Set<string>(); const linkedAdrs = new Map<string, { urn: string; title: string }>(); const linkedWaves = new Set<string>();
  for (const bundle of bundles) for (const wave of bundle.waves) {
    const direct = wave.tasks.filter((task) => task.urn === target || task.code === target || matchesOwner(task.governance.owner_files ?? [], task.governance.owner_globs ?? [], target)); if (direct.length === 0) continue;
    const queue: { task: PlanTask; distance: number }[] = direct.map((task) => ({ task, distance: 0 })); const seen = new Map<string, number>();
    while (queue.length > 0) { const item = queue.shift(); if (!item || (seen.get(item.task.urn) ?? 99) <= item.distance) continue; seen.set(item.task.urn, item.distance); if (item.distance <= 2) { if (!impactedUrns.has(item.task.urn)) { impactedUrns.add(item.task.urn); impacted.push({ urn: item.task.urn, code: item.task.code, title: redact(item.task.title), owner_files: (item.task.governance.owner_files ?? []).map(redact), status: item.task.lifecycle.status ?? 'todo' }); } linkedWaves.add(wave.wave_id); for (const adr of item.task.knowledge.adr_files ?? []) linkedAdrs.set(adr, { urn: `urn:mw:adr:${bundle.planId}:${adr}`, title: path.basename(adr, path.extname(adr)) }); if (item.distance < 2) for (const neighbor of wave.tasks) if (neighbor.graph.depends_on?.includes(item.task.code) || neighbor.graph.depends_on?.includes(item.task.urn) || item.task.graph.depends_on?.includes(neighbor.code) || item.task.graph.depends_on?.includes(neighbor.urn)) queue.push({ task: neighbor, distance: item.distance + 1 }); } }
  }
  impacted.sort((a, b) => a.code.localeCompare(b.code));
  try { try { const rows = store.all('SELECT task_urn, adr_urn, adr_title FROM task_dependencies LIMIT 500;'); for (const row of rows) if (typeof row.task_urn === 'string' && impactedUrns.has(row.task_urn) && typeof row.adr_urn === 'string') { const title = typeof row.adr_title === 'string' ? row.adr_title : row.adr_urn; linkedAdrs.set(row.adr_urn, { urn: redact(row.adr_urn), title: redact(title) }); } } catch {} } finally { store.close(); }
  const allTasks = bundles.flatMap((bundle) => bundle.waves.flatMap((wave) => wave.tasks));
  return { target: redact(target), impactedTasks: impacted, criticalPathNodes: criticalPath(allTasks), linkedAdrs: [...linkedAdrs.values()], linkedWaves: [...linkedWaves].sort(), docRegenerationFlags: [], failureEpisodes: [] };
}
export async function readPlanGraph(options: { planId?: string; centerUrn?: string }, context: PlanBrainContext = {}): Promise<{ readonly nodes: readonly Record<string, unknown>[]; readonly edges: readonly Record<string, unknown>[] }> {
  const repoRoot = resolveRepoRoot(context.repoRoot); const bundles = await (context.discover ?? discoverCanonicalPlans)(repoRoot); const nodes: Record<string, unknown>[] = []; const edges: Record<string, unknown>[] = [];
  for (const bundle of bundles) { if (options.planId && bundle.planId !== options.planId) continue; for (const wave of bundle.waves) for (const task of wave.tasks) { if (options.centerUrn && task.urn !== options.centerUrn) continue; nodes.push({ urn: task.urn, code: task.code, title: task.title, waveId: wave.wave_id, status: task.lifecycle.status ?? 'todo' }); for (const dep of task.graph.depends_on ?? []) edges.push({ from: dep, to: task.urn, type: 'depends_on' }); } } return { nodes, edges };
}