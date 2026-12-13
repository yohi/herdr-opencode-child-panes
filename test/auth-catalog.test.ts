import { describe, expect, it } from "vitest";
import { lookupAuthPolicy } from "../src/auth-catalog.js";
import { checkAuthProfile } from "../src/auth-profile.js";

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

  it.each([
    {
      profileId: "candidate-a-local-service-2.4.2",
      version: "2.4.2",
      evidence: "2.4.2-host-child-flow-not-run",
    },
    {
      profileId: "candidate-a-local-service-2.5.1",
      version: "2.5.1",
      evidence: "2.5.1-runtime-acceptance-pending",
    },
  ])("keeps $version isolated, unapproved and disabled", ({ profileId, version, evidence }) => {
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
      evidence,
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

  it("does not share policy objects between unapproved candidates", () => {
    expect(lookupAuthPolicy("candidate-a-local-service-2.4.2")).not.toBe(
      lookupAuthPolicy("candidate-a-local-service-2.5.1"),
    );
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
});
