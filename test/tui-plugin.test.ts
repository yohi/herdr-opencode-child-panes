import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { acquireGuard } from "../src/ownership-guard.js";
import { buildPassiveTargetCommand, encodePassiveTarget } from "../src/passive-target.js";
import { rootEvidenceSocketPath } from "../src/root-evidence.js";
import { checkStartupAuthority } from "../src/root-launch.js";
import type { RootRuntime } from "../src/root-runtime.js";
import { createRuntimeDiagnostics } from "../src/runtime-diagnostics.js";
import { setupTui } from "../src/tui-plugin.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createFixtureAuthCatalogMock(original),
);

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createHomeDirectoryOsMock(original, fixture),
);

const cleanups: Array<() => Promise<unknown> | unknown> = [];
function setProcessEnvironment(values: Record<string, string | undefined>): void {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  cleanups.push(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse())
    await Promise.resolve(cleanup()).catch(() => undefined);
});

const serverInfo = { pid: 41391, version: "2.3.2", urls: ["http://127.0.0.1:3000/"] };
const rootPane = { pane_id: "root", terminal_id: "rt", workspace_id: "w", tab_id: "t" };
const childPane = { pane_id: "child-pane", terminal_id: "ct", workspace_id: "w", tab_id: "t" };

type Route = { type: "home" } | { type: "session"; sessionID: string };

let counter = 0;
async function host() {
  const home = await mkdtemp(join(tmpdir(), "tui-"));
  fixture.home = home;
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const rootId = `tui-root-${process.pid}-${Date.now()}-${counter++}`;
  const sessions = new Map<
    string,
    { id: string; time: { created: number }; location: { directory: string }; parentID?: string }
  >([
    [rootId, { id: rootId, time: { created: 10 }, location: { directory: "/work" } }],
    [
      "child",
      { id: "child", time: { created: 20 }, location: { directory: "/work" }, parentID: rootId },
    ],
  ]);
  const serverInfoRequests: Array<{ signal?: AbortSignal } | undefined> = [];
  const sessionGetRequests: Array<{ signal?: AbortSignal } | undefined> = [];
  const stores = new Map<string, object>();
  let failNextStatusWrite = false;
  let statusFailureCount = 0;
  let statusWriteCount = 0;
  let statusBlockAt: number | undefined;
  let statusBlockStarted: (() => void) | undefined;
  let releaseStatusBlock: (() => void) | undefined;
  let statusBlock: Promise<void> | undefined;
  const storage = {
    store<Value extends object>(key: string, options: { initial: Value }) {
      if (!stores.has(key)) stores.set(key, structuredClone(options.initial));
      const state = stores.get(key) as Value;
      return [
        state,
        async (update: (draft: Value) => void) => {
          if (key.endsWith("-status")) {
            statusWriteCount += 1;
            if (statusWriteCount === statusBlockAt) {
              statusBlockStarted?.();
              await statusBlock;
            }
            if (failNextStatusWrite) {
              failNextStatusWrite = false;
              statusFailureCount += 1;
              throw new Error("status storage unavailable");
            }
          }
          update(state);
        },
      ] as const;
    },
  };
  const panes: Record<string, typeof rootPane> = { root: rootPane };
  const herdr = createTypedHerdrClient({
    runner: async (_path, args) => {
      if (args[1] === "get") {
        const pane = panes[args[2] ?? ""];
        if (!pane)
          throw Object.assign(new Error("missing"), {
            code: 1,
            stdout: JSON.stringify({ id: "f", error: { code: "pane_not_found", message: "m" } }),
          });
        return JSON.stringify({ result: { pane } });
      }
      if (args[1] === "split") {
        panes["child-pane"] = childPane;
        return JSON.stringify({ result: { pane: childPane } });
      }
      throw new Error("unexpected operation");
    },
  });
  function context(initial: Route, options: Plugin.Context["options"] = {}) {
    let route: Route = initial;
    const credentialEnvironmentReads: Array<{
      readonly operation: "server.info" | "session.get";
      readonly passwordPresent: boolean;
      readonly serverPasswordPresent: boolean;
    }> = [];
    const recordCredentialEnvironment = (operation: "server.info" | "session.get") => {
      credentialEnvironmentReads.push({
        operation,
        passwordPresent: process.env.OPENCODE_PASSWORD !== undefined,
        serverPasswordPresent: process.env.OPENCODE_SERVER_PASSWORD !== undefined,
      });
    };
    const navigate = vi.fn((destination: { type: "session"; sessionID: string }) => {
      route = destination;
    });
    const dataListen = vi.fn((_listener: (event: unknown) => void) => () => {});
    const ctx = {
      options,
      location: { directory: "/work" },
      client: {
        server: {
          info: async (requestOptions?: { signal?: AbortSignal }) => {
            recordCredentialEnvironment("server.info");
            serverInfoRequests.push(requestOptions);
            return serverInfo;
          },
        },
        session: {
          get: async (
            { sessionID }: { sessionID: string },
            requestOptions?: { signal?: AbortSignal },
          ) => {
            recordCredentialEnvironment("session.get");
            sessionGetRequests.push(requestOptions);
            const value = sessions.get(sessionID);
            if (!value) throw { _tag: "SessionNotFoundError", sessionID };
            return structuredClone(value);
          },
        },
      },
      data: { listen: dataListen },
      storage,
      ui: { router: { current: () => route, navigate } },
    } as unknown as Plugin.Context;
    return {
      ctx,
      navigate,
      dataListen,
      credentialEnvironmentReads,
      setRoute(next: Route) {
        route = next;
      },
    };
  }
  const env = {
    HERDR_ENV: "1",
    HERDR_PANE_ID: "root",
    HERDR_SESSION: "fixture",
    HERDR_SOCKET_PATH: "/tmp/herdr-test.sock",
  };
  return {
    home,
    rootId,
    sessions,
    herdr,
    context,
    serverInfoRequests,
    sessionGetRequests,
    env,
    panes,
    stores,
    statusWriteCount: () => statusWriteCount,
    statusFailureCount: () => statusFailureCount,
    failNextStatusWrite: () => {
      failNextStatusWrite = true;
    },
    blockStatusWriteAt: (writeNumber: number) => {
      let started!: () => void;
      let release!: () => void;
      const startedPromise = new Promise<void>((resolve) => {
        started = resolve;
      });
      statusBlock = new Promise<void>((resolve) => {
        release = resolve;
      });
      statusBlockAt = writeNumber;
      statusBlockStarted = started;
      releaseStatusBlock = release;
      return {
        started: startedPromise,
        release: () => releaseStatusBlock?.(),
      };
    },
    statusValue: () => {
      const entry = [...stores.entries()].find(([key]) => key.endsWith("-status"));
      return entry ? (entry[1] as { value?: unknown }).value : undefined;
    },
  };
}

