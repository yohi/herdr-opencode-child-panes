import { describe, expect, it } from "vitest";
import {
  lookupAuthPolicy,
  resolveAuthActivation,
  resolveAuthProfile,
} from "../src/auth-catalog.js";
import { checkAuthProfile } from "../src/auth-profile.js";
import type { AuthObservation } from "../src/auth-profile.js";

describe("Candidate A authentication policy", () => {
  it("records the observed full Child-flow verification after disposition", () => {
    expect(lookupAuthPolicy("candidate-a-local-service")).toEqual({
      verification: "VERIFIED",
      adoption: "APPROVED",
      opencodeVersion: "2.3.2",
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credentialRequired: true,
      defaultEnabled: false,
      evidence: "evidence-2026-12-06-child-flow-observed",
    });
  });

  it("keeps the 2.4.2 candidate unapproved and disabled", () => {
    const profileId = "candidate-a-local-service-2.4.2";
    const version = "2.4.2";
    const server = { pid: 42, version, canonicalUrl: "http://127.0.0.1:3000/" };
    const policy = lookupAuthPolicy(profileId);
    expect(policy).toEqual({
      verification: "UNVERIFIED",
      adoption: "NOT_APPROVED",
      opencodeVersion: version,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credentialRequired: true,
      defaultEnabled: false,
      evidence: "2.4.2-host-child-flow-not-run",
    });
    expect(Object.isFrozen(policy)).toBe(true);
    const observation = {
      server,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present" as const,
      authentication: "authenticated" as const,
    };
    expect(checkAuthProfile("candidate-a-local-service", server, observation).allowed).toBe(false);
    expect(checkAuthProfile(profileId, server, observation).allowed).toBe(false);
  });

  it("records the 2.5.1 formal-adoption candidate without enabling it by default", () => {
    const server = { pid: 42, version: "2.5.1", canonicalUrl: "http://127.0.0.1:3000/" };
    const observation = {
      server,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present" as const,
      authentication: "authenticated" as const,
    };
    expect(lookupAuthPolicy("candidate-a-local-service-2.5.1")).toEqual({
      verification: "VERIFIED",
      adoption: "APPROVED",
      opencodeVersion: "2.5.1",
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credentialRequired: true,
      defaultEnabled: false,
      evidence: "issue-68-formal-adoption-candidate",
    });
    expect(checkAuthProfile("candidate-a-local-service-2.5.1", server, observation).allowed).toBe(
      true,
    );
  });

  it("does not allow caller-provided activation or a disabled feature switch", () => {
    expect(resolveAuthActivation(undefined, true, true)).toEqual({
      kind: "denied",
      reason: "profile-unset",
    });
    expect(resolveAuthActivation("candidate-a-local-service-2.5.1", false, false)).toEqual({
      kind: "denied",
      reason: "activation-disabled",
    });
    expect(resolveAuthActivation("candidate-a-local-service-2.5.1", true, false)).toEqual({
      kind: "approved",
    });
  });

  it("rejects the previously unsafe credential transports", () => {
    expect(lookupAuthPolicy("cli-env-password")?.verification).toBe("REJECTED");
    expect(lookupAuthPolicy("socket-password")?.verification).toBe("REJECTED");
    expect(lookupAuthPolicy("unauthenticated")?.adoption).toBe("NOT_APPROVED");
  });

  it("admits matching authenticated observations after verified disposition", () => {
    const server = { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" };
    expect(
      checkAuthProfile("candidate-a-local-service", server, {
        server,
        herdrVersion: "0.9.4",
        protocolVersion: 22,
        credential: "present",
        authentication: "authenticated",
      }).allowed,
    ).toBe(true);
  });

  it("requires an explicitly selected catalog profile and preserves existing policy states", () => {
    expect(resolveAuthActivation(undefined, true, true)).toEqual({
      kind: "denied",
      reason: "profile-unset",
    });
    expect(resolveAuthActivation("unknown", true, true)).toEqual({
      kind: "denied",
      reason: "profile-invalid",
    });
    expect(resolveAuthActivation("candidate-a-local-service-2.5.1", false, false)).toEqual({
      kind: "denied",
      reason: "activation-disabled",
    });
    expect(resolveAuthActivation("candidate-a-local-service-2.5.1", true, false)).toEqual({
      kind: "approved",
    });
    expect(resolveAuthActivation("candidate-a-local-service-2.4.2", true, false)).toEqual({
      kind: "denied",
      reason: "unapproved-profile",
    });
    expect(resolveAuthActivation("candidate-a-local-service", true, false)).toEqual({
      kind: "approved",
    });
  });

  describe("automatic profile selection", () => {
    const observation = (version: string): AuthObservation => ({
      server: { pid: 42, version, canonicalUrl: "http://127.0.0.1:3000/" },
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present",
      authentication: "authenticated",
    });

    it.each([
      ["2.3.2", "candidate-a-local-service"],
      ["2.5.1", "candidate-a-local-service-2.5.1"],
    ])("selects the uniquely approved profile for OpenCode %s", (version, profile) => {
      expect(resolveAuthProfile(observation(version))).toBe(profile);
    });

    it.each([
      [
        "unknown OpenCode version",
        { server: { pid: 42, version: "9.9.9", canonicalUrl: "http://127.0.0.1:3000/" } },
      ],
      ["wrong Herdr version", { ...observation("2.5.1"), herdrVersion: "9.9.9" }],
      ["wrong protocol version", { ...observation("2.5.1"), protocolVersion: 99 }],
      ["missing credential", { ...observation("2.5.1"), credential: "missing" }],
      ["unauthenticated service", { ...observation("2.5.1"), authentication: "unauthenticated" }],
    ])("does not select a profile for %s", (_reason, partial) => {
      const invalid = {
        ...observation("2.5.1"),
        ...partial,
      } as AuthObservation;
      expect(resolveAuthProfile(invalid)).toBeUndefined();
    });
  });
});
