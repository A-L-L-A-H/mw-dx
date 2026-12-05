/**
 * Provider-neutral static addon catalog manifests.
 *
 * This module performs PURE STATIC enumeration. It never registers models,
 * opens a database, or calls any ORM/provider implementation. Manifests may
 * come from any local provider as long as they satisfy the typed shape below.
 */

export interface MoonWitnessCatalogField {
  readonly kind?: unknown;
  readonly [key: string]: unknown;
}

export interface MoonWitnessCatalogModel {
  readonly modelName: string;
  readonly fields?: Readonly<Record<string, MoonWitnessCatalogField | unknown>>;
}

export interface MoonWitnessCatalogAddon {
  readonly name?: string;
  readonly models: readonly MoonWitnessCatalogModel[];
}

export interface MoonWitnessAddonManifest {
  readonly name: string;
  readonly manifest: MoonWitnessCatalogAddon;
}

export interface ModelCatalogEntry {
  readonly modelName: string;
  readonly addonName: string;
}

let cachedCatalog: readonly ModelCatalogEntry[] | null = null;

/** Register plain manifest data for catalog enumeration. */
export function registerMoonWitnessManifest(manifest: MoonWitnessAddonManifest): void {
  registeredManifests.push(manifest);
  cachedCatalog = null;
}

const registeredManifests: MoonWitnessAddonManifest[] = [];

/** Enumerate models in registration order, deduplicated and sorted for stable output. */
export function listMoonWitnessModels(): readonly ModelCatalogEntry[] {
  if (!cachedCatalog) {
    const seen = new Map<string, string>();
    for (const { name, manifest } of registeredManifests) {
      for (const model of manifest.models) {
        if (!seen.has(model.modelName)) {
          seen.set(model.modelName, name);
        }
      }
    }
    cachedCatalog = [...seen.entries()]
      .map(([modelName, addonName]) => ({ modelName, addonName }))
      .sort((a, b) => a.modelName.localeCompare(b.modelName));
  }
  return cachedCatalog;
}

/** Read-only field listing for a registered model, or null when unknown. */
export function describeMoonWitnessModel(modelName: string): {
  readonly modelName: string;
  readonly addonName: string;
  readonly fields: readonly string[];
} | null {
  for (const { name, manifest } of registeredManifests) {
    const model = manifest.models.find((candidate) => candidate.modelName === modelName);
    if (model) {
      const fields = Object.keys(model.fields ?? {}).sort();
      return { modelName, addonName: name, fields };
    }
  }
  return null;
}

/** Field metadata lookup shared by read-only result redaction. */
export function getMoonWitnessCatalogModelFields(
  modelName: string
): Readonly<Record<string, MoonWitnessCatalogField | unknown>> | undefined {
  for (const { manifest } of registeredManifests) {
    const model = manifest.models.find((candidate) => candidate.modelName === modelName);
    if (model) return model.fields;
  }
  return undefined;
}