async function startRoot(h: Awaited<ReturnType<typeof host>>, extra: Record<string, unknown> = {}) {
  const runtimes: RootRuntime[] = [];
  const cleanupSpy = vi.fn();
  const startManagement = vi.fn((runtime: RootRuntime) => {
    runtimes.push(runtime);
    return cleanupSpy;
  });
  const root = h.context({ type: "session", sessionID: h.rootId });
  const cleanup = await setupTui(root.ctx, {
    env: h.env,
    herdr: h.herdr,
    pollMs: 20,
    heartbeatMs: 20,
    startManagement,
    ...extra,
  });
  if (cleanup) cleanups.push(cleanup);
  return { root, cleanup, runtimes, startManagement, cleanupSpy };
}

async function issueRootLaunch(runtime: RootRuntime) {
  const split = await runtime.guarded.executeAttachSplit(
    { kind: "split", paneId: "root", generation: runtime.owner.generation },
    fixtureAuth(runtime.owner),
  );
  if (split.status !== "applied") throw new Error("split was not applied");
  const target = await runtime.issueLaunch(
    split,
    { sessionId: "child", incarnation: 20, location: { directory: "/work", workspaceID: null } },
    "gen-1",
  );
  if (!target) throw new Error("launch was not issued");
  return target;
}

async function startupAuthorityFixture() {
  const h = await host();
  const { cleanup, runtimes } = await startRoot(h);
  const runtime = runtimes[0];
  const target = await issueRootLaunch(runtime);
  const authority = await runtime.registry.startupAuthority(target.launchId);
  const command = buildPassiveTargetCommand(target);
  expect(authority).toBeDefined();
  expect(command).toBeDefined();
  if (!authority || !command) throw new Error("startup authority unavailable");
  const request = {
    kind: "run",
    paneId: target.pane.paneId,
    generation: runtime.owner.generation,
    command,
  };
  return { cleanup, runtime, target, authority, request };
}

