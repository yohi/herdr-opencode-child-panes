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
  XDG_STATE_HOME: "/home/test/.local/state",
  OPENCODE_SERVER_PASSWORD: "must-not-propagate",
  AWS_SECRET_ACCESS_KEY: "must-not-propagate",
  HERDR_ENV: "1",
  HERDR_PANE_ID: target.pane.paneId,
  HERDR_CHILD_PANES_PASSIVE: "1",
  HERDR_CHILD_PANES_TARGET: encodedTarget,
};

describe("Candidate A passive child launch planning", () => {
  it("does not discover credentials without independently verified live Root launch evidence", async () => {
    const discover = vi.fn(async () => endpoint);
    const plan = await buildPassiveChildLaunch({
      encodedTarget,
      environment: parentEnv,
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
      discover,
      inspect,
    });

    expect(plan).toEqual({
      command: "opencode",
      args: [target.child.location.directory, "--server", target.server.canonicalUrl],
      environment: {
        PATH: "/usr/bin",
        HOME: "/home/test",
        TERM: "xterm-256color",
        XDG_STATE_HOME: "/home/test/.local/state",
        HERDR_ENV: "1",
        HERDR_PANE_ID: target.pane.paneId,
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
      discover,
      inspect: async () => serverInfo,
    });
    expect(plan).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });
});
