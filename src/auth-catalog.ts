export type VerificationStatus = "VERIFIED" | "UNVERIFIED" | "REJECTED";
export type AdoptionStatus = "APPROVED" | "NOT_APPROVED";

export interface AuthPolicy {
  readonly verification: VerificationStatus;
  readonly adoption: AdoptionStatus;
  readonly opencodeVersion: string;
  readonly herdrVersion: string;
  readonly protocolVersion: number;
  readonly credentialRequired: boolean;
  readonly defaultEnabled?: boolean;
  readonly evidence: string;
}

type UnapprovedCandidateVersion = "2.4.2" | "2.5.1";

function unapprovedCandidatePolicy(
  opencodeVersion: UnapprovedCandidateVersion,
  evidence: string,
): AuthPolicy {
  return Object.freeze({
    verification: "UNVERIFIED",
    adoption: "NOT_APPROVED",
    opencodeVersion,
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credentialRequired: true,
    defaultEnabled: false,
    evidence,
  });
}

// Product policy is fixed in code, not supplied by configuration or the caller.
const policies: Readonly<Record<string, AuthPolicy>> = Object.freeze({
  "candidate-a-local-service": Object.freeze({
    verification: "VERIFIED",
    adoption: "APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credentialRequired: true,
    defaultEnabled: false,
    evidence: "evidence-2026-12-06-child-flow-observed",
  }),
  "candidate-a-local-service-2.4.2": unapprovedCandidatePolicy(
    "2.4.2",
    "2.4.2-host-child-flow-not-run",
  ),
  "candidate-a-local-service-2.5.1": unapprovedCandidatePolicy(
    "2.5.1",
    "2.5.1-runtime-acceptance-pending",
  ),
  "socket-password": Object.freeze({
    verification: "REJECTED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credentialRequired: true,
    evidence: "task-0-p02-p06-candidate-only",
  }),
  "cli-env-password": Object.freeze({
    verification: "REJECTED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credentialRequired: true,
    evidence: "task-0-p02-argv-exposure",
  }),
  unauthenticated: Object.freeze({
    verification: "UNVERIFIED",
    adoption: "NOT_APPROVED",
    opencodeVersion: "2.3.2",
    herdrVersion: "0.9.4",
    protocolVersion: 22,
    credentialRequired: false,
    evidence: "task-0-unauthenticated-not-run",
  }),
});

export function lookupAuthPolicy(id: unknown): AuthPolicy | undefined {
  return typeof id === "string" && Object.hasOwn(policies, id) ? policies[id] : undefined;
}
