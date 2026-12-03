# Deleted Pane Close — Final Route Revalidation

## Intent

Prevent deletion cleanup from closing a pane after its child TUI has routed to
another session, while allowing cleanup when the child has already observed the
session deletion before the Root confirms it.

## Approaches

- **Chosen — keep route-only heartbeats and require a fresh Guard-boundary
  pulse:** Continue publishing route hints after child-session evidence becomes
  unavailable, then require a route hint newer than the Guard's asynchronous
  pane checks at its final pre-dispatch boundary. This covers route changes
  during those checks even if the child has not yet published its next periodic
  heartbeat.
- **Disable automatic deletion close:** Safest without further route evidence,
  but retains pane capacity even when the current route can be verified.
- **Atomic conditional close:** Strongest guarantee, but the current TUI route
  observation and Herdr close APIs do not expose a shared atomic precondition.

## Constraints and Non-goals

- Preserve the existing rollback split proof and Guard checks.
- Preserve the Guard's stop/acceptance fence even if the final route validator
  is still pending when shutdown begins.
- If the current route is unknown or mismatched, do not close the pane or
  release its capacity.
- A route hint captured before final Guard validation is not sufficient, even
  while its short expiry window remains valid.
- The five-second route-read deadline bounds an in-flight read as well as
  polling; a matching result returned after that deadline cannot authorize close.
- Do not claim atomicity: a small race remains between the final route
  observation and the external Herdr close dispatch.
- Do not modify the existing untracked design and plan files.

## Design

Keep child status heartbeats running after an observation failure while a
route-only status can still be persisted and a session remains routed. Stop on a
cleared route or failed status write. Verify deletion independently through the
Root session API. Pass a final route validator into rollback close and run it
after the Guard's asynchronous pane checks, immediately before dispatch. The
validator must wait for a route pulse observed after it starts, recheck owner
validity, and accept only the deleted session's route; timeout, missing status,
or a different route rejects the close. The wait races pending route reads
against a monotonic deadline so a late matching response cannot bypass timeout.
Retire the launch and release capacity only after the guarded close is confirmed.

Add deterministic tests for continued route-only pulses after active evidence
disappears, a route change during Guard validation before the next heartbeat is
published, and the fail-closed timeout when no fresh pulse arrives. If a fresh
route cannot be read or does not match the deleted session, fail closed. Also
verify that a matching route read resolving after the timeout cannot authorize
close.
