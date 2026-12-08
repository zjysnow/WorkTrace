import { spawn } from "child_process";
import { existsSync } from "fs";
import type { BridgeRequest, BridgeResponse } from "./model";

export class EventKitBridge {
  constructor(private readonly executablePath: string) {}

  async request(request: BridgeRequest): Promise<BridgeResponse> {
    if (!this.executablePath.trim()) {
      throw new Error("WorkTrace Bridge is not configured. Leave the optional path empty to auto-detect the helper beside the plugin.");
    }
    if (!existsSync(this.executablePath)) {
      throw new Error(
        `WorkTrace Bridge executable was not found at "${this.executablePath}". Build/package WorkTraceBridge.app and place it beside main.js in the plugin folder, or set the executable path explicitly.`,
      );
    }

    return new Promise<BridgeResponse>((resolve, reject) => {
      const child = spawn(this.executablePath, [], { stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let settled = false;
      const timeout = setTimeout(() => {
        child.kill("SIGTERM");
        finish(new Error("WorkTrace Bridge timed out after 20 seconds."));
      }, 20_000);

      const finish = (error?: Error, response?: BridgeResponse): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (error) reject(error);
        else if (response) resolve(response);
        else reject(new Error("WorkTrace Bridge returned no response."));
      };

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        if ("code" in error && error.code === "EACCES") {
          finish(new Error(
            `Cannot execute WorkTrace Bridge at "${this.executablePath}". Make sure this points to the executable inside WorkTraceBridge.app/Contents/MacOS/WorkTraceBridge, not just the .app folder, and that it is executable.`,
          ));
          return;
        }
        finish(error);
      });
      child.on("close", (code) => {
        if (code !== 0) {
          finish(new Error(stderr.trim() || `WorkTrace Bridge exited with code ${code}.`));
          return;
        }

        try {
          const response = JSON.parse(stdout) as BridgeResponse;
          if (response.error) {
            finish(new Error(response.error));
            return;
          }
          finish(undefined, response);
        } catch {
          finish(new Error(`Could not parse WorkTrace Bridge response: ${stdout || stderr}`));
        }
      });

      child.stdin.end(JSON.stringify(request));
    });
  }
}
