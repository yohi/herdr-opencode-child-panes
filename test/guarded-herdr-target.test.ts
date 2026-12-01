import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTargetGuardedHerdrClient } from "../src/guarded-herdr-client.js";
import { type Runner, createTypedHerdrClient } from "../src/herdr-client.js";
import { acquireGuard } from "../src/ownership-guard.js";

const rootPane = { pane_id: "root-pane", terminal_id: "rt", workspace_id: "w", tab_id: "tab" };
const childPane = { pane_id: "child", terminal_id: "ct", workspace_id: "w", tab_id: "tab" };
const observation = {
  server: { pid: 2222, version: "2.3.2", urls: ["http://127.0.0.1:3000"] },
  route: "root",
  session: { id: "root", created: 1, parent: null },
  pane: {
    herdrSession: "h",
    socketPath: "/s",
    paneId: "root-pane",
    terminalId: "rt",
    workspaceId: "w",
    tabId: "tab",
  },
  passive: false,
};

describe.skipIf(process.platform !== "linux")(
  "target-aware guard with real typed Herdr response parser",
  () => {
    it("allows only the verified root split and checks the returned child identity", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-guard-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get")
          return JSON.stringify({
            result: { pane: args[2] === "root-pane" ? rootPane : childPane },
          });
        if (args[1] === "split") return JSON.stringify({ result: { pane: childPane } });
        throw new Error("unexpected command");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const denied = await guard.execute({
          kind: "split",
          paneId: "foreign",
          generation: owner.generation,
        });
        expect(denied.status).toBe("rejected");
        expect(denied.status).toBe("rejected");
        const applied = await guard.execute({
          kind: "split",
          paneId: "root-pane",
          generation: owner.generation,
        });
        expect(applied.status).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      } finally {
        owner.finishUnknown();
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("allows a verified dedicated child run, not root or stale terminal", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-run-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let terminal = "ct";
      const expiry = Date.now() + 60000;
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get")
          return JSON.stringify({ result: { pane: { ...childPane, terminal_id: terminal } } });
        if (args[1] === "run") return "";
        throw new Error("unexpected");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => ({
          rootSessionId: "root",
          rootIncarnation: 1,
          serverPid: 2222,
          serverVersion: "2.3.2",
          serverUrl: "http://127.0.0.1:3000",
          herdrSession: "h",
          socketPath: "/s",
          expiresAt: expiry,
          ownerGeneration: owner.generation,
          paneId: "child",
          terminalId: "ct",
          workspaceId: "w",
          tabId: "tab",
          launchId: "launch",
          launchGeneration: "launch-gen",
          sessionId: "child-session",
          sessionIncarnation: 1,
          dedicated: true,
          valid: true,
        }),
        resizeBoundary: async () => undefined,
      });
      try {
        expect(
          (
            await guard.execute({
              kind: "run",
              paneId: "root-pane",
              generation: owner.generation,
              command: "echo x",
            })
          ).status,
        ).toBe("rejected");
        terminal = "replaced";
        expect(
          (
            await guard.execute({
              kind: "run",
              paneId: "child",
              generation: owner.generation,
              command: "echo x",
            })
          ).status,
        ).toBe("rejected");
        terminal = "ct";
        expect(
          (
            await guard.execute({
              kind: "run",
              paneId: "child",
              generation: owner.generation,
              command: "echo x",
            })
          ).status,
        ).toBe("applied");
        expect(runner.mock.calls.filter((call) => call[1][1] === "run")).toHaveLength(1);
      } finally {
        owner.finishUnknown();
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });

    it.each(["resize", "close"] as const)(
      "guards %s against unknown ownership and allows a proven child",
      async (kind) => {
        const dir = await mkdtemp(join(tmpdir(), "target-child-"));
        const owner = await acquireGuard({ directory: dir, observe: async () => observation });
        if (!owner) throw new Error("missing owner");
        let closed = false;
        const missing = Object.assign(new Error("missing"), {
          code: 1,
          stdout: JSON.stringify({
            id: "1",
            error: { code: "pane_not_found", message: "missing" },
          }),
        });
        let foreignPresent = true;
        const layout = () => ({
          workspace_id: "w",
          tab_id: "tab",
          zoomed: false,
          focused_pane_id: "root-pane",
          area: { x: 0, y: 0, width: 80, height: 24 },
          panes: ["root-pane", "child", ...(foreignPresent ? ["foreign"] : [])].map((pane_id) => ({
            pane_id,
            focused: false,
            rect: { x: 0, y: 0, width: 40, height: 24 },
          })),
          splits: [],
        });
        const runner = vi.fn<Runner>(async (_path, args) => {
          if (args[1] === "get") {
            if (args[2] === "child" && closed) throw missing;
            return JSON.stringify({
              result: { pane: args[2] === "root-pane" ? rootPane : childPane },
            });
          }
          if (args[1] === "layout") return JSON.stringify({ result: { layout: layout() } });
          if (args[1] === "close") {
            closed = true;
            return JSON.stringify({ result: { type: "ok" } });
          }
          if (args[1] === "resize")
            return JSON.stringify({
              result: {
                type: "pane_resize",
                resize: {
                  pane_id: "child",
                  changed: true,
                  focused_pane_id: "root-pane",
                  layout: layout(),
                },
              },
            });
          throw new Error("unexpected");
        });
        const proof = {
          rootSessionId: "root",
          rootIncarnation: 1,
          serverPid: 2222,
          serverVersion: "2.3.2",
          serverUrl: "http://127.0.0.1:3000",
          herdrSession: "h",
          socketPath: "/s",
          expiresAt: Date.now() + 60000,
          ownerGeneration: owner.generation,
          paneId: "child",
          terminalId: "ct",
          workspaceId: "w",
          tabId: "tab",
          launchId: "launch",
          launchGeneration: "generation",
          sessionId: "session",
          sessionIncarnation: 1,
          dedicated: true,
          valid: true,
        };
        let boundaryKnown = false;
        const guard = createTargetGuardedHerdrClient({
          owner,
          client: createTypedHerdrClient({ runner }),
          childEvidence: async (id) => (id === "child" ? proof : undefined),
          resizeBoundary: async () =>
            boundaryKnown ? { complete: true, affected: ["root-pane", "child"] } : undefined,
        });
        try {
          const input = {
            kind,
            paneId: "child",
            generation: owner.generation,
            direction: "down" as const,
            amount: 0.1,
          };
          expect((await guard.execute({ ...input, paneId: "root-pane" })).status).toBe("rejected");
          expect((await guard.execute({ ...input, paneId: "unrelated" })).status).toBe("rejected");
          if (kind === "resize") expect((await guard.execute(input)).status).toBe("rejected");
          boundaryKnown = true;
          if (kind === "resize") {
            expect((await guard.execute(input)).status).toBe("rejected");
            foreignPresent = false;
          }
          expect((await guard.execute(input)).status).toBe("applied");
          expect(runner.mock.calls.filter((call) => call[1][1] === kind)).toHaveLength(1);
        } finally {
          owner.finishUnknown();
          await owner.release();
          await rm(dir, { recursive: true, force: true });
        }
      },
    );
    it("rejects child evidence from another Herdr socket or expired launch", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-evidence-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      const runner = vi.fn<Runner>(async () => JSON.stringify({ result: { pane: childPane } }));
      let socketPath = "/wrong";
      let expiresAt = Date.now() + 60000;
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => ({
          rootSessionId: "root",
          rootIncarnation: 1,
          serverPid: 2222,
          serverVersion: "2.3.2",
          serverUrl: "http://127.0.0.1:3000",
          herdrSession: "h",
          socketPath,
          ownerGeneration: owner.generation,
          paneId: "child",
          terminalId: "ct",
          workspaceId: "w",
          tabId: "tab",
          launchId: "launch",
          launchGeneration: "gen",
          sessionId: "s",
          sessionIncarnation: 1,
          dedicated: true,
          valid: true,
          expiresAt,
        }),
        resizeBoundary: async () => undefined,
      });
      try {
        const input = {
          kind: "run" as const,
          paneId: "child",
          command: "echo x",
          generation: owner.generation,
        };
        expect((await guard.execute(input)).status).toBe("rejected");
        socketPath = "/s";
        expiresAt = Date.now() - 1;
        expect((await guard.execute(input)).status).toBe("rejected");
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("does not dispatch run without child attribution", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-no-proof-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      const runner = vi.fn<Runner>();
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const result = await guard.execute({
          kind: "run",
          paneId: "child",
          command: "echo x",
          generation: owner.generation,
        });
        expect(result.status).toBe("rejected");
        expect(runner).not.toHaveBeenCalled();
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("quarantines unknown split results and rejects queued work without retry", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-unknown-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let fail!: (error: Error) => void;
      let dispatched!: () => void;
      const started = new Promise<void>((resolve) => {
        dispatched = resolve;
      });
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get") return JSON.stringify({ result: { pane: rootPane } });
        if (args[1] === "split") {
          dispatched();
          return new Promise<string>((_resolve, reject) => {
            fail = reject;
          });
        }
        throw new Error("unexpected");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const input = { kind: "split" as const, paneId: "root-pane", generation: owner.generation };
        const first = guard.execute(input);
        await started;
        const queued = guard.execute(input);
        fail(new Error("lost"));
        expect((await first).status).toBe("unknown");
        expect((await queued).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("rejects stale generation and marker failure before dispatch", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-marker-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      const runner = vi.fn<Runner>(async () => JSON.stringify({ result: { pane: rootPane } }));
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        expect(
          (await guard.execute({ kind: "split", paneId: "root-pane", generation: "stale" })).status,
        ).toBe("rejected");
        await rm(dir, { recursive: true, force: true });
        expect(
          (
            await guard.execute({
              kind: "split",
              paneId: "root-pane",
              generation: owner.generation,
            })
          ).status,
        ).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("quarantines a result when the root changes during dispatch", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-revoke-"));
      let current = observation;
      const owner = await acquireGuard({ directory: dir, observe: async () => current });
      if (!owner) throw new Error("missing owner");
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get")
          return JSON.stringify({
            result: { pane: args[2] === "root-pane" ? rootPane : childPane },
          });
        if (args[1] === "split") {
          current = { ...current, route: "other" };
          return JSON.stringify({ result: { pane: childPane } });
        }
        throw new Error("unexpected");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const input = { kind: "split" as const, paneId: "root-pane", generation: owner.generation };
        expect((await guard.execute(input)).status).toBe("unknown");
        current = observation;
        expect((await guard.execute(input)).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("never calls a failed child read a successful close", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-close-unknown-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let dispatched = false;
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "close") {
          dispatched = true;
          return JSON.stringify({ result: { type: "ok" } });
        }
        if (args[1] === "get") {
          if (dispatched) throw new Error("read timeout");
          return JSON.stringify({ result: { pane: childPane } });
        }
        throw new Error("unexpected");
      });
      const proof = {
        rootSessionId: "root",
        rootIncarnation: 1,
        serverPid: 2222,
        serverVersion: "2.3.2",
        serverUrl: "http://127.0.0.1:3000",
        herdrSession: "h",
        socketPath: "/s",
        expiresAt: Date.now() + 60000,
        ownerGeneration: owner.generation,
        paneId: "child",
        terminalId: "ct",
        workspaceId: "w",
        tabId: "tab",
        launchId: "launch",
        launchGeneration: "generation",
        sessionId: "session",
        sessionIncarnation: 1,
        dedicated: true,
        valid: true,
      };
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => proof,
        resizeBoundary: async () => undefined,
      });
      try {
        const input = { kind: "close" as const, paneId: "child", generation: owner.generation };
        expect((await guard.execute(input)).status).toBe("unknown");
        expect((await guard.execute(input)).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "close")).toHaveLength(1);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("stops new and queued operations while shutdown waits for an in-flight result", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-shutdown-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let fail!: (error: Error) => void;
      let dispatched!: () => void;
      const started = new Promise<void>((resolve) => {
        dispatched = resolve;
      });
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get") return JSON.stringify({ result: { pane: rootPane } });
        if (args[1] === "split") {
          dispatched();
          return new Promise<string>((_resolve, reject) => {
            fail = reject;
          });
        }
        throw new Error("unexpected");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      const input = { kind: "split" as const, paneId: "root-pane", generation: owner.generation };
      try {
        const first = guard.execute(input);
        await started;
        const queued = guard.execute(input);
        const shutdown = guard.shutdown();
        expect((await guard.execute(input)).status).toBe("rejected");
        fail(new Error("lost"));
        expect((await first).status).toBe("unknown");
        expect((await queued).status).toBe("rejected");
        expect(await shutdown).toBe("retained");
        expect(
          await acquireGuard({ directory: dir, observe: async () => observation }),
        ).toBeUndefined();
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(1);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("does not dispatch an operation whose preflight overlaps shutdown", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-preflight-stop-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let allow!: (data: string) => void;
      let ready!: () => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] === "get") {
          ready();
          return new Promise<string>((resolve) => {
            allow = resolve;
          });
        }
        throw new Error("must not dispatch");
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const operation = guard.execute({
          kind: "split",
          paneId: "root-pane",
          generation: owner.generation,
        });
        await started;
        const shutdown = guard.shutdown();
        allow(JSON.stringify({ result: { pane: rootPane } }));
        expect((await operation).status).toBe("rejected");
        expect(await shutdown).toBe("released");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("does not dispatch after the recovery marker is recorded if shutdown starts during the final target check", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-post-marker-stop-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let count = 0;
      let allow!: (data: string) => void;
      let ready!: () => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const reply = JSON.stringify({ result: { pane: rootPane } });
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] !== "get") throw new Error("must not dispatch");
        count++;
        if (count === 2) {
          ready();
          return new Promise<string>((resolve) => {
            allow = resolve;
          });
        }
        return reply;
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const operation = guard.execute({
          kind: "split",
          paneId: "root-pane",
          generation: owner.generation,
        });
        await started;
        const shutdown = guard.shutdown();
        allow(reply);
        expect((await operation).status).toBe("rejected");
        expect(await shutdown).toBe("retained");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("does not dispatch when the owner itself starts shutdown during final preflight", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-owner-stop-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let count = 0;
      let allow!: (data: string) => void;
      let ready!: () => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const reply = JSON.stringify({ result: { pane: rootPane } });
      const runner = vi.fn<Runner>(async (_path, args) => {
        if (args[1] !== "get") throw new Error("must not dispatch");
        if (++count === 2) {
          ready();
          return new Promise<string>((resolve) => {
            allow = resolve;
          });
        }
        return reply;
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const operation = guard.execute({
          kind: "split",
          paneId: "root-pane",
          generation: owner.generation,
        });
        await started;
        expect(await owner.shutdown()).toBe("pending");
        allow(reply);
        expect((await operation).status).toBe("rejected");
        expect(runner.mock.calls.filter((call) => call[1][1] === "split")).toHaveLength(0);
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
    it("does not release the owner while a queued request is still in preflight", async () => {
      const dir = await mkdtemp(join(tmpdir(), "target-owner-preflight-"));
      const owner = await acquireGuard({ directory: dir, observe: async () => observation });
      if (!owner) throw new Error("missing owner");
      let allow!: (data: string) => void;
      let ready!: () => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const runner = vi.fn<Runner>(async () => {
        ready();
        return new Promise<string>((resolve) => {
          allow = resolve;
        });
      });
      const guard = createTargetGuardedHerdrClient({
        owner,
        client: createTypedHerdrClient({ runner }),
        childEvidence: async () => undefined,
        resizeBoundary: async () => undefined,
      });
      try {
        const operation = guard.execute({
          kind: "split",
          paneId: "root-pane",
          generation: owner.generation,
        });
        await started;
        expect(await owner.shutdown()).toBe("pending");
        allow(JSON.stringify({ result: { pane: rootPane } }));
        expect((await operation).status).toBe("rejected");
        expect(await owner.shutdown()).toBe("released");
      } finally {
        await owner.release();
        await rm(dir, { recursive: true, force: true });
      }
    });
  },
);
