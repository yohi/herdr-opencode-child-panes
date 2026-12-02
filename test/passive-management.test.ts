import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type RootObservation, acquireGuard } from "../src/ownership-guard.js";
import * as boundary from "../src/root-observer.js";

const root: RootObservation = {
  server: { pid: 98761, version: "2.3.2", urls: ["http://127.0.0.1:39871/"] },
  route: "passive-management-root",
  session: { id: "passive-management-root", created: 1, parent: null },
  pane: {
    herdrSession: "fixture",
    socketPath: "/fixture",
    paneId: "root",
    terminalId: "terminal",
    workspaceId: "workspace",
    tabId: "tab",
  },
  passive: false,
};

describe("passive management boundary", () => {
  it("rejects a marked child even after route and handoff changes", async () => {
    const env = { HERDR_CHILD_PANES_PASSIVE: "1" };
    const manager = boundary.createPassiveManagement(env);
    const start = vi.fn();
    env.HERDR_CHILD_PANES_PASSIVE = "";
    expect(manager.passive).toBe(true);
    expect(await manager.start({ observe: async () => root }, start)).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["", "0", "false", "invalid"])("denies an invalid marker %j", async (value) => {
    const manager = boundary.createPassiveManagement({ HERDR_CHILD_PANES_PASSIVE: value });
    const start = vi.fn();
    expect(await manager.start({ observe: async () => root }, start)).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["child", "nested"])("rejects unmarked non-root %s sessions", async (name) => {
    const manager = boundary.createPassiveManagement({});
    const start = vi.fn();
    const child = {
      ...root,
      route: name,
      session: { id: name, created: 2, parent: "parent" },
    };
    expect(await manager.start({ observe: async () => child }, start)).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== "linux")(
    "delegates an unmarked root to the real owner guard",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "passive-management-"));
      try {
        const manager = boundary.createPassiveManagement({});
        const start = vi.fn();
        const owner = await manager.start({ observe: async () => root, recoveryHome: dir }, start);
        expect(owner).toBeDefined();
        expect(start).toHaveBeenCalledOnce();
        expect(await owner?.validate()).toBe(true);
        await owner?.release();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "returns the owner when startManagement fails while a request is in flight",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "passive-management-pending-"));
      let ownerFromCallback: Awaited<ReturnType<typeof acquireGuard>> | undefined;
      try {
        const manager = boundary.createPassiveManagement({});
        const result = await manager.start(
          { observe: async () => root, recoveryHome: dir },
          async (owner) => {
            ownerFromCallback = owner;
            expect(await owner.begin()).toBe(true);
            throw new Error("startup failed after starting a guarded request");
          },
        );

        expect(result).toBe(ownerFromCallback);
        expect(await result?.release()).toBe(false);
        result?.finishKnown();
        expect(await result?.release()).toBe(true);
      } finally {
        if (ownerFromCallback) {
          ownerFromCallback.finishUnknown();
          await ownerFromCallback.release();
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "does not take the owner lock for a passive child",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "passive-lock-"));
      try {
        const observe = vi.fn(async () => root);
        const options = { observe, recoveryHome: dir };
        const start = vi.fn();
        const manager = boundary.createPassiveManagement({ HERDR_CHILD_PANES_PASSIVE: "1" });
        expect(await manager.start(options, start)).toBeUndefined();
        expect(observe).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        const owner = await acquireGuard(options);
        expect(owner).toBeDefined();
        await owner?.release();
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("respects the existing guard's passive observation without a marker", async () => {
    const manager = boundary.createPassiveManagement({});
    const start = vi.fn();
    expect(
      await manager.start({ observe: async () => ({ ...root, passive: true }) }, start),
    ).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  });

  it("limits the marker to the launched process rather than the parent shell", () => {
    const script = "process.stdout.write(process.env.HERDR_CHILD_PANES_PASSIVE ?? 'missing')";
    const command = boundary.buildPassiveTuiCommand(process.execPath, ["-e", script]);
    const output = execFileSync(
      "sh",
      ["-c", `${command}; printf ':%s' \"\${HERDR_CHILD_PANES_PASSIVE-unset}\"`],
      {
        env: { PATH: process.env.PATH },
        encoding: "utf8",
      },
    );
    expect(output).toBe("1:unset");
  });
});
