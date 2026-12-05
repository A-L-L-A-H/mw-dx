/**
 * Provider-neutral read-only query layer.
 *
 * This module defines no ORM imports or model constructors. A host may register
 * a local read-only repository provider; otherwise unknown models fail safely.
 * Passwords and secret-named fields are always redacted before rows are returned.
 */
import { getMoonWitnessCatalogModelFields } from './catalog.js';

const SECRET_FIELD_PATTERN = /password|secret|token|hash/iu;

export interface QueryOptions {
  readonly limit?: number;
  readonly offset?: number;
  readonly fields?: readonly string[];
}

export interface QueryResult {
  readonly modelName: string;
  readonly rows: readonly Record<string, unknown>[];
  readonly total: number;
  readonly truncated: boolean;
}

export interface MoonWitnessReadRepository {
  readonly count: (modelName: string) => Promise<number>;
  readonly query: (
    modelName: string,
    options: { readonly limit: number; readonly offset: number; readonly fields?: readonly string[] }
  ) => Promise<readonly Record<string, unknown>[] | undefined | null>;
  readonly getFields?: (modelName: string) => Readonly<Record<string, unknown>> | undefined;
}

let repository: MoonWitnessReadRepository | null = null;

/** Register an existing local read-only repository provider. */
export function registerMoonWitnessReadRepository(provider: MoonWitnessReadRepository): void {
  repository = provider;
}

/** Remove the currently registered repository provider. */
export function unregisterMoonWitnessReadRepository(): void {
  repository = null;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function isForbiddenFieldName(fieldName: string): boolean {
  return SECRET_FIELD_PATTERN.test(fieldName);
}

function isPasswordField(fieldName: string, field: unknown): boolean {
  void fieldName;
  return (
    typeof field === 'object' &&
    field !== null &&
    'kind' in field &&
    (field as { kind?: unknown }).kind === 'password'
  );
}

/** Strip secret-bearing keys from a row using catalog metadata plus name denylist. */
export function redactRow(
  modelName: string,
  row: Record<string, unknown>
): Record<string, unknown> {
  const modelFields =
    repository?.getFields?.(modelName) ?? getMoonWitnessCatalogModelFields(modelName) ?? {};
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (isForbiddenFieldName(key)) continue;
    if (isPasswordField(key, modelFields[key])) continue;
    redacted[key] = value;
  }
  return redacted;
}

export async function queryMoonWitnessModel(
  modelName: string,
  options: QueryOptions = {}
): Promise<QueryResult> {
  if (!repository) {
    throw new Error(`Model '${modelName}' does not expose a read-only repository API`);
  }

  const limit = Math.min(Math.max(options.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const offset = Math.max(options.offset ?? 0, 0);
  const requestedFields = options.fields?.filter((field) => !isForbiddenFieldName(field));
  const total = await countMoonWitnessModel(modelName);
  const rows =
    (await repository.query(modelName, {
      limit,
      offset,
      fields:
        requestedFields && requestedFields.length > 0 ? requestedFields : undefined,
    })) ?? [];

  return {
    modelName,
    rows: rows.map((row) => redactRow(modelName, row)),
    total,
    truncated: total > offset + rows.length,
  };
}

export async function countMoonWitnessModel(modelName: string): Promise<number> {
  if (!repository) {
    throw new Error(`Model '${modelName}' does not expose a read-only repository API`);
  }
  const total = await repository.count(modelName);
  return Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
}
