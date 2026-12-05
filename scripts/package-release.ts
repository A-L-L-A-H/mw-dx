import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export type ReleaseProfile = "baseline" | "daemon-enhanced";

export interface ReleasePlatformMetadata {
  platform: "windows" | "linux" | "darwin";
  arch: "x86_64" | "aarch64";
  target: string;
  artifact: string;
  binary: string | null;
}

export interface ReleasePackagingProfile {
  profile: ReleaseProfile;
  cargoFeatures: string[];
  packageName: string;
  version: string;
  identifier: string;
  platforms: ReleasePlatformMetadata[];
  featureSpecificOutputs: string[];
  featureOutputs: string[];
  credentialsIncluded: false;
  localSnapshotsIncluded: false;
}

export interface ReleasePackagingManifest {
  schemaVersion: "1.0.0";
  deterministic: true;
  packageName: string;
  version: string;
  identifier: string;
  profiles: Record<ReleaseProfile, ReleasePackagingProfile>;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAURI_ROOT = path.join(ROOT, "apps", "desktop", "src-tauri");
const DEFAULT_OUTPUT = path.join(ROOT, "dist-release");

function readTextFile(filePath: string): string {
  if (!existsSync(filePath)) throw new Error(`missing required file: ${filePath}`);
  return readFileSync(filePath, "utf8");
}

function readJsonFile<T>(filePath: string): T {
  try {
    return JSON.parse(readTextFile(filePath)) as T;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid JSON in ${filePath}: ${detail}`);
  }
}

interface TauriMetadata {
  identifier?: unknown;
  productName?: unknown;
  version?: unknown;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function binaryPath(platform: "windows" | "linux" | "darwin"): string {
  const binaryName = platform === "windows" ? "mw-dx.exe" : "mw-dx";
  return path.posix.join("apps", "desktop", "src-tauri", "target", "release", binaryName);
}

export function getReleasePlatformMetadata(
  packageVersion: string,
  profile: ReleaseProfile,
): ReleasePlatformMetadata[] {
  const windowsArtifact = `mw-dx_${packageVersion}_x64-setup.${profile}.nsis.zip`;
  const linuxArtifact = `mw-dx_${packageVersion}_amd64.${profile}.AppImage.tar.gz`;
  const darwinArtifact = `mw-dx_${packageVersion}_aarch64.${profile}.app.tar.gz`;

  return [
    {
      platform: "windows",
      arch: "x86_64",
      target: "windows-x86_64",
      artifact: windowsArtifact,
      binary: binaryPath("windows"),
    },
    {
      platform: "linux",
      arch: "x86_64",
      target: "linux-x86_64",
      artifact: linuxArtifact,
      binary: binaryPath("linux"),
    },
    {
      platform: "darwin",
      arch: "aarch64",
      target: "darwin-aarch64",
      artifact: darwinArtifact,
      binary: binaryPath("darwin"),
    },
  ];
}

export function getReleaseProfiles(): Record<ReleaseProfile, ReleasePackagingProfile> {
  const cargoText = readTextFile(path.join(TAURI_ROOT, "Cargo.toml"));
  const packageNameMatch = cargoText.match(/^name\s*=\s*"([^"]+)"/m);
  const versionMatch = cargoText.match(/^version\s*=\s*"([^"]+)"/m);
  if (!/^\[features\]/m.test(cargoText)) throw new Error("Cargo.toml must declare a [features] table");
  if (!/^baseline\s*=\s*/m.test(cargoText)) throw new Error("Cargo.toml must declare the baseline feature");
  if (!/^daemon-enhanced\s*=\s*/m.test(cargoText)) throw new Error("Cargo.toml must declare the daemon-enhanced feature");

  const tauri = readJsonFile<TauriMetadata>(path.join(TAURI_ROOT, "tauri.conf.json"));
  const packageName = requireString(packageNameMatch?.[1], "Cargo package name");
  const version = requireString(versionMatch?.[1], "Cargo package version");
  const identifier = requireString(tauri.identifier, "Tauri identifier");
  const baselinePlatforms = getReleasePlatformMetadata(version, "baseline");
  const daemonPlatforms = getReleasePlatformMetadata(version, "daemon-enhanced");

  return {
    baseline: {
      profile: "baseline",
      cargoFeatures: ["baseline"],
      packageName,
      version,
      identifier,
      platforms: baselinePlatforms,
      featureSpecificOutputs: baselinePlatforms.map((item) => item.artifact),
      featureOutputs: baselinePlatforms.map((item) => item.artifact),
      credentialsIncluded: false,
      localSnapshotsIncluded: false,
    },
    "daemon-enhanced": {
      profile: "daemon-enhanced",
      cargoFeatures: ["daemon-enhanced"],
      packageName,
      version,
      identifier,
      platforms: daemonPlatforms,
      featureSpecificOutputs: daemonPlatforms.map((item) => item.artifact),
      featureOutputs: daemonPlatforms.map((item) => item.artifact),
      credentialsIncluded: false,
      localSnapshotsIncluded: false,
    },
  };
}

export function buildReleaseManifest(outputDir = DEFAULT_OUTPUT): ReleasePackagingManifest {
  const profiles = getReleaseProfiles();
  const manifest: ReleasePackagingManifest = {
    schemaVersion: "1.0.0",
    deterministic: true,
    packageName: profiles.baseline.packageName,
    version: profiles.baseline.version,
    identifier: profiles.baseline.identifier,
    profiles,
  };

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(path.join(outputDir, "release-profiles.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifest;
}

export interface PackagedReleaseProfile extends ReleasePackagingProfile {
  artifact: string;
  sha256: string | null;
  sizeBytes: number | null;
}

export function packageReleaseProfile(
  profile: ReleaseProfile,
  outputDir = DEFAULT_OUTPUT,
): PackagedReleaseProfile {
  const selected = getReleaseProfiles()[profile];
  const profileDir = path.join(outputDir, profile);
  mkdirSync(profileDir, { recursive: true });

  const platform = selected.platforms.find((item) => {
    if (process.platform === "win32") return item.platform === "windows";
    if (process.platform === "darwin") return item.platform === "darwin";
    return item.platform === "linux";
  }) ?? selected.platforms[0];
  if (!platform) throw new Error(`missing platform metadata for ${profile}`);

  const artifactPath = path.join(profileDir, platform.artifact);
  let sha256: string | null = null;
  let sizeBytes: number | null = null;

  if (platform.binary && existsSync(platform.binary)) {
    copyFileSync(platform.binary, artifactPath);
    const bytes = readFileSync(artifactPath);
    sha256 = createHash("sha256").update(bytes).digest("hex");
    sizeBytes = statSync(artifactPath).size;
  }

  const detailed: PackagedReleaseProfile = {
    ...selected,
    artifact: platform.artifact,
    sha256,
    sizeBytes,
  };
  writeFileSync(path.join(profileDir, "release.json"), `${JSON.stringify(detailed, null, 2)}\n`, "utf8");
  return detailed;
}

function argValue(name: string): string | undefined {
  const equalsPrefix = `--${name}=`;
  const equalsArg = process.argv.find((value) => value.startsWith(equalsPrefix));
  if (equalsArg) return equalsArg.slice(equalsPrefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<number> {
  const profileText = argValue("profile");
  if (profileText !== undefined && profileText !== "baseline" && profileText !== "daemon-enhanced") {
    console.error(`invalid --profile=${profileText}; expected baseline or daemon-enhanced`);
    return 1;
  }

  const out = path.resolve(argValue("out") ?? DEFAULT_OUTPUT);
  try {
    const manifest = buildReleaseManifest(out);
    if (profileText) {
      console.log(JSON.stringify(packageReleaseProfile(profileText as ReleaseProfile, out)));
    } else {
      packageReleaseProfile("baseline", out);
      packageReleaseProfile("daemon-enhanced", out);
      console.log(JSON.stringify(manifest));
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) process.exit(await main());
