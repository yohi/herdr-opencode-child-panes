import { describe, expect, it, vi } from "vitest";
import {
  type RootAuthDeps,
  createDefaultRootAuthObservation,
  createRootAuthObservation,
  sameServerUrl,
} from "../src/root-auth-observation.js";

vi.mock("@opencode/client/promise", () => ({
  OpenCode: { make: vi.fn() },
  isUnauthorizedError: () => false,
}));
vi.mock("@opencode/client/service", () => ({
  Service: { discover: vi.fn(async () => undefined), headers: vi.fn() },
}));
vi.mock("../src/herdr-status.js", () => ({
  readHerdrStatus: vi.fn(async () => ({ version: "0.9.4", protocol: 22 })),
}));

const PASSWORD = "dummy-root-observation-password";
const expectedServer = { pid: 4242, version: "2.3.2", url: "http://127.0.0.1:43121/" };
const endpoint = {
  url: "http://127.0.0.1:43121",
  auth: { type: "basic" as const, username: "opencode", password: PASSWORD },
};

function deps(overrides: Partial<RootAuthDeps> = {}): RootAuthDeps {
  return {
    expected: async () => expectedServer,
    discover: async () => endpoint,
    probe: async (_url, auth) =>
      auth
        ? { kind: "ok", pid: expectedServer.pid, version: expectedServer.version }
        : { kind: "unauthorized" },
    herdr: async () => ({ version: "0.9.4", protocol: 22 }),
    ...overrides,
  };
}

const observe = (overrides?: Partial<RootAuthDeps>) => createRootAuthObservation(deps(overrides))();

describe("Root authentication observation", () => {
  it("reports an authenticated, credentialled, identity-matched service", async () => {
    expect(await observe()).toEqual({
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present",
      authentication: "authenticated",
    });
  });

  it("never carries the credential in its result", async () => {
    expect(JSON.stringify(await observe())).not.toContain(PASSWORD);
  });

  it("probes the service without credentials first, and with them second", async () => {
    const probe = vi.fn<RootAuthDeps["probe"]>(async (_url, auth) =>
      auth
        ? { kind: "ok", pid: expectedServer.pid, version: expectedServer.version }
        : { kind: "unauthorized" },
    );
    await observe({ probe });
    expect(probe.mock.calls.map(([, auth]) => auth !== undefined)).toEqual([false, true]);
  });

  it.each([
    [
      "no registered service",
      { discover: async () => undefined },
      { credential: "unknown", authentication: "unknown" },
    ],
    [
      "a registered service that is a different server",
      { discover: async () => ({ ...endpoint, url: "http://127.0.0.1:50000" }) },
      { credential: "present", authentication: "unknown" },
    ],
    [
      "a service without a credential",
      { discover: async () => ({ url: endpoint.url }) },
      { credential: "missing", authentication: "unauthenticated" },
    ],
    [
      "a service that does not require authentication",
      { probe: async () => ({ kind: "ok" as const, pid: 4242, version: "2.3.2" }) },
      { credential: "present", authentication: "unauthenticated" },
    ],
    [
      "a rejected credential",
      { probe: async () => ({ kind: "unauthorized" as const }) },
      { credential: "present", authentication: "failed" },
    ],
    [
      "a different pid behind the credential",
      {
        probe: async (_u: string, auth: unknown) =>
          auth
            ? { kind: "ok" as const, pid: 1, version: "2.3.2" }
            : { kind: "unauthorized" as const },
      },
      { credential: "present", authentication: "unknown" },
    ],
    [
      "a different version behind the credential",
      {
        probe: async (_u: string, auth: unknown) =>
          auth
            ? { kind: "ok" as const, pid: 4242, version: "2.3.3" }
            : { kind: "unauthorized" as const },
      },
      { credential: "present", authentication: "unknown" },
    ],
    [
      "an unreachable service",
      { probe: async () => ({ kind: "error" as const }) },
      { credential: "present", authentication: "unknown" },
    ],
  ])("never reports authenticated for %s", async (_name, override, expected) => {
    const result = await observe(override);
    expect(result).toMatchObject(expected);
    expect(result?.authentication).not.toBe("authenticated");
  });

  it("is unknown when the Root's own server identity cannot be read", async () => {
    const discover = vi.fn(async () => endpoint);
    const result = await observe({
      expected: async () => {
        throw new Error("unavailable");
      },
      discover,
    });
    expect(result).toBeUndefined();
    expect(discover).not.toHaveBeenCalled();
  });

  it("bounds the default Root server identity request with an abort signal", async () => {
    const info = vi.fn(async (_options?: { signal?: AbortSignal }) => ({
      pid: expectedServer.pid,
      version: expectedServer.version,
      urls: [expectedServer.url],
    }));
    const observation = createDefaultRootAuthObservation({ client: { server: { info } } });

    await observation();

    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("is unknown when Herdr's version cannot be observed", async () => {
    expect(await observe({ herdr: async () => undefined })).toBeUndefined();
  });

  it("never probes a non-loopback endpoint", async () => {
    const probe = vi.fn<RootAuthDeps["probe"]>(async () => ({ kind: "error" }));
    const result = await observe({
      expected: async () => ({ ...expectedServer, url: "https://example.com/" }),
      discover: async () => ({ ...endpoint, url: "https://example.com" }),
      probe,
    });
    expect(probe).not.toHaveBeenCalled();
    expect(result?.authentication).not.toBe("authenticated");
  });

  it("does not let a failing probe throw", async () => {
    const result = await observe({
      probe: async () => {
        throw new Error("boom");
      },
    });
    expect(result?.authentication).toBe("unknown");
  });
});

describe("server URL comparison", () => {
  it("treats the same origin with and without a trailing slash as equal", () => {
    expect(sameServerUrl("http://127.0.0.1:43121", "http://127.0.0.1:43121/")).toBe(true);
  });
  it.each([
    ["different port", "http://127.0.0.1:1/", "http://127.0.0.1:2/"],
    ["different host", "http://127.0.0.1:1/", "http://localhost:1/"],
    ["different scheme", "http://127.0.0.1:1/", "https://127.0.0.1:1/"],
    ["a path", "http://127.0.0.1:1/", "http://127.0.0.1:1/other"],
    ["credentials", "http://127.0.0.1:1/", "http://u:p@127.0.0.1:1/"],
    ["invalid", "http://127.0.0.1:1/", "not a url"],
  ])("does not equate %s", (_name, left, right) => {
    expect(sameServerUrl(left, right)).toBe(false);
  });
});
