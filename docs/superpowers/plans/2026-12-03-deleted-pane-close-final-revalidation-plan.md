# Deleted Pane Close Final Revalidation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep deleted-session cleanup from using a stopped or stale route heartbeat, and revalidate the route at the Guard's final pre-dispatch boundary.

**Architecture:** A passive child continues publishing route-only status after active child evidence fails. The deletion close path supplies a final route validator to rollback close; the Guard runs it after asynchronous pane checks and immediately before dispatch. Unknown or mismatched route evidence rejects the close and retains pane capacity.

**Tech Stack:** TypeScript ESM, Vitest, OpenCode 2.3.2 client, Herdr guarded mutations.

**Spec:** `docs/superpowers/specs/2026-12-03-deleted-pane-close-final-revalidation-design.md`

## Global Constraints

- Preserve the existing rollback split proof, owner-generation validation, pane identity checks, and mutation classification.
- Never close or release capacity when the route is unknown or differs from the deleted session.
- Keep route status non-authoritative for normal child evidence; it is only a deletion-close veto.
- A route pulse from before the Guard's final asynchronous pane validation cannot authorize close, even if it has not expired.
- Acknowledge that route observation and Herdr close are not atomic; place the last check at the dispatch boundary.
- Do not modify or stage the four pre-existing untracked design/plan files.

## Review Focus

- Child status heartbeat fails before Root confirms deletion: route-only updates must continue and allow a later verified close.
- Route changes while Guard pane checks are pending: the final validator must reject before any close mutation.
- The child moves after its last route pulse: the final validator must wait for a newer pulse, then reject if it reports another session.
- Missing, expired, failed, or late-returning route status: cleanup must fail closed and retain capacity.
- Existing startup rollback and normal idle close: remain unaffected by the optional rollback validator.
- Child TUI disposal during an in-flight status pulse: disposal must still stop the timer and await the pulse.

---

### Task 1: Keep route-only status pulses alive

**Files:**
- Modify: `src/passive-existing.ts:235-318`
- Modify: `src/tui-plugin.ts:326-352`
- Test: `test/tui-plugin.test.ts`

**Interfaces:**
- Consumes: `publishChildStatusOutcome(result, statusInput, channel.writeStatus)`
- Produces: the status interval continues for active and route-only publications, stopping when the route is cleared or storage writes fail.

- [x] **Step 1: Write the failing integration test**

Add `continues publishing route hints after child-session evidence disappears`. Confirm the launch and active child evidence, delete the child session, wait for two route-only pulses, then assert Root can read the pulse after an observation cutoff.

- [x] **Step 2: Run the test to verify it fails**

Run: `npm run test -- test/tui-plugin.test.ts -t "continues publishing route hints after child-session evidence disappears"`
Expected: FAIL because the passive heartbeat clears its interval after the first route-only publication.

- [x] **Step 3: Keep the status interval active after unsuccessful publications**

Distinguish active status, route-only status, cleared status, and failed writes. Keep the interval for active and route-only outcomes; stop it when the route is cleared or status storage fails. Preserve disposal behavior.

- [x] **Step 4: Run the test to verify it passes**

Run: `npm run test -- test/tui-plugin.test.ts -t "continues publishing route hints after child-session evidence disappears"`
Expected: PASS; Root observes both route hints.

### Task 2: Revalidate route inside guarded rollback close

**Files:**
- Modify: `src/guarded-herdr-client.ts`
- Modify: `src/native-management.ts`
- Modify: `test/native-management.test.ts`
- Modify: `test/guarded-herdr-target.test.ts`

**Interfaces:**
- Extend `executeRollbackClose(input, split, beforeDispatch?)`, where `beforeDispatch?: () => Promise<boolean>`.
- A false or throwing validator returns a known rejection without dispatching the mutation.
- Recheck synchronous Guard stopping/acceptance and rollback proof immediately after the validator resolves.
- `closeDeletedPane` supplies a validator that checks owner validity and reads the latest unexpired route status after Guard pane checks; it accepts only `sessionId`.

- [x] **Step 1: Add the failing route-change-during-Guard test**

