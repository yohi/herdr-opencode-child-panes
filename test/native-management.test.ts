import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin/tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChildSessionRegistry } from "../src/child-session-registry.js";
import type { ChildEvidence } from "../src/guarded-herdr-client.js";
import { createTypedHerdrClient } from "../src/herdr-client.js";
import { createGuardedAdapters } from "../src/native-management.js";
import type { RootRuntime } from "../src/root-runtime.js";
import type { RuntimeDiagnostics } from "../src/runtime-diagnostics.js";
import { type TuiDependencies, setupTui } from "../src/tui-plugin.js";
import { fixtureAuth } from "../test-support/auth-fixture.js";
import { managedLayoutFixture } from "../test-support/managed-layout-fixture.js";

vi.mock("../src/auth-catalog.js", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createFixtureAuthCatalogMock(original),
);

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) =>
  (await import("../test-support/vitest-mocks.js")).createHomeDirectoryOsMock(original, fixture),
);

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse())
    await Promise.resolve(cleanup()).catch(() => undefined);
});

const serverInfo = { pid: 41391, version: "2.3.2", urls: ["http://127.0.0.1:3000/"] };
type Route = { type: "home" } | { type: "session"; sessionID: string };
type Pane = { pane_id: string; terminal_id: string; workspace_id: string; tab_id: string };
type Listener = (event: { details: { type: string; data: unknown } }) => void;

