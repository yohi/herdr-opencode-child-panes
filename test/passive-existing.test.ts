import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as boundary from "../src/passive-attach.js";
import { observeActiveTarget } from "../src/passive-existing.js";

const fixture = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (original) => {
  const actual = await original<typeof import("node:os")>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: fixture.home }) };
});

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "existing-session-"));
  fixture.home = home;
});
afterEach(async () => rm(home, { recursive: true, force: true }));

function setup() {
  const now = Date.now();
  const target = {
    version: 1 as const,
    launchId: "launch-test",
    launchGeneration: "launch-gen",
    ownerGeneration: "owner-gen",
    issuedAt: now,
    expiresAt: now + 30_000,
    server: { pid: 12, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" },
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
  const sessions = new Map([
    [
      "root",
      {
        id: "root",
        time: { created: 1 },
        location: { directory: "/work" },
        parentID: undefined as string | undefined,
      },
    ],
    [
      "child",
      {
        id: "child",
        time: { created: 2 },
        location: { directory: "/work" },
        parentID: "root" as string | undefined,
      },
    ],
  ]);
  let route: { type: "home" } | { type: "session"; sessionID: string } = { type: "home" };
  const navigate = vi.fn((destination: { type: "session"; sessionID: string }) => {
    route = destination;
  });
  const get = vi.fn(async ({ sessionID }: { sessionID: string }) => {
    const value = sessions.get(sessionID);
    if (!value) throw { _tag: "SessionNotFoundError", sessionID };
    return structuredClone(value);
  });
  const args = {
    passive: boundary.createPassiveManagement({ HERDR_CHILD_PANES_PASSIVE: "1" }),
    encoded: JSON.stringify(target),
    launchEvidence: vi.fn(async () => structuredClone(target)),
    client: {
      server: {
        info: vi.fn(async () => ({ pid: 12, version: "2.3.2", urls: ["http://127.0.0.1:3000/"] })),
      },
      session: { get },
    },
    router: { navigate, current: () => route },
    location: () => ({ directory: "/work", workspaceID: undefined as string | undefined }),
    paneContext: {
      paneId: "p",
      herdrSession: "h",
      socketPath: "/sock",
      workspaceId: "w",
      tabId: "tab",
    },
    paneClient: {
      getPane: vi.fn(async () => ({
        status: "found" as const,
        pane: { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "tab" },
      })),
    },
  };
  const child = () => {
    const session = sessions.get("child");
    if (!session) throw new Error("missing child fixture");
    return session;
  };
  return { args, target, sessions, navigate, get, child };
}

describe("existing-only passive attachment", () => {
  it("accepts the server info URL a real server advertises without a trailing slash", async () => {
    const { args } = setup();
    args.client.server.info = vi.fn(async () => ({
      pid: 12,
      version: "2.3.2",
      urls: ["http://127.0.0.1:3000"],
    }));
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("attached");
  });

  it("navigates an existing child only once using the real launch consumer", async () => {
    const { args, navigate, target } = setup();
    const result = await boundary.showExistingPassiveSession(args);
    expect(result.status).toBe("attached");
    expect(boundary.createChildCompletion(result)?.target).toEqual(target);
    expect(boundary.createChildCompletion(structuredClone(result))).toBeUndefined();
    const publish = vi.fn(async () => {});
    expect(await boundary.publishChildCompletion(result, publish)).toBe(true);
    expect(publish).toHaveBeenCalledOnce();
    expect(await boundary.publishChildCompletion(structuredClone(result), publish)).toBe(false);
    expect(navigate).toHaveBeenCalledOnce();
    expect((await boundary.showExistingPassiveSession(args)).status).not.toBe("attached");
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("accepts a verified nested ancestry", async () => {
    const { args, sessions, child } = setup();
    sessions.set("middle", {
      id: "middle",
      time: { created: 3 },
      location: { directory: "/work" },
      parentID: "root",
    });
    child().parentID = "middle";
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("attached");
  });

  it.each([
    ["server", "server-mismatch"],
    ["pane", "pane-mismatch"],
    ["missing", "session-missing"],
    ["cycle", "ancestry-cycle"],
    ["incarnation", "child-mismatch"],
    ["location", "location-mismatch"],
    ["evidence", "launch-invalid"],
  ])("rejects %s before navigation with the original reason", async (which, reason) => {
    const { args, sessions, navigate, child } = setup();
    if (which === "server")
      args.client.server.info.mockResolvedValue({
        pid: 13,
        version: "2.3.2",
        urls: ["http://127.0.0.1:3000/"],
      });
    if (which === "pane")
      args.paneClient.getPane.mockResolvedValue({
        status: "found",
        pane: { pane_id: "p", terminal_id: "wrong", workspace_id: "w", tab_id: "tab" },
      });
    if (which === "missing") sessions.delete("root");
    if (which === "cycle") child().parentID = "child";
    if (which === "incarnation") child().time.created = 55;
    if (which === "location") child().location.directory = "/elsewhere";
    if (which === "evidence")
      args.launchEvidence.mockResolvedValue({ ...setup().target, ownerGeneration: "other" });
    expect(await boundary.showExistingPassiveSession(args)).toEqual({ status: "rejected", reason });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("rejects a recreated session after navigation and cannot retry", async () => {
    const { args, child, navigate } = setup();
    const original = navigate.getMockImplementation();
    navigate.mockImplementation((route) => {
      original?.(route);
      child().time.created = 99;
    });
    expect((await boundary.showExistingPassiveSession(args)).status).not.toBe("attached");
    expect((await boundary.showExistingPassiveSession(args)).status).not.toBe("attached");
    expect(navigate).toHaveBeenCalledOnce();
  });

  it("rejects a non-passive client without calling the router", async () => {
    const { args, navigate } = setup();
    args.passive = boundary.createPassiveManagement({});
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("distinguishes missing sessions from failed client access", async () => {
    const absent = setup();
    absent.sessions.delete("child");
    expect(await boundary.showExistingPassiveSession(absent.args)).toEqual({
      status: "rejected",
      reason: "session-missing",
    });
    const unavailable = setup();
    unavailable.get.mockRejectedValue(new Error("network"));
    expect(await boundary.showExistingPassiveSession(unavailable.args)).toEqual({
      status: "rejected",
      reason: "session-unavailable",
    });
  });

  it("rejects a location workspace mismatch", async () => {
    const { args, navigate } = setup();
    args.location = () => ({ directory: "/work", workspaceID: "other" });
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("rejects deletion between lookup and navigation after consuming launch", async () => {
    const { args, sessions, get, navigate } = setup();
    const original = get.getMockImplementation();
    let calls = 0;
    get.mockImplementation(async (input) => {
      calls++;
      if (calls === 3) sessions.delete("child");
      if (!original) throw new Error("missing fixture");
      return original(input);
    });
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not accept router failure or an unchanged route", async () => {
    const failing = setup();
    failing.navigate.mockImplementation(() => {
      throw new Error("router");
    });
    expect((await boundary.showExistingPassiveSession(failing.args)).status).toBe("rejected");
    expect((await boundary.showExistingPassiveSession(failing.args)).status).toBe("rejected");
    expect(failing.navigate).toHaveBeenCalledOnce();
    const unchanged = setup();
    unchanged.target.launchId = "different-launch";
    unchanged.args.encoded = JSON.stringify(unchanged.target);
    unchanged.navigate.mockImplementation(() => {});
    expect((await boundary.showExistingPassiveSession(unchanged.args)).status).toBe("rejected");
  });

  it("rejects expired evidence after navigating", async () => {
    vi.useFakeTimers();
    try {
      const { args, navigate, target } = setup();
      const original = navigate.getMockImplementation();
      navigate.mockImplementation((route) => {
        original?.(route);
        vi.setSystemTime(target.expiresAt + 1);
      });
      expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
      expect(navigate).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("captures the handoff before asynchronous observations", async () => {
    const { args, target } = setup();
    const info = args.client.server.info.getMockImplementation();
    args.client.server.info.mockImplementation(async () => {
      args.encoded = JSON.stringify({ ...target, launchId: "different-launch" });
      if (!info) throw new Error("missing fixture");
      return info();
    });
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("attached");
  });

  it("validates and compares the parsed handoff during active observation", async () => {
    const { args, target } = setup();
    const reordered = Object.fromEntries(Object.entries(target).reverse());
    vi.useFakeTimers();
    try {
      vi.setSystemTime(target.expiresAt + 1);
      await expect(
        observeActiveTarget({ ...args, encoded: JSON.stringify(reordered) }, target),
      ).resolves.toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects revoked launch evidence immediately before navigation", async () => {
    const { args, target, navigate } = setup();
    let reads = 0;
    args.launchEvidence.mockImplementation(async () => {
      reads++;
      return reads >= 5 ? { ...target, ownerGeneration: "revoked" } : structuredClone(target);
    });
    expect((await boundary.showExistingPassiveSession(args)).status).toBe("rejected");
    expect(navigate).not.toHaveBeenCalled();
  });
});
