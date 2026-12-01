import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { acquireGuard } from "../src/ownership-guard.js";

it.skipIf(process.platform !== "linux")(
  "excludes a different server PID in another process for the same recovery marker",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "owner-scope-"));
    const bundle = join(dir, "guard.mjs");
    const markers = join(dir, "markers");
    const root = {
      server: { pid: 98765, version: "2.3.2", urls: ["http://127.0.0.1:7777"] },
      route: "scope-root",
      session: { id: "scope-root", created: 1, parent: null },
      pane: {
        herdrSession: "h",
        socketPath: "/s",
        paneId: "p",
        terminalId: "t",
        workspaceId: "w",
        tabId: "b",
      },
      passive: false,
    };
    await build({
      entryPoints: ["src/ownership-guard.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: bundle,
    });
    const script = `
      import { acquireGuard } from ${JSON.stringify(pathToFileURL(bundle).href)};
      const root = ${JSON.stringify(root)};
      const guard = await acquireGuard({ directory: ${JSON.stringify(markers)}, observe: async () => root });
      console.log(guard ? "ready" : "denied");
      if (guard) process.stdin.resume();
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const output = await new Promise<string>((resolve, reject) => {
        child.stdout.once("data", (data: Buffer) => resolve(data.toString()));
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`unexpected child exit ${code}`)));
      });
      expect(output.trim()).toBe("ready");
      const otherPid = { ...root, server: { ...root.server, pid: 98766 } };
      const competing = await acquireGuard({ directory: markers, observe: async () => otherPid });
      if (competing) await competing.release();
      expect(competing).toBeUndefined();
      const otherRoot = {
        ...root,
        route: "other-root",
        session: { ...root.session, id: "other-root" },
      };
      const independent = await acquireGuard({
        directory: markers,
        observe: async () => otherRoot,
      });
      expect(independent).toBeDefined();
      await independent?.release();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.kill("SIGKILL");
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "refuses takeover after a marker-writing owner is killed",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "owner-crash-"));
    const bundle = join(dir, "guard.mjs");
    const markers = join(dir, "markers");
    const root = {
      server: { pid: 98765, version: "2.3.2", urls: ["http://127.0.0.1:7777"] },
      route: "root-crash",
      session: { id: "root-crash", created: 1, parent: null },
      pane: {
        herdrSession: "h",
        socketPath: "/s",
        paneId: "p",
        terminalId: "t",
        workspaceId: "w",
        tabId: "b",
      },
      passive: false,
    };
    await build({
      entryPoints: ["src/ownership-guard.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: bundle,
    });
    const script = `
    import { acquireGuard } from ${JSON.stringify(pathToFileURL(bundle).href)};
    const root = ${JSON.stringify(root)};
    const guard = await acquireGuard({ directory: ${JSON.stringify(markers)}, observe: async () => root });
    if (!guard || !await guard.begin()) process.exit(2);
    console.log("ready");
    process.stdin.resume();
  `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once("data", () => resolve());
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`unexpected child exit ${code}`)));
      });
      const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exit;
      expect(await acquireGuard({ directory: markers, observe: async () => root })).toBeUndefined();
      expect(
        await acquireGuard({
          directory: markers,
          observe: async () => ({ ...root, server: { ...root.server, pid: root.server.pid + 1 } }),
        }),
      ).toBeUndefined();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  },
);
