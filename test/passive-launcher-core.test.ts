import { describe, expect, it, vi } from "vitest";
import { buildPassiveChildLaunch } from "../src/passive-launcher-core.js";
import { encodePassiveTarget } from "../src/passive-target.js";
import { createPassiveTargetFixture } from "../test-support/passive-target-fixture.js";

const target = createPassiveTargetFixture(Date.now(), "/workspace/child");
const encodedTarget = encodePassiveTarget(target);
const password = "dummy-candidate-a-password";
const endpoint = {
  url: target.server.canonicalUrl,
  auth: { type: "basic" as const, username: "opencode", password },
};
const serverInfo = {
  pid: target.server.pid,
  version: target.server.version,
  urls: [target.server.canonicalUrl],
};
const parentEnv = {
  PATH: "/usr/bin",
  HOME: "/home/test",
  TERM: "xterm-256color",
  BUN_TMPDIR: "/home/test/.bun-tmp",
  XDG_STATE_HOME: "/home/test/.local/state",
  OPENCODE_SERVER_PASSWORD: "must-not-propagate",
  AWS_SECRET_ACCESS_KEY: "must-not-propagate",
  HERDR_ENV: "1",
  HERDR_PANE_ID: target.pane.paneId,
  HERDR_SESSION: target.pane.herdrSession,
  HERDR_SOCKET_PATH: target.pane.socketPath,
  HERDR_CHILD_PANES_PASSIVE: "1",
  HERDR_CHILD_PANES_TARGET: encodedTarget,
};
const verifiedExecutable = "/workspace/verified-opencode";

