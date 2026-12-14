import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import { describe, expect, it, vi } from "vitest";
import tuiPlugin from "../src/tui.js";

const root = resolve(import.meta.dirname, "..");

describe("OpenCode 2.3.2 TUI plugin contract", () => {
  it("exposes the P01 plain-object definition without a server property", () => {
    expect(tuiPlugin.id).toBe("herdr-opencode-child-panes");
    expect(typeof tuiPlugin.setup).toBe("function");
    expect(tuiPlugin).not.toHaveProperty("server");
  });

  it("reports missing Herdr environment without acquiring resources when prerequisites are absent", async () => {
    vi.stubEnv("HERDR_ENV", "");
    vi.stubEnv("HERDR_CHILD_PANES_PASSIVE", undefined as unknown as string);
    try {
      const accesses: string[] = [];
      const show = vi.fn();
      const context = new Proxy({ ui: { toast: { show } } } as unknown as Plugin.Context, {
        get(_target, property) {
          accesses.push(String(property));
          if (property === "ui") return _target.ui;
          throw new Error(`unexpected context access: ${String(property)}`);
        },
      });
      expect(await tuiPlugin.setup(context)).toBeUndefined();
      expect(accesses).toEqual(["ui"]);
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: "HerdrのRoot環境情報が不足しています。" }),
      );
    } finally {
      vi.unstubAllEnvs();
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

  it("wires src/tui.ts into the build and ./tui exports regardless of dist/", () => {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    expect(pkg.scripts.build).toContain("src/tui.ts");
    expect(pkg.exports["./tui"].types).toBe("./dist/tui.d.ts");
    expect(pkg.exports["./tui"].default).toBe("./dist/tui.js");
  });

  it.runIf(existsSync(resolve(root, "dist")))("emits the ./tui entry in dist after build", () => {
    expect(existsSync(resolve(root, "dist/tui.js"))).toBe(true);
    expect(existsSync(resolve(root, "dist/tui.d.ts"))).toBe(true);
  });
});
