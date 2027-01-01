import type { AuthRequest } from "../src/auth-profile.js";
import type { acquireGuard } from "../src/ownership-guard.js";

type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;

export function fixtureAuth(owner: Owner): AuthRequest {
  return {
    profile: "fixture-approved",
    async observe() {
      const server = owner.getBinding().server;
      return {
        server: { pid: server.pid, version: server.version, canonicalUrl: server.urls[0] ?? "" },
        herdrVersion: "0.9.4",
        protocolVersion: 22,
        credential: "present",
        authentication: "authenticated",
      };
    },
  };
}

export function fixturePolicy(id: unknown) {
  if (id !== "fixture-approved" && id !== "fixture-other") return undefined;
  return {
    verification: "VERIFIED" as const,
    adoption: "APPROVED" as const,
    opencodeVersion: "2.3.2",
    herdrVersions: ["0.9.4"],
    protocolVersion: 22,
    credentialRequired: true,
    evidence: "isolated-test-only",
  };
}
