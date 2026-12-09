---
name: release-worktrace
description: Use when preparing, publishing, or verifying a WorkTrace release; validates the build and synchronizes the published plugin build to the user's local Obsidian Vault.
---

# Release WorkTrace

Use this workflow when the user asks to publish or release WorkTrace. A successful GitHub Release is not enough: also install the matching locally built plugin into the user's Vault at `/Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace`.

## Validate and build

1. Check `git status --short` and preserve unrelated or uncommitted user changes. Do not stage or commit unrelated files.
2. Ensure `package.json`, `package-lock.json`, `manifest.json`, and the release tag use the same plugin version. Keep `versions.json` compatibility metadata current.
3. Run:

   ```sh
   npm run typecheck
   npm test
   npm run package
   ```

4. Confirm `dist/worktrace/manifest.json` has the intended version and that the package contains `main.js`, `styles.css`, `versions.json`, and `WorkTraceBridge.app`.
5. Commit, push, and push a matching semantic-version tag only when the user has asked to publish. The tag triggers `.github/workflows/release.yml`.
6. Wait for the Release workflow to succeed and verify that the GitHub Release for that tag exists before syncing the local Vault.

## Sync the local Vault

After the release succeeds:

1. Ask the user to close Obsidian before replacing files if it is currently open.
2. Confirm the destination is exactly `/Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace`. Create that plugin directory if it does not exist.
3. Copy the contents of `dist/worktrace/` into the destination, overwriting matching plugin files. Do not use a delete/mirror option: preserve `data.json` and any other Vault-local settings or files.

   ```sh
   mkdir -p /Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace
   rsync -a dist/worktrace/ /Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace/
   ```

4. Verify the installed `manifest.json` version matches the released tag and that the helper bundle is present. Tell the user to reopen Obsidian and confirm the installed plugin version.

## Safety and failure handling

- Never sync a failed, incomplete, or version-mismatched build.
- Never remove the destination plugin directory or its `data.json`; the settings file belongs to the Vault installation.
- Do not claim that copying files hot-reloads the plugin. Obsidian must be restarted or the plugin reloaded.
- WorkTraceBridge releases are currently ad-hoc signed and not notarized. If Gatekeeper warns about the helper, explain the warning and only advise continuing when the package came from the official WorkTrace release.