let counter = 0;
async function world(
  options: {
    onRun?: "child" | "none";
    version?: string;
    failSplit?: boolean;
    heartbeatMs?: number;
    stallAttachSessionRead?: boolean;
    stallClose?: boolean;
    managedLayout?: boolean;
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), "nm-"));
  const currentServerInfo = { ...serverInfo, version: options.version ?? serverInfo.version };
  fixture.home = home;
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const rootId = `nm-root-${process.pid}-${Date.now()}-${counter++}`;
  const sessions = new Map<
    string,
    { id: string; time: { created: number }; location: { directory: string }; parentID?: string }
  >();
  const addSession = (id: string, parentID?: string, created = 20) =>
    sessions.set(id, { id, time: { created }, location: { directory: "/work" }, parentID });
  sessions.set(rootId, { id: rootId, time: { created: 10 }, location: { directory: "/work" } });
  addSession("child", rootId);
  addSession("child-b", rootId, 21);
  addSession("grandchild", "child", 22);
  addSession("other-root", undefined, 5);
  addSession("stranger", "other-root", 6);

  const stores = new Map<string, object>();
  const publishedRouteSessionIds: string[] = [];
  let statusWriteCount = 0;
  let nextStatusWriteGate:
    | {
        readonly started: Promise<void>;
        readonly held: Promise<void>;
        readonly notifyStarted: () => void;
        readonly release: () => void;
      }
    | undefined;
  const storage = {
    store<Value extends object>(key: string, o: { initial: Value }) {
      if (!stores.has(key)) stores.set(key, structuredClone(o.initial));
      const state = stores.get(key) as Value;
      return [
        state,
        async (update: (draft: Value) => void) => {
          if (key.endsWith("-status")) {
            statusWriteCount += 1;
            const gate = nextStatusWriteGate;
            if (gate) {
              nextStatusWriteGate = undefined;
              gate.notifyStarted();
              await gate.held;
            }
          }
          update(state);
          if (key.endsWith("-status")) {
            const value = (state as { value?: unknown }).value;
            if (
              typeof value === "object" &&
              value !== null &&
              "routeSessionId" in value &&
              typeof value.routeSessionId === "string"
            ) {
              publishedRouteSessionIds.push(value.routeSessionId);
            }
          }
        },
      ] as const;
    },
  };

  const panes = new Map<string, Pane>([
    ["root", { pane_id: "root", terminal_id: "rt", workspace_id: "w", tab_id: "t" }],
  ]);
  const layoutRatios: number[] = [];
  const layoutChildren = () => [...panes.keys()].filter((id) => id !== "root");
  const layoutSnapshot = () => ({
    ...managedLayoutFixture(layoutChildren(), layoutRatios),
    focused_pane_id: "root",
  });
  const calls: Array<{ op: string; args: string[] }> = [];
  const serverInfoRequests: Array<{ signal?: AbortSignal } | undefined> = [];
  const sessionGetRequests: Array<{ signal?: AbortSignal } | undefined> = [];
  const sessionGetSessionIds: string[] = [];
  const childCleanups = new Map<string, () => Promise<void> | void>();
  const listeners = new Set<Listener>();
  let notifyStalledReadStarted!: () => void;
  const stalledReadStarted = new Promise<void>((resolve) => {
    notifyStalledReadStarted = resolve;
  });
  let releaseStalledRead: (() => void) | undefined;
  let stalledReadSignal: AbortSignal | undefined;
  let notifyCloseStarted!: () => void;
  const closeStarted = new Promise<void>((resolve) => {
    notifyCloseStarted = resolve;
  });
  let releaseClose: (() => void) | undefined;
  let stallNextClose = options.stallClose ?? false;
  let nextPaneReadGate:
    | {
        readonly started: Promise<void>;
        readonly held: Promise<void>;
        readonly notifyStarted: () => void;
        readonly release: () => void;
      }
    | undefined;
  let paneCounter = 0;
  const commands: string[] = [];

  function context(initial: Route, withData = true) {
    let route: Route = initial;
    const navigate = vi.fn((destination: { type: "session"; sessionID: string }) => {
      route = destination;
    });
    const showToast = vi.fn();
    const dataListeners = new Set<Listener>();
    const ctx = {
      options: {},
      location: { directory: "/work" },
      client: {
        server: {
          info: async (requestOptions?: { signal?: AbortSignal }) => {
            serverInfoRequests.push(requestOptions);
            return currentServerInfo;
          },
        },
        session: {
          get: async (
            { sessionID }: { sessionID: string },
            requestOptions?: { signal?: AbortSignal },
          ) => {
            sessionGetRequests.push(requestOptions);
            sessionGetSessionIds.push(sessionID);
            if (options.stallAttachSessionRead && sessionID === "child" && panes.size > 1) {
              stalledReadSignal = requestOptions?.signal;
              notifyStalledReadStarted();
              await new Promise<void>((resolve, reject) => {
                releaseStalledRead = resolve;
                const signal = requestOptions?.signal;
                if (!signal) return;
                if (signal.aborted) {
                  reject(new Error("session read aborted"));
                  return;
                }
                signal.addEventListener("abort", () => reject(new Error("session read aborted")), {
                  once: true,
                });
              });
            }
            const value = sessions.get(sessionID);
            if (!value) throw { _tag: "SessionNotFoundError", sessionID };
            return structuredClone(value);
          },
        },
      },
      data: {
        listen: (handler: Listener) => {
          (withData ? listeners : dataListeners).add(handler);
          return () => (withData ? listeners : dataListeners).delete(handler);
        },
      },
      storage,
      ui: { router: { current: () => route, navigate }, toast: { show: showToast } },
    } as unknown as Plugin.Context;
    return {
      ctx,
      navigate,
      showToast,
      dataListeners,
      setRoute(next: Route) {
        route = next;
      },
    };
  }

  const herdr = createTypedHerdrClient({
    runner: async (_path, args) => {
      calls.push({ op: `${args[0]} ${args[1]}`, args: [...args] });
      if (args[1] === "get") {
        const gate = nextPaneReadGate;
        if (gate) {
          nextPaneReadGate = undefined;
          gate.notifyStarted();
          await gate.held;
        }
        const pane = panes.get(args[2] ?? "");
        if (!pane)
          throw Object.assign(new Error("missing"), {
            code: 1,
            stdout: JSON.stringify({ id: "f", error: { code: "pane_not_found", message: "m" } }),
          });
        return JSON.stringify({ result: { pane } });
      }
      if (args[1] === "layout" && options.managedLayout) {
        return JSON.stringify({ result: { layout: layoutSnapshot() } });
      }
      if (args[1] === "resize" && options.managedLayout) {
        const paneId = args[args.indexOf("--pane") + 1];
        const direction = args[args.indexOf("--direction") + 1];
        const amount = Number(args[args.indexOf("--amount") + 1]);
        const index = layoutChildren().indexOf(paneId) - (direction === "up" ? 1 : 0);
        if (index < 0 || index >= layoutRatios.length) throw new Error("bad resize target");
        layoutRatios[index] += direction === "up" ? -amount : amount;
        return JSON.stringify({
          result: {
            type: "pane_resize",
            resize: {
              pane_id: paneId,
              changed: true,
              focused_pane_id: "root",
              layout: layoutSnapshot(),
            },
          },
        });
      }
      if (args[1] === "split") {
        if (options.failSplit) throw new Error("herdr unavailable");
        paneCounter++;
        const pane = {
          pane_id: `child-pane-${paneCounter}`,
          terminal_id: `ct-${paneCounter}`,
          workspace_id: "w",
          tab_id: "t",
        };
        if (options.managedLayout && panes.size > 1) layoutRatios.push(0.5);
        panes.set(pane.pane_id, pane);
        return JSON.stringify({ result: { pane } });
      }
      if (args[1] === "run") {
        const paneId = args[2] ?? "";
        const command = args[3] ?? "";
        commands.push(command);
        if (options.onRun !== "none") {
          const match = /HERDR_CHILD_PANES_TARGET='(.*)' node /.exec(command);
          if (match) {
            const child = context({ type: "home" }, false);
            void setupTui(child.ctx, {
              env: {
                HERDR_ENV: "1",
                HERDR_PANE_ID: paneId,
                HERDR_SESSION: "fixture",
                HERDR_SOCKET_PATH: "/tmp/herdr-test.sock",
                HERDR_WORKSPACE_ID: "w",
                HERDR_TAB_ID: "t",
                HERDR_CHILD_PANES_PASSIVE: "1",
                HERDR_CHILD_PANES_TARGET: match[1],
                HERDR_CHILD_PANES_AUTH_PROFILE: "fixture-approved",
              },
              herdr,
              heartbeatMs: options.heartbeatMs ?? 20,
              pollMs: 20,
              authObservation: fixtureObservation,
            }).then((cleanup) => {
              if (cleanup) childCleanups.set(paneId, cleanup);
              childViews.set(paneId, child);
            });
          }
        }
        return "";
      }
      if (args[1] === "close") {
        const paneId = args[2] ?? "";
        if (stallNextClose) {
          stallNextClose = false;
          notifyCloseStarted();
          await new Promise<void>((resolve) => {
            releaseClose = resolve;
          });
        }
        if (options.managedLayout) {
          const index = layoutChildren().indexOf(paneId);
          if (index >= 0 && layoutRatios.length > 0) {
            layoutRatios.splice(Math.min(index, layoutRatios.length - 1), 1);
          }
        }
        panes.delete(paneId);
        const cleanup = childCleanups.get(paneId);
        childCleanups.delete(paneId);
        await Promise.resolve(cleanup?.());
        return JSON.stringify({ result: { type: "ok" } });
      }
      throw new Error(`unexpected operation ${args.join(" ")}`);
    },
  });
  const childViews = new Map<string, ReturnType<typeof context>>();
  cleanups.push(async () => {
    for (const cleanup of childCleanups.values()) await Promise.resolve(cleanup());
  });

  const env = {
    HERDR_ENV: "1",
    HERDR_PANE_ID: "root",
    HERDR_SESSION: "fixture",
    HERDR_SOCKET_PATH: "/tmp/herdr-test.sock",
    HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service",
    HERDR_CHILD_PANES_IDLE_MS: "150",
    HERDR_CHILD_PANES_MAX: "2",
  } as Record<string, string>;

  async function startRoot(extra: Partial<TuiDependencies> = {}, envExtra = {}) {
    const root = context({ type: "session", sessionID: rootId });
    const cleanup = await setupTui(root.ctx, {
      env: { ...env, ...envExtra },
      herdr,
      pollMs: 20,
      heartbeatMs: options.heartbeatMs ?? 20,
      completionPollMs: 25,
      completionTimeoutMs: 2_000,
      authObservation: fixtureObservation,
      ...extra,
    });
    if (cleanup) cleanups.push(cleanup);
    return { root, cleanup };
  }

  const emit = (type: string, data: unknown) => {
    for (const listener of [...listeners]) listener({ details: { type, data } });
  };
  const created = (id: string, parentID: string) =>
    emit("session.created", { sessionID: id, parentID, location: { directory: "/work" } });
  const active = (id: string) => emit("session.execution.started", { sessionID: id });
  const idle = (id: string) => emit("session.execution.succeeded", { sessionID: id });
  const mutations = (op: string) => calls.filter((call) => call.op === op);
  const blockNextPaneRead = () => {
    let notifyStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    nextPaneReadGate = { started, held, notifyStarted, release };
    return { started, release };
  };
  const blockNextStatusWrite = () => {
    let notifyStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    nextStatusWriteGate = { started, held, notifyStarted, release };
    return { started, release };
  };

  return {
    rootId,
    layoutRatios,
    herdr,
    sessions,
    panes,
    calls,
    serverInfoRequests,
    sessionGetRequests,
    sessionGetSessionIds,
    commands,
    listeners,
    childViews,
    childCleanups,
    routeSessionIds: () => [...publishedRouteSessionIds],
    stalledReadStarted,
    get stalledReadSignal() {
      return stalledReadSignal;
    },
    releaseStalledRead() {
      releaseStalledRead?.();
    },
    closeStarted,
    releaseClose() {
      releaseClose?.();
    },
    blockNextPaneRead,
    blockNextStatusWrite,
    statusWriteCount: () => statusWriteCount,
    startRoot,
    emit,
    created,
    active,
    idle,
    mutations,
    context,
  };
}

