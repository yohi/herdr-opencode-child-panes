import type { AuthObservation } from "./auth-profile.js";

export type VerificationStatus = "VERIFIED" | "UNVERIFIED" | "REJECTED";
export type AdoptionStatus = "APPROVED" | "NOT_APPROVED";

export interface AuthPolicy {
  readonly verification: VerificationStatus;
  readonly adoption: AdoptionStatus;
  readonly opencodeVersion: string;
  readonly herdrVersions: readonly string[];
  readonly protocolVersion: number;
  readonly credentialRequired: boolean;
  readonly defaultEnabled?: boolean;
  /** Allows only the explicit owner-selected limited-use path while acceptance is pending. */
  readonly limitedUse?: boolean;
  readonly evidence: string;
}

export type AuthActivation =
  | { readonly kind: "approved" }
  | { readonly kind: "limited" }
  | {
      readonly kind: "denied";
      readonly reason:
        | "profile-unset"
        | "profile-invalid"
        | "activation-disabled"
        | "limited-use-not-selected"
        | "unapproved-profile";
    };

/** Strict exact-match version compatibility used by both automatic selection and explicit verification. */
export function matchesAuthPolicyVersions(
  policy: AuthPolicy,
  opencodeVersion: string,
  herdrVersion: string,
  protocolVersion: number,
): boolean {
  return (
    policy.opencodeVersion === opencodeVersion &&
    policy.herdrVersions.includes(herdrVersion) &&
    policy.protocolVersion === protocolVersion
  );
}

/** Resolves only fixed catalog policy; environment values are selections, never trust claims. */
export function resolveAuthActivation(
  id: unknown,
  enabled: boolean,
  limitedUseSelected: boolean,
): AuthActivation {
  if (typeof id !== "string" || id.trim() === "") {
    return { kind: "denied", reason: "profile-unset" };
  }
  const policy = lookupAuthPolicy(id);
  if (!policy) return { kind: "denied", reason: "profile-invalid" };
  if (!enabled) return { kind: "denied", reason: "activation-disabled" };
  if (policy.verification === "VERIFIED" && policy.adoption === "APPROVED")
    return { kind: "approved" };
  if (id === "candidate-a-local-service-2.5.1" && policy.limitedUse === true) {
    return limitedUseSelected
      ? { kind: "limited" }
      : { kind: "denied", reason: "limited-use-not-selected" };
  }
  return { kind: "denied", reason: "unapproved-profile" };
}

/** Selects a unique approved policy only from a complete, matching observation. */
export function resolveAuthProfile(observation: AuthObservation): string | undefined {
  const server = observation.server;
  if (
    !Number.isSafeInteger(server.pid) ||
    server.pid <= 0 ||
    (observation.credential !== "present" && observation.credential !== "missing") ||
    (observation.authentication !== "authenticated" &&
      observation.authentication !== "unauthenticated")
  )
    return;

  try {
    const url = new URL(server.canonicalUrl);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.href !== server.canonicalUrl
    )
      return;
  } catch {
    return;
  }

  const matches = Object.entries(policies).filter(([, policy]) => {
    if (policy.verification !== "VERIFIED" || policy.adoption !== "APPROVED") return false;
    if (
      !matchesAuthPolicyVersions(
        policy,
        server.version,
        observation.herdrVersion,
        observation.protocolVersion,
      )
    )
      return false;
    return policy.credentialRequired
      ? observation.credential === "present" && observation.authentication === "authenticated"
      : observation.credential === "missing" && observation.authentication === "unauthenticated";
  });

  return matches.length === 1 ? matches[0]?.[0] : undefined;
}

function unapprovedCandidatePolicy(
  opencodeVersion: string,
  herdrVersions: readonly string[],
  evidence: string,
  limitedUse = false,
): AuthPolicy {
  return Object.freeze({
    verification: "UNVERIFIED",
    adoption: "NOT_APPROVED",
    opencodeVersion,
    herdrVersions: Object.freeze([...herdrVersions]),
    protocolVersion: 22,
    credentialRequired: true,
    defaultEnabled: false,
    ...(limitedUse ? { limitedUse: true } : {}),
    evidence,
  });
}

// Product policy is fixed in code, not supplied by configuration or the caller.
const policies: Readonly<Record<string, AuthPolicy>> = Object.freeze({
  "candidate-a-local-service": Object.freeze({
    verification: "VERIFIED",
    adoption: "APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersions: Object.freeze(["0.9.4"]),
    protocolVersion: 22,
    credentialRequired: true,
    defaultEnabled: false,
    evidence: "evidence-2026-12-06-child-flow-observed",
  }),
  "candidate-a-local-service-2.4.2": unapprovedCandidatePolicy(
    "2.4.2",
    ["0.9.4"],
    "2.4.2-host-child-flow-not-run",
  ),
  "candidate-a-local-service-2.5.1": Object.freeze({
    verification: "VERIFIED",
    adoption: "APPROVED",
    opencodeVersion: "2.5.1",
    herdrVersions: Object.freeze(["0.9.4", "0.9.5"]),
    protocolVersion: 22,
    credentialRequired: true,
    defaultEnabled: false,
    evidence: "issue-68-formal-adoption-candidate",
  }),
  "socket-password": Object.freeze({
    verification: "REJECTED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersions: Object.freeze(["0.9.4"]),
    protocolVersion: 22,
    credentialRequired: true,
    evidence: "task-0-p02-p06-candidate-only",
  }),
  "cli-env-password": Object.freeze({
    verification: "REJECTED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersions: Object.freeze(["0.9.4"]),
    protocolVersion: 22,
    credentialRequired: true,
    evidence: "task-0-p02-argv-exposure",
  }),
  unauthenticated: Object.freeze({
    verification: "UNVERIFIED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersions: Object.freeze(["0.9.4"]),
    protocolVersion: 22,
    credentialRequired: false,
    evidence: "task-0-unauthenticated-not-run",
  }),
});

export function lookupAuthPolicy(id: unknown): AuthPolicy | undefined {
  return typeof id === "string" && Object.hasOwn(policies, id) ? policies[id] : undefined;
}
