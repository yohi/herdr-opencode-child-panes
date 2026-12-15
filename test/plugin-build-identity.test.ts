import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadedPluginBuildIdentity } from "../src/plugin-build-identity.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

describe("loadedPluginBuildIdentity", () => {
  it("fingerprints the complete JavaScript artifact set at module evaluation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "herdr-build-identity-"));
    directories.push(directory);
    await mkdir(join(directory, "nested"));
    await writeFile(join(directory, "tui.js"), "export const plugin = true;\n");
    await writeFile(join(directory, "nested", "shared.js"), "export const split = true;\n");

    const entry = pathToFileURL(join(directory, "tui.js")).href;
    const identity = loadedPluginBuildIdentity(entry);
    expect(identity).toMatch(/^sha256:[0-9a-f]{64}$/);

    await writeFile(join(directory, "nested", "shared.js"), "export const split = false;\n");
    expect(loadedPluginBuildIdentity(entry)).not.toBe(identity);
  });

  it("does not invent a build identity when the loaded artifact cannot be inspected", () => {
    expect(loadedPluginBuildIdentity("file:///does/not/exist/tui.js")).toBeUndefined();
    expect(loadedPluginBuildIdentity("not-a-url")).toBeUndefined();
  });
});
