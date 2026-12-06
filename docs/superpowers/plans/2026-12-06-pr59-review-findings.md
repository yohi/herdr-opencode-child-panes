# PR #59 Review Findings Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve the three valid CodeRabbit findings on PR #59 with minimal documentation and fail-closed behavior changes.

**Architecture:** Keep product architecture and Owner decisions unchanged. Replace machine-specific documentation paths, align security summaries with RV-05, and give post-spawn executable verification distinct outcomes for match, mismatch, exited, and unreadable.

**Tech Stack:** TypeScript, Vitest, Markdown.

**Spec:** `docs/superpowers/specs/2026-12-06-pr59-review-findings-design.md`

## Global Constraints

- Do not change the approved security policy, Owner decisions, or residual-risk acceptance.
- Preserve historical observations and measurements; adjust only their presentation where required.
- Do not resolve or reply to PR review threads.
- A child whose executable image cannot be verified while alive must be terminated.

## Review Focus

- Non-`ENOENT` `/proc/<pid>/exe` read errors must not be mistaken for process exit; test that these produce a fatal verification result.
- A genuine `ENOENT` must remain a non-fatal exited result; test explicitly.
- RV-05 documentation must not imply that scrub erased the kernel-visible exec-time environment; check all three affected summaries against the evidence.
- Machine-specific absolute paths must not remain in the corrected evidence passages; check all affected occurrences.
- A mismatch must retain existing termination behavior; preserve its current regression test.

---

### Task 1: Remove machine-specific absolute paths from the evidence record

**Files:**
- Modify: `docs/superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md`

**Interfaces:**
- Consumes: existing historical measurements and RV-01–RV-05 record.
- Produces: equivalent evidence prose using descriptive placeholders instead of host/container-specific absolute paths.

- [x] **Step 1: Identify all affected machine-specific path mentions**

Search the evidence record for `/tmp/herdr-child-diagnostic.jsonl`,
`/work/diag`, `/opt/v1-first`, and any other host-specific absolute path
introduced in the relevant findings. Distinguish these from intentional
technical paths such as `/proc/<pid>/exe`.

- [x] **Step 2: Replace only machine-specific path strings**

Use descriptive placeholders such as `<diagnostic-output>`,
`<diagnostic-workdir>`, and `<v1-first-path>`, preserving path roles,
relationships, observations, measurements, and conclusions.

- [x] **Step 3: Verify the edited evidence passages**

Run targeted searches for the old machine-specific paths and inspect the
affected sections. Expected: no listed host/container-specific path remains;
technical Linux paths and evidence details remain intact.

---

### Task 2: Align security summaries with RV-05

**Files:**
- Modify: `SPEC.md:228`
- Modify: `docs/architecture.md:21`
- Modify: `docs/migration-v2.md:32`

**Interfaces:**
- Consumes: evidence record RV-05 and the historical earlier observation.
- Produces: summaries that state the exec-time value remained in
  `/proc/<pid>/environ`, distinguish that from future subprocess inheritance,
  and qualify the earlier live-environment-scrubbing interpretation as
  potentially erroneous.

- [x] **Step 1: Omit a prose-presence test**

Human-facing prose has no behavior contract for a source-text assertion to
protect; manually compare each summary with RV-05 instead.

- [x] **Step 2: Update the three summaries**

State that RV-05 observed the authorized injected value remaining in the
kernel-visible exec-time environment after scrub; explain that deleting from
`process.env` suppresses inheritance into future subprocesses but does not
rewrite `/proc/<pid>/environ`; qualify the earlier interpretation as a
possible measurement error. Preserve R-01–R-04 dispositions and formal host
acceptance caveats.

- [x] **Step 3: Manually verify all three summaries**

Read the updated paragraphs in `SPEC.md`, `docs/architecture.md`, and
`docs/migration-v2.md` against the RV-05 evidence. Expected: each states the
exec-time residue, scopes `process.env` deletion to future subprocess
inheritance, and qualifies the earlier interpretation.

---

### Task 3: Fail closed when the spawned executable image is unreadable

**Files:**
- Modify: `src/child-executable.ts`
- Modify: `src/passive-launcher.ts`
- Test: `test/child-executable.test.ts`

**Interfaces:**
- Consumes: `verifySpawnedExecutable(child, expectedExecutable, deps?)`.
- Produces: `SpawnedExecutableCheck` with distinct `"match"`, `"mismatch"`,
  `"exited"`, and `"unverifiable"` outcomes; `readExecutableImage` returns a
  path or rejects, with `ENOENT` mapped to `"exited"` and other errors to
  `"unverifiable"`.

- [x] **Step 1: Write failing tests for `ENOENT` and other read failures**

Update the existing EXE-12 tests. Assert a reader result representing `ENOENT`
returns `"exited"`; assert a non-`ENOENT` read error returns `"unverifiable"`.
Retain the existing mismatch and match assertions.

- [x] **Step 2: Run the focused test to verify it fails**

Run `npm run test -- test/child-executable.test.ts`. Expected: the current
reader interface cannot distinguish `ENOENT` from other failures.

- [x] **Step 3: Implement typed image-read outcomes**

In `src/child-executable.ts`, let the spawned-image reader return a path or
reject. Map `ENOENT` to `"exited"` and all other read errors to
`"unverifiable"` while preserving match and mismatch semantics.

- [x] **Step 4: Terminate mismatch and unverifiable children**

In `src/passive-launcher.ts`, send `SIGKILL` and fail the launch for
`"mismatch"` and `"unverifiable"` results. Leave `"exited"` and `"match"`
behavior unchanged.

- [x] **Step 5: Run focused tests**

Run `npm run test -- test/child-executable.test.ts`. Expected: PASS, including
the new outcome distinction and existing real-process identity tests.

---

### Final verification and delivery

- [x] Run the full repository validation commands used by CI (`lint`,
  `typecheck`, `build`, and `test`).
- [x] Run `git diff --check`; inspect the complete diff and confirm no review
  thread was changed or resolved.
- [ ] Commit each review finding as a separate conventional commit.
- [ ] Push the current PR branch and report the commit and push result.
