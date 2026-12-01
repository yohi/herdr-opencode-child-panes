import { lookupAuthPolicy } from "./auth-catalog.js";

export interface AuthServer {
  readonly pid: number;
  readonly version: string;
  readonly canonicalUrl: string;
}
export interface AuthObservation {
  readonly server: AuthServer;
  readonly herdrVersion: string;
  readonly protocolVersion: number;
  readonly credential: "present" | "missing" | "unknown";
  readonly authentication: "authenticated" | "unauthenticated" | "failed" | "unknown";
}
export interface AuthRequest {
  readonly profile: string;
  /** Fresh non-secret observations; product integration must obtain these from trusted sources. */
  readonly observe: () => Promise<AuthObservation | undefined>;
}
export type AuthDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/** Input is non-secret. Authorization comes from fixed product policy and fresh observations. */
export function checkAuthProfile(
  id: unknown,
  expected: AuthServer,
  observation: AuthObservation | undefined,
): AuthDecision {
  try {
    return evaluateAuthProfile(id, expected, observation);
  } catch {
    return { allowed: false, reason: "auth-unknown" };
  }
}

function evaluateAuthProfile(
  id: unknown,
  expected: AuthServer,
  observation: AuthObservation | undefined,
): AuthDecision {
  const policy = lookupAuthPolicy(id);
  if (!policy || policy.verification !== "VERIFIED" || !policy.evidence.trim())
    return { allowed: false, reason: "unverified" };
  if (policy.adoption !== "APPROVED") return { allowed: false, reason: "not-approved" };
  if (!observation) return { allowed: false, reason: "auth-unknown" };
  try {
    const url = new URL(expected.canonicalUrl);
    if (
      !Number.isSafeInteger(expected.pid) ||
      expected.pid <= 0 ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.href !== expected.canonicalUrl
    )
      return { allowed: false, reason: "server-mismatch" };
  } catch {
    return { allowed: false, reason: "server-mismatch" };
  }
  const server = observation.server;
  if (
    !server ||
    server.pid !== expected.pid ||
    server.version !== expected.version ||
    server.canonicalUrl !== expected.canonicalUrl ||
    server.version !== policy.opencodeVersion
  )
    return { allowed: false, reason: "server-mismatch" };
  if (
    observation.herdrVersion !== policy.herdrVersion ||
    observation.protocolVersion !== policy.protocolVersion
  )
    return { allowed: false, reason: "version-mismatch" };
  if (
    (policy.credentialRequired && observation.credential !== "present") ||
    (policy.credentialRequired && observation.authentication !== "authenticated") ||
    (!policy.credentialRequired &&
      (observation.authentication !== "unauthenticated" || observation.credential !== "missing"))
  )
    return { allowed: false, reason: "authentication-invalid" };
  return { allowed: true };
}
