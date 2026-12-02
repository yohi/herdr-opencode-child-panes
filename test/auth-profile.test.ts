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
});
