# Specification: herdr-opencode-child-panes

This document is the canonical technical specification for `herdr-opencode-child-panes`. It defines scope, architecture, module responsibilities, state transitions, lifecycle semantics, capacity behavior, failure handling, security guarantees, compatibility commitments, and acceptance invariants. For a human-readable introduction to the architecture and control flow, see [docs/architecture.md](docs/architecture.md). For the complete configuration reference, see [docs/configuration.md](docs/configuration.md).

> **Current V2 contract:** The V2 product entry is the Native TUI export (`./tui`) for the fixed OpenCode 2.3.2 / Herdr 0.9.4 profile. The former server-plugin entry is retired. Candidate A adoption is Owner-approved and the catalog records it `VERIFIED` with `defaultEnabled: false` (2026-12-06 Child-flow evidence, see the feasibility evidence log's current-state section); management additionally requires explicit opt-in and matching runtime authentication evidence, and formal host acceptance remains incomplete, so production activation and release stay on HOLD. The legacy command/event details below are superseded wherever they differ from those documents; shared lifecycle invariants remain applicable.

## 1. Scope and non-goals

### In scope

- Detecting accepted child sessions of an OpenCode root session from the public Native TUI event API.
- Managing Herdr panes through the owner-fenced Native TUI adapter after explicit opt-in and verified authentication.
- Attaching only to existing child sessions through the packaged passive launcher and public router; never use a missing-session-capable `--session` fallback.
- Managing pane lifecycle: activity-triggered creation, idle timeout, deletion, guarded close, and reopen of the same existing session.
- Enforcing a configurable maximum number of child panes.
- Preventing plugin failures or unknown operation outcomes from affecting unrelated panes or sessions.
- Keeping credentials out of Herdr commands, argv, URLs, logs, and newly persisted data; a credential-carrying Child spawn requires a verified executable target and denies unverified targets fail-closed.

### Non-goals

- This plugin is not a window manager. It does not expose arbitrary layout direction policies.
- It does not create, delete, interrupt, prompt, or update OpenCode sessions.
- It does not persist timers across OpenCode restarts.
- It does not install or configure Herdr itself.
- It does not use the retired server-plugin entry for pane management or change the V1 support branch.

## 2. High-level architecture reference

The Native TUI plugin runs inside the Herdr pane hosting an OpenCode root session. It consumes public TUI events and read-only session/server observations, then routes all Herdr mutations through the owner-generation guard and serialized orchestrator. A split starts the packaged launcher with a non-secret handoff; the passive Child TUI independently validates and navigates to the existing session using its public router.

```text
Root TUI events / public reads → ownership + activity gates → child-session registry
                                                            ↓
Herdr ← guarded client ← serialized orchestrator → Root evidence / packaged launcher
                                                      ↓
                                         passive Child TUI → existing-session router
```

The legacy `setupV2` server entry is retired and cannot mutate Herdr. Public OpenCode client/router APIs are used for read-only identity checks and existing-session navigation. Herdr split/run/resize/close operations pass through the guarded client; resize requires a fresh, dedicated right-column layout proof (B05), with the entire tab conservatively treated as affected. Herdr's operation-time identity checks are non-atomic, so the implementation revalidates before/after operations and quarantines unknown outcomes without blind retry.

## 3. Module responsibilities

| Module | Responsibility |
| --- | --- |
| `src/tui.ts` / `src/tui-plugin.ts` | Native TUI entry, opt-in/profile gate, root/passive lifecycle and cleanup. |
| `src/index.ts` / `src/v2-plugin.ts` | Retired server-plugin entry; warning only and no Herdr management. |
| `src/config.ts` | Parses environment variables into typed configuration. Invalid values fall back to defaults. |
| `src/child-session.ts` / `src/child-session-registry.ts` | Child-session state machine, registry, transition rules, close metadata, and timers. |
| `src/root-session-resolver.ts` | Resolves the root session hosted by the current Herdr pane. |
| `src/ownership-resolver.ts` | Determines whether a created session is an owned child or a tracked descendant. |
| `src/v2-events.ts` | Normalizes public OpenCode 2.3.2 TUI event envelopes; unknown shapes are ignored. |
| `src/root-evidence.ts` / `src/passive-attach.ts` | Issue/validate non-secret Root launch evidence and existing-session Child handoff. |
| `src/passive-launcher.ts` / `src/passive-launcher-core.ts` | Discover the registered local service, verify the fixed server, and launch a passive Child TUI. |
| `src/child-executable.ts` | Select and verify the credential-carrying Child spawn target from the authenticated service's kernel-attested image; re-bind after spawn. |
| `src/guarded-herdr-client.ts` / `src/native-management.ts` | Enforce owner/pane evidence and result classification for Herdr mutations; reject unproven operations. |
| `src/pane-orchestrator.ts` / `src/child-session-registry.ts` | Activity-triggered lifecycle, idle/reopen/delete behavior, and owner-generation capacity ledger. |
| `src/async-queue.ts` | Serializes lifecycle operations and guarded mutations. |

## 4. State machine and transitions

The lifecycle model below describes shared state-machine behavior. V2 event names are limited to the public event family listed in §9; raw busy status and unknown event shapes do not create panes.

A child session managed by the plugin occupies exactly one of the following states at any time.

| State | Meaning |
| --- | --- |
| `waiting_activity` | Session was created under the caller pane's root session. No pane has been created yet. |
| `spawning` | A split/attach attempt is claimed for this child session. |
| `attached` | Pane was created and the Root accepted correlated Child completion plus fresh Child evidence for the existing session. |
| `idle_pending` | Idle event received; close timer is running. Active status cancels the timer and returns the session to `attached`. |
| `closing` | The existing pane is being removed or lifecycle termination is being finalized. |
| `reopenable` | The pane was successfully removed after the idle timeout; the same child session can be visualized again. |
| `closed` | `session.deleted` was received; visualization is permanently terminated. |
| `ignored` | Session will not be visualized, e.g. because the capacity limit was reached. |
| `failed` | Pane creation, attach, or close failed. Visualization is lost; the child session itself is unaffected. |

### Legal transitions

- `waiting_activity` → `spawning`, `closing`, `ignored`, `failed`.
- `spawning` → `attached`, `closing`, `failed`.
- `attached` → `idle_pending`, `closing`, `failed`.
- `idle_pending` → `attached`, `closing`, `failed`.
- `closing` → `reopenable`, `closed`, `failed`.
- `reopenable` → `spawning`, `closing`.
- `closed` → (none).
- `ignored` → (none).
- `failed` → (none).

### Operational transitions

- `session.created` and ownership resolves to caller root → `waiting_activity`.
- `session.deleted` while ownership resolution is pending → record pre-registration tombstone; discard pending work; session will never register or visualize.
- First meaningful V2 activity from the supported public event family → `spawning` → guarded split and passive existing-session navigation → `attached` only after correlated Root confirmation and fresh Child evidence.
- Idle signal while `spawning` → record deferred idle cleanup (`idleDuringSpawn`).
- Active status while `spawning` with deferred cleanup pending → clear deferred cleanup.
- A supported V2 activity event normalizes to active status while `spawning` and clears deferred idle cleanup.
- A normalized `session.status: idle` or `session.idle` event while `attached` → `idle_pending`.
- Active status while `idle_pending` → clear timer and transition to `attached`.
- A supported V2 activity event normalizes to active status while `idle_pending` and cancels the idle timer.
- Idle grace period elapses → close pane → `closing` → `reopenable`.
- `session.deleted` → close pane immediately (via the serialized queue) → `closed`.
- Work while `closing` with `closeReason = idle` → record `reopenRequested`; on successful close the session moves to `reopenable` and immediately attempts one reopen spawn.
- A later idle signal while `closing` with `closeReason = idle` → clear `reopenRequested`; successful close ends in `reopenable` with no immediate reopen.
- `session.deleted` while `closing(idle)` → promote to `closing(deleted)`; successful close ends in terminal `closed`.
- Work while `closing(deleted)` is ignored.
- Close fails after bounded retries → `failed` with reason `close_failed`.
- Capacity limit reached at initial spawn time → `ignored` with reason `capacity_limit`.
- Reopen attempt when capacity is full → remains `reopenable`; a later work signal retries when capacity is available.
- Split failure → `failed`. Attach failure → attempt guarded rollback of only the pane proven by that split; if close cannot be confirmed, retain the pane and its capacity slot, then fail closed.
- `reopenable` plus `session.deleted` → `closing` → `closed`.

### Signal categorization and work dispatch

The Native TUI adapter validates the public event envelope and maps supported V2 events to the orchestrator's internal event shape:

- **Activity**: `session.execution.started`, `session.step.started`, `session.text.started`, `session.reasoning.started`, or `session.tool.called`, with a valid session ID in the documented payload. Each maps to internal `session.status: busy`.
- **Idle signals**: V2.3.2 `session.execution.succeeded`, `session.execution.failed`, and `session.execution.interrupted` with user/superseded/inactivity reason, normalized to idle; legacy `session.status` idle and `session.idle` remain supported. Shutdown interruption is not a normal close signal.
- **Deletion signal**: `session.deleted`.
- Raw `session.status` values such as `busy`, undocumented event envelopes and missing IDs are ignored. `session.created` additionally requires a matching directory when the Root directory is supplied; subsequent signals do not establish ownership and are handled against the orchestrator's ownership and lifecycle state.

#### Work signal decision table

| Current state | Supported V2 activity (`busy`) |
| --- | --- |
| `waiting_activity` | Attempt initial spawn (`kind = "initial"`) |
| `spawning` | Preserve current spawn and clear `idleDuringSpawn` |
| `attached` | No-op |
| `idle_pending` | Cancel idle timer and transition to `attached` |
| `closing` (`closeReason === "idle"`) | Record `reopenRequested = true` |
| `closing` (`closeReason === "deleted"`) | Ignored |
| `reopenable` | Attempt reopen spawn (`kind = "reopen"`) |
| `closed`, `ignored`, `failed` | Ignored |

### Data model and close metadata

Each registered child session in `ChildSessionRegistry` maintains:

```ts
export type ChildSessionCloseReason = "idle" | "deleted";

export interface ChildSession {
  readonly sessionId: string;
  readonly parentId: string;
  readonly state: ChildSessionState;
  readonly paneId?: string;
  readonly closeReason?: ChildSessionCloseReason;
  readonly reopenRequested: boolean;
  readonly failureReason?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}
```

- `closeReason`: Records the intent when entering `closing`. Set to `"idle"` by idle grace expiration; set or promoted to `"deleted"` by `session.deleted`. Cleared upon transition to `reopenable` or `closed`.
- `reopenRequested`: Tracks whether work arrived while `closing(idle)`. Updated by last-signal-wins between work (`true`) and idle (`false`). Reset to `false` when entering `closing`, promoted to `deleted`, or when metadata is cleared.
- `paneId`: Defined only while a live pane is attached or in the process of closing. Cleared (`undefined`) when close finishes; a `reopenable` session owns no live pane.

The orchestrator also maintains transient in-memory state for unregistered sessions:
- `ownershipPending: Set<string>`: Sessions whose root-session ownership resolution is currently in flight.
- `pendingSpawnRequests: Set<string>`: Work requests received before ownership resolution finishes.
- `deletedBeforeRegistration: Set<string>`: Tombstones for sessions deleted while ownership resolution was pending. Persists until `dispose()`.

## 5. Lifecycle semantics

### Detection

On `session.created`, the plugin asynchronously resolves the parent to the caller pane's root session. Only sessions owned by or descending from that root are tracked. While resolution is in flight, the session is tracked in transient ownership-pending state. If `session.deleted` arrives while ownership resolution is pending, a tombstone is recorded so completion will never register the session or replay pending work.

### Pane creation

- The first tracked child stays in `waiting_activity` until the first real activity event.
- On first activity, the caller pane (`HERDR_PANE_ID`) is split to the right with `--no-focus` at a `2/3` ratio, producing a main:right-column layout of 2:1. Main focus is preserved.
- The new pane runs the packaged launcher with a non-secret handoff; the passive Child TUI uses `--server` without `--session`, validates the existing target, and navigates through the public router.
- Subsequent children split the bottom pane of the right column downward at `1/2`. The Native adapter re-reads the actual tab geometry after attach and confirmed close, including rollback. It corrects the right-deep vertical split ratios toward equal shares, top-down, with a bounded number of guarded operations. Every leaf must be the Root or an owned child whose identity is revalidated by the guard before and after resize; unknown, foreign, zoomed, too-small or incompatible geometry skips resize. Equal terminal-cell heights are approximate; live AC-02 acceptance remains separate.
- `HERDR_CHILD_PANES_DIRECTION` is parsed for compatibility but does not affect this fixed layout.

### Idle

- A normalized execution-terminal or legacy idle signal transitions an `attached` session to `idle_pending` and starts the close timer (`HERDR_CHILD_PANES_IDLE_MS`).
- If an idle signal arrives while a session is still `spawning`, deferred idle cleanup is recorded (`idleDuringSpawn`). A supported V2 activity event normalizes to active status and cancels this deferred cleanup; upon attach completion, the session enters `attached`.
- Active status during `idle_pending` cancels the timer and returns the session to `attached`. The same pane remains attached; a second pane is not created.
- A supported V2 activity event during `idle_pending` normalizes to active status, cancels the close timer, and keeps the current pane attached.
- If the grace period expires, the pane is closed and the session moves to `reopenable`, not `closed`. The OpenCode child session itself continues running; only the managed pane is removed.

### Reopen after idle close

- While the session is `reopenable`, a work signal enqueues a new guarded split and passive navigation to the same existing `sessionId`; the launcher never falls back to creating a missing session.
- If work arrives while an idle close is currently in flight (`closing` with `closeReason = idle`), `reopenRequested` demand is set to `true`. A later idle signal during the close resets `reopenRequested` back to `false` (last-signal-wins).
- When the old pane close completes inside `AsyncQueue`, the close task clears `paneId`, transitions to `reopenable`, and (when `reopenRequested` was latched and capacity allows) synchronously claims `spawning` and enqueues the successor guarded split and passive navigation onto `AsyncQueue` without awaiting it (`void enqueueSpawn`). This non-awaiting handoff prevents FIFO promise-tail self-deadlock while ensuring Herdr mutations remain strictly serialized.
- A reopened session follows the same fixed right-column split policy and is treated as a newly added visible child. The old pane ID is removed from the capacity ledger after confirmed close; former pane position is not restored, and a fresh guarded rebalance is attempted after confirmed close and attach.
- The number of reopen cycles for a child session is unbounded until `session.deleted` or unrecoverable failure; every launch still validates and navigates to the same existing session.

### Deletion

- `session.deleted` permanently terminates visualization:
  - Every registered session, including `waiting_activity` and `reopenable`, first transitions to `closing`. If it has a managed pane, that pane is closed through the serialized mutation queue before the session transitions to terminal `closed`. If no pane is managed and no spawn is in progress, the session transitions from `closing` to `closed` without touching Herdr. If a spawn is in progress, its queued operation observes `closing` and closes any pane it created before finalizing the session. A pane-close failure after retries transitions the session to `failed` as specified below.
  - If `session.deleted` arrives while an idle close is in flight (`closing(idle)`), close intent is promoted to `closeReason = deleted` and `reopenRequested` is cleared; completion transitions to terminal `closed` instead of `reopenable`.
  - If `session.deleted` arrives while ownership resolution is pending, pending work is deleted and a durable pre-registration tombstone is recorded. When ownership resolution finishes, registration and spawn replay are skipped. Subsequent work signals and duplicate `session.created` events for that `sessionId` are ignored until orchestrator disposal.
- Close failures are retried with backoff. After exhausting retries, the session moves to `failed` with reason `close_failed`.

## 6. Capacity semantics

- The number of concurrently managed child panes is capped by `HERDR_CHILD_PANES_MAX` (default `4`).
- A creation request that would exceed the cap transitions the session to `ignored` with reason `capacity_limit`. The child session itself is unaffected; only visualization is skipped.
- A reopen attempt that would exceed the cap leaves the session in `reopenable`; it does not set `failureReason` and does not transition to `ignored`. A later work signal retries when capacity is available.
- Capacity is counted by one owner-generation registry ledger shared by the orchestrator and guarded adapter. It includes spawn reservations, every pane returned by a split (including attach-in-progress and isolated panes), panes whose close is unconfirmed, and split operations with unknown outcomes.
- A spawn reservation becomes a pane slot as soon as a split returns a pane ID. Only a confirmed Herdr close releases that pane slot. A failed attach or close does not release capacity merely because its child session becomes terminal or loses `paneId`.
- A `reopenable` session owns no pane after confirmed close and therefore contributes zero capacity; its next spawn reserves a new slot.
- Creation and close operations are serialized through the internal queue, and reservations are claimed synchronously before enqueueing, so concurrent events cannot overshoot the limit.

## 7. Failure and degradation semantics

- Split failure: the session moves to `failed`. The child session continues running; only visualization is lost.
- Attach failure: the just-split pane is closed when the guarded close can be confirmed, then the session moves to `failed`. If the close cannot be confirmed, the pane remains untouched and continues to occupy capacity.
- Close failure: retried with bounded backoff. After retries are exhausted, the session moves to `failed` with reason `close_failed`; the pane continues to occupy capacity. No reopen is attempted.
- Unknown split outcome: the guard remains quarantined and an unresolved capacity slot is retained for the rest of that owner generation.
- Owner-generation handoff: when shutdown cannot provide authoritative evidence that no panes remain, the existing Recovery Marker is retained. A later generation is denied rather than taking over with an unresolved pane. This remains fail-closed after normal disposal and does not use a cross-generation pane database.
- Reopen capacity pressure: the session remains `reopenable`; a later work signal retries when capacity is available.
- Queue unavailability during reopen handoff: if the queue is disposed before the successor spawn begins, the reservation is released and the session transitions to `failed` with reason `spawn_failed`.
- A Herdr adapter error is contained in the Native TUI plugin lifecycle and cannot authorize a blind retry or an unrelated-pane mutation.
- The plugin only closes panes it created. The caller pane (`HERDR_PANE_ID`) is never closed.
- Children of an `ignored` or `failed` parent are not visualized. Failures do not cascade to orphan panes.

## 8. Security guarantees

- The retired server-plugin entry performs no Herdr mutation. Native pane mutations pass through the owner-generation guard and serialized orchestrator; an unknown result is quarantined rather than blindly retried.
- Herdr startup commands contain a non-secret handoff; credentials are not placed in Herdr argv, a URL, or a shell command.
- Candidate A places the registered service credential in the passive Child TUI startup environment. The 2026-12-06 RV-05 observation directly found the authorized injected value still present in the Child's Linux `/proc/<pid>/environ` after scrubbing; this is the kernel-visible exec-time environment, not evidence that a later subprocess inherited the value. The earlier same-day interpretation that Bun-runtime scrubbing left no such residue may reflect a measurement error and is superseded by the RV-05 observation. Deleting from `process.env` suppresses inheritance into future subprocesses but does not rewrite `/proc/<pid>/environ` or erase process memory. The unrelated historical OpenCode log canary remains accepted with limitations (R-04). The catalog profile is `VERIFIED` with `defaultEnabled: false`; R-01–R-04 Owner risk acceptances remain in force, and formal host acceptance still bounds production use.
- The credential-carrying Child spawn target is the kernel-attested executable image (`/proc/<pid>/exe`) of the already authenticated service process, re-checked before any credential is placed into the Child environment by a credential-free version probe against the verified service version, and re-bound after spawn with mismatch treated as fatal. The launcher acquires the credential together with the service discovery it needs to establish that identity; the Child environment that carries it is constructed only after the executable target verification succeeds. PATH candidates, wrappers, interpreter indirection, and unverified fallbacks never receive the credential; when a trusted target cannot be established, the Child launch is denied fail-closed. The verification-to-spawn window is not an OS-level executable integrity guarantee and remains documented residual risk.
- Root ownership and the Root-evidence-to-launcher interval are not an atomic cross-process guarantee. B01's accepted non-atomic Herdr-operation boundary holds; the launcher window (R-03) is conditionally accepted by the Owner bounded by the launch TTL, one-use consumption and revalidation, with earlier deferrals kept as history in the evidence log.
- OpenCode session reads and routing use public TUI APIs. The plugin is not intended to create, delete, interrupt, prompt, or update OpenCode sessions; formal before/after host inventory remains part of blocked acceptance.
- The plugin may only mutate panes proven by the current Herdr owner and generation. Same-host / same-OS-user access to process memory and `/proc` remains outside the security guarantee.

## 9. Compatibility guarantees

- Node.js `20.8.0` or later is required at runtime and in CI.
- The V2 evaluation target is OpenCode `2.3.2`, `@opencode/plugin` and `@opencode/client` `2.3.2`, and Herdr `0.9.4` / protocol `22` on Linux, same host and same OS user. No broad OpenCode `2.1.4+` or later-version compatibility is claimed.
- V1 maintenance remains on the separate `support/v1.x` branch; this V2 package does not replace or redefine that support policy.
- The Native TUI event normalizer accepts `session.created`, `session.deleted`, idle `session.status`, `session.idle`, supported `session.execution.succeeded/failed/interrupted` terminal events, `session.execution.started`, `session.step.started`, `session.text.started`, `session.reasoning.started`, and `session.tool.called` only when required payload identity is present. `session.created` additionally requires the Root directory match; subsequent signals are subject to ownership and lifecycle gates, rather than a per-event directory check.
- The package uses the public Native TUI plugin definition and public client/router interfaces. Registry installation through `opencode plugin add` has not been verified; P01 loader evidence is scoped to a local-directory plugin on OpenCode `2.3.2`.
- No separate OMO compatibility claim is made; host-level background-agent, shell, and compaction scenarios remain in the AC-10 acceptance matrix.

## 10. Acceptance criteria / invariants

- The Root initializes only when Herdr supplies `HERDR_ENV`, `HERDR_PANE_ID`, and `HERDR_SOCKET_PATH`, and `HERDR_CHILD_PANES` is not explicitly disabled. `HERDR_SESSION` identifies a named session; only when it is unset is it normalized internally to `default`. An explicitly empty or whitespace-padded value is rejected, and the environment variable itself is never generated or changed. The passive Child also requires workspace and tab identity.
- Pane management remains disabled unless an explicitly selected catalog profile is both `VERIFIED` and `APPROVED` and runtime authentication evidence matches; Candidate A now satisfies the catalog (`VERIFIED`/`APPROVED`) but ships `defaultEnabled: false`, so it starts only under explicit opt-in.
- Every tracked child session is in exactly one state at a time.
- A pane is created only after a supported V2 activity event for a tracked child session; raw busy status alone never creates a pane.
- The caller pane always keeps focus during child-pane creation.
- Only guarded right/down split directions are used; resize is restricted to proven managed right-column geometry (B05).
- The caller pane is never closed by the plugin.
- Invalid configuration values fall back to documented defaults without throwing.
- Capacity is never exceeded because one shared ledger accounts for reservations, created panes, isolated panes, and unconfirmed close outcomes while creation and close operations are serialized.
- A Herdr adapter error does not authorize unguarded cleanup or blind retry.
- Credentials are not passed through Herdr argv, URL, or shell command; complete process/log non-exposure is not guaranteed, and the residual credential risks stay bounded by the R-01–R-04 acceptances with the verified-but-default-disabled profile and the verified executable requirement limiting exposure to explicit opt-in.
- One managed child session owns at most one managed pane at any time.
- A session cannot be reopened after it has reached terminal `closed`.
- A session is not split before the old pane close settles; successor reopen is serialized behind the close through the same `AsyncQueue`.
- A queue task never awaits another task enqueued on the same `AsyncQueue`.
- No duplicate pane is created for the same `sessionId`: the synchronous `spawning` or `reopenable → spawning` transition is the idempotency gate.
- `session.deleted` received while ownership resolution is pending prevents registration and any later resurrection for that `sessionId`.
- Reopen count is unbounded across repeated idle-close and reopen cycles until `session.deleted` or unrecoverable failure.
