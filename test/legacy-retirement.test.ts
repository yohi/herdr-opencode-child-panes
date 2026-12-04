import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(root, file), "utf8");

/** Modules that make up the product's pane-management path. */
const PRODUCT_MODULES = [
  "src/tui.ts",
  "src/tui-plugin.ts",
  "src/native-management.ts",
  "src/pane-orchestrator.ts",
  "src/root-runtime.ts",
  "src/root-evidence.ts",
  "src/v2-plugin.ts",
];

const LEGACY_AUTH_ENV_REFERENCE = /\bOPENCODE_SERVER_(?:PASSWORD|USERNAME)\b/;
const ALLOWED_AUTH_ENV_DELETION =
  /Reflect\s*\.\s*deleteProperty\s*\(\s*process\.env\s*,\s*(["'`])OPENCODE_SERVER_(?:PASSWORD|USERNAME)\1\s*\)/g;

function hasForbiddenLegacyAuthEnvReference(source: string): boolean {
  return LEGACY_AUTH_ENV_REFERENCE.test(source.replace(ALLOWED_AUTH_ENV_DELETION, ""));
}

describe("legacy attach path stays retired", () => {
  it.each(PRODUCT_MODULES)(
    "%s never builds the legacy launcher or an unguarded Herdr client",
    (file) => {
      const source = read(file);
      expect(source).not.toMatch(/createAttachLauncher|buildAttachCommand|createHerdrClient\s*\(/);
      // No CLI session attach or credential reads/copies into commands or Herdr env.
      expect(source).not.toMatch(/--session/);
      expect(hasForbiddenLegacyAuthEnvReference(source)).toBe(false);
    },
  );

  it.each(["OPENCODE_SERVER_PASSWORD", "OPENCODE_SERVER_USERNAME"])(
    "only allows %s as a Reflect.deleteProperty target",
    (key) => {
      expect(
        hasForbiddenLegacyAuthEnvReference(`Reflect.deleteProperty(process.env, "${key}")`),
      ).toBe(false);
      expect(
        hasForbiddenLegacyAuthEnvReference(
          `const command = "opencode --auth=" + process.env["${key}"];`,
        ),
      ).toBe(true);
    },
  );

  it("only the guarded client can mutate Herdr from the product path", () => {
    for (const file of ["src/native-management.ts", "src/tui-plugin.ts", "src/root-runtime.ts"]) {
      // The typed client's raw `mutate` is reachable only through the target guard.
      expect(read(file)).not.toMatch(/\.mutate\s*\(/);
    }
  });

  it("keeps the server entry from touching the event API or Herdr", () => {
    const source = read("src/v2-plugin.ts");
    expect(source).not.toMatch(/\.subscribe\s*\(/);
    expect(source).not.toMatch(/herdr-client|pane-orchestrator|attach-launcher/);
  });
});
