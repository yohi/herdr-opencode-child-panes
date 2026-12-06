# Architecture

This page describes the V2 Native TUI design. The implementation is not production-ready: Candidate A is Owner-approved and catalog-`VERIFIED` (2026-12-06 Child-flow evidence) with `defaultEnabled: false`, pane management additionally requires explicit opt-in and matching runtime authentication evidence, and formal host acceptance is blocked. See the [migration guide](migration-v2.md) and [acceptance record](superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md).

## Current entry points

- The package's `./tui` export is the Native TUI entry for the fixed OpenCode `2.3.2` / Herdr `0.9.4` evaluation profile.
- The package's `.` / `setupV2` server-plugin entry is retired. It does not subscribe to events or mutate Herdr; it only prints a migration warning.
- Loading the TUI entry alone does not enable pane management. The profile must be explicitly selected, catalogued as both `VERIFIED` and `APPROVED`, and match runtime authentication evidence. Candidate A passes the catalog (`VERIFIED`/`APPROVED`) but ships `defaultEnabled: false`, so it starts only under explicit opt-in.

## Root and Child roles

A Root TUI identifies its Herdr pane and OpenCode root session, acquires exclusive ownership, and filters public TUI events to its owned descendants. Root management is opt-in and the verified Candidate A profile ships `defaultEnabled: false`. A Child TUI is passive for its entire lifetime: it cannot acquire a Root owner or recursively manage more panes.

When enabled for a verified profile, a Root may request a guarded split and launch the packaged child launcher with a non-secret handoff. The launcher revalidates Root evidence, discovers the registered local service (its public API returns the credential together with the endpoint), and verifies the Child spawn target against the service's kernel-attested executable image plus a credential-free version probe; the Child environment is built with the credential only after that verification succeeds, and an unverifiable target denies the launch fail-closed. The Child validates the target, connects to that service, and uses the public router to navigate to the existing session. It does not pass `--session`, create a session, or fall back to the retired server-plugin attach route. Completion is accepted only after Root correlation and fresh Child evidence.

## Ownership and mutation boundary

Herdr mutations are serialized and pass through the owner-generation and pane-identity guard. Operations are revalidated around each call. Herdr does not provide an atomic operation-time identity precondition, so an unknown mutation result is not blindly retried; unresolved panes remain quarantined and count against capacity. The layout contract also permits bounded vertical resize of a proven dedicated right-column stack after attach or confirmed close. For this B05 check the plugin reads the layout of the whole tab, including panes outside `HERDR_PANE_ID`, and revalidates Root and owned Child identities. Unknown or foreign panes, or unproven geometry, deny resize. Reading a pane or its layout does not authorize mutation; only guard-authorized targets may be changed, and the Root is never closed. A Recovery Marker is retained when shutdown cannot authoritatively establish that no managed pane remains.

OpenCode reads use the public TUI client for server/session identity and routing; the plugin is not intended to create, delete, interrupt, prompt, or update OpenCode sessions. Candidate A places service credentials in the passive Child TUI startup environment. The 2026-12-06 RV-05 observation directly found the authorized injected value still present in the Child's Linux `/proc/<pid>/environ` after scrubbing; this is the kernel-visible exec-time environment, not evidence that a later subprocess inherited the value. The earlier same-day interpretation that Bun-runtime scrubbing left no such residue may reflect a measurement error and is superseded by the RV-05 observation. Deleting from `process.env` suppresses inheritance into future subprocesses but does not rewrite `/proc/<pid>/environ` or erase process memory. R-01–R-04 risk acceptances remain in force and host acceptance still bounds production use.

## Scope and status

The intended profile is Linux, same host, same OS user, and a registered local OpenCode service. On a shared service, multiple TUI instances may receive events from multiple roots, so ancestry and owner checks are essential; formal shared-root host acceptance remains incomplete. Remote, standalone, unauthenticated, cross-user, and other-platform deployments are unsupported.

The supported lifecycle design covers activity-triggered child panes, bounded capacity, idle close, same-session reopen, deletion tombstones, passive child viewers, and guarded cleanup. These code paths have fixture/unit coverage and partial isolated runtime observations, but fixture overrides are not product verification. AC-01–AC-13 statuses and the host-testing boundary are recorded in the existing acceptance record.
