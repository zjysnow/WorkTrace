---
name: release-worktrace
description: Use when automatically installing WorkTrace code changes into the local Obsidian Vault or when explicitly publishing a WorkTrace release.
---

# Release WorkTrace

For every WorkTrace source-code change, increment the patch component, validate, build, and install the plugin into `/Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace` in the same task. Routine changes must not create a GitHub Release, tag, or commit/push solely to install. When the user explicitly asks to publish/release, increment the minor component and reset patch to zero; increment the major component only when explicitly requested or when the user confirms a breaking major release.

## Commit every change

Before completing any task that modifies this repository, create a commit containing all and only the changes made for that task, including documentation, configuration, and skill changes. Validate the changes first as appropriate, stage only the intended paths, and leave pre-existing or unrelated user changes untouched and uncommitted. Do not amend existing commits or push changes unless the user explicitly asks.

## Validate and install every code change

1. Check `git status --short` and preserve unrelated or uncommitted user changes. Do not stage or commit unrelated files.
2. For every code change, increment the patch version (for example `0.2.46` → `0.2.47`) with `npm version patch --no-git-tag-version`. Keep `package.json` and `package-lock.json` aligned, then update `manifest.json` and add the new version to `versions.json` with the existing minimum app version. Do not create a Git tag or GitHub Release for routine changes. Run:

   ```sh
   npm run typecheck
   npm test
   ```

3. Build the plugin with `npm run build`. If native helper sources changed or the package must include a rebuilt helper, use `npm run package`.
4. Confirm the build succeeded and the repository `manifest.json` version matches `package.json`. Never install a failed or incomplete build.
5. Sync immediately, even when Obsidian is running. Do not ask the user to close Obsidian or defer installation. Do not stop or restart Obsidian.
6. Do not delete or mirror the destination directory. For a normal TypeScript/CSS change, install the root build outputs directly; `npm run build` writes `main.js` at the repository root and does not refresh `dist/worktrace/`:

   ```sh
   mkdir -p /Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace
   rsync -a main.js styles.css manifest.json versions.json /Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace/
   ```

   For native helper changes, install from the completed package with `rsync -a dist/worktrace/ /Users/albert/Documents/WorkTrace/.obsidian/plugins/worktrace/`.

7. Verify the installed files and version, confirm the changed output actually matches the build (for example, verify the expected code string in installed `main.js`), and confirm `data.json` remains present. Copying files does not guarantee hot reload; if the active plugin still shows old behavior, tell the user to reload the plugin in Obsidian. Do not require closing Obsidian.

## Explicit release workflow

Only follow this section when the user explicitly asks to publish or release.

1. Increment the minor version and reset patch to zero (for example `0.2.47` → `0.3.0`); increment the major version only when explicitly requested or confirmed for a breaking release. Keep `package.json`, `package-lock.json`, `manifest.json`, `versions.json`, and the release tag aligned.
2. Run:

   ```sh
   npm run typecheck
   npm test
   npm run package
   ```

3. Confirm `dist/worktrace/manifest.json` matches the intended version and that the package contains `main.js`, `styles.css`, `versions.json`, and `WorkTraceBridge.app`.
4. Commit, push, and push a matching semantic-version tag only because the user explicitly asked to publish. The tag triggers `.github/workflows/release.yml`.
5. Wait for the Release workflow to succeed and verify the GitHub Release and assets.
6. After release validation, use the same immediate, non-destructive Vault sync steps from “Validate and install every code change”; do not ask the user to close Obsidian.

## Safety and failure handling

- Never sync a failed, incomplete, or version-mismatched build.
- Never remove the destination plugin directory or its `data.json`; the settings file belongs to the Vault installation.
- For routine code changes, increment only the patch component and do not create a release.
- Do not claim that copying files hot-reloads the plugin. If needed, ask the user to reload the plugin from Obsidian; do not require restarting or closing Obsidian.
- WorkTraceBridge releases are currently ad-hoc signed and not notarized. If Gatekeeper warns about the helper, explain the warning and only advise continuing when the package came from the official WorkTrace release.
