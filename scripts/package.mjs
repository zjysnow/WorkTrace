import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const output = join(root, "dist", "worktrace");

await rm(join(root, "dist"), { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ["main.js", "styles.css", "manifest.json", "versions.json"]) {
  await cp(join(root, file), join(output, file));
}
await cp(
  join(root, "native", "build", "WorkTraceBridge.app"),
  join(output, "WorkTraceBridge.app"),
  { recursive: true },
);

console.log(`Packaged Obsidian plugin and auto-detected helper at ${output}`);