describe("Candidate A passive child launch planning", () => {
  it("allows matching default-session evidence without exporting a synthetic session", async () => {
    const defaultTarget = { ...target, pane: { ...target.pane, herdrSession: "default" } };
    const encoded = encodePassiveTarget(defaultTarget);
    const plan = await buildPassiveChildLaunch({
      encodedTarget: encoded,
      environment: {
        ...parentEnv,
        HERDR_SESSION: undefined,
        HERDR_CHILD_PANES_TARGET: encoded,
        HERDR_CHILD_PANES_DIAGNOSTIC_INSTANCE: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      },
      launchEvidence: async () => defaultTarget,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable: async () => verifiedExecutable,
      discover: async () => endpoint,
      inspect: async () => serverInfo,
    });
    expect(plan?.environment.OPENCODE_PASSWORD).toBe(password);
    expect(plan?.environment.HERDR_SESSION).toBeUndefined();
    expect(plan?.environment.HERDR_SOCKET_PATH).toBe(target.pane.socketPath);
    expect(plan?.environment.HERDR_CHILD_PANES_DIAGNOSTIC_INSTANCE).toBe(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
  });

  it.each([
    { HERDR_SESSION: undefined },
    { HERDR_SESSION: "" },
    { HERDR_SESSION: "other" },
    { HERDR_SOCKET_PATH: "/wrong.sock" },
    { HERDR_SOCKET_PATH: undefined },
  ])("rejects mismatched session/socket before credential discovery: %j", async (override) => {
    const discover = vi.fn(async () => endpoint);
    const consumeLaunch = vi.fn(async () => true);
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: { ...parentEnv, ...override },
      launchEvidence: async () => target,
      verifyPane: async () => true,
      consumeLaunch,
      resolveExecutable: async () => verifiedExecutable,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(consumeLaunch).not.toHaveBeenCalled();
    expect(discover).not.toHaveBeenCalled();
  });
  it("does not discover credentials without independently verified live Root launch evidence", async () => {
    const discover = vi.fn(async () => endpoint);
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      resolveExecutable: async () => verifiedExecutable,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("rejects before discovery when launcher admission has already been consumed", async () => {
    const discover = vi.fn(async () => endpoint);
    const consumeLaunch = vi.fn(async () => false);
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      resolveExecutable: async () => verifiedExecutable,
      launchEvidence: async () => target,
      verifyPane: async () => true,
      consumeLaunch,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(consumeLaunch).toHaveBeenCalledTimes(1);
    expect(discover).not.toHaveBeenCalled();
  });

  it("rejects before discovery if Root evidence is revoked during admission", async () => {
    const discover = vi.fn(async () => endpoint);
    const launchEvidence = vi.fn();
    let valid = true;
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      resolveExecutable: async () => verifiedExecutable,
      launchEvidence: async () => {
        launchEvidence();
        return valid ? target : undefined;
      },
      verifyPane: async () => true,
      consumeLaunch: async () => {
        valid = false;
        return true;
      },
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(launchEvidence).toHaveBeenCalledTimes(2);
    expect(discover).not.toHaveBeenCalled();
  });

  it("rejects after executable resolution when the Root evidence is revoked", async () => {
    const discover = vi.fn(async () => endpoint);
    const resolveExecutable = vi.fn(async () => verifiedExecutable);
    let reads = 0;
    const launchEvidence = vi.fn(async () => {
      reads += 1;
      return reads > 3 ? undefined : target;
    });
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      launchEvidence,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(launchEvidence).toHaveBeenCalledTimes(4);
    expect(resolveExecutable).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledTimes(1);
  });

  it("rejects after executable resolution when the Root evidence has expired", async () => {
    const discover = vi.fn(async () => endpoint);
    const resolveExecutable = vi.fn(async () => verifiedExecutable);
    let reads = 0;
    const launchEvidence = vi.fn(async () => {
      reads += 1;
      return reads > 3 ? { ...target, issuedAt: 1, expiresAt: 2 } : target;
    });
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      launchEvidence,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(launchEvidence).toHaveBeenCalledTimes(4);
    expect(resolveExecutable).toHaveBeenCalledTimes(1);
  });

  it("uses only the discovered loopback service and confines its credential to the OpenCode child env", async () => {
    const discover = vi.fn(async (version: string) => {
      expect(version).toBe(target.server.version);
      return endpoint;
    });
    const inspect = vi.fn(async () => serverInfo);
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      launchEvidence: async () => target,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable: async () => verifiedExecutable,
      discover,
      inspect,
    });

    expect(plan).toEqual({
      command: verifiedExecutable,
      args: [target.child.location.directory, "--server", target.server.canonicalUrl],
      environment: {
        PATH: "/usr/bin",
        HOME: "/home/test",
        TERM: "xterm-256color",
        BUN_TMPDIR: "/home/test/.bun-tmp",
        XDG_STATE_HOME: "/home/test/.local/state",
        HERDR_ENV: "1",
        HERDR_PANE_ID: target.pane.paneId,
        HERDR_SESSION: target.pane.herdrSession,
        HERDR_SOCKET_PATH: target.pane.socketPath,
        HERDR_CHILD_PANES_PASSIVE: "1",
        HERDR_CHILD_PANES_TARGET: encodedTarget,
        OPENCODE_PASSWORD: password,
      },
    });
    expect(discover).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenCalledWith(endpoint);
    expect(JSON.stringify(plan?.args)).not.toContain(password);
    expect(plan?.environment.OPENCODE_SERVER_PASSWORD).toBeUndefined();
    expect(plan?.environment.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it("accepts the registered service and server info URLs a real server advertises without a trailing slash", async () => {
    const bare = target.server.canonicalUrl.replace(/\/$/, "");
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      launchEvidence: async () => target,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable: async () => verifiedExecutable,
      discover: async () => ({ ...endpoint, url: bare }),
      inspect: async () => ({ ...serverInfo, urls: [bare] }),
    });
    expect(plan?.args).toEqual([
      target.child.location.directory,
      "--server",
      target.server.canonicalUrl,
    ]);
  });

  it.each([
    ["missing registered service", undefined, serverInfo],
    ["different local endpoint", { ...endpoint, url: "http://127.0.0.1:4000/" }, serverInfo],
    ["wrong server identity", endpoint, { ...serverInfo, pid: serverInfo.pid + 1 }],
    ["non-loopback endpoint", { ...endpoint, url: "https://example.com/" }, serverInfo],
    ["missing credential", { url: endpoint.url }, serverInfo],
  ])("fails closed for %s", async (_name, found, info) => {
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
      launchEvidence: async () => target,
      verifyPane: async () => true,
      consumeLaunch: async () => true,
      resolveExecutable: async () => verifiedExecutable,
      discover: async () => found,
      inspect: async () => info,
    });
    expect(plan).toBeUndefined();
  });

  it("rejects malformed or absent handoff before discovery", async () => {
    const discover = vi.fn(async () => endpoint);
    const plan = await buildPassiveChildLaunch({
      encodedTarget: undefined,
      environment: parentEnv,
      resolveExecutable: async () => verifiedExecutable,
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });
});

describe("Candidate A child executable selection", () => {
  const base = {
    encodedTarget,
    environment: parentEnv,
    launchEvidence: async () => target,
    verifyPane: async () => true,
    consumeLaunch: async () => true,
    discover: async () => endpoint,
    inspect: async () => serverInfo,
  };

  it("binds the plan to the verified executable instead of a bare command (EXE-01, EXE-08)", async () => {
    const plan = await buildPassiveChildLaunch({
      ...base,
      resolveExecutable: async () => verifiedExecutable,
    });
    expect(plan?.command).toBe(verifiedExecutable);
    expect(plan?.command.startsWith("/")).toBe(true);
    expect(plan?.command).not.toBe("opencode");
  });

  it("never resolves the credential-carrying spawn through PATH candidates (EXE-02)", async () => {
    const plan = await buildPassiveChildLaunch({
      ...base,
      environment: { ...parentEnv, PATH: "/stale-v1-first:/usr/bin" },
      resolveExecutable: async () => verifiedExecutable,
    });
    expect(plan?.command).toBe(verifiedExecutable);
  });

  it("denies the credential-carrying launch when the executable cannot be verified (EXE-03, EXE-04, EXE-05, EXE-06)", async () => {
    const resolver = vi.fn(async () => undefined);
    const plan = await buildPassiveChildLaunch({ ...base, resolveExecutable: resolver });
    expect(plan).toBeUndefined();
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it("denies selection results that are not absolute, control-character-free paths", async () => {
    for (const selected of [
      "opencode",
      "relative/opencode",
      "/workspace/opencode\x00evil",
      "/workspace/opencode\n--server evil",
    ]) {
      const plan = await buildPassiveChildLaunch({
        ...base,
        resolveExecutable: async () => selected,
      });
      expect(plan, selected).toBeUndefined();
    }
  });

  it("selects the executable only after the authenticated server identity is re-verified", async () => {
    const order: string[] = [];
    const plan = await buildPassiveChildLaunch({
      ...base,
      discover: async () => {
        order.push("discover");
        return endpoint;
      },
      inspect: async () => {
        order.push("inspect");
        return serverInfo;
      },
      resolveExecutable: async () => {
        order.push("resolveExecutable");
        return verifiedExecutable;
      },
    });
    expect(plan).toBeDefined();
    expect(order).toEqual(["discover", "inspect", "resolveExecutable"]);
  });
});
