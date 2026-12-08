import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendProgressEntry, decideCompletionSync } from "../src/model";
import { bridgeExecutableInAppBundle, resolveBridgeExecutable } from "../src/bridge-path";
import { join } from "path";

describe("completion synchronization", () => {
  it("pushes a local completion change when Reminders still has the sync baseline", () => {
    assert.deepEqual(decideCompletionSync(true, false, false), { action: "to-reminders" });
  });

  it("pulls a remote reopen when Obsidian still has the sync baseline", () => {
    assert.deepEqual(decideCompletionSync(true, false, true), { action: "to-obsidian" });
  });

  it("accepts matching concurrent completion changes", () => {
    assert.deepEqual(decideCompletionSync(true, true, false), { action: "none" });
  });

  it("does not interpret missing baseline as a local overwrite", () => {
    assert.deepEqual(decideCompletionSync(false, true, undefined), { action: "to-obsidian" });
  });
});

describe("progress log", () => {
  it("inserts new entries under the progress heading, before the outcome", () => {
    const markdown = "# Task\n\n## Progress log\n\n- Created\n\n## Outcome\n\nDone";
    assert.equal(
      appendProgressEntry(markdown, "Today — Made progress"),
      "# Task\n\n## Progress log\n\n- Today — Made progress\n- Created\n\n## Outcome\n\nDone",
    );
  });

  describe("bridge executable path", () => {
    it("resolves an app bundle to its actual executable", () => {
      assert.equal(
        bridgeExecutableInAppBundle("/plugins/worktrace/WorkTraceBridge.app"),
        join("/plugins/worktrace/WorkTraceBridge.app", "Contents", "MacOS", "WorkTraceBridge"),
      );
    });

    it("uses the bundled helper automatically when present", () => {
      const automatic = join(
        "/plugins/worktrace",
        "WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable("/plugins/worktrace", "", (path) => path === automatic),
        automatic,
      );
    });

    it("resolves Obsidian's relative plugin directory against the vault path", () => {
      const absolute = join(
        "/Users/test/Vault",
        ".obsidian",
        "plugins",
        "worktrace",
        "WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable(
          ".obsidian/plugins/worktrace",
          "",
          (path) => path === absolute,
          "/Users/test/Vault",
        ),
        absolute,
      );
    });

    it("accepts a user-provided app bundle path without trying to execute the bundle directory", () => {
      const executable = join(
        "/other/WorkTraceBridge.app",
        "Contents",
        "MacOS",
        "WorkTraceBridge",
      );
      assert.equal(
        resolveBridgeExecutable("/plugins/worktrace", "/other/WorkTraceBridge.app", (path) => path === executable),
        executable,
      );
    });
  });

  it("creates a progress section when a user removed it", () => {
    assert.equal(
      appendProgressEntry("# Task\n\nBody", "Today — Update"),
      "# Task\n\nBody\n\n## Progress log\n\n- Today — Update\n",
    );
  });

  it("keeps multi-line updates inside one list item", () => {
    assert.equal(
      appendProgressEntry("# Task\n\n## Progress log\n\n## Outcome\n", "Today — Line one\nLine two"),
      "# Task\n\n## Progress log\n\n- Today — Line one\n  Line two\n## Outcome\n",
    );
  });
});