async function fixtureObservation() {
  return {
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credential: "present" as const,
    authentication: "authenticated" as const,
  };
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("Native TUI child pane management (product entry)", () => {
  it("traces Native event processing through guarded split and attach with no identifiers", async () => {
    const w = await world({ heartbeatMs: 2_000 });
    const records: Array<{
      event: string;
      outcome: string;
      childCorrelation?: number;
    }> = [];
    const correlationById = new Map<string, number>();
    const diagnostics: RuntimeDiagnostics = {
      record(event, outcome, metadata) {
        records.push({
          event,
          outcome,
          ...(metadata?.childCorrelation === undefined
            ? {}
            : { childCorrelation: metadata.childCorrelation }),
        });
      },
      correlateChild(sessionId) {
        let correlation = correlationById.get(sessionId);
        if (correlation === undefined) {
          correlation = correlationById.size + 1;
          correlationById.set(sessionId, correlation);
        }
        return correlation;
      },
      rootCorrelation: () => 1,
      isEnabled: () => true,
      flush: async () => {},
      path: () => "",
    };
    const { cleanup } = await w.startRoot({ diagnostics });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));

    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await vi.waitFor(
      () =>
        expect(records.map(({ event, outcome }) => `${event}:${outcome}`)).toContain(
          "attach.result:attached",
        ),
      { timeout: 3_000 },
    );

    const events = records.map(({ event, outcome }) => `${event}:${outcome}`);
    expect(events).toContain("event.subscription:started");
    expect(events).toContain("event.normalization:accepted");
    expect(events).toContain("child.ownership:owned");
    expect(events).toContain("child.registration:registered");
    expect(events).toContain("split.result:applied");
    expect(events).toContain("attach.result:attached");
    expect(
      records
        .filter(({ childCorrelation }) => childCorrelation !== undefined)
        .every(({ childCorrelation }) => childCorrelation === 1),
    ).toBe(true);
    expect(JSON.stringify(records)).not.toContain(w.rootId);
    await cleanup?.();
  });

  it("aborts a stalled attach read so disposal rolls back before returning", async () => {
    const w = await world({ stallAttachSessionRead: true });
    const timeoutMs = 100;
    const { cleanup } = await w.startRoot({ completionTimeoutMs: timeoutMs });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane split")).toHaveLength(1), { timeout: 3_000 });
    await w.stalledReadStarted;

    const cleanupPromise = cleanup?.() ?? Promise.resolve();
    const cleanupFinishedBeforeRelease = await Promise.race([
      cleanupPromise.then(() => true),
      settle(timeoutMs * 3).then(() => false),
    ]);
    if (!cleanupFinishedBeforeRelease) w.releaseStalledRead();
    await cleanupPromise;

    expect(cleanupFinishedBeforeRelease).toBe(true);
    expect(w.stalledReadSignal?.aborted).toBe(true);
    expect(w.mutations("pane run")).toHaveLength(0);
    expect(w.mutations("pane close")).toHaveLength(1);
    expect(w.panes.has("child-pane-1")).toBe(false);
  });

  it("spawns, attaches through the launcher, idle-closes under guard and reopens a child", async () => {
    const w = await world({ heartbeatMs: 2_000 });
    const { root } = await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));

    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });

    // The first split targets the Root pane to the right without stealing focus.
    const split = w.mutations("pane split")[0].args;
    expect(split).toContain("root");
    expect(split.join(" ")).toMatch(/--direction right/);
    expect(split).toContain("--no-focus");
    // The startup command is the non-secret handoff for the packaged launcher only.
    expect(w.commands[0]).toContain("HERDR_CHILD_PANES_PASSIVE=1 HERDR_CHILD_PANES_TARGET='");
    expect(w.commands[0]).toMatch(/ node '.*passive-launcher\.js'$/);
    expect(w.commands[0]).not.toMatch(/--session|OPENCODE_|password/i);
    expect(w.mutations("pane split")[0].args.join(" ")).not.toMatch(/--env|--command/);

    // The passive child attached to the existing child session.
    await vi.waitFor(() => {
      const view = w.childViews.get("child-pane-1");
      expect(view?.navigate).toHaveBeenCalledWith({ type: "session", sessionID: "child" });
    });
    expect(root.navigate).not.toHaveBeenCalled();

    // Shutdown is restart-continuable, not a normal terminal close.
    await settle(100);
    w.emit("session.execution.interrupted", { sessionID: "child", reason: "shutdown" });
    await settle(250);
    expect(w.mutations("pane close")).toHaveLength(0);

    // Real V2.3.2 succeeded event, after the Root-confirmed attach.
    w.idle("child");
    await vi.waitFor(() => expect(w.mutations("pane close")).toHaveLength(1), { timeout: 3_000 });
    expect(w.mutations("pane close")[0].args).toContain("child-pane-1");
    expect(w.panes.has("child-pane-1")).toBe(false);

    // Same session resumes: a fresh launch with its own launch id.
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(2), { timeout: 3_000 });
    const [first, second] = w.commands.map((command) => /"launchId":"([^"]+)"/.exec(command)?.[1]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(w.mutations("pane split")).toHaveLength(2);
    // Child TUIs never subscribe to events or manage panes.
    for (const view of w.childViews.values()) expect(view.dataListeners.size).toBe(0);
    expect(w.serverInfoRequests.length).toBeGreaterThan(0);
    expect(w.sessionGetRequests.length).toBeGreaterThan(0);
    expect(w.serverInfoRequests.every((request) => request?.signal instanceof AbortSignal)).toBe(
      true,
    );
    expect(w.sessionGetRequests.every((request) => request?.signal instanceof AbortSignal)).toBe(
      true,
    );
  });

  it("rebalances the owned column after a third attach and a confirmed terminal close", async () => {
    const w = await world({ managedLayout: true, heartbeatMs: 2_000 });
    await w.startRoot({}, { HERDR_CHILD_PANES_MAX: "4" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    const children = [
      ["child", w.rootId],
      ["child-b", w.rootId],
      ["grandchild", "child"],
    ];
    for (const [i, [id, parent]] of children.entries()) {
      w.created(id, parent);
      w.active(id);
      await vi.waitFor(
        () => {
          expect(w.mutations("pane run")).toHaveLength(i + 1);
          expect(w.routeSessionIds()).toContain(id);
        },
        { timeout: 3_000 },
      );
      // Stable first status pulse and Root attach confirmation before the next split.
      await settle(100);
    }
    await vi.waitFor(
      () => {
        expect(w.panes.size).toBe(4);
        expect(w.mutations("pane resize"), "initial rebalance").toHaveLength(1);
      },
      { timeout: 3_000 },
    );
    expect(w.layoutRatios[0]).toBeCloseTo(1 / 3);
    expect(w.layoutRatios[1]).toBeCloseTo(0.5);
    w.idle("child-b");
    w.active("child-b");
    await settle(250);
    expect(w.mutations("pane close")).toHaveLength(0);
    w.emit("session.execution.failed", { sessionID: "grandchild", error: { type: "unknown" } });
    await vi.waitFor(
      () => {
        expect(w.mutations("pane close")).toHaveLength(1);
        expect(w.mutations("pane resize"), "post-close rebalance").toHaveLength(2);
      },
      { timeout: 3_000 },
    );
    expect(w.mutations("pane close")[0]?.args).toContain("child-pane-3");
    expect(w.panes.has("root")).toBe(true);
    expect(w.panes.size).toBe(3);
    expect(w.layoutRatios[0]).toBeCloseTo(0.5);
  }, 15_000);

  it("closes a deleted child pane and frees capacity", async () => {
    const w = await world({ heartbeatMs: 2_000 });
    await w.startRoot({}, { HERDR_CHILD_PANES_MAX: "1" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));

    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await vi.waitFor(() =>
      expect(w.childViews.get("child-pane-1")?.navigate).toHaveBeenCalledWith({
        type: "session",
        sessionID: "child",
      }),
    );
    await settle(100);

    w.sessions.delete("child");
    w.emit("session.deleted", { sessionID: "child" });

    await vi.waitFor(() => expect(w.mutations("pane close")).toHaveLength(1), { timeout: 7_000 });
    expect(w.panes.has("child-pane-1")).toBe(false);

    w.created("child-b", w.rootId);
    w.active("child-b");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(2), { timeout: 3_000 });
    expect(w.mutations("pane split")).toHaveLength(2);
    expect(w.panes.has("child-pane-2")).toBe(true);
  }, 20_000);

  it("does not spawn twice for duplicate events", async () => {
    const w = await world();
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.created("child", w.rootId);
    for (let i = 0; i < 4; i++) w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(150);
    expect(w.mutations("pane split")).toHaveLength(1);
  });

  it("ignores sessions of another root, even when the event claims this root as parent", async () => {
    const w = await world();
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("stranger", "other-root");
    w.active("stranger");
    // The event lies about the parent; the observed session record disagrees.
    w.created("stranger", w.rootId);
    w.active("stranger");
    await settle(250);
    expect(w.mutations("pane split")).toHaveLength(0);
  });

  it("never exceeds the pane capacity", async () => {
    const w = await world();
    await w.startRoot({}, { HERDR_CHILD_PANES_MAX: "1" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.created("child-b", w.rootId);
    w.active("child");
    w.active("child-b");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(250);
    expect(w.mutations("pane split")).toHaveLength(1);
  });

  it("accepts a nested descendant only through an observed ancestry to this root", async () => {
    const w = await world();
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.created("grandchild", "child");
    w.active("grandchild");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    expect(w.commands[0]).toContain('"sessionId":"grandchild"');
  });

  it("stops all management when the owner is revoked", async () => {
    const w = await world();
    const { root } = await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    root.setRoute({ type: "home" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(0));
    w.created("child", w.rootId);
    w.active("child");
    await settle(200);
    expect(w.mutations("pane split")).toHaveLength(0);
  });

  it("stops subscriptions and orchestration on dispose without closing panes", async () => {
    const w = await world();
    const { cleanup } = await w.startRoot({}, { HERDR_CHILD_PANES_IDLE_MS: "60000" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(100);
    await cleanup?.();
    expect(w.listeners.size).toBe(0);
    expect(w.mutations("pane close")).toHaveLength(0);
  });

  it("does not retry or touch anything further after an unknown split result", async () => {
    const w = await world({ failSplit: true });
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane split")).toHaveLength(1));
    w.created("child-b", w.rootId);
    w.active("child-b");
    w.active("child");
    await settle(300);
    expect(w.mutations("pane split")).toHaveLength(1);
    expect(w.mutations("pane run")).toHaveLength(0);
    expect(w.mutations("pane close")).toHaveLength(0);
  });

  it("treats a missing completion as a failed attach and rolls back the new pane", async () => {
    const w = await world({ onRun: "none" });
    await w.startRoot({ completionTimeoutMs: 300 });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(600);
    // A failed launch is retired, then only its Root-verified split is used for rollback.
    await vi.waitFor(() => expect(w.mutations("pane close")).toHaveLength(1));
    expect(w.mutations("pane close")[0].args).toContain("child-pane-1");
    expect(w.panes.has("child-pane-1")).toBe(false);
    w.active("child");
    await settle(150);
    expect(w.mutations("pane split")).toHaveLength(1);
    expect(w.mutations("pane run")).toHaveLength(1);
  });

  it("retains pane capacity when a deleted child session cannot be attributed", async () => {
    const w = await world();
    await w.startRoot({}, { HERDR_CHILD_PANES_MAX: "1" });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(100);

    const child = w.childViews.get("child-pane-1");
    if (!child) throw new Error("child view unavailable");
    child.setRoute({ type: "session", sessionID: "child-b" });
    await vi.waitFor(() => expect(w.routeSessionIds()).toContain("child-b"), { timeout: 15_000 });
    w.sessions.delete("child");
    w.emit("session.deleted", { sessionID: "child" });
    await settle(300);
    const splits = w.mutations("pane split").length;
    w.active("child");
    w.created("child", w.rootId);
    w.active("child");
    w.created("child-b", w.rootId);
    w.active("child-b");
    await settle(250);
    expect(w.mutations("pane split")).toHaveLength(splits);
    expect(w.mutations("pane run")).toHaveLength(1);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(w.panes.has("child-pane-1")).toBe(true);
  });

  it("does not resolve a child under a deleted parent while its pane close is pending", async () => {
    const w = await world({ stallClose: true, heartbeatMs: 2_000 });
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });

    try {
      w.sessions.delete("child");
      w.emit("session.deleted", { sessionID: "child" });
      await w.closeStarted;
      w.created("grandchild", "child");
      w.active("grandchild");
      await settle(100);

      expect(w.sessionGetSessionIds).not.toContain("grandchild");
      expect(w.mutations("pane split")).toHaveLength(1);
      expect(w.mutations("pane run")).toHaveLength(1);
    } finally {
      w.releaseClose();
    }
  });

  it("denies idle close after the child pane is routed to another session", async () => {
    const w = await world();
    await w.startRoot();
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
    await settle(100);

    const child = w.childViews.get("child-pane-1");
    if (!child) throw new Error("child view unavailable");
    child.setRoute({ type: "session", sessionID: "child-b" });
    await settle(100);
    w.idle("child");
    await settle(300);

    expect(w.mutations("pane close")).toHaveLength(0);
    expect(w.panes.has("child-pane-1")).toBe(true);
  });
});

describe("Native management opt-in and profile gating", () => {
  it("starts no management without an explicit auth profile", async () => {
    const w = await world();
    const env = { HERDR_CHILD_PANES_AUTH_PROFILE: "" };
    await w.startRoot({}, env);
    await settle(150);
    expect(w.listeners.size).toBe(0);
  });

  it("starts no management for an unknown profile", async () => {
    const w = await world();
    await w.startRoot({}, { HERDR_CHILD_PANES_AUTH_PROFILE: "made-up-profile" });
    await settle(150);
    expect(w.listeners.size).toBe(0);
  });

  it("starts native management for the verified and Owner-approved Candidate A profile", async () => {
    const w = await world();
    const { root } = await w.startRoot(
      { authObservation: fixtureObservation },
      { HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service" },
    );
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await vi.waitFor(() => expect(w.mutations("pane split")).toHaveLength(1), {
      timeout: 3_000,
    });
    await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), {
      timeout: 3_000,
    });
  });

  it("keeps 2.5.1 inactive when its Profile is not explicitly selected", async () => {
    const w = await world({ version: "2.5.1" });
    await w.startRoot({}, { HERDR_CHILD_PANES_AUTH_PROFILE: "" });
    await settle(150);
    expect(w.listeners.size).toBe(0);
  });

  it("starts approved 2.5.1 management with explicit Profile selection and no limited-use opt-in", async () => {
    const w = await world({ version: "2.5.1" });
    const { root } = await w.startRoot(
      {},
      {
        HERDR_CHILD_PANES: "true",
        HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service-2.5.1",
      },
    );
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));

    expect(root.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Child Pane管理を開始しました。",
      }),
    );
  });

  it.each([
    ["feature switch unset", undefined],
    ["feature switch empty", ""],
    ["feature switch invalid", "enabled"],
    ["feature switch false", "false"],
  ])("keeps 2.5.1 inactive when %s", async (_condition, enabled) => {
    const w = await world({ version: "2.5.1" });
    const { root } = await w.startRoot(
      {},
      {
        ...(enabled === undefined ? {} : { HERDR_CHILD_PANES: enabled }),
        HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service-2.5.1",
      },
    );
    await settle(150);
    expect(w.listeners.size).toBe(0);
    expect(root.showToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Child Pane機能が無効です。" }),
    );
  });

  describe("approved 2.5.1 product-entry automatic Idle Close", () => {
    const approved = {
      HERDR_CHILD_PANES: "true",
      HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service-2.5.1",
      HERDR_CHILD_PANES_MAX: "1",
      HERDR_CHILD_PANES_LAB_IDLE_CLOSE: "0",
      HERDR_RUNTIME_LAB_ID: "../not-a-lab-id",
    };

    async function attachFirstChild(w: Awaited<ReturnType<typeof world>>) {
      await vi.waitFor(() => expect(w.listeners.size).toBe(1));
      w.created("child", w.rootId);
      w.active("child");
      await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), { timeout: 3_000 });
      await settle(100);
    }

    it("idle-closes the owned child through the product entry and admits a later child", async () => {
      const w = await world({ version: "2.5.1", heartbeatMs: 2_000 });
      // No Lab Entry flag or Lab environment: this is the packaged `./tui` path.
      const { root } = await w.startRoot({}, approved);
      await attachFirstChild(w);
      expect(root.showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Child Pane管理を開始しました。",
        }),
      );
      w.idle("child");
      await vi.waitFor(() => expect(w.mutations("pane close")).toHaveLength(1), {
        timeout: 3_000,
      });
      expect(w.mutations("pane close")[0]?.args).toContain("child-pane-1");
      expect(w.panes.has("child-pane-1")).toBe(false);
      expect(w.panes.has("root")).toBe(true);

      // MAX=1: the freed slot admits the next, unrelated child.
      w.created("child-b", w.rootId);
      w.active("child-b");
      await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(2), { timeout: 3_000 });
      expect(w.mutations("pane split")).toHaveLength(2);
      expect(w.mutations("pane close")).toHaveLength(1);
    });
  });

  describe("approved 2.5.1 Lab-entry automatic Idle Close", () => {
    const approvedLab = {
      HERDR_CHILD_PANES: "true",
      HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service-2.5.1",
      HERDR_CHILD_PANES_MAX: "1",
    };

    it.each([
      ["unset", undefined, undefined],
      ["zero", "0", undefined],
      ["true", "true", undefined],
      ["without Lab ID", "1", undefined],
      ["invalid Lab ID", "1", "../invalid"],
    ])("does not auto-close when Lab opt-in is %s", async (_condition, optIn, labId) => {
      const w = await world({ version: "2.5.1", heartbeatMs: 2_000 });
      await w.startRoot(
        { labIdleCloseEntry: true },
        {
          ...approvedLab,
          HERDR_CHILD_PANES_LAB_IDLE_CLOSE: optIn,
          ...(labId === undefined ? {} : { HERDR_RUNTIME_LAB_ID: labId }),
        },
      );
      await vi.waitFor(() => expect(w.listeners.size).toBe(1));
      w.created("child", w.rootId);
      w.active("child");
      await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), {
        timeout: 3_000,
      });
      w.idle("child");
      await settle(400);
      expect(w.mutations("pane close")).toHaveLength(0);
      expect(w.panes.has("child-pane-1")).toBe(true);
    });

    it("enables Lab auto-close only for exact opt-in and a valid Lab ID", async () => {
      const w = await world({ version: "2.5.1", heartbeatMs: 2_000 });
      await w.startRoot(
        { labIdleCloseEntry: true },
        {
          ...approvedLab,
          HERDR_RUNTIME_LAB_ID: "lab-entry-test",
          HERDR_CHILD_PANES_LAB_IDLE_CLOSE: "1",
        },
      );
      await vi.waitFor(() => expect(w.listeners.size).toBe(1));
      w.created("child", w.rootId);
      w.active("child");
      await vi.waitFor(() => expect(w.mutations("pane run")).toHaveLength(1), {
        timeout: 3_000,
      });
      w.idle("child");
      await vi.waitFor(() => expect(w.mutations("pane close")).toHaveLength(1), {
        timeout: 3_000,
      });
    });
  });

  it("does not start 2.5.1 management when the explicit feature switch is false", async () => {
    const w = await world({ version: "2.5.1" });
    await w.startRoot(
      {},
      {
        HERDR_CHILD_PANES: "false",
        HERDR_CHILD_PANES_AUTH_PROFILE: "candidate-a-local-service-2.5.1",
      },
    );
    await settle(150);
    expect(w.listeners.size).toBe(0);
  });

  it("still denies every mutation when an approved profile's observation is unknown", async () => {
    const w = await world();
    await w.startRoot({ authObservation: async () => undefined });
    await vi.waitFor(() => expect(w.listeners.size).toBe(1));
    w.created("child", w.rootId);
    w.active("child");
    await settle(300);
    expect(w.mutations("pane split")).toHaveLength(0);
    expect(w.mutations("pane run")).toHaveLength(0);
  });
});

