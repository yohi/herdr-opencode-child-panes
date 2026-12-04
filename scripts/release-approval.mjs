import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function readReleaseAcceptance(evidence) {
  const matches = evidence.match(/^Task 5 release acceptance: (ACCEPTED|HOLD)$/gm) ?? [];
  if (matches.length !== 1) return undefined;
  const status = matches[0].endsWith("ACCEPTED") ? "ACCEPTED" : "HOLD";
  const hashMatches = [...evidence.matchAll(/^Task 5 accepted package SHA-256: ([^\r\n]+)$/gm)].map(
    (match) => match[1],
  );
  const packageSha256 =
    hashMatches.length === 1 && /^[0-9a-f]{64}$/.test(hashMatches[0]) ? hashMatches[0] : undefined;
  return { status, packageSha256 };
}

export function verifyReleaseApproval({
  eventName,
  eventAction,
  actor,
  repositoryOwner,
  operation,
  tag,
  commit,
  requestedCommit,
  packageVersion,
  acceptanceStatus,
  acceptedPackageSha256,
  isPrerelease,
}) {
  if (
    typeof actor !== "string" ||
    typeof repositoryOwner !== "string" ||
    actor.toLowerCase() !== repositoryOwner.toLowerCase()
  ) {
    return { allowed: false, reason: "actor is not the repository owner" };
  }

  const isDispatch = eventName === "workflow_dispatch";
  const isPublishedRelease = eventName === "release";
  if (!isDispatch && !isPublishedRelease)
    return { allowed: false, reason: "event is not an approved release path" };

  if (isDispatch && operation !== "create-release" && operation !== "publish-retry")
    return { allowed: false, reason: "invalid release operation" };
  if (
    isPublishedRelease &&
    (eventAction !== "published" || operation !== "publish-retry" || isPrerelease !== "false")
  ) {
    return { allowed: false, reason: "release event is not a published stable release" };
  }

  if (acceptanceStatus === undefined)
    return { allowed: false, reason: "acceptance record is missing or ambiguous" };
  if (acceptanceStatus !== "ACCEPTED")
    return { allowed: false, reason: "acceptance is not ACCEPTED" };
  if (typeof acceptedPackageSha256 !== "string" || !/^[0-9a-f]{64}$/.test(acceptedPackageSha256)) {
    return { allowed: false, reason: "accepted package SHA-256 is missing or ambiguous" };
  }
  if (typeof packageVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(packageVersion))
    return { allowed: false, reason: "invalid package version" };
  if (typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag))
    return { allowed: false, reason: "invalid tag" };
  if (tag !== `v${packageVersion}`)
    return { allowed: false, reason: "tag/package version mismatch" };
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit))
    return { allowed: false, reason: "invalid commit" };
  if (isDispatch && requestedCommit !== commit)
    return { allowed: false, reason: "requested commit does not match checked-out commit" };

  return { allowed: true, acceptedPackageSha256 };
}

export function verifyReleaseArtifact(artifactPath, acceptedSha256) {
  if (
    typeof artifactPath !== "string" ||
    artifactPath.length === 0 ||
    typeof acceptedSha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(acceptedSha256)
  ) {
    return { allowed: false, reason: "accepted package SHA-256 is missing or invalid" };
  }

  let actualSha256;
  try {
    actualSha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  } catch {
    return { allowed: false, reason: "packed artifact could not be read" };
  }
  if (actualSha256 !== acceptedSha256) {
    return {
      allowed: false,
      reason: "packed artifact does not match accepted package SHA-256",
    };
  }
  return { allowed: true, actualSha256 };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    if (process.argv[2] === "--verify-artifact") {
      const artifact = verifyReleaseArtifact(
        process.env.RELEASE_PACKAGE_FILE,
        process.env.RELEASE_ACCEPTED_PACKAGE_SHA256,
      );
      if (!artifact.allowed) throw new Error(artifact.reason);
      process.stdout.write(`Accepted package artifact verified: ${artifact.actualSha256}\n`);
    } else {
      const packageJson = JSON.parse(
        await readFile(new URL("../package.json", import.meta.url), "utf8"),
      );
      const evidence = await readFile(
        new URL(
          "../docs/superpowers/evidence/2026-11-25-opencode-v2.3.2-feasibility.md",
          import.meta.url,
        ),
        "utf8",
      );
      const acceptance = readReleaseAcceptance(evidence);
      const decision = verifyReleaseApproval({
        eventName: process.env.GITHUB_EVENT_NAME,
        eventAction: process.env.GITHUB_EVENT_ACTION,
        actor: process.env.GITHUB_ACTOR,
        repositoryOwner: process.env.GITHUB_REPOSITORY_OWNER,
        operation: process.env.RELEASE_OPERATION,
        tag: process.env.RELEASE_TAG,
        commit: process.env.RELEASE_COMMIT,
        requestedCommit: process.env.RELEASE_COMMIT_INPUT,
        packageVersion: packageJson.version,
        acceptanceStatus: acceptance?.status,
        acceptedPackageSha256: acceptance?.packageSha256,
        isPrerelease: process.env.RELEASE_IS_PRERELEASE,
      });

      if (!decision.allowed) throw new Error(decision.reason);
      process.stdout.write(
        `Release approval matched the accepted source, owner, tag, and commit.\naccepted_package_sha256=${decision.acceptedPackageSha256}\n`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown validation error";
    process.stderr.write(`Release approval denied: ${message}\n`);
    process.exitCode = 1;
  }
}
