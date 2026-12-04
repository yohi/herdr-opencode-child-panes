# Architecture

This page describes the V2 Native TUI design. The implementation is not production-ready: Candidate A is Owner-approved but technically `UNVERIFIED`, pane management requires both verification and explicit opt-in, and formal host acceptance is blocked. See the [migration guide](migration-v2.md) and [acceptance record](superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md).

## Current entry points

- The package's `./tui` export is the Native TUI entry for the fixed OpenCode `2.3.2` / Herdr `0.9.4` evaluation profile.
- The package's `.` / `setupV2` server-plugin entry is retired. It does not subscribe to events or mutate Herdr; it only prints a migration warning.
- Loading the TUI entry alone does not enable pane management. The profile must be explicitly selected, catalogued as both `VERIFIED` and `APPROVED`, and match runtime authentication evidence. Candidate A is currently `UNVERIFIED`, so no profile passes the gate.

## Root and Child roles

A Root TUI identifies its Herdr pane and OpenCode root session, acquires exclusive ownership, and filters public TUI events to its owned descendants. Root management is opt-in and disabled in the current catalog. A Child TUI is passive for its entire lifetime: it cannot acquire a Root owner or recursively manage more panes.

When enabled for a verified profile, a Root may request a guarded split and launch the packaged child launcher with a non-secret handoff. The launcher revalidates Root evidence and discovers the registered local service. The Child validates the target, connects to that service, and uses the public router to navigate to the existing session. It does not pass `--session`, create a session, or fall back to the retired server-plugin attach route. Completion is accepted only after Root correlation and fresh Child evidence.

## Ownership and mutation boundary

Herdr mutations are serialized and pass through the owner-generation and pane-identity guard. Operations are revalidated around each call. Herdr does not provide an atomic operation-time identity precondition, so an unknown mutation result is not blindly retried; unresolved panes remain quarantined and count against capacity. The current layout contract allows guarded split/run/close only; resize is denied. A Recovery Marker is retained when shutdown cannot authoritatively establish that no managed pane remains.

OpenCode reads use the public TUI client for server/session identity and routing; the plugin is not intended to create, delete, interrupt, prompt, or update OpenCode sessions. Candidate A currently places service credentials in the passive Child TUI startup environment. Dummy values remained visible in Linux `/proc/<pid>/environ` after live-environment scrubbing, and a historical OpenCode log canary match remains unresolved. This blocks technical verification; the credential path is not a production-safe boundary.

## Scope and status

The intended profile is Linux, same host, same OS user, and a registered local OpenCode service. On a shared service, multiple TUI instances may receive events from multiple roots, so ancestry and owner checks are essential; formal shared-root host acceptance remains incomplete. Remote, standalone, unauthenticated, cross-user, and other-platform deployments are unsupported.

The supported lifecycle design covers activity-triggered child panes, bounded capacity, idle close, same-session reopen, deletion tombstones, passive child viewers, and guarded cleanup. These code paths have fixture/unit coverage and partial isolated runtime observations, but fixture overrides are not product verification. AC-01–AC-13 statuses and the host-testing boundary are recorded in the existing acceptance record.
