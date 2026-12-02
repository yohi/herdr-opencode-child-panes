import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { acquireGuard } from "../src/ownership-guard.js";
import { encodePassiveTarget } from "../src/passive-target.js";
import { rootEvidenceSocketPath } from "../src/root-evidence.js";
import type { RootRuntime } from "../src/root-runtime.js";
import { setupTui } from "../src/tui-plugin.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) => {
  const actual = await original<typeof import("../src/auth-catalog.js")>();
  const { fixturePolicy } = await import("../test-support/auth-fixture.js");
  return {
    ...actual,
    lookupAuthPolicy: (id: unknown) => fixturePolicy(id) ?? actual.lookupAuthPolicy(id),
  };
});

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: fixture.home }) };
});

const cleanups: Array<() => Promise<unknown> | unknown> = [];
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
  const stores = new Map<string, object>();
  const storage = {
    store<Value extends object>(key: string, options: { initial: Value }) {
      if (!stores.has(key)) stores.set(key, structuredClone(options.initial));
      const state = stores.get(key) as Value;
      return [
        state,
        async (update: (draft: Value) => void) => {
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
  function context(initial: Route) {
    let route: Route = initial;
    const navigate = vi.fn((destination: { type: "session"; sessionID: string }) => {
      route = destination;
    });
    const ctx = {
      options: {},
      location: { directory: "/work" },
      client: {
        server: { info: async () => serverInfo },
        session: {
          get: async ({ sessionID }: { sessionID: string }) => {
            const value = sessions.get(sessionID);
            if (!value) throw { _tag: "SessionNotFoundError", sessionID };
            return structuredClone(value);
          },
        },
      },
      storage,
      ui: { router: { current: () => route, navigate } },
    } as unknown as Plugin.Context;
    return {
      ctx,
      navigate,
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
  return { home, rootId, sessions, herdr, context, env, panes, stores };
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
});

async function attachChild(
  options: { marker?: string; mutate?: (encoded: string) => string } = {},
) {
  const h = await host();
  const { root, runtimes } = await startRoot(h);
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
    HERDR_SESSION: "fixture",
    HERDR_SOCKET_PATH: "/tmp/herdr-test.sock",
    HERDR_WORKSPACE_ID: "w",
    HERDR_TAB_ID: "t",
    HERDR_CHILD_PANES_PASSIVE: options.marker ?? "1",
    HERDR_CHILD_PANES_TARGET: encoded,
  };
  const childManagement = vi.fn(() => undefined);
  const cleanup = await setupTui(childHost.ctx, {
    env: childEnv,
    herdr: h.herdr,
    pollMs: 20,
    heartbeatMs: 20,
    startManagement: childManagement,
  });
  if (cleanup) cleanups.push(cleanup);
  return { h, root, runtime, target, childHost, childManagement, cleanup };
}

describe("Passive child Native TUI wiring", () => {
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
});
