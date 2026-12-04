import { describe, expect, it } from "vitest";
import { lookupAuthPolicy } from "../src/auth-catalog.js";
import { checkAuthProfile } from "../src/auth-profile.js";

describe("Candidate A authentication policy", () => {
  it("remains unverified and not approved for the fixed local service versions", () => {
    expect(lookupAuthPolicy("candidate-a-local-service")).toEqual({
      verification: "UNVERIFIED",
      adoption: "NOT_APPROVED",
      opencodeVersion: "2.3.2",
      herdrVersion: "0.9.4",
      protocolVersion: 22,
      credentialRequired: true,
      defaultEnabled: false,
      evidence: "candidate-a-product-integration-incomplete",
    });
  });

  it("rejects the previously unsafe credential transports", () => {
    expect(lookupAuthPolicy("cli-env-password")?.verification).toBe("REJECTED");
    expect(lookupAuthPolicy("socket-password")?.verification).toBe("REJECTED");
    expect(lookupAuthPolicy("unauthenticated")?.adoption).toBe("NOT_APPROVED");
  });

  it("does not activate the incomplete profile merely from an authenticated observation", () => {
    const server = { pid: 42, version: "2.3.2", canonicalUrl: "http://127.0.0.1:3000/" };
    expect(
      checkAuthProfile("candidate-a-local-service", server, {
        server,
        herdrVersion: "0.9.4",
        protocolVersion: 22,
        credential: "present",
        authentication: "authenticated",
      }).allowed,
    ).toBe(false);
  });
});
