import { createHash } from "crypto";

export interface HelperReleaseAsset {
  name: string;
  downloadUrl: string;
  sha256: string;
}

export interface HelperRelease {
  version: string;
  asset: HelperReleaseAsset;
}

interface GitHubAssetPayload {
  name?: unknown;
  browser_download_url?: unknown;
  digest?: unknown;
}

interface GitHubReleasePayload {
  tag_name?: unknown;
  assets?: unknown;
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const HELPER_ASSET_PREFIX = "WorkTraceBridge-";
const HELPER_ASSET_SUFFIX = "-macos-arm64.zip";

export function parseHelperRelease(payload: unknown): HelperRelease {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("GitHub returned an invalid release document.");
  }
  const release = payload as GitHubReleasePayload;
  const tag = typeof release.tag_name === "string" ? release.tag_name.replace(/^v/, "") : "";
  if (!VERSION_PATTERN.test(tag)) {
    throw new Error(`Unsupported WorkTrace release tag: ${String(release.tag_name)}.`);
  }
  if (!Array.isArray(release.assets)) throw new Error("The release does not list any assets.");

  const expectedName = `${HELPER_ASSET_PREFIX}${tag}${HELPER_ASSET_SUFFIX}`;
  const asset = release.assets.find((entry): entry is GitHubAssetPayload =>
    typeof entry === "object" &&
    entry !== null &&
    (entry as GitHubAssetPayload).name === expectedName
  );
  if (!asset || typeof asset.browser_download_url !== "string") {
    throw new Error(`Release ${tag} is missing ${expectedName}.`);
  }

  const url = new URL(asset.browser_download_url);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    !url.pathname.startsWith("/zjysnow/WorkTrace/releases/download/")
  ) {
    throw new Error("The helper download URL is not a trusted WorkTrace GitHub release URL.");
  }

  if (typeof asset.digest !== "string" || !/^sha256:[0-9a-f]{64}$/i.test(asset.digest)) {
    throw new Error(`Release asset ${expectedName} has no valid SHA-256 digest.`);
  }

  return {
    version: tag,
    asset: {
      name: expectedName,
      downloadUrl: asset.browser_download_url,
      sha256: asset.digest.slice("sha256:".length).toLowerCase(),
    },
  };
}

export function compareVersions(left: string, right: string): number {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] > rightParts[index] ? 1 : -1;
    }
  }
  return 0;
}

export function helperUpdateAvailable(installedVersion: string | null, latestVersion: string): boolean {
  return installedVersion === null || compareVersions(latestVersion, installedVersion) > 0;
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function parseVersion(value: string): [number, number, number] {
  if (!VERSION_PATTERN.test(value)) throw new Error(`Invalid semantic version: ${value}.`);
  return value.split(".").map(Number) as [number, number, number];
}
