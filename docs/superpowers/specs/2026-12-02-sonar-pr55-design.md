# Sonar PR #55 findings — Design

## Intent

Pass the SonarCloud Quality Gate for PR #55 by correcting the ten new-code
findings reported in its analysis. The current failure is a new-code
Reliability Rating of D (actual 4; required A), not an analysis job execution
failure.

## Scope and constraints

- Fix all ten reported findings across `passive-channel.ts`, `passive-target.ts`,
  `passive-existing.ts`, `root-launch.ts`, and `auth-profile.ts`.
- Preserve runtime behavior and fail-closed validation semantics.
- Do not change Sonar configuration, suppress findings, or broaden product scope.
- Run focused tests and the repository's lint, typecheck, test, and build gates.

## Approaches

1. Fix only the Critical findings: smallest change, but leaves seven findings
   on the same PR. Not selected.
2. Fix all ten findings with behavior-preserving changes: resolves the gate's
   root causes and leaves no reported new-code annotations. Selected.

## Design

Use an explicit stable string comparator for exact object-key checks, reduce
`observe` complexity by extracting behavior-preserving checks, and use
`isJsonSnapshotable` followed by a `JSON.stringify`/`JSON.parse` round trip for
storage snapshots. Reject values that cannot be represented as JSON and return
`undefined` on snapshot failure. Adopt the indicated optional chaining/code-point
APIs. Keep validation, ordering checks, and promise contracts unchanged. Add or
adjust regression coverage only where needed to protect the existing behavior.
