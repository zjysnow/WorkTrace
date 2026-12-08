import { existsSync } from "fs";
import { isAbsolute, join, resolve } from "path";

export function bridgeExecutableInAppBundle(appPath: string): string {
  const appName = appPath.split(/[\\/]/).pop() ?? "WorkTraceBridge.app";
  const executableName = appName.endsWith(".app") ? appName.slice(0, -4) : appName;
  return join(appPath, "Contents", "MacOS", executableName);
}

export function resolveBridgeExecutable(
  pluginDirectory: string,
  overridePath: string,
  exists: (path: string) => boolean = existsSync,
  baseDirectory = process.cwd(),
): string {
  const absolutePluginDirectory = isAbsolute(pluginDirectory)
    ? pluginDirectory
    : resolve(baseDirectory, pluginDirectory);
  const automaticPath = join(
    absolutePluginDirectory,
    "WorkTraceBridge.app",
    "Contents",
    "MacOS",
    "WorkTraceBridge",
  );
  const override = overridePath.trim();
  if (!override) return automaticPath;

  const normalizedOverride = override.endsWith(".app")
    ? bridgeExecutableInAppBundle(override)
    : override;
  const absoluteOverride = isAbsolute(normalizedOverride)
    ? normalizedOverride
    : resolve(baseDirectory, normalizedOverride);
  if (exists(absoluteOverride)) return absoluteOverride;
  if (exists(automaticPath)) return automaticPath;
  return absoluteOverride;
}
