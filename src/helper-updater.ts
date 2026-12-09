import { spawn } from "child_process";
import { access, lstat, mkdtemp, readFile, rename, rm, writeFile } from "fs/promises";
import { constants as fsConstants } from "fs";
import { join, resolve, sep } from "path";
import { requestUrl } from "obsidian";
import { parseHelperRelease, sha256Hex } from "./helper-release";
import type { HelperRelease } from "./helper-release";

const RELEASE_API = "https://api.github.com/repos/zjysnow/WorkTrace/releases/latest";
const MAX_HELPER_ARCHIVE_BYTES = 25 * 1024 * 1024;
const HELPER_BUNDLE_NAME = "WorkTraceBridge.app";

export async function fetchLatestHelperRelease(): Promise<HelperRelease> {
  const response = await requestUrl({
    url: RELEASE_API,
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GitHub returned HTTP ${response.status} while checking helper releases.`);
  }
  return parseHelperRelease(response.json as unknown);
}

export async function readInstalledHelperVersion(appBundlePath: string): Promise<string | null> {
  const versionPath = join(appBundlePath, "Contents", "Resources", "WorkTraceBridge.version");
  try {
    const version = (await readFile(versionPath, "utf8")).trim();
    return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function installHelperRelease(
  pluginDirectory: string,
  appBundlePath: string,
  release: HelperRelease,
): Promise<void> {
  const resolvedPluginDirectory = resolve(pluginDirectory);
  const resolvedBundlePath = resolve(appBundlePath);
  if (!resolvedBundlePath.startsWith(`${resolvedPluginDirectory}${sep}`)) {
    throw new Error("Automatic helper updates are only allowed for the bundled WorkTraceBridge.app.");
  }

  const response = await requestUrl({
    url: release.asset.downloadUrl,
    method: "GET",
    headers: { Accept: "application/octet-stream" },
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`GitHub returned HTTP ${response.status} while downloading the helper.`);
  }
  const archive = new Uint8Array(response.arrayBuffer);
  if (archive.byteLength === 0 || archive.byteLength > MAX_HELPER_ARCHIVE_BYTES) {
    throw new Error(`Helper archive size is invalid (${archive.byteLength} bytes).`);
  }
  const digest = sha256Hex(archive);
  if (digest !== release.asset.sha256) {
    throw new Error("The downloaded helper did not match GitHub's SHA-256 digest; installation was cancelled.");
  }

  const temporaryDirectory = await mkdtemp(join(resolvedPluginDirectory, ".worktrace-helper-update-"));
  const archivePath = join(temporaryDirectory, release.asset.name);
  const extractedBundlePath = join(temporaryDirectory, HELPER_BUNDLE_NAME);
  const backupPath = join(temporaryDirectory, "WorkTraceBridge.previous.app");
  let originalMoved = false;
  try {
    await writeFile(archivePath, archive, { mode: 0o600 });
    await runCommand("/usr/bin/ditto", ["-x", "-k", archivePath, temporaryDirectory]);
    await validateHelperBundle(extractedBundlePath, release.version);

    try {
      const current = await lstat(resolvedBundlePath);
      if (!current.isDirectory() || current.isSymbolicLink()) {
        throw new Error("The installed WorkTraceBridge.app is not a regular app bundle.");
      }
      await rename(resolvedBundlePath, backupPath);
      originalMoved = true;
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    }

    try {
      await rename(extractedBundlePath, resolvedBundlePath);
    } catch (error) {
      if (originalMoved) await rename(backupPath, resolvedBundlePath);
      throw error;
    }

    if (originalMoved) await rm(backupPath, { recursive: true, force: true });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function validateHelperBundle(bundlePath: string, expectedVersion: string): Promise<void> {
  const bundleStat = await lstat(bundlePath);
  if (!bundleStat.isDirectory() || bundleStat.isSymbolicLink()) {
    throw new Error("Downloaded archive does not contain a regular WorkTraceBridge.app bundle.");
  }

  const executablePath = join(bundlePath, "Contents", "MacOS", "WorkTraceBridge");
  const executableStat = await lstat(executablePath);
  if (!executableStat.isFile() || executableStat.isSymbolicLink()) {
    throw new Error("Downloaded app bundle does not contain a regular WorkTraceBridge executable.");
  }
  await access(executablePath, fsConstants.X_OK);

  const plist = await readFile(join(bundlePath, "Contents", "Info.plist"), "utf8");
  if (
    !plist.includes("<string>com.worktrace.reminders-bridge</string>") ||
    !plist.includes("<key>NSRemindersFullAccessUsageDescription</key>")
  ) {
    throw new Error("Downloaded helper app metadata is invalid.");
  }
  const version = await readInstalledHelperVersion(bundlePath);
  if (version !== expectedVersion) {
    throw new Error(`Downloaded helper version mismatch: expected ${expectedVersion}, got ${version ?? "unknown"}.`);
  }
  await runCommand("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundlePath]);
}

function runCommand(executable: string, args: string[]): Promise<void> {
  return new Promise<void>((resolvePromise, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      finish(new Error(`${executable} timed out.`));
    }, 60_000);
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolvePromise();
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish(error));
    child.on("close", (code) => {
      if (code !== 0) finish(new Error(stderr.trim() || `${executable} exited with code ${code}.`));
      else finish();
    });
  });
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
