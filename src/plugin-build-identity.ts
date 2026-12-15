import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_ARTIFACT_FILES = 64;
const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;

/** Fingerprints the complete JS artifact directory synchronously while its module is evaluated. */
export function loadedPluginBuildIdentity(moduleUrl: string): string | undefined {
  try {
    if (!moduleUrl.startsWith("file:")) return;
    const entry = fileURLToPath(moduleUrl);
    const root = dirname(entry);
    const files: string[] = [];
    let totalBytes = 0;
    const visit = (directory: string): void => {
      const directoryStat = lstatSync(directory);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error();
      for (const item of readdirSync(directory).sort()) {
        const path = join(directory, item);
        const info = lstatSync(path);
        if (info.isSymbolicLink()) throw new Error();
        if (info.isDirectory()) visit(path);
        else if (info.isFile() && path.endsWith(".js")) {
          totalBytes += info.size;
          if (files.length >= MAX_ARTIFACT_FILES || totalBytes > MAX_ARTIFACT_BYTES)
            throw new Error();
          files.push(path);
        }
      }
    };
    visit(root);
    if (!files.includes(entry)) return;
    const hash = createHash("sha256");
    for (const path of files.sort((left, right) => left.localeCompare(right, "en"))) {
      hash.update(relative(root, path).split(sep).join("/"));
      hash.update("\0");
      hash.update(readFileSync(path));
      hash.update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
  } catch {
    return;
  }
}
