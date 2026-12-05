/** Local registration adapter for provider-neutral addon catalog manifests. */
import type { MoonWitnessCatalogAddon } from './catalog.js';
import { registerMoonWitnessManifest } from './catalog.js';

interface NamedManifest { readonly name: string; readonly manifest: MoonWitnessCatalogAddon }
type MaybeManifest = NamedManifest | undefined;

export const MANIFEST_KEYS = ['base','auth','jobs','notification','workflow','organization','project','crm','sales','subscription','integration','request','knowledge','ai','a2a','storage','whatsapp','isp','cloud'] as const;
export type ManifestKey = (typeof MANIFEST_KEYS)[number];
export type ManifestLoaderMap = Partial<Readonly<Record<ManifestKey, () => Promise<MaybeManifest>>>>;

export async function registerCatalogManifests(loaders: ManifestLoaderMap): Promise<void> {
  const entries = await Promise.all(MANIFEST_KEYS.map(async (key) => {
    const loader = loaders[key];
    return loader ? loader() : undefined;
  }));
  for (const entry of entries) {
    if (entry?.manifest && Array.isArray(entry.manifest.models)) {
      registerMoonWitnessManifest({ name: entry.name, manifest: entry.manifest });
    }
  }
}