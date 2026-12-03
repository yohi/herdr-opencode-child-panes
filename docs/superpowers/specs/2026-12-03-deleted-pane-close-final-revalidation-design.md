# Deleted Pane Close — Final Route Revalidation

## Intent

Prevent deletion cleanup from closing a pane after its child TUI has routed to
another session, while allowing cleanup when the child has already observed the
session deletion before the Root confirms it.

## Approaches

- **Chosen — keep route-only heartbeats and revalidate in the Guard:** Continue
  publishing route hints after child-session evidence becomes unavailable, then
  check the route again at the Guard's final pre-dispatch boundary. This covers
  both heartbeat ordering and route changes during earlier Guard checks.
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
- Do not claim atomicity: a small race remains between the final route
  observation and the external Herdr close dispatch.
- Do not modify the existing untracked design and plan files.

## Design

Keep child status heartbeats running after an observation failure while a
route-only status can still be persisted and a session remains routed. Stop on a
cleared route or failed status write. Verify deletion independently through the
Root session API. Pass a final route validator into rollback close and run it
after the Guard's asynchronous pane checks, immediately before dispatch; the
validator also rechecks owner validity and reads the latest unexpired route
status. Retire the launch and release capacity only after the guarded close is
confirmed.

Add deterministic tests for continued route-only pulses after active evidence
disappears, and for a route change while Guard validation is in flight. If the
latest route cannot be read or does not match the deleted session, fail closed.
