import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { type Server, type Socket, createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChildEvidence, createTargetGuardedHerdrClient } from "../src/guarded-herdr-client.js";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { type RootObservation, acquireGuard, resolveRecoveryRoot } from "../src/ownership-guard.js";
import { buildPassiveChildLaunch } from "../src/passive-launcher-core.js";
import { consumePassiveTarget } from "../src/passive-replay.js";
import { type PassiveTarget, encodePassiveTarget } from "../src/passive-target.js";
import {
  createRootEvidenceProvider,
  rootEvidenceSocketPath,
  startRootEvidenceResponder,
} from "../src/root-evidence.js";
import { createRootLaunchRegistry } from "../src/root-launch.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createFixtureAuthCatalogMock(original),
);

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createHomeDirectoryOsMock(original, fixture),
);

const run = promisify(execFile);
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

let counter = 0;
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "re-"));
  fixture.home = home;
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const id = `evidence-root-${process.pid}-${Date.now()}-${counter++}`;
  const root: RootObservation = {
    server: { pid: 41391, version: "2.3.2", urls: ["http://127.0.0.1:3000/"] },
    route: id,
    session: { id, created: 10, parent: null },
    pane: {
      herdrSession: "fixture",
      socketPath: "/tmp/herdr-test.sock",
      paneId: "root",
      terminalId: "rt",
      workspaceId: "w",
      tabId: "t",
    },
    passive: false,
  };
  const owner = await acquireGuard({ observe: async () => root, recoveryHome: home });
  if (!owner) throw new Error("owner fixture unavailable");
  cleanups.push(() => owner.release());
  const rootPane = { pane_id: "root", terminal_id: "rt", workspace_id: "w", tab_id: "t" };
  const childPane = { pane_id: "child-pane", terminal_id: "ct", workspace_id: "w", tab_id: "t" };
  const client = createTypedHerdrClient({
    runner: async (_path, args) => {
      if (args[1] === "get")
        return JSON.stringify({ result: { pane: args[2] === "root" ? rootPane : childPane } });
      if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
      throw new Error("unexpected operation");
    },
  });
  const guarded = createTargetGuardedHerdrClient({
    owner,
    client,
    childEvidence: async (): Promise<ChildEvidence | undefined> => undefined,
    resizeBoundary: async () => undefined,
  });
  const split = await guarded.executeAttachSplit(
    { kind: "split", paneId: "root", generation: owner.generation },
    fixtureAuth(owner),
  );
  const registry = createRootLaunchRegistry(owner);
  const target = await registry.issue(
    split,
    {
      sessionId: "child",
      incarnation: 20,
      location: { directory: "/workspace/child", workspaceID: null },
    },
    "gen-1",
  );
  if (!target) throw new Error("registry did not issue a target");
  const responder = await startRootEvidenceResponder({ owner, registry });
  if (!responder) throw new Error("responder unavailable");
  cleanups.push(() => responder.stop());
  return { home, owner, registry, target, responder };
}

function query(path: string, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
    socket.write(request);
  });
}

function launchInput(
  target: PassiveTarget,
  overrides: Partial<Parameters<typeof buildPassiveChildLaunch>[0]> = {},
) {
  const encoded = encodePassiveTarget(target);
  const discover = vi.fn(async () => ({
    url: target.server.canonicalUrl,
    auth: { type: "basic" as const, username: "opencode", password: "dummy-bridge-password" },
  }));
  return {
    discover,
    input: {
      encodedTarget: encoded,
      environment: {
        HERDR_CHILD_PANES_PASSIVE: "1",
        HERDR_CHILD_PANES_TARGET: encoded ?? "",
        HERDR_PANE_ID: target.pane.paneId,
        HERDR_SESSION: target.pane.herdrSession,
        HERDR_SOCKET_PATH: target.pane.socketPath,
        PATH: "/usr/bin",
      },
      launchEvidence: createRootEvidenceProvider({ encodedTarget: encoded }),
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable: async () => "/workspace/verified-opencode",
      discover,
      inspect: async () => ({
        pid: target.server.pid,
        version: target.server.version,
        urls: [target.server.canonicalUrl],
      }),
      ...overrides,
    },
  };
}

