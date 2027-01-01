import { describe, expect, it } from "vitest";
import * as auth from "../src/guarded-herdr-client.js";

const server = { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" };
const observation = {
  server,
  herdrVersion: "0.9.4",
  protocolVersion: 22,
  credential: "present" as const,
  authentication: "authenticated" as const,
};

describe("product authentication profiles", () => {
  it("keeps the socket candidate disabled even with valid-looking observations", () => {
    expect(auth.checkAuthProfile("socket-password", server, observation).allowed).toBe(false);
  });

  it("rejects the credential-bearing CLI route", () => {
    expect(auth.checkAuthProfile("cli-env-password", server, observation).allowed).toBe(false);
  });

  it("does not allow caller-provided verified and approved claims", () => {
    expect(
      auth.checkAuthProfile(
        { id: "socket-password", verification: "VERIFIED", adoption: "APPROVED" } as never,
        server,
        observation,
      ).allowed,
    ).toBe(false);
  });

  it("authenticates the 2.5.1 candidate without a limited-use override", async () => {
    const candidate = await import("../src/auth-catalog.js");
    const candidateServer = {
      pid: 42,
      version: "2.5.1",
      canonicalUrl: "http://127.0.0.1:3000/",
    };
    const candidateObservation = {
      server: candidateServer,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present" as const,
      authentication: "authenticated" as const,
    };

    expect(candidate.lookupAuthPolicy("candidate-a-local-service-2.5.1")).toMatchObject({
      verification: "VERIFIED",
      adoption: "APPROVED",
      opencodeVersion: "2.5.1",
      herdrVersions: ["0.9.4", "0.9.5"],
      protocolVersion: 22,
      credentialRequired: true,
      defaultEnabled: false,
    });
    expect(
      auth.checkAuthProfile(
        "candidate-a-local-service-2.5.1",
        candidateServer,
        candidateObservation,
      ).allowed,
    ).toBe(true);
    expect(
      auth.checkAuthProfile("candidate-a-local-service-2.5.1", candidateServer, {
        ...candidateObservation,
        herdrVersion: "0.9.5",
      }).allowed,
    ).toBe(true);
    expect(
      auth.checkAuthProfile("socket-password", candidateServer, candidateObservation, {
        limitedUseOptIn: true,
      }).allowed,
    ).toBe(false);
  });

  it("rejects an unsupported OpenCode version when expected and observed versions agree", () => {
    const unsupportedServer = {
      pid: 42,
      version: "9.9.9",
      canonicalUrl: "http://127.0.0.1:3000/",
    };
    const unsupportedObservation = {
      server: unsupportedServer,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present" as const,
      authentication: "authenticated" as const,
    };
    expect(
      auth.checkAuthProfile(
        "candidate-a-local-service-2.5.1",
        unsupportedServer,
        unsupportedObservation,
      ),
    ).toEqual({ allowed: false, reason: "version-mismatch" });
  });

  it.each([
    ["OpenCode version", { server: { ...server, version: "2.5.2" } }],
    ["unknown Herdr version", { herdrVersion: "0.9.6" }],
    ["protocol", { protocolVersion: 23 }],
    ["credential", { credential: "missing" as const }],
    ["unknown credential", { credential: "unknown" as const }],
    ["authentication", { authentication: "failed" as const }],
    ["unknown authentication", { authentication: "unknown" as const }],
  ])("denies 2.5.1 authentication when %s does not match", (_name, mismatch) => {
    const candidateServer = {
      pid: 42,
      version: "2.5.1",
      canonicalUrl: "http://127.0.0.1:3000/",
    };
    const candidateObservation = {
      server: candidateServer,
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credential: "present" as const,
      authentication: "authenticated" as const,
      ...mismatch,
    };
    expect(
      auth.checkAuthProfile(
        "candidate-a-local-service-2.5.1",
        candidateServer,
        candidateObservation,
      ).allowed,
    ).toBe(false);
  });
});
