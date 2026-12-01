import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { acquireGuard } from "../src/ownership-guard.js";
import type { RootObservation } from "../src/ownership-guard.js";
import { readFirstStdout, spawnNodeScript } from "../test-support/herdr-child-process.js";

function crashRoot(route: string): RootObservation {
  return {
    server: { pid: 98765, version: "2.3.2", urls: ["http://127.0.0.1:7777"] },
    route,
    session: { id: route, created: 1, parent: null },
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
}

/** Bundles the guard, spawns it in a child process observing `observeRoute`, and parks it. */
async function startGuardChild(
  prefix: string,
  observeRoute: string,
  body: string,
): Promise<{ dir: string; markers: string; child: ChildProcessWithoutNullStreams }> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const bundle = join(dir, "guard.mjs");
  const markers = join(dir, "markers");
  await build({
    entryPoints: ["src/ownership-guard.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: bundle,
  });
  const script = `
    import { acquireGuard } from ${JSON.stringify(pathToFileURL(bundle).href)};
    const root = ${JSON.stringify(crashRoot(observeRoute))};
    const guard = await acquireGuard({ recoveryHome: ${JSON.stringify(markers)}, observe: async () => root });
${body}
  `;
  return { dir, markers, child: spawnNodeScript(script) };
}

it.skipIf(process.platform !== "linux")(
  "excludes a different server PID in another process for the same recovery marker",
  async () => {
    const { dir, markers, child } = await startGuardChild(
      "owner-scope-",
      "scope-root",
      `
console.log(guard ? "ready" : "denied");
if (guard) process.stdin.resume();
`,
    );
    try {
      const output = await readFirstStdout(child, (code) => `unexpected child exit ${code}`);
      expect(output.trim()).toBe("ready");
      const otherRoot = crashRoot("scope-root");
      const otherPid = { ...otherRoot, server: { ...otherRoot.server, pid: 98766 } };
      const competing = await acquireGuard({
        recoveryHome: markers,
        observe: async () => otherPid,
      });
      if (competing) await competing.release();
      expect(competing).toBeUndefined();
      // R02: a competing caller must not fragment the recovery scope by
      // passing a different recovery anchor for the same root session.
      const fragmentedAnchor = await mkdtemp(join(tmpdir(), "owner-fragment-"));
      try {
        expect(
          await acquireGuard({
            recoveryHome: fragmentedAnchor,
            observe: async () => otherPid,
          }),
        ).toBeUndefined();
      } finally {
        await rm(fragmentedAnchor, { recursive: true, force: true });
      }
      const independentRoot = {
        ...otherRoot,
        route: "other-root",
        session: { ...otherRoot.session, id: "other-root" },
      };
      const independent = await acquireGuard({
        recoveryHome: markers,
        observe: async () => independentRoot,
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
    const { dir, markers, child } = await startGuardChild(
      "owner-crash-",
      "root-crash",
      `
if (!guard || !await guard.begin()) process.exit(2);
console.log("ready");
process.stdin.resume();
`,
    );
    try {
      await readFirstStdout(child, (code) => `unexpected child exit ${code}`);
      const exit = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill("SIGKILL");
      await exit;
      const killedRoot = crashRoot("root-crash");
      expect(
        await acquireGuard({ recoveryHome: markers, observe: async () => killedRoot }),
      ).toBeUndefined();
      expect(
        await acquireGuard({
          recoveryHome: markers,
          observe: async () => ({
            ...killedRoot,
            server: { ...killedRoot.server, pid: killedRoot.server.pid + 1 },
          }),
        }),
      ).toBeUndefined();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
    }
  },
);