Add `does not close a deleted pane when its route changes during Guard validation`. Suspend the Guard's actual pane lookup after the initial deletion route check, switch the child route to `child-b`, wait for the route heartbeat to publish while the read is pending, then release the lookup. Assert no close mutation, pane retained, and capacity still reserved. Restore the deleted route and retry to prove the known rejection did not quarantine the Guard. Also test that shutdown during a suspended final validator rejects without dispatch.

- [x] **Step 2: Run the test to verify it fails**

Run: `npm run test -- test/native-management.test.ts -t "does not close a deleted pane when its route changes during Guard validation"`
Expected: FAIL because the current rollback proof validates pane identity but has no route validator at dispatch.

- [x] **Step 3: Add the optional rollback pre-dispatch validator**

Capture the optional callback in the in-process rollback proof. Invoke it after asynchronous pane and owner checks and immediately before `deps.client.mutate`. If it returns false or throws, mark the no-dispatch outcome settled and return a rejection; do not quarantine the Guard for a known non-dispatch.

Add a Guard test that starts shutdown while the validator is suspended; it must reject without dispatching close.

- [x] **Step 4: Pass the latest route check from deletion cleanup**

Pass a callback from `closeDeletedPane` that checks owner validity, then reads the latest route status and requires the deleted `sessionId`. Keep the Root launch active during Guard validation; call `runtime.retire(paneId)` only after the guarded close is confirmed applied.

- [x] **Step 5: Run focused tests**

Run: `npm run test -- test/native-management.test.ts test/guarded-herdr-target.test.ts`
Expected: PASS, including normal deletion cleanup, failed-attach rollback, and the route-change race test. Re-run after subsequent verification.

### Task 3: Require a route pulse after Guard validation

**Files:**
- Modify: `src/native-management.ts:232-261`
- Test: `test/native-management.test.ts`

**Interfaces:**
- Consumes: `RootRuntime.childRouteSessionId(paneId, observedAfter?)` and the existing bounded `waitForChildRouteSessionId`.
- Produces: the rollback validator first validates the owner, captures a cutoff only after Guard pane checks have completed, then waits up to `OPEN_CODE_READ_TIMEOUT_MS` for a route pulse newer than that cutoff. Unknown, expired, timed-out, or mismatched status returns `false`; matching status is accepted only if the owner still validates.

- [x] **Step 1: Add regressions for stale, missing, and late post-validation pulses**

Strengthen `does not close a deleted pane when its route changes during Guard validation`: block the actual Guard pane lookup and the next status write, switch the child's route while both are pending, then release the pane lookup before the status write. Assert the final route read requires a cutoff newer than the Guard validation, and that a fresh route pulse reporting `child-b` rejects close while retaining the pane and capacity.

Add `retains a deleted pane when its final route read resolves after the timeout`: allow the initial post-deletion route check, then hold the final route read past the deadline and return the matching session. Assert the late matching result cannot authorize close and capacity remains reserved.

- [x] **Step 2: Run the regressions and verify they fail**

Run: `npm run test -- test/native-management.test.ts -t "deleted pane.*Guard validation|final route read resolves after the timeout"`
Expected: FAIL because the route-change case can close using a still-unexpired pre-move pulse, and a final read that resolves with a matching session after the deadline is currently accepted.

- [x] **Step 3: Require a post-validation route pulse**

In `closeDeletedPane`, make the final rollback validator call `waitForChildRouteSessionId(paneId, observedAfter)` with a cutoff captured after the Guard's asynchronous pane checks. Recheck owner validity after the fresh route read. Bound both polling and each in-flight route read by the existing five-second timeout; a matching result that resolves after the deadline must fail closed.

- [x] **Step 4: Run the focused regressions**

Run: `npm run test -- test/native-management.test.ts test/guarded-herdr-target.test.ts`
Expected: PASS, including normal deleted-pane close, no close on route mismatch or timeout, pane capacity retained, and retry behavior unchanged.

### Task 4: Verify and push

- [x] Run `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`, and `git diff --check`.
- [x] Run full lint, typecheck, test, build, and `git diff --check` gates.
- [x] Stage only the implementation, test, and updated plan/spec files; leave the four pre-existing untracked documents unstaged.
- [x] Commit with a Japanese Conventional Commit message and push `feature/opencode-v2.3.2-credential-transport`.