async function launcherBundle(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "re-bundle-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const outfile = join(dir, "launcher.mjs");
  await build({
    stdin: {
      contents: `
        import { buildPassiveChildLaunch } from "./src/passive-launcher-core.ts";
        import { createRootEvidenceProvider } from "./src/root-evidence.ts";
        import { consumeLauncherTarget } from "./src/passive-replay.ts";
        const encoded = process.env.TARGET;
        const target = JSON.parse(encoded);
        let discovered = 0;
        const plan = await buildPassiveChildLaunch({
          encodedTarget: encoded,
          environment: {
            HERDR_CHILD_PANES_PASSIVE: "1",
            HERDR_CHILD_PANES_TARGET: encoded,
            HERDR_PANE_ID: target.pane.paneId,
            HERDR_SESSION: process.env.HERDR_SESSION,
            HERDR_SOCKET_PATH: process.env.HERDR_SOCKET_PATH,
          },
          launchEvidence: createRootEvidenceProvider({ encodedTarget: encoded }),
          verifyPane: async () => true,
          consumeLaunch: async (e, x) => (await consumeLauncherTarget(e, x)) !== undefined,
          resolveExecutable: async () => "/workspace/verified-opencode",
          discover: async () => {
            discovered++;
            return { url: target.server.canonicalUrl, auth: { type: "basic", username: "opencode", password: "dummy-bridge-password" } };
          },
          inspect: async () => ({ pid: target.server.pid, version: target.server.version, urls: [target.server.canonicalUrl] }),
        });
        console.log(JSON.stringify({ plan: plan !== undefined, discovered }));
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [
      {
        name: "isolated-passwd",
        setup(builder) {
          builder.onResolve({ filter: /^node:os$/ }, () => ({ path: "os", namespace: "fixture" }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents: `export function userInfo() { return { homedir: ${JSON.stringify(fixture.home)} }; }
              export function tmpdir() { return "/tmp"; }`,
            loader: "js",
          }));
        },
      },
    ],
  });
  return outfile;
}

async function launcherProcess(bundle: string, target: PassiveTarget) {
  const { stdout } = await run(process.execPath, [bundle], {
    env: {
      PATH: process.env.PATH ?? "",
      TARGET: JSON.stringify(target),
      HERDR_SESSION: target.pane.herdrSession,
      HERDR_SOCKET_PATH: target.pane.socketPath,
    },
  });
  return JSON.parse(stdout.trim()) as { plan: boolean; discovered: number };
}

describe("Root evidence bridge", () => {
  it("serves Root-issued evidence to a separate launcher process and admits it once", async () => {
    const { target } = await setup();
    const bundle = await launcherBundle();
    expect(await launcherProcess(bundle, target)).toEqual({ plan: true, discovered: 1 });
    // The one-use launcher admission is spent; navigation replay remains independent.
    expect(await launcherProcess(bundle, target)).toEqual({ plan: false, discovered: 0 });
    expect(await consumePassiveTarget(encodePassiveTarget(target), target)).toEqual(target);
  });

  it("returns non-secret registry evidence identical to the issued target", async () => {
    const { target } = await setup();
    const evidence = await createRootEvidenceProvider({
      encodedTarget: encodePassiveTarget(target),
    })();
    expect(evidence).toEqual(target);
    expect(JSON.stringify(evidence)).not.toMatch(/password|credential|secret/i);
  });

  it("denies a launch the Root never issued", async () => {
    const { target } = await setup();
    const forged = { ...target, launchId: "never-issued" };
    const { discover, input } = launchInput(forged);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("does not trust a handoff that differs from Root evidence", async () => {
    const { target } = await setup();
    const forged = { ...target, child: { ...target.child, sessionId: "other-child" } };
    const { discover, input } = launchInput(forged);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies a mismatching owner generation without reaching credential discovery", async () => {
    const { target } = await setup();
    const forged = { ...target, ownerGeneration: "other-generation" };
    const { discover, input } = launchInput(forged);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies queries after the owner generation is revoked even though the lock remains held", async () => {
    const { owner, target, home } = await setup();
    expect(await owner.begin()).toBe(true);
    owner.finishUnknown();
    expect(await owner.validate()).toBe(false);
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    expect(home.length).toBeGreaterThan(0);
    const raw = await query(path, `${JSON.stringify({ version: 1, launchId: target.launchId })}\n`);
    expect(JSON.parse(raw)).toEqual({ version: 1, status: "denied" });
    const { discover, input } = launchInput(target);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies once the Root stops accepting", async () => {
    const { owner, target } = await setup();
    owner.stopAccepting();
    const { discover, input } = launchInput(target);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies expired evidence", async () => {
    const { target } = await setup();
    const { discover, input } = launchInput(target);
    vi.spyOn(Date, "now").mockReturnValue(target.expiresAt + 1);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies when the Root has exited", async () => {
    const { target, responder } = await setup();
    await responder.stop();
    const { discover, input } = launchInput(target);
    expect(await buildPassiveChildLaunch(input)).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("denies when the evidence socket does not answer before the timeout", async () => {
    const { target, responder } = await setup();
    await responder.stop();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    const held = new Set<Socket>();
    const silent: Server = createServer((socket) => {
      held.add(socket);
    });
    await new Promise<void>((resolve) => silent.listen(path, resolve));
    cleanups.push(async () => {
      for (const socket of held) socket.destroy();
      await new Promise((resolve) => silent.close(resolve));
    });
    await chmod(path, 0o600);
    const encoded = encodePassiveTarget(target);
    const started = Date.now();
    const evidence = await createRootEvidenceProvider({ encodedTarget: encoded, timeoutMs: 100 })();
    expect(evidence).toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("refuses an evidence socket that other users could reach", async () => {
    const { target, responder } = await setup();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    const encoded = encodePassiveTarget(target);
    expect(await createRootEvidenceProvider({ encodedTarget: encoded })()).toEqual(target);
    await chmod(path, 0o666);
    expect(await createRootEvidenceProvider({ encodedTarget: encoded })()).toBeUndefined();
    await responder.stop();
  });

  it("rejects malformed, oversized and unexpected requests without evidence", async () => {
    const { target } = await setup();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    for (const request of [
      "not json\n",
      `${JSON.stringify({ version: 2, launchId: target.launchId })}\n`,
      `${JSON.stringify({ version: 1, launchId: target.launchId, command: "x" })}\n`,
      `${JSON.stringify({ version: 1, launchId: "x".repeat(5_000) })}\n`,
    ]) {
      const raw = await query(path, request).catch(() => "");
      expect(raw).not.toContain('"target"');
      expect(raw).not.toContain(target.child.sessionId);
    }
  });

  it("refuses a socket that is not owned, not a socket, or in an unsafe directory", async () => {
    const { target, responder, home } = await setup();
    await responder.stop();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    await rm(path, { force: true });
    await writeFile(path, "not a socket");
    const encoded = encodePassiveTarget(target);
    expect(await createRootEvidenceProvider({ encodedTarget: encoded })()).toBeUndefined();
    await rm(path, { force: true });
    await chmod(dirname(path), 0o755);
    expect(await createRootEvidenceProvider({ encodedTarget: encoded })()).toBeUndefined();
    expect(resolveRecoveryRoot(home)).toBeDefined();
  });

  it("creates the evidence socket owner-only inside an owner-only directory", async () => {
    const { target } = await setup();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    expect((await stat(dirname(path))).mode & 0o077).toBe(0);
    expect((await stat(path)).mode & 0o077).toBe(0);
  });

  it("removes its socket on stop and leaves unknown files untouched", async () => {
    const { target, responder } = await setup();
    const path = await rootEvidenceSocketPath({
      rootSessionId: target.root.sessionId,
      ownerGeneration: target.ownerGeneration,
    });
    if (!path) throw new Error("socket path unavailable");
    const unknown = join(dirname(path), "unknown.sock");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(unknown, "foreign");
    // An idle client must not keep the Root from stopping.
    const idle = createConnection(path);
    idle.on("error", () => undefined);
    await new Promise<void>((resolve) => idle.once("connect", () => resolve()));
    const started = Date.now();
    await responder.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    idle.destroy();
    await expect(stat(path)).rejects.toThrow();
    expect((await stat(unknown)).isFile()).toBe(true);
  });
});

describe("launcher pane identity admission", () => {
  it("denies when the pane identity cannot be confirmed", async () => {
    const { target } = await setup();
    for (const overrides of [
      { verifyPane: async () => false },
      { verifyPane: undefined },
      {
        environment: {
          HERDR_CHILD_PANES_PASSIVE: "1",
          HERDR_CHILD_PANES_TARGET: encodePassiveTarget(target) ?? "",
          HERDR_PANE_ID: "other-pane",
          HERDR_SESSION: target.pane.herdrSession,
          HERDR_SOCKET_PATH: target.pane.socketPath,
        },
      },
    ]) {
      const { discover, input } = launchInput(target, overrides);
      expect(await buildPassiveChildLaunch(input)).toBeUndefined();
      expect(discover).not.toHaveBeenCalled();
    }
  });
});