describe("Guarded adapters", () => {
  async function adapters(
    options: {
      onRun?: "child" | "none";
      maxPanes?: number;
      heartbeatMs?: number;
      completionTimeoutMs?: number;
      isStopped?: () => boolean;
    } = {},
  ) {
    const w = await world({ onRun: options.onRun, heartbeatMs: options.heartbeatMs });
    let runtime: RootRuntime | undefined;
    // No auth profile env: the hook below is the only management, so nothing else runs.
    const { root } = await w.startRoot(
      {
        startManagement: async (rt) => {
          runtime = rt;
          return () => undefined;
        },
      },
      { HERDR_CHILD_PANES_AUTH_PROFILE: "" },
    );
    await vi.waitFor(() => expect(runtime).toBeDefined());
    if (!runtime) throw new Error("runtime unavailable");
    const registry = createChildSessionRegistry();
    const created = createGuardedAdapters({
      runtime,
      herdr: w.herdr,
      client: root.ctx.client,
      workspaceID: null,
      auth: fixtureAuth(runtime.owner),
      completionTimeoutMs: options.completionTimeoutMs ?? 400,
      completionPollMs: 20,
      maxPanes: options.maxPanes ?? 2,
      registry,
      isStopped: options.isStopped ?? (() => false),
    });
    return { w, registry, runtime, ...created };
  }
  const right = { paneId: "root", direction: "right" as const, ratio: 0.66, noFocus: true };
  async function verifiedSplit(runtime: RootRuntime) {
    const result = await runtime.guarded.executeAttachSplit(
      {
        kind: "split",
        paneId: "root",
        direction: "right",
        ratio: 0.66,
        noFocus: true,
        generation: runtime.owner.generation,
      },
      fixtureAuth(runtime.owner),
    );
    if (result.status !== "applied") throw new Error("guarded split unavailable");
    return result;
  }
  async function attachChildPaneForRouteValidation(heartbeatMs: number) {
    const adapterSet = await adapters({ heartbeatMs, maxPanes: 1 });
    const { registry, herdrClient, attachLauncher } = adapterSet;
    expect(registry.reservePaneCapacity("child", 1)).toBe(true);
    const pane = await herdrClient.splitPane(right);
    if (!pane) throw new Error("split pane unavailable");
    registry.trackPaneCapacity("child", pane);
    expect(
      await attachLauncher.attach({
        paneId: pane,
        sessionId: "child",
        serverUrl: new URL("http://127.0.0.1:3000/"),
        directory: "/work",
      }),
    ).toBe(true);
    return { ...adapterSet, pane };
  }
  async function prepareAttachHeldOnChildEvidence(
    options: {
      readonly isStopped?: () => boolean;
      readonly completionTimeoutMs?: number;
    } = {},
  ) {
    const { registry, runtime, herdrClient, attachLauncher } = await adapters({
      onRun: "none",
      ...options,
    });
    vi.spyOn(runtime, "confirmLaunch").mockResolvedValue(true);
    let releaseEvidence!: (evidence: ChildEvidence) => void;
    const evidence = new Promise<ChildEvidence>((resolve) => {
      releaseEvidence = resolve;
    });
    vi.spyOn(runtime, "childEvidence").mockReturnValue(evidence);

    expect(registry.reservePaneCapacity("child", 2)).toBe(true);
    const pane = await herdrClient.splitPane(right);
    expect(pane).toBe("child-pane-1");
    if (!pane) throw new Error("split pane unavailable");
    registry.trackPaneCapacity("child", pane);

    const attaching = attachLauncher.attach({
      paneId: pane,
      sessionId: "child",
      serverUrl: new URL("http://127.0.0.1:3000/"),
      directory: "/work",
    });
    await vi.waitFor(() => expect(runtime.childEvidence).toHaveBeenCalledWith(pane));
    return { registry, runtime, pane, attaching, releaseEvidence };
  }
  function validChildEvidence(
    runtime: RootRuntime,
    paneId: string,
    expiresAt: number,
  ): ChildEvidence {
    return {
      rootSessionId: "root",
      rootIncarnation: 10,
      serverPid: 41391,
      serverVersion: "2.3.2",
      serverUrl: "http://127.0.0.1:3000/",
      herdrSession: "fixture",
      socketPath: "/tmp/herdr-test.sock",
      ownerGeneration: runtime.owner.generation,
      paneId,
      terminalId: "ct-1",
      workspaceId: "w",
      tabId: "t",
      launchId: "launch",
      launchGeneration: "generation",
      sessionId: "child",
      sessionIncarnation: 20,
      expiresAt,
      dedicated: true,
      valid: true,
    };
  }
  async function prepareRollbackPane(
    options: {
      readonly adapterOptions?: Parameters<typeof adapters>[0];
      readonly capacity?: number;
    } = {},
  ) {
    const adapterSet = await adapters(options.adapterOptions);
    const { w, registry, herdrClient } = adapterSet;
    const rollbackPane = "rollbackPane" in adapterSet ? adapterSet.rollbackPane : undefined;
    expect(typeof rollbackPane).toBe("function");
    if (typeof rollbackPane !== "function") return;
    expect(registry.reservePaneCapacity("child", options.capacity ?? 2)).toBe(true);
    const pane = await herdrClient.splitPane(right);
    expect(pane).toBe("child-pane-1");
    if (!pane) return;
    return {
      adapterSet,
      w,
      registry,
      runtime: adapterSet.runtime,
      herdrClient,
      rollbackPane,
      pane,
    };
  }

  it("rejects non-close mutations through the rollback guard", async () => {
    const { w, runtime } = await adapters();
    const split = await verifiedSplit(runtime);

    const result = await runtime.guarded.executeRollbackClose(
      {
        kind: "run",
        paneId: "child-pane-1",
        generation: runtime.owner.generation,
        command: "echo unauthorized",
      } as never,
      split,
    );

    expect(result.status).toBe("rejected");
    expect(w.mutations("pane run")).toHaveLength(0);
    expect(w.mutations("pane close")).toHaveLength(0);
  });

  it("never sends credentials or commands through Herdr and never runs a bare command", async () => {
    const { w, registry, herdrClient } = await adapters();
    expect(registry.reservePaneCapacity("child", 2)).toBe(true);
    expect(await herdrClient.splitPane({ ...right, env: { OPENCODE_PASSWORD: "x" } })).toBeNull();
    expect(await herdrClient.splitPane({ ...right, command: "echo" })).toBeNull();
    expect(await herdrClient.splitPane({ ...right, direction: "auto" })).toBeNull();
    expect(await herdrClient.runInPane("root", "echo hi")).toBe(false);
    expect(w.mutations("pane split")).toHaveLength(0);
    expect(w.mutations("pane run")).toHaveLength(0);
    expect(await herdrClient.splitPane(right)).toBe("child-pane-1");
    expect(w.mutations("pane split")).toHaveLength(1);
  });

  it("confirms an attach only after the Root accepts the child's completion", async () => {
    const adapterSet = await adapters({
      heartbeatMs: 2_000,
    });
    const { w, registry, runtime, herdrClient, attachLauncher } = adapterSet;
    const rollbackPane = "rollbackPane" in adapterSet ? adapterSet.rollbackPane : undefined;
    expect(typeof rollbackPane).toBe("function");
    if (typeof rollbackPane !== "function") return;
    expect(registry.reservePaneCapacity("child", 2)).toBe(true);
    const pane = await herdrClient.splitPane(right);
    expect(pane).toBe("child-pane-1");
    if (!pane) throw new Error("split pane unavailable");
    registry.trackPaneCapacity("child", pane);
    const attached = await attachLauncher.attach({
      paneId: pane ?? "",
      sessionId: "child",
      serverUrl: new URL("http://127.0.0.1:3000/"),
      directory: "/work",
    });
    expect(attached).toBe(true);
    expect(await runtime.childEvidence("child-pane-1")).toBeDefined();
    expect(await runtime.childRouteSessionId("child-pane-1")).toBe("child");
    expect(await rollbackPane("child-pane-1")).toBe(false);
    expect(await runtime.childEvidence("child-pane-1")).toBeDefined();
    expect(registry.paneCapacityCount()).toBe(1);
    expect(registry.reservePaneCapacity("child-b", 1)).toBe(false);
    // Only the pane this Root launched and confirmed can be closed.
    expect(await herdrClient.closePane("root")).toBe(false);
    expect(await herdrClient.closePane("somebody-elses-pane")).toBe(false);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(await herdrClient.closePane("child-pane-1")).toBe(true);
    expect(w.mutations("pane close").map((call) => call.args[2])).toEqual(["child-pane-1"]);
    expect(registry.reservePaneCapacity("child-b", 1)).toBe(true);
  });

  it("keeps a deleted attached pane open when its route hint is stale", async () => {
    const { w, registry, runtime, pane, closeDeletedPane } =
      await attachChildPaneForRouteValidation(2_000);
    expect(await runtime.childRouteSessionId(pane)).toBe("child");

    const childView = w.childViews.get(pane);
    if (!childView) throw new Error("child view unavailable");
    childView.setRoute({ type: "session", sessionID: "child-b" });
    w.sessions.delete("child");
    // The next child heartbeat has not run, so the persisted route hint is stale.
    expect(await runtime.childRouteSessionId(pane)).toBe("child");
    expect(await closeDeletedPane(pane, "child")).toBe(false);
    expect(await runtime.childRouteSessionId(pane)).toBe("child-b");
    expect(w.panes.has(pane)).toBe(true);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(registry.paneCapacityCount()).toBe(1);
    expect(registry.reservePaneCapacity("child-b", 1)).toBe(false);
  });

  it("does not close a deleted pane when its route changes during Guard validation", async () => {
    const { w, registry, runtime, pane, closeDeletedPane } =
      await attachChildPaneForRouteValidation(2_000);
    const childView = w.childViews.get(pane);
    if (!childView) throw new Error("child view unavailable");

    w.sessions.delete("child");
    const originalClose = runtime.guarded.executeRollbackClose.bind(runtime.guarded);
    let paneReadGate: ReturnType<typeof w.blockNextPaneRead> | undefined;
    let statusWriteGate: ReturnType<typeof w.blockNextStatusWrite> | undefined;
    let notifyFinalValidationStarted!: () => void;
    const finalValidationStarted = new Promise<void>((resolve) => {
      notifyFinalValidationStarted = resolve;
    });
    let captureFinalRouteReads = false;
    let finalRouteReadCaptured = false;
    let notifyFinalRouteRead!: (route: {
      readonly observedAfter: number | undefined;
      readonly sessionId: string | undefined;
    }) => void;
    let notifyFreshFinalRouteRead!: (route: {
      readonly observedAfter: number | undefined;
      readonly sessionId: string | undefined;
    }) => void;
    const finalRouteRead = new Promise<{
      readonly observedAfter: number | undefined;
      readonly sessionId: string | undefined;
    }>((resolve) => {
      notifyFinalRouteRead = resolve;
    });
    const freshFinalRouteRead = new Promise<{
      readonly observedAfter: number | undefined;
      readonly sessionId: string | undefined;
    }>((resolve) => {
      notifyFreshFinalRouteRead = resolve;
    });
    const originalRouteSessionId = runtime.childRouteSessionId.bind(runtime);
    vi.spyOn(runtime, "childRouteSessionId").mockImplementation(async (paneId, observedAfter) => {
      const sessionId = await originalRouteSessionId(paneId, observedAfter);
      if (captureFinalRouteReads && observedAfter !== undefined) {
        const route = { observedAfter, sessionId };
        if (!finalRouteReadCaptured) {
          finalRouteReadCaptured = true;
          notifyFinalRouteRead(route);
        }
        if (sessionId === "child-b") notifyFreshFinalRouteRead(route);
      }
      return sessionId;
    });
    vi.spyOn(runtime.guarded, "executeRollbackClose").mockImplementationOnce((...args) => {
      paneReadGate = w.blockNextPaneRead();
      statusWriteGate = w.blockNextStatusWrite();
      return originalClose(args[0], args[1], async () => {
        notifyFinalValidationStarted();
        return args[2] ? args[2]() : true;
      });
    });

    const closing = closeDeletedPane(pane, "child");
    try {
      await vi.waitFor(() => expect(paneReadGate).toBeDefined(), { timeout: 4_000 });
      if (!paneReadGate) throw new Error("Guard pane read gate unavailable");
      if (!statusWriteGate) throw new Error("Status write gate unavailable");
      await paneReadGate.started;
      const routeChangedAt = Date.now();
      childView.setRoute({ type: "session", sessionID: "child-b" });
      await statusWriteGate.started;
      expect(await originalRouteSessionId(pane)).toBe("child");

      captureFinalRouteReads = true;
      paneReadGate.release();
      await finalValidationStarted;
      const finalRoute = await finalRouteRead;
      expect(finalRoute.observedAfter).toBeDefined();
      expect(finalRoute.observedAfter).toBeGreaterThan(routeChangedAt);
      expect(finalRoute.sessionId).toBeUndefined();

      statusWriteGate.release();
      const freshRoute = await freshFinalRouteRead;

      expect(freshRoute.observedAfter).toBe(finalRoute.observedAfter);
      expect(freshRoute.sessionId).toBe("child-b");
      expect(await closing).toBe(false);
      expect(w.panes.has(pane)).toBe(true);
      expect(w.mutations("pane close")).toHaveLength(0);
      expect(registry.paneCapacityCount()).toBe(1);
      expect(registry.reservePaneCapacity("child-b", 1)).toBe(false);
      expect(await runtime.childRouteSessionId(pane)).toBe("child-b");

      const beforeReturnRoute = w.statusWriteCount();
      childView.setRoute({ type: "session", sessionID: "child" });
      const retry = closeDeletedPane(pane, "child");
      await vi.waitFor(() => expect(w.statusWriteCount()).toBeGreaterThan(beforeReturnRoute), {
        interval: 10,
        timeout: 4_000,
      });
      expect(await retry).toBe(true);
      expect(w.panes.has(pane)).toBe(false);
      expect(w.mutations("pane close")).toHaveLength(1);
      expect(registry.paneCapacityCount()).toBe(0);
    } finally {
      paneReadGate?.release();
      statusWriteGate?.release();
      await closing.catch(() => false);
    }
  }, 25_000);

  it("retains a deleted pane when its final route read resolves after the timeout", async () => {
    const { w, registry, runtime, pane, closeDeletedPane } =
      await attachChildPaneForRouteValidation(20);

    w.sessions.delete("child");
    const originalClose = runtime.guarded.executeRollbackClose.bind(runtime.guarded);
    const originalRouteSessionId = runtime.childRouteSessionId.bind(runtime);
    let finalValidationStarted = false;
    let notifyLateRouteReadStarted!: () => void;
    const lateRouteReadStarted = new Promise<void>((resolve) => {
      notifyLateRouteReadStarted = resolve;
    });
    let notifyLateRouteReadResolved!: () => void;
    const lateRouteReadResolved = new Promise<void>((resolve) => {
      notifyLateRouteReadResolved = resolve;
    });
    vi.spyOn(runtime.guarded, "executeRollbackClose").mockImplementationOnce(
      (input, split, beforeDispatch) =>
        originalClose(input, split, async () => {
          finalValidationStarted = true;
          return beforeDispatch ? beforeDispatch() : true;
        }),
    );
    vi.spyOn(runtime, "childRouteSessionId").mockImplementation(async (paneId, observedAfter) => {
      if (finalValidationStarted && observedAfter !== undefined) {
        notifyLateRouteReadStarted();
        return new Promise<string>((resolve) => {
          setTimeout(() => {
            notifyLateRouteReadResolved();
            resolve("child");
          }, 5_100);
        });
      }
      return originalRouteSessionId(paneId, observedAfter);
    });

    const closing = closeDeletedPane(pane, "child");
    await lateRouteReadStarted;
    expect(finalValidationStarted).toBe(true);
    expect(await closing).toBe(false);
    await lateRouteReadResolved;
    expect(w.panes.has(pane)).toBe(true);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(registry.paneCapacityCount()).toBe(1);
    expect(registry.reservePaneCapacity("child-b", 1)).toBe(false);
  }, 15_000);

  it("does not leave launch authority after the first Root evidence pulse fails", async () => {
    const { runtime } = await adapters();
    const split = await verifiedSplit(runtime);
    const publish = vi.spyOn(runtime.registry, "publishEvidence").mockResolvedValue(false);

    const target = await runtime.issueLaunch(
      split,
      { sessionId: "child", incarnation: 20, location: { directory: "/work", workspaceID: null } },
      "launch-generation",
    );

    expect(target).toBeUndefined();
    const launchId = publish.mock.calls[0]?.[0];
    expect(launchId).toBeDefined();
    if (!launchId) throw new Error("launch was not issued");
    expect(await runtime.registry.launchEvidence(launchId)).toBeUndefined();
    expect(await runtime.registry.startupAuthority(launchId)).toBeUndefined();
  });

  it("revokes a launch retired while Root issuance is still resolving", async () => {
    const { runtime } = await adapters();
    const split = await verifiedSplit(runtime);
    const originalIssue = runtime.registry.issue.bind(runtime.registry);
    let releaseIssue: (() => void) | undefined;
    let resolveTarget: ((target: Awaited<ReturnType<typeof originalIssue>>) => void) | undefined;
    const held = new Promise<void>((resolve) => {
      releaseIssue = resolve;
    });
    const targetReady = new Promise<Awaited<ReturnType<typeof originalIssue>>>((resolve) => {
      resolveTarget = resolve;
    });
    vi.spyOn(runtime.registry, "issue").mockImplementationOnce(async (...args) => {
      const target = await originalIssue(...args);
      resolveTarget?.(target);
      await held;
      return target;
    });

    const issuing = runtime.issueLaunch(
      split,
      { sessionId: "child", incarnation: 20, location: { directory: "/work", workspaceID: null } },
      "launch-generation",
    );
    const target = await targetReady;
    if (!target) throw new Error("launch target unavailable");
    runtime.retire(target.pane.paneId);
    releaseIssue?.();

    expect(await issuing).toBeUndefined();
    expect(await runtime.registry.launchEvidence(target.launchId)).toBeUndefined();
    expect(await runtime.registry.startupAuthority(target.launchId)).toBeUndefined();
  });

  it("rejects an attach when shutdown starts during the final child evidence read", async () => {
    let stopped = false;
    const { runtime, pane, attaching, releaseEvidence } = await prepareAttachHeldOnChildEvidence({
      isStopped: () => stopped,
    });
    stopped = true;
    releaseEvidence(validChildEvidence(runtime, pane, Date.now() + 1_000));

    expect(await attaching).toBe(false);
  });

  it("rejects an attach when its deadline expires during the final child evidence read", async () => {
    const { runtime, pane, attaching, releaseEvidence } = await prepareAttachHeldOnChildEvidence({
      completionTimeoutMs: 400,
    });
    const startedAt = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(startedAt + 401);
    releaseEvidence(validChildEvidence(runtime, pane, startedAt + 1_000));

    expect(await attaching).toBe(false);
  });

  it("rolls back a failed attach only through its retained split proof", async () => {
    const prepared = await prepareRollbackPane({
      adapterOptions: { onRun: "none", maxPanes: 1 },
      capacity: 1,
    });
    if (!prepared) return;
    const { adapterSet, w, registry, runtime, herdrClient, rollbackPane, pane } = prepared;
    const { attachLauncher } = adapterSet;
    const issueLaunch = vi.spyOn(runtime, "issueLaunch");
    registry.trackPaneCapacity("child", pane);
    const attached = await attachLauncher.attach({
      paneId: pane ?? "",
      sessionId: "child",
      serverUrl: new URL("http://127.0.0.1:3000/"),
      directory: "/work",
    });
    expect(attached).toBe(false);
    const target = await issueLaunch.mock.results[0]?.value;
    expect(target).toBeDefined();
    if (!target) return;
    expect(await runtime.registry.launchEvidence(target.launchId)).toBeUndefined();
    expect(await runtime.registry.startupAuthority(target.launchId)).toBeUndefined();
    expect(await runtime.childEvidence("child-pane-1")).toBeUndefined();
    expect(await herdrClient.closePane("child-pane-1")).toBe(false);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(await rollbackPane("child-pane-1")).toBe(true);
    expect(w.mutations("pane split")).toHaveLength(1);
    expect(w.mutations("pane close").map((call) => call.args[2])).toEqual(["child-pane-1"]);
    expect(w.panes.has("child-pane-1")).toBe(false);
    expect(await rollbackPane("child-pane-1")).toBe(false);
    expect(w.mutations("pane close")).toHaveLength(1);
  });

  it("rejects rollback for another pane or changed live pane identity", async () => {
    const prepared = await prepareRollbackPane();
    if (!prepared) return;
    const { w, rollbackPane, pane } = prepared;

    expect(await rollbackPane("somebody-elses-pane")).toBe(false);
    const current = w.panes.get(pane);
    if (!current) throw new Error("split pane identity unavailable");
    w.panes.set(pane, { ...current, tab_id: "changed-tab" });

    expect(await rollbackPane(pane)).toBe(false);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(w.panes.has(pane)).toBe(true);
  });

  it("clears an unused rollback proof when Native management is forgotten", async () => {
    const prepared = await prepareRollbackPane();
    if (!prepared) return;
    const { adapterSet, w, rollbackPane, pane } = prepared;

    adapterSet.forget();

    expect(await rollbackPane(pane)).toBe(false);
    expect(w.mutations("pane close")).toHaveLength(0);
    expect(w.panes.has(pane)).toBe(true);
  });

  it("refuses an attach for a pane this Root did not split", async () => {
    const { w, attachLauncher } = await adapters();
    const attached = await attachLauncher.attach({
      paneId: "child-pane-9",
      sessionId: "child",
      serverUrl: new URL("http://127.0.0.1:3000/"),
      directory: "/work",
    });
    expect(attached).toBe(false);
    expect(w.mutations("pane run")).toHaveLength(0);
  });
});