async function socketExists(rootSessionId: string, generation: string): Promise<boolean> {
  const path = await rootEvidenceSocketPath({ rootSessionId, ownerGeneration: generation });
  if (!path) return false;
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function lockFree(h: Awaited<ReturnType<typeof host>>): Promise<boolean> {
  const { createRootObserver } = await import("../src/root-observer.js");
  const observe = createRootObserver({
    route: () => ({ type: "session", sessionID: h.rootId }),
    serverInfo: async () => serverInfo,
    sessionGet: async (id) => structuredClone(h.sessions.get(id) ?? { id, time: { created: 0 } }),
    paneGet: async () => rootPane,
    context: {
      herdrSession: "fixture",
      socketPath: "/tmp/herdr-test.sock",
      paneId: "root",
      passive: false,
    },
  });
  const owner = await acquireGuard({ observe });
  if (!owner) return false;
  await owner.release();
  return true;
}

describe("Root Native TUI wiring", () => {
  const matchingAuthObservation = async () => ({
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credential: "present" as const,
    authentication: "authenticated" as const,
  });

  it("starts management without a profile when explicit opt-in and trusted observations match", async () => {
    const h = await host();
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, {
      env: { ...h.env, HERDR_CHILD_PANES: "true" },
      herdr: h.herdr,
      authObservation: matchingAuthObservation,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    await vi.waitFor(() => expect(root.dataListen).toHaveBeenCalledTimes(1));
    await cleanup?.();
  });

  it("starts management from an explicit plugin option without the environment opt-in", async () => {
    const h = await host();
    const root = h.context(
      { type: "session", sessionID: h.rootId },
      { childPanes: { enabled: true } },
    );
    const cleanup = await setupTui(root.ctx, {
      env: h.env,
      herdr: h.herdr,
      authObservation: matchingAuthObservation,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    await vi.waitFor(() => expect(root.dataListen).toHaveBeenCalledTimes(1));
    await cleanup?.();
  });

  it("lets an explicit disabled plugin option override environment opt-in", async () => {
    const h = await host();
    const root = h.context(
      { type: "session", sessionID: h.rootId },
      { childPanes: { enabled: false } },
    );
    const cleanup = await setupTui(root.ctx, {
      env: { ...h.env, HERDR_CHILD_PANES: "true" },
      herdr: h.herdr,
      authObservation: matchingAuthObservation,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(root.dataListen).not.toHaveBeenCalled();
    await cleanup?.();
  });

  it.each([
    ["env false / option true / automatic profile", "false", true, undefined],
    ["env true / option false / automatic profile", "true", false, undefined],
    ["env false / option true / explicit profile", "false", true, "candidate-a-local-service"],
    ["env true / option false / explicit profile", "true", false, "candidate-a-local-service"],
  ] as const)(
    "stops before Root observation for %s",
    async (_name, enabled, optionEnabled, profile) => {
      const h = await host();
      const root = h.context(
        { type: "session", sessionID: h.rootId },
        { childPanes: { enabled: optionEnabled } },
      );
      const authObservation = vi.fn(matchingAuthObservation);
      const cleanup = await setupTui(root.ctx, {
        env: {
          ...h.env,
          HERDR_CHILD_PANES: enabled,
          ...(profile === undefined ? {} : { HERDR_CHILD_PANES_AUTH_PROFILE: profile }),
        },
        herdr: h.herdr,
        authObservation,
        pollMs: 20,
      });
      if (cleanup) cleanups.push(cleanup);

      expect(authObservation).not.toHaveBeenCalled();
      expect(h.serverInfoRequests).toHaveLength(0);
      expect(h.sessionGetRequests).toHaveLength(0);
      expect(root.dataListen).not.toHaveBeenCalled();
      await cleanup?.();
    },
  );

  it.each([
    ["feature switch absent", undefined, matchingAuthObservation],
    ["feature switch disabled", "false", matchingAuthObservation],
    [
      "trusted observations do not match an approved profile",
      "true",
      async () => ({
        herdrVersion: "0.9.4",
        protocolVersion: 99,
        credential: "present" as const,
        authentication: "authenticated" as const,
      }),
    ],
  ])("does not infer a profile when %s", async (_reason, enabled, authObservation) => {
    const h = await host();
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, {
      env: { ...h.env, ...(enabled === undefined ? {} : { HERDR_CHILD_PANES: enabled }) },
      herdr: h.herdr,
      authObservation,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(root.dataListen).not.toHaveBeenCalled();
    await cleanup?.();
  });

  it("preserves the OpenCode 2.3.2 explicit profile path without opt-in", async () => {
    const h = await host();
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, {
      env: {
        ...h.env,
        HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service",
      },
      herdr: h.herdr,
      authObservation: matchingAuthObservation,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    await vi.waitFor(() => expect(root.dataListen).toHaveBeenCalledTimes(1));
    await cleanup?.();
  });

  it("does not create a diagnostics file unless Debug is explicitly enabled", async () => {
    const h = await host();
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, { env: h.env, herdr: h.herdr, pollMs: 20 });
    if (cleanup) cleanups.push(cleanup);

    const diagnosticsDirectory = join(
      h.home,
      ".local",
      "state",
      "opencode-herdr-child-panes",
      "diagnostics",
    );
    await expect(lstat(diagnosticsDirectory)).rejects.toMatchObject({ code: "ENOENT" });
    await cleanup?.();
  });

  it("writes opt-in root diagnostics without session identifiers", async () => {
    const h = await host();
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, {
      env: { ...h.env, HERDR_CHILD_PANES_DEBUG: "true" },
      herdr: h.herdr,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    const directory = join(h.home, ".local", "state", "opencode-herdr-child-panes", "diagnostics");
    let logPath = "";
    await vi.waitFor(async () => {
      const [instanceId] = await readdir(join(directory, "instances"));
      logPath = join(directory, "instances", instanceId, "runtime-diagnostics.jsonl");
      const log = await readFile(logPath, "utf8");
      expect(log).toContain('"event":"diagnostic.summary"');
      expect(log).toContain('"category":"root.observation:route-session"');
      expect(log).toContain('"event":"ownership.guard"');
    });
    const log = await readFile(logPath, "utf8");
    expect(log).toContain('"event":"activation.setup"');
    expect(log).toContain('"runtimeInstanceId":"');
    expect(log).toContain('"processId":');
    expect(log).toContain('"processStartedAt":"');
    expect(log).toContain('"buildIdentity":"unknown"');
    expect(log).toContain('"event":"ownership.guard"');
    expect(log).not.toContain(h.rootId);
    expect(log).not.toContain("/work");
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect((await lstat(logPath)).mode & 0o777).toBe(0o600);
    await cleanup?.();
  });

  it("leaves Root TUI credential environment unchanged", async () => {
    const h = await host();
    setProcessEnvironment({
      ...h.env,
      HERDR_CHILD_PANES_PASSIVE: undefined,
      HERDR_CHILD_PANES_TARGET: undefined,
      OPENCODE_PASSWORD: "unit-test-dummy-password",
      OPENCODE_SERVER_PASSWORD: "unit-test-dummy-server-password",
    });
    const root = h.context({ type: "session", sessionID: h.rootId });
    const cleanup = await setupTui(root.ctx, {
      env: process.env,
      herdr: h.herdr,
      pollMs: 20,
    });
    if (cleanup) cleanups.push(cleanup);

    expect(process.env.OPENCODE_PASSWORD).toBeDefined();
    expect(process.env.OPENCODE_SERVER_PASSWORD).toBeDefined();
    await cleanup?.();
  });

  it("acquires the owner, starts the evidence responder and stops both on dispose", async () => {
    const h = await host();
    const { cleanup, runtimes, startManagement } = await startRoot(h);
    expect(startManagement).toHaveBeenCalledTimes(1);
    const runtime = runtimes[0];
    expect(runtime.owner.binding.session.id).toBe(h.rootId);
    expect(await socketExists(h.rootId, runtime.owner.generation)).toBe(true);
    expect(await lockFree(h)).toBe(false);
    await cleanup?.();
    expect(await socketExists(h.rootId, runtime.owner.generation)).toBe(false);
    expect(await lockFree(h)).toBe(true);
    await cleanup?.();
  });

  it("bounds Root server and session validation reads with abort signals", async () => {
    const h = await host();
    const { cleanup } = await startRoot(h);

    await vi.waitFor(() => {
      expect(h.serverInfoRequests.length).toBeGreaterThan(0);
      expect(h.sessionGetRequests.length).toBeGreaterThan(0);
    });

    expect(h.serverInfoRequests[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(h.sessionGetRequests[0]?.signal).toBeInstanceOf(AbortSignal);
    await cleanup?.();
  });

  it("skips overlapping Root poll ticks and still waits for the active poll on dispose", async () => {
    const h = await host();
    const { cleanup, runtimes } = await startRoot(h, { pollMs: 100 });
    const runtime = runtimes[0];
    const originalValidate = runtime.owner.validate.bind(runtime.owner);
    type Gate = {
      readonly started: Promise<void>;
      readonly blocked: Promise<void>;
      readonly signalStarted: () => void;
      readonly release: () => void;
    };
    const createGate = (onStart: () => void = () => {}): Gate => {
      let signalStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        started,
        blocked,
        signalStarted: () => {
          signalStarted();
          onStart();
        },
        release: () => release(),
      };
    };
    let nextGate: Gate | undefined = createGate();
    const validation = vi.spyOn(runtime.owner, "validate").mockImplementation(async (...args) => {
      const gate = nextGate;
      if (gate) {
        nextGate = undefined;
        gate.signalStarted();
        await gate.blocked;
      }
      return originalValidate(...args);
    });

    const first = nextGate;
    if (!first) throw new Error("validation gate unavailable");
    await first.started;
    await new Promise((resolve) => setTimeout(resolve, 450));
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(validation.mock.calls.length).toBeLessThanOrEqual(2);

    let secondStarted = false;
    const second = createGate(() => {
      secondStarted = true;
    });
    nextGate = second;
    await vi.waitFor(() => expect(secondStarted).toBe(true), {
      interval: 1,
      timeout: 250,
    });
    let disposed = false;
    const disposal = Promise.resolve(cleanup?.()).then(() => {
      disposed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(disposed).toBe(false);
    second.release();
    await disposal;
  });

  it("initializes the default session without HERDR_SESSION and preserves the socket identity", async () => {
    const h = await host();
    const { runtimes, startManagement } = await startRoot(h, {
      env: { ...h.env, HERDR_SESSION: undefined },
    });
    expect(startManagement).toHaveBeenCalledTimes(1);
    expect(runtimes[0].owner.getBinding().pane).toMatchObject({
      herdrSession: "default",
      socketPath: h.env.HERDR_SOCKET_PATH,
      paneId: h.env.HERDR_PANE_ID,
    });
  });

  it("does not start management or hold locks without host prerequisites", async () => {
    const h = await host();
    for (const env of [
      {},
      { ...h.env, HERDR_ENV: "" },
      { ...h.env, HERDR_PANE_ID: " " },
      { ...h.env, HERDR_SESSION: "" },
      { ...h.env, HERDR_SOCKET_PATH: "" },
      { ...h.env, HERDR_CHILD_PANES: "false" },
    ]) {
      const { cleanup, startManagement } = await startRoot(h, { env });
      expect(startManagement).not.toHaveBeenCalled();
      await cleanup?.();
    }
    expect(await lockFree(h)).toBe(true);
  });

  it("stays unmanaged until the visible route is a root session, then follows a root change", async () => {
    const h = await host();
    const root = h.context({ type: "home" });
    const startManagement = vi.fn(() => undefined);
    const cleanup = await setupTui(root.ctx, {
      env: h.env,
      herdr: h.herdr,
      pollMs: 20,
      startManagement,
    });
    if (cleanup) cleanups.push(cleanup);
    expect(startManagement).not.toHaveBeenCalled();
    root.setRoute({ type: "session", sessionID: "child" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(startManagement).not.toHaveBeenCalled(); // a child is never a Root
    root.setRoute({ type: "session", sessionID: h.rootId });
    await vi.waitFor(() => expect(startManagement).toHaveBeenCalledTimes(1));
    await cleanup?.();
  });

  it("hands the owner to a fresh generation on reload and stops the old one completely", async () => {
    const h = await host();
    const first = await startRoot(h);
    const oldRuntime = first.runtimes[0];
    await first.cleanup?.();
    expect(first.cleanupSpy).toHaveBeenCalledTimes(1);
    const second = await startRoot(h);
    expect(second.startManagement).toHaveBeenCalledTimes(1);
    const newRuntime = second.runtimes[0];
    expect(newRuntime.owner.generation).not.toBe(oldRuntime.owner.generation);
    expect(await socketExists(h.rootId, oldRuntime.owner.generation)).toBe(false);
    expect(await socketExists(h.rootId, newRuntime.owner.generation)).toBe(true);
    expect(await oldRuntime.owner.validate()).toBe(false);
    await second.cleanup?.();
  });

  it("keeps takeover fail-closed after normal dispose leaves a child pane unresolved", async () => {
    const h = await host();
    const first = await startRoot(h);
    const oldRuntime = first.runtimes[0];
    const target = await issueRootLaunch(oldRuntime);

    await first.cleanup?.();

    await expect(lstat(oldRuntime.owner.markerPath)).resolves.toBeDefined();
    expect(h.panes[target.pane.paneId]).toBeDefined();
    const second = await startRoot(h);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(second.startManagement).not.toHaveBeenCalled();
    await second.cleanup?.();
  });

  it("denies a second owner for the same root", async () => {
    const h = await host();
    const first = await startRoot(h);
    const second = await startRoot(h);
    expect(first.startManagement).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(second.startManagement).not.toHaveBeenCalled();
    await second.cleanup?.();
    await first.cleanup?.();
  });

  it("stops management and the responder when the owner is revoked by a route change", async () => {
    const h = await host();
    const { root, runtimes, cleanupSpy } = await startRoot(h);
    const runtime = runtimes[0];
    root.setRoute({ type: "home" });
    await vi.waitFor(() => expect(cleanupSpy).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () =>
      expect(await socketExists(h.rootId, runtime.owner.generation)).toBe(false),
    );
    expect(await runtime.owner.validate()).toBe(false);
  });

  it("does not report management when the responder cannot start and releases the owner", async () => {
    const h = await host();
    const directory = join(
      dirname(join(h.home, ".local/state/opencode-herdr-child-panes/recovery")),
      "root-evidence",
    );
    await mkdir(directory, { recursive: true, mode: 0o755 });
    const { chmod } = await import("node:fs/promises");
    await chmod(directory, 0o755);
    const { cleanup, startManagement } = await startRoot(h, { retryMs: 60_000 });
    expect(startManagement).not.toHaveBeenCalled();
    await cleanup?.();
    expect(await lockFree(h)).toBe(true);
  });

  it("cleans up a partially initialised root when management start fails", async () => {
    const h = await host();
    const failing = vi.fn(() => {
      throw new Error("start failed");
    });
    const { cleanup } = await startRoot(h, { startManagement: failing, retryMs: 60_000 });
    expect(failing).toHaveBeenCalledTimes(1);
    expect(await lockFree(h)).toBe(true);
    await cleanup?.();
  });

  it("revokes launch evidence and cached startup authority when a pane is retired", async () => {
    const { runtime, target, authority, request } = await startupAuthorityFixture();
    expect(
      checkStartupAuthority(runtime.owner, authority, request, "fixture-approved"),
    ).toBeDefined();

    runtime.retire(target.pane.paneId);

    expect(await runtime.registry.launchEvidence(target.launchId)).toBeUndefined();
    expect(await runtime.registry.startupAuthority(target.launchId)).toBeUndefined();
    expect(
      checkStartupAuthority(runtime.owner, authority, request, "fixture-approved"),
    ).toBeUndefined();
  });

  it("revokes cached startup authority when the Root runtime stops", async () => {
    const { cleanup, runtime, authority, request } = await startupAuthorityFixture();

    await cleanup?.();

    expect(
      checkStartupAuthority(runtime.owner, authority, request, "fixture-approved"),
    ).toBeUndefined();
  });
});

async function attachChild(
  options: {
    marker?: string;
    mutate?: (encoded: string) => string;
    failInitialStatusWrite?: boolean;
    blockStatusWriteAt?: number;
    heartbeatMs?: number;
    diagnostics?: ReturnType<typeof createRuntimeDiagnostics>;
    useProcessEnv?: boolean;
    defaultSession?: boolean;
    childSessionOverride?: string;
  } = {},
) {
  const h = await host();
  const { root, runtimes } = await startRoot(h, {
    ...(options.defaultSession ? { env: { ...h.env, HERDR_SESSION: undefined } } : {}),
    ...(options.diagnostics ? { diagnostics: options.diagnostics } : {}),
  });
  const runtime = runtimes[0];
  const split = await runtime.guarded.executeAttachSplit(
    { kind: "split", paneId: "root", generation: runtime.owner.generation },
    fixtureAuth(runtime.owner),
  );
  const target = await runtime.issueLaunch(
    split,
    { sessionId: "child", incarnation: 20, location: { directory: "/work", workspaceID: null } },
    "gen-1",
  );
  if (!target) throw new Error("launch not issued");
  const encoded = options.mutate
    ? options.mutate(encodePassiveTarget(target) ?? "")
    : (encodePassiveTarget(target) ?? "");
  const childHost = h.context({ type: "home" });
  const childEnv = {
    HERDR_ENV: "1",
    HERDR_PANE_ID: "child-pane",
    HERDR_SESSION: options.childSessionOverride ?? (options.defaultSession ? undefined : "fixture"),
    HERDR_SOCKET_PATH: "/tmp/herdr-test.sock",
    HERDR_WORKSPACE_ID: "w",
    HERDR_TAB_ID: "t",
    HERDR_CHILD_PANES_PASSIVE: options.marker ?? "1",
    HERDR_CHILD_PANES_TARGET: encoded,
  };
  const blockedStatusWrite =
    options.blockStatusWriteAt === undefined
      ? undefined
      : h.blockStatusWriteAt(options.blockStatusWriteAt);
  if (options.failInitialStatusWrite) h.failNextStatusWrite();
  const childManagement = vi.fn(() => undefined);
  if (options.useProcessEnv) {
    setProcessEnvironment({
      ...childEnv,
      OPENCODE_PASSWORD: "unit-test-dummy-password",
      OPENCODE_SERVER_PASSWORD: "unit-test-dummy-server-password",
    });
  }
  const cleanup = await setupTui(childHost.ctx, {
    env: options.useProcessEnv ? process.env : childEnv,
    herdr: h.herdr,
    ...(options.diagnostics ? { diagnostics: options.diagnostics } : {}),
    pollMs: 20,
    heartbeatMs: options.heartbeatMs ?? 20,
    startManagement: childManagement,
  });
  if (cleanup) cleanups.push(cleanup);
  return { h, root, runtime, target, childHost, childManagement, cleanup, blockedStatusWrite };
}

describe("Passive child Native TUI wiring", () => {
  it("records repeated Child heartbeats and Root acceptance, then rejects expired evidence", async () => {
    const directory = await mkdtemp(join(tmpdir(), "herdr-heartbeat-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const diagnostics = createRuntimeDiagnostics({ enabled: true, directory });
    const { h, runtime, target, cleanup } = await attachChild({
      diagnostics,
      heartbeatMs: 30,
    });

    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    await vi.waitFor(async () =>
      expect(await runtime.childEvidence(target.pane.paneId)).toBeDefined(),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    await vi.waitFor(async () =>
      expect(await runtime.childEvidence(target.pane.paneId)).toBeDefined(),
    );

    const statusEntry = [...h.stores.entries()].find(([key]) => key.endsWith("-status"));
    if (!statusEntry) throw new Error("Child status storage was not created");
    const statusState = statusEntry[1] as { value: Record<string, unknown> };
    const expiredStatus = { ...statusState.value, expiresAt: Date.now() - 1 };
    await cleanup?.();
    statusState.value = expiredStatus;
    h.stores.set(statusEntry[0], statusState);
    expect(await runtime.childEvidence(target.pane.paneId)).toBeUndefined();

    await diagnostics.flush();
    const records = (await readFile(diagnostics.path(), "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            outcome: string;
            timestamp: string;
            childCorrelation?: number;
            elapsedMs?: number;
            ttlMs?: number;
          },
      );
    const heartbeats = records.filter(
      (record) => record.event === "child.heartbeat" && record.outcome === "active",
    );
    const rootPulses = records.filter(
      (record) => record.event === "root.pulse" && record.outcome === "published",
    );
    const receipts = records.filter((record) => record.event === "child.evidence");

    expect(heartbeats.length).toBeGreaterThanOrEqual(2);
    const firstHeartbeat = heartbeats[0];
    const secondHeartbeat = heartbeats[1];
    if (!firstHeartbeat || !secondHeartbeat) throw new Error("Heartbeat records unavailable");
    expect(firstHeartbeat.childCorrelation).toBeGreaterThan(0);
    expect(secondHeartbeat.childCorrelation).toBe(firstHeartbeat.childCorrelation);
    expect(secondHeartbeat.elapsedMs).toBeGreaterThan(0);
    expect(secondHeartbeat.ttlMs).toBe(5000);
    expect(Date.parse(secondHeartbeat.timestamp)).toBeGreaterThan(
      Date.parse(firstHeartbeat.timestamp),
    );
    expect(rootPulses.length).toBeGreaterThanOrEqual(2);
    expect(rootPulses[1]?.elapsedMs).toBeGreaterThan(0);
    expect(rootPulses[1]?.ttlMs).toBe(5000);
    expect(
      receipts.filter((record) => record.outcome === "accepted").length,
    ).toBeGreaterThanOrEqual(2);
    expect(["stale", "rejected"]).toContain(receipts.at(-1)?.outcome);
    expect(receipts.at(-1)?.childCorrelation).toBe(firstHeartbeat.childCorrelation);
    expect(JSON.stringify(records)).not.toContain("child-session-id");
    expect(JSON.stringify(records)).not.toContain('"child"');
    await cleanup?.();
  });

  it("attaches a default-session Child with no HERDR_SESSION", async () => {
    const { runtime, target, childHost, childManagement } = await attachChild({
      defaultSession: true,
    });
    expect(target.pane.herdrSession).toBe("default");
    await vi.waitFor(() =>
      expect(childHost.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "child" }),
    );
    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    expect(childManagement).not.toHaveBeenCalled();
  });

  it("rejects a named Child for a default-session Root", async () => {
    const { childHost, childManagement } = await attachChild({
      defaultSession: true,
      childSessionOverride: "other",
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(childHost.navigate).not.toHaveBeenCalled();
    expect(childManagement).not.toHaveBeenCalled();
  });
  it("navigates to the existing child, publishes completion and status, and the Root confirms it", async () => {
    const { runtime, target, childHost, childManagement } = await attachChild();
    await vi.waitFor(() =>
      expect(childHost.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "child" }),
    );
    expect(childHost.navigate).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    await vi.waitFor(async () => {
      const evidence = await runtime.childEvidence("child-pane");
      expect(evidence).toMatchObject({
        sessionId: "child",
        launchId: target.launchId,
        valid: true,
      });
    });
    expect(childManagement).not.toHaveBeenCalled();
  });

  it("scrubs credentials only after authenticated passive attachment and keeps reads working", async () => {
    const { h, childHost } = await attachChild({ useProcessEnv: true });

    await vi.waitFor(() =>
      expect(childHost.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "child" }),
    );
    // Navigation precedes the final asynchronous identity checks and credential scrub.
    await vi.waitFor(() => {
      expect(process.env.OPENCODE_PASSWORD).toBeUndefined();
      expect(process.env.OPENCODE_SERVER_PASSWORD).toBeUndefined();
    });
    expect(process.env.HERDR_ENV).toBe("1");
    expect(process.env.HERDR_PANE_ID).toBe("child-pane");

    expect(
      childHost.credentialEnvironmentReads.some(
        (read) => read.passwordPresent && read.serverPasswordPresent,
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(
        childHost.credentialEnvironmentReads.some(
          (read) => !read.passwordPresent && !read.serverPasswordPresent,
        ),
      ).toBe(true),
    );
    expect(h.statusWriteCount()).toBeGreaterThan(0);
  });

  it("does not scrub credentials for a passive marker without matching Root evidence", async () => {
    const { childHost } = await attachChild({
      useProcessEnv: true,
      mutate: (encoded) =>
        JSON.stringify({
          ...JSON.parse(encoded),
          child: { ...JSON.parse(encoded).child, incarnation: 21 },
        }),
    });

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(childHost.navigate).not.toHaveBeenCalled();
    expect(process.env.OPENCODE_PASSWORD).toBeDefined();
    expect(process.env.OPENCODE_SERVER_PASSWORD).toBeDefined();
  });

  it.each([
    ["a valid marker without a handoff", "1"],
    ["an empty marker", ""],
    ["an unknown marker", "maybe"],
  ])("is never promoted to Root on an unowned root session with %s", async (_name, marker) => {
    const h = await host();
    const view = h.context({ type: "session", sessionID: h.rootId });
    const management = vi.fn(() => undefined);
    const cleanup = await setupTui(view.ctx, {
      env: { ...h.env, HERDR_CHILD_PANES_PASSIVE: marker },
      herdr: h.herdr,
      pollMs: 20,
      startManagement: management,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(management).not.toHaveBeenCalled();
    expect(await lockFree(h)).toBe(true);
    await cleanup?.();
  });

  it("never becomes a Root: no owner, no responder, no management", async () => {
    const { runtime, h, childManagement } = await attachChild();
    await vi.waitFor(() => expect(h.stores.size).toBeGreaterThan(0));
    expect(childManagement).not.toHaveBeenCalled();
    // The only responder is the Root's own.
    expect(await socketExists(h.rootId, runtime.owner.generation)).toBe(true);
    expect(await socketExists("child", runtime.owner.generation)).toBe(false);
  });

  it.each([
    ["an empty marker", { marker: "" }],
    ["an unknown marker value", { marker: "maybe" }],
    ["a malformed handoff", { mutate: () => "{" }],
    ["an empty handoff", { mutate: () => "" }],
    [
      "an expired handoff",
      { mutate: (e: string) => JSON.stringify({ ...JSON.parse(e), issuedAt: 1, expiresAt: 2 }) },
    ],
    [
      "a handoff the Root never issued",
      { mutate: (e: string) => JSON.stringify({ ...JSON.parse(e), launchId: "unissued" }) },
    ],
    [
      "a handoff that differs from Root evidence",
      {
        mutate: (e: string) =>
          JSON.stringify({ ...JSON.parse(e), child: { ...JSON.parse(e).child, incarnation: 21 } }),
      },
    ],
  ])("stays passive and does not navigate for %s", async (_name, options) => {
    const { childHost, childManagement, runtime, target } = await attachChild(options);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(childHost.navigate).not.toHaveBeenCalled();
    expect(childManagement).not.toHaveBeenCalled();
    expect(await runtime.confirmLaunch(target.launchId)).toBe(false);
  });

  it("clears its status and stops publishing when the route leaves the child", async () => {
    const { childHost, runtime, target } = await attachChild();
    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    await vi.waitFor(async () =>
      expect((await runtime.childEvidence("child-pane"))?.valid).toBe(true),
    );
    childHost.setRoute({ type: "home" });
    await vi.waitFor(async () => expect(await runtime.childEvidence("child-pane")).toBeUndefined());
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(await runtime.childEvidence("child-pane")).toBeUndefined();
  });

  it("clears its status on dispose", async () => {
    const { cleanup, runtime, target } = await attachChild();
    await vi.waitFor(async () => {
      await runtime.confirmLaunch(target.launchId);
      expect((await runtime.childEvidence("child-pane"))?.valid).toBe(true);
    });
    await cleanup?.();
    expect(await runtime.childEvidence("child-pane")).toBeUndefined();
  });

  it("continues publishing route hints after child-session evidence disappears", async () => {
    const { h, runtime, target, cleanup } = await attachChild({ heartbeatMs: 50 });
    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    await vi.waitFor(async () =>
      expect((await runtime.childEvidence(target.pane.paneId))?.valid).toBe(true),
    );

    h.sessions.delete("child");
    const beforeRouteOnly = h.statusWriteCount();
    await vi.waitFor(() => expect(h.statusWriteCount()).toBeGreaterThan(beforeRouteOnly));

    const observedAfter = Date.now();
    const afterFirstRouteOnly = h.statusWriteCount();
    await vi.waitFor(() => expect(h.statusWriteCount()).toBeGreaterThan(afterFirstRouteOnly), {
      interval: 1,
      timeout: 1_000,
    });

    expect(await runtime.childRouteSessionId(target.pane.paneId, observedAfter)).toBe("child");
    await cleanup?.();
  });

  it("continues heartbeats when active status falls back to a route hint", async () => {
    const { h, runtime, target, cleanup } = await attachChild({
      failInitialStatusWrite: true,
      heartbeatMs: 200,
    });
    await vi.waitFor(() => expect(h.statusFailureCount()).toBe(1), {
      interval: 1,
      timeout: 1_000,
    });
    expect(h.statusWriteCount()).toBe(2);

    await vi.waitFor(() => expect(h.statusWriteCount()).toBeGreaterThan(2), {
      interval: 1,
      timeout: 1_000,
    });
    await vi.waitFor(async () => expect(await runtime.confirmLaunch(target.launchId)).toBe(true));
    await vi.waitFor(async () =>
      expect((await runtime.childEvidence(target.pane.paneId))?.valid).toBe(true),
    );
    await cleanup?.();
  });

  it("waits for an in-flight heartbeat before clearing status on dispose", async () => {
    const { h, cleanup, blockedStatusWrite } = await attachChild({ blockStatusWriteAt: 2 });
    await blockedStatusWrite?.started;

    let disposed = false;
    const disposal = Promise.resolve(cleanup?.()).then(() => {
      disposed = true;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(disposed).toBe(false);
    } finally {
      blockedStatusWrite?.release();
    }
    await disposal;
    const writesAfterDispose = h.statusWriteCount();
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(h.statusValue()).toBeNull();
    expect(h.statusWriteCount()).toBe(writesAfterDispose);
  });
});
