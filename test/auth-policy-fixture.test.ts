import { describe, expect, it, vi } from "vitest";
import { checkAuthProfile } from "../src/auth-profile.js";

// Test-only policy replacement; no fixture profile exists in the product catalog.
vi.mock("../src/auth-catalog.js", () => ({
  lookupAuthPolicy(id: unknown) {
    if (
      ![
        "fixture-approved",
        "fixture-unapproved",
        "fixture-rejected",
        "fixture-no-evidence",
      ].includes(String(id))
    )
      return undefined;
    return {
      verification: id === "fixture-rejected" ? "REJECTED" : "VERIFIED",
      adoption: id === "fixture-unapproved" ? "NOT_APPROVED" : "APPROVED",
      opencodeVersion: "2.3.2",
      herdrVersions: ["0.9.4"],
      protocolVersion: 22,
      credentialRequired: true,
      evidence: id === "fixture-no-evidence" ? "" : "isolated-test-only",
    };
  },
  matchesAuthPolicyVersions(
    policy: {
      readonly opencodeVersion: string;
      readonly herdrVersions: readonly string[];
      readonly protocolVersion: number;
    },
    opencodeVersion: string,
    herdrVersion: string,
    protocolVersion: number,
  ) {
    return (
      policy.opencodeVersion === opencodeVersion &&
      policy.herdrVersions.includes(herdrVersion) &&
      policy.protocolVersion === protocolVersion
    );
  },
}));

const server = { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" };
const good = {
  server,
  herdrVersion: "0.9.4",
  protocolVersion: 22,
  credential: "present" as const,
  authentication: "authenticated" as const,
};

describe("authentication policy fixture", () => {
  it("allows only the approved verified fixture with matching observations", () => {
    expect(checkAuthProfile("fixture-approved", server, good).allowed).toBe(true);
  });
  it("rejects a credential-bearing server URL even if both identities match", () => {
    const unsafe = { ...server, canonicalUrl: "http://user:dummy@127.0.0.1:3000/" };
    expect(checkAuthProfile("fixture-approved", unsafe, { ...good, server: unsafe }).allowed).toBe(
      false,
    );
  });
  it("fails closed when an observation cannot be read", () => {
    const unreadable = Object.create(null);
    Object.defineProperty(unreadable, "server", {
      get() {
        throw new Error("unavailable");
      },
    });
    expect(() => checkAuthProfile("fixture-approved", server, unreadable)).not.toThrow();
    expect(checkAuthProfile("fixture-approved", server, unreadable).allowed).toBe(false);
  });
  it.each([
    ["unapproved", "fixture-unapproved", good],
    ["rejected", "fixture-rejected", good],
    ["missing verification evidence", "fixture-no-evidence", good],
    ["other server", "fixture-approved", { ...good, server: { ...server, pid: 43 } }],
    ["other version", "fixture-approved", { ...good, herdrVersion: "0.9.5" }],
    ["other protocol", "fixture-approved", { ...good, protocolVersion: 23 }],
    ["missing credential", "fixture-approved", { ...good, credential: "missing" as const }],
    ["failed authentication", "fixture-approved", { ...good, authentication: "failed" as const }],
    [
      "fallback to anonymous",
      "fixture-approved",
      { ...good, authentication: "unauthenticated" as const },
    ],
    ["unknown", "fixture-approved", undefined],
  ])("rejects %s", (_name, id, observation) => {
    expect(checkAuthProfile(id, server, observation).allowed).toBe(false);
  });
});
