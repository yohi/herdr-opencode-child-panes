import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as releaseApproval from "../scripts/release-approval.mjs";

const sourceScript = join(process.cwd(), "scripts", "release-approval.mjs");
const releaseWorkflow = readFileSync(".github/workflows/release-control.yml", "utf8");
const verifyReleaseArtifact = (
  releaseApproval as unknown as {
    verifyReleaseArtifact?: (
      artifactPath: string,
      acceptedSha256: string,
    ) => { allowed: boolean; actualSha256?: string; reason?: string };
  }
).verifyReleaseArtifact;
const packageVersion = JSON.parse(readFileSync("package.json", "utf8")).version as string;
const tag = `v${packageVersion}`;
const commit = "a".repeat(40);
const repositoryOwner = "yohi";
const acceptedArtifactSha256 = "c".repeat(64);

function runReleaseApproval(
  overrides: Record<string, string> = {},
  readiness = "ACCEPTED",
  artifactSha256: string | null = acceptedArtifactSha256,
) {
  const root = mkdtempSync(join(tmpdir(), "herdr-release-contract-"));
  const script = join(root, "scripts", "release-approval.mjs");
  const evidence = join(
    root,
    "docs",
    "superpowers",
    "evidence",
    "2026-11-25-opencode-v2.3.2-feasibility.md",
  );
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "docs", "superpowers", "evidence"), { recursive: true });
  copyFileSync(sourceScript, script);
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: packageVersion }));
  const artifactRecord =
    artifactSha256 === null ? "" : `Task 5 accepted package SHA-256: ${artifactSha256}\n`;
  writeFileSync(evidence, `Task 5 release acceptance: ${readiness}\n${artifactRecord}`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_EVENT_ACTION: "",
    GITHUB_ACTOR: repositoryOwner,
    GITHUB_REPOSITORY_OWNER: repositoryOwner,
    RELEASE_OPERATION: "create-release",
    RELEASE_TAG: tag,
    RELEASE_COMMIT: commit,
    RELEASE_COMMIT_INPUT: commit,
    RELEASE_IS_PRERELEASE: "false",
    ...overrides,
  };
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  return { result, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe("release control contract", () => {
  it("places guarded release controls at a distinct workflow path", () => {
    expect(existsSync(".github/workflows/release-control.yml")).toBe(true);
    expect(existsSync(".github/workflows/release.yml")).toBe(false);
  });

  it("uses the pinned shared release, publish, assets and version guard workflows", () => {
    const guard = readFileSync(".github/workflows/release-version-guard.yml", "utf8");
    const pin = "926a5360f38a9daf9bcb59cfb60c5cf2a178428d";
    for (const name of ["common-release-please", "common-publish-npm", "common-release-assets"]) {
      expect(releaseWorkflow).toContain(`yohi/.github/.github/workflows/${name}.yml@${pin}`);
    }
    expect(guard).toContain(
      `yohi/.github/.github/workflows/common-release-version-guard.yml@${pin}`,
    );
    expect(releaseWorkflow).toContain("label_driven: true");
    expect(guard).toContain("label_driven: true");
    expect(releaseWorkflow).toContain("workflow_dispatch:");
    expect(releaseWorkflow).not.toContain("pull_request_target:");
    expect(releaseWorkflow).not.toContain("skip-github-release: true");
    const manifest = JSON.parse(readFileSync(".release-please-manifest.json", "utf8"));
    expect(manifest["."]).toBe(packageVersion);
  });

  it("builds and tests before releasing and reuses one tarball for publication", () => {
    const build = releaseWorkflow.slice(
      releaseWorkflow.indexOf("  build:"),
      releaseWorkflow.indexOf("  release:"),
    );
    expect(build.indexOf("name: Build plugin")).toBeLessThan(build.indexOf("name: Run tests"));
    expect(build.indexOf("name: Run tests")).toBeLessThan(
      build.indexOf("name: Pack exact tested release artifact"),
    );
    expect(build).toContain("npm pack --ignore-scripts");
    expect(releaseWorkflow).toContain("needs: build");
    expect(releaseWorkflow).toContain("needs.build.result == 'success'");
    expect(releaseWorkflow).toContain("needs.publish.result == 'success'");
    expect(releaseWorkflow.match(/artifact_name: release-package/g)).toHaveLength(2);
    expect(releaseWorkflow).not.toContain("gh release upload --clobber");
  });

  it("reconciles v2.1.0 only after publishing the tested CI artifact", () => {
    expect(releaseWorkflow).toContain('[[ "$version" == "2.1.0" ]]');
    expect(releaseWorkflow).toContain("refs/tags/v2.1.0");
    expect(releaseWorkflow).not.toContain("RELEASE_ACCEPTED_PACKAGE_SHA256");
    expect(releaseWorkflow).not.toContain("node scripts/release-approval.mjs --verify-artifact");
    expect(releaseWorkflow).toContain('sha256sum "$package"');
    expect(releaseWorkflow).toContain("needs: [recover-v210, publish, assets]");
    expect(releaseWorkflow).toContain("needs.assets.result == 'success'");
    expect(releaseWorkflow).toContain("labels/autorelease%3A%20pending");
    expect(releaseWorkflow).toContain("length <= 1 and all(.[]; . == $sha)");
  });

  it("requires the packed artifact to match the accepted SHA-256", () => {
    const root = mkdtempSync(join(tmpdir(), "herdr-release-artifact-"));
    const artifact = join(root, "package.tgz");
    const bytes = Buffer.from("exact accepted package bytes");
    const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(artifact, bytes);
    try {
      expect(verifyReleaseArtifact?.(artifact, expectedSha256)).toEqual({
        allowed: true,
        actualSha256: expectedSha256,
      });
      expect(verifyReleaseArtifact?.(artifact, "d".repeat(64))).toEqual({
        allowed: false,
        reason: "packed artifact does not match accepted package SHA-256",
      });
      expect(verifyReleaseArtifact?.(artifact, "not-a-sha256")).toEqual({
        allowed: false,
        reason: "accepted package SHA-256 is missing or invalid",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("allows owner dispatch only for an accepted exact package tag and source commit", () => {
    const run = runReleaseApproval();
    try {
      expect(run.result.status).toBe(0);
      expect(run.result.stdout).toContain("Release approval matched");
    } finally {
      run.cleanup();
    }
  });

  it("allows an owner to retry publication for the exact accepted target", () => {
    const run = runReleaseApproval({
      RELEASE_OPERATION: "publish-retry",
    });
    try {
      expect(run.result.status).toBe(0);
      expect(run.result.stdout).toContain("Release approval matched");
    } finally {
      run.cleanup();
    }
  });

  it("allows only the repository owner to publish an accepted stable release event", () => {
    const run = runReleaseApproval({
      GITHUB_EVENT_NAME: "release",
      GITHUB_EVENT_ACTION: "published",
      RELEASE_OPERATION: "publish-retry",
      RELEASE_COMMIT_INPUT: "",
    });
    try {
      expect(run.result.status).toBe(0);
    } finally {
      run.cleanup();
    }
  });

  it("denies all publication paths while acceptance is on hold", () => {
    const run = runReleaseApproval({ RELEASE_APPROVED_TARGET: `${tag}@${commit}` }, "HOLD");
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("acceptance is not ACCEPTED");
    } finally {
      run.cleanup();
    }
  });

  it("fails closed when the acceptance record is missing or ambiguous", () => {
    const run = runReleaseApproval({}, "ACCEPTED\nTask 5 release acceptance: HOLD");
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("acceptance record is missing or ambiguous");
    } finally {
      run.cleanup();
    }
  });

  it("requires one accepted package hash before accepting a release target", () => {
    const run = runReleaseApproval({}, "ACCEPTED", null);
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("accepted package SHA-256 is missing or ambiguous");
    } finally {
      run.cleanup();
    }
  });

  it("denies manual release dispatch by anyone other than the repository owner", () => {
    const run = runReleaseApproval({ GITHUB_ACTOR: "release-maintainer" });
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("actor is not the repository owner");
    } finally {
      run.cleanup();
    }
  });

  it("denies a published release event initiated by a non-owner", () => {
    const run = runReleaseApproval({
      GITHUB_EVENT_NAME: "release",
      GITHUB_EVENT_ACTION: "published",
      GITHUB_ACTOR: "release-maintainer",
      RELEASE_OPERATION: "publish-retry",
      RELEASE_COMMIT_INPUT: "",
    });
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("actor is not the repository owner");
    } finally {
      run.cleanup();
    }
  });

  it("denies a dispatch whose requested commit differs from the checked-out commit", () => {
    const run = runReleaseApproval({ RELEASE_COMMIT_INPUT: "b".repeat(40) });
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("requested commit does not match");
    } finally {
      run.cleanup();
    }
  });

  it("denies tags that do not match the checked-out package version", () => {
    const run = runReleaseApproval({ RELEASE_TAG: "v9.9.9" });
    try {
      expect(run.result.status).toBe(1);
      expect(run.result.stderr).toContain("tag/package version mismatch");
    } finally {
      run.cleanup();
    }
  });

  it("denies draft, prerelease, and non-release events", () => {
    for (const overrides of [
      {
        GITHUB_EVENT_NAME: "release",
        GITHUB_EVENT_ACTION: "created",
        RELEASE_OPERATION: "publish-retry",
        RELEASE_COMMIT_INPUT: "",
      },
      {
        GITHUB_EVENT_NAME: "release",
        GITHUB_EVENT_ACTION: "published",
        RELEASE_OPERATION: "publish-retry",
        RELEASE_COMMIT_INPUT: "",
        RELEASE_IS_PRERELEASE: "true",
      },
      {
        GITHUB_EVENT_NAME: "push",
        RELEASE_OPERATION: "",
      },
    ]) {
      const run = runReleaseApproval(overrides);
      try {
        expect(run.result.status).toBe(1);
      } finally {
        run.cleanup();
      }
    }
  });
});
