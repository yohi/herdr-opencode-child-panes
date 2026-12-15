import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setupTui = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../src/tui-plugin.js", () => ({ setupTui }));

import labPlugin from "../src/lab-tui.js";
import productPlugin from "../src/tui.js";

const root = resolve(import.meta.dirname, "..");
const context = {} as Plugin.Context;

describe("Lab-only Idle Close entry boundary", () => {
  beforeEach(() => setupTui.mockClear());

  it("never lets the product ./tui entry mark itself as the Lab entry", async () => {
    await productPlugin.setup(context);
    expect(setupTui).toHaveBeenCalledTimes(1);
    expect(setupTui.mock.calls[0]).toEqual([context]);
  });

  it("marks only the Lab entry as the Lab caller", async () => {
    await labPlugin.setup(context);
    expect(setupTui).toHaveBeenCalledWith(context, { labIdleCloseEntry: true });
  });

  it("keeps the Lab entry out of the product build, exports and package files", () => {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    expect(pkg.scripts.build).not.toContain("lab-tui");
    expect(pkg.scripts["build:lab"]).toContain("src/lab-tui.ts");
    expect(pkg.scripts["build:lab"]).toContain("--out-dir dist-lab");
    expect(pkg.files).toEqual(["dist"]);
    expect(JSON.stringify(pkg.exports)).not.toMatch(/lab/i);
  });

  it("ships no Lab artifact in the package contents", () => {
    const packed = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(packed.status).toBe(0);
    const [{ files }] = JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>;
    const paths = files.map((file) => file.path);
    expect(paths.some((path) => /lab/i.test(path))).toBe(false);
    expect(
      paths.every((path) => path === "package.json" || /^(dist\/|README|LICENSE)/.test(path)),
    ).toBe(true);
  });

  it.runIf(existsSync(resolve(root, "dist")))(
    "contains no Lab entry in the built product output",
    () => {
      for (const name of readdirSync(resolve(root, "dist"))) {
        expect(name).not.toMatch(/lab/i);
        if (name.endsWith(".js"))
          expect(readFileSync(resolve(root, "dist", name), "utf8")).not.toContain(
            "labIdleCloseEntry: true",
          );
      }
    },
  );
});
