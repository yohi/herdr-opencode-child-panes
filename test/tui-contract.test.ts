import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import tuiPlugin from "../src/tui.js";

const root = resolve(import.meta.dirname, "..");

describe("OpenCode 2.3.2 TUI plugin contract", () => {
  it("exposes the P01 plain-object definition without a server property", () => {
    expect(tuiPlugin.id).toBe("herdr-opencode-child-panes");
    expect(typeof tuiPlugin.setup).toBe("function");
    expect(tuiPlugin).not.toHaveProperty("server");
  });

  it("is an inert fail-closed placeholder that performs no operations", async () => {
    const touched: string[] = [];
    const trap = new Proxy(
      {},
      {
        get(_target, prop) {
          touched.push(String(prop));
          return undefined;
        },
      },
    );
    // Deliberately minimal host context: any access is recorded.
    const result = await (tuiPlugin.setup as (ctx: unknown) => unknown)(trap);
    expect(touched).toEqual([]);
    if (typeof result === "function") {
      expect(() => result()).not.toThrow();
    } else {
      expect(result).toBeUndefined();
    }
  });

  it("maps the ./tui subpath in package.json", () => {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    expect(pkg.exports["./tui"]).toEqual({
      types: "./dist/tui.d.ts",
      default: "./dist/tui.js",
    });
    expect(pkg.exports["."]).toBeDefined();
    expect(pkg.devDependencies["@opencode/plugin"]).toBe("2.3.2");
  });

  it("pins exact versions for the TUI type dependencies", () => {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    for (const name of [
      "@opencode/plugin",
      "@opencode/theme",
      "solid-js",
      "@opentui/core",
      "@opentui/solid",
    ]) {
      expect(pkg.devDependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it.runIf(existsSync(resolve(root, "dist")))("emits the ./tui entry in dist after build", () => {
    expect(existsSync(resolve(root, "dist/tui.js"))).toBe(true);
    expect(existsSync(resolve(root, "dist/tui.d.ts"))).toBe(true);
  });
});
