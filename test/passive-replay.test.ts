import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as replay from "../src/passive-replay.js";
import * as boundary from "../src/root-observer.js";
import { readFirstStdout, spawnNodeScript } from "../test-support/herdr-child-process.js";

const fixture = vi.hoisted(() => ({ home: "", failWrite: false }));
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: fixture.home }) };
});
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args);
      if (!fixture.failWrite || args[1] !== "wx") return file;
      return new Proxy(file, {
        get(target, property) {
          if (property === "writeFile")
            return async () => {
              throw new Error("write failed");
            };
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

function binding() {
  const now = Date.now();
  return {
    version: 1 as const,
    launchId: "launch-single-use",
    launchGeneration: "generation",
    ownerGeneration: "owner",
    issuedAt: now,
    expiresAt: now + 30_000,
    server: { pid: 1, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" },
    root: { sessionId: "root", incarnation: 1 },
    child: {
      sessionId: "child",
      incarnation: 2,
      location: { directory: "/work", workspaceID: null },
    },
    pane: {
      paneId: "p",
      terminalId: "t",
      herdrSession: "h",
      socketPath: "/sock",
      workspaceId: "w",
      tabId: "tab",
    },
  };
}

describe("passive launch consumption", () => {
  it("separates one-use launcher admission from passive navigation", async () => {
    fixture.home = await mkdtemp(join(tmpdir(), "launcher-home-"));
    homes.push(fixture.home);
    const value = binding();
    const text = JSON.stringify(value);
    const attempts = await Promise.all(
      Array.from({ length: 4 }, () => replay.consumeLauncherTarget(text, value)),
    );
    expect(attempts.filter(Boolean)).toHaveLength(1);
    expect(await replay.consumeLauncherTarget(text, value)).toBeUndefined();
    expect(await boundary.consumePassiveTarget(text, value)).toEqual(value);
  });

  it("consumes exactly once, irrespective of HOME and XDG state", async () => {
    fixture.home = await mkdtemp(join(tmpdir(), "launch-home-"));
    homes.push(fixture.home);
    const value = binding();
    const text = JSON.stringify(value);
    try {
      expect(await boundary.consumePassiveTarget(text, value)).toEqual(value);
      vi.stubEnv("HOME", "/different");
      vi.stubEnv("XDG_STATE_HOME", "/different");
      expect(await boundary.consumePassiveTarget(text, value)).toBeUndefined();
      const changedOwner = { ...value, ownerGeneration: "another-owner" };
      expect(
        await boundary.consumePassiveTarget(JSON.stringify(changedOwner), changedOwner),
      ).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails closed when the passwd home cannot be resolved", async () => {
    fixture.home = "";
    const value = binding();
    expect(await boundary.consumePassiveTarget(JSON.stringify(value), value)).toBeUndefined();
  });

  it("retains the exclusive file when writing the record fails", async () => {
    fixture.home = await mkdtemp(join(tmpdir(), "launch-write-"));
    homes.push(fixture.home);
    const value = binding();
    try {
      fixture.failWrite = true;
      expect(await boundary.consumePassiveTarget(JSON.stringify(value), value)).toBeUndefined();
    } finally {
      fixture.failWrite = false;
    }
    expect(await boundary.consumePassiveTarget(JSON.stringify(value), value)).toBeUndefined();
  });

  it("allows at most one independent process and preserves consumption after SIGKILL", async () => {
    const home = await mkdtemp(join(tmpdir(), "launch-process-"));
    homes.push(home);
    const bundle = join(home, "consumer.mjs");
    await build({
      entryPoints: ["src/passive-replay.ts"],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "esm",
      plugins: [
        {
          name: "isolated-passwd",
          setup(builder) {
            builder.onResolve({ filter: /^node:os$/ }, () => ({
              path: "os",
              namespace: "fixture",
            }));
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
              contents: `export function userInfo() { return { homedir: ${JSON.stringify(home)} }; }`,
              loader: "js",
            }));
          },
        },
      ],
    });
    const value = binding();
    const script = `
      import { consumePassiveTarget } from ${JSON.stringify(pathToFileURL(bundle).href)};
      const value = ${JSON.stringify(value)};
      process.stdin.once("data", async () => {
        const result = await consumePassiveTarget(JSON.stringify(value), value);
        console.log(result ? "yes" : "no");
        process.stdin.resume();
      });
    `;
    const children = Array.from({ length: 4 }, () => spawnNodeScript(script));
    try {
      const outputs = children.map((child) => readFirstStdout(child, () => "consumer exited"));
      for (const child of children) child.stdin.write("go");
      const results = await Promise.all(outputs);
      expect(results.filter((result) => result.trim() === "yes")).toHaveLength(1);
      const winner = children[results.findIndex((result) => result.trim() === "yes")];
      const exited = new Promise<void>((resolve) => winner.once("exit", () => resolve()));
      winner.kill("SIGKILL");
      await exited;
      const successor = spawnNodeScript(script);
      children.push(successor);
      const output = readFirstStdout(successor, () => "successor exited");
      successor.stdin.write("go");
      expect((await output).trim()).toBe("no");
    } finally {
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });
});
