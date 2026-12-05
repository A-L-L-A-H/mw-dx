import { z } from "zod";
import { DX_PROTOCOL_VERSION, ModuleManifestSchema } from "../packages/dx-contracts/src/protocol";

const CapabilityManifestSchema = z.object({
  protocolVersion: z.literal(DX_PROTOCOL_VERSION),
  modules: z.array(ModuleManifestSchema).min(1),
});

async function main(): Promise<number> {
  const manifestPath = new URL("../capability-manifest.json", import.meta.url);

  let raw: string;
  try {
    raw = await Bun.file(manifestPath).text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Capability manifest read error: ${message}`);
    return 1;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Capability manifest JSON error: ${message}`);
    return 1;
  }

  const result = CapabilityManifestSchema.safeParse(parsedJson);
  if (!result.success) {
    console.error("Invalid capability manifest:");
    for (const issue of result.error.issues) {
      const path = issue.path.length > 0 ? issue.path.join(".") : "manifest";
      console.error(`- ${path}: ${issue.message}`);
    }
    return 1;
  }

  return 0;
}

process.exit(await main());
