# Native Management Route Pulse Test Synchronization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the fixed-delay race from the regression test for retaining pane capacity when a deleted child cannot be attributed.

**Architecture:** Extend the existing `world()` test fixture to expose published child route pulses. Update the regression test to wait for the `child-b` pulse before emitting `session.deleted`; leave production code unchanged.

**Tech Stack:** TypeScript, Vitest

**Spec:** `docs/superpowers/specs/2026-12-06-native-management-route-pulse-test-design.md`

## Global Constraints

- Do not change production deletion behavior.
- Keep the existing pane capacity, split, run, close, and pane-presence assertions.
- Replace timing assumptions with an observable-state wait.

## Review Focus

- Route changes but no updated pulse is published: the test must not emit deletion until it has observed `child-b`.
- Unattributable deletion regresses capacity handling: existing assertions must continue to reject another split and close.
- Route pulse has an unexpected value: the wait should time out/fail instead of silently proceeding.

---

### Task 1: Synchronize the deleted-child capacity test with its route pulse

**Files:**
- Modify: `test/native-management.test.ts`

**Interfaces:**
- Consumes: existing `world()` fixture, `childViews`, and route status writes.
- Produces: a fixture accessor for published route session IDs; the regression test waits for `child-b` before deleting `child`.

- [x] **Step 1: Expose published route session IDs from `world()`**

Record non-empty `routeSessionId` values when the fixture updates its `-status` storage slot, and return a read-only accessor from `world()`.

- [x] **Step 2: Replace the fixed delay with an observable-state wait**

In `retains pane capacity when a deleted child session cannot be attributed`, after `child.setRoute({ type: "session", sessionID: "child-b" })`, wait with `vi.waitFor` until the fixture reports `child-b`; remove the fixed `settle(100)` at that point. Keep the existing post-delete capacity assertions.

- [x] **Step 3: Run the affected test**

Run: `npx vitest run test/native-management.test.ts -t "retains pane capacity when a deleted child session cannot be attributed"`

Expected: PASS; deletion occurs only after the changed route pulse has been published.

- [x] **Step 4: Run the full unit-test suite**

Run: `npm run test`

Expected: all tests pass.
