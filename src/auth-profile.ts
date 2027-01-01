import { lookupAuthPolicy, matchesAuthPolicyVersions } from "./auth-catalog.js";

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
  /** True only when the exact catalogued limited-use activation was selected. */
  readonly limitedUseOptIn?: boolean;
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
  options: { readonly limitedUseOptIn?: boolean } = {},
): AuthDecision {
  try {
    return evaluateAuthProfile(id, expected, observation, options);
  } catch {
    return { allowed: false, reason: "auth-unknown" };
  }
}

function evaluateAuthProfile(
  id: unknown,
  expected: AuthServer,
  observation: AuthObservation | undefined,
  options: { readonly limitedUseOptIn?: boolean },
): AuthDecision {
  const policy = lookupAuthPolicy(id);
  if (!policy?.evidence.trim()) return { allowed: false, reason: "unverified" };
  const approved = policy.verification === "VERIFIED" && policy.adoption === "APPROVED";
  const limitedUse =
    id === "candidate-a-local-service-2.5.1" &&
    policy.limitedUse === true &&
    options.limitedUseOptIn === true;
  if (policy.verification === "REJECTED" || (!approved && !limitedUse)) {
    return {
      allowed: false,
      reason: policy.verification !== "VERIFIED" ? "unverified" : "not-approved",
    };
  }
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
    server?.pid !== expected.pid ||
    server?.version !== expected.version ||
    server?.canonicalUrl !== expected.canonicalUrl
  )
    return { allowed: false, reason: "server-mismatch" };
  if (
    !matchesAuthPolicyVersions(
      policy,
      server.version,
      observation.herdrVersion,
      observation.protocolVersion,
    )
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
