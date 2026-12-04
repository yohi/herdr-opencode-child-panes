import { createHash } from "node:crypto";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { resolveRecoveryRoot } from "./ownership-guard.js";
import { type PassiveTarget, correlatePassiveTarget } from "./passive-target.js";

/**
 * Durable, fail-closed consumption. Records are intentionally never removed.
 * The passwd home is the sole anchor; this is separate from recovery markers.
 */
export async function consumePassiveTarget(
  encoded: string | undefined,
  expected: PassiveTarget,
): Promise<PassiveTarget | undefined> {
  return consumeTarget(encoded, expected, "launch-consumption");
}

/** Launcher admission has an independent replay namespace from child navigation. */
export async function consumeLauncherTarget(
  encoded: string | undefined,
  expected: PassiveTarget,
): Promise<PassiveTarget | undefined> {
  return consumeTarget(encoded, expected, "launcher-consumption");
}

async function consumeTarget(
  encoded: string | undefined,
  expected: PassiveTarget,
  scope: "launch-consumption" | "launcher-consumption",
): Promise<PassiveTarget | undefined> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return;
  try {
    const target = correlatePassiveTarget(encoded, expected);
    if (!target) return;
    const recovery = resolveRecoveryRoot(userInfo().homedir);
    if (!recovery) return;
    const directory = join(dirname(recovery), scope);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stat = await lstat(directory);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0
    )
      return;
    const realDirectory = await realpath(directory);
    const name = createHash("sha256").update(target.launchId).digest("hex");
    const file = await open(join(realDirectory, name), "wx", 0o600);
    try {
      await file.writeFile('{"version":1}');
      await file.sync();
    } finally {
      await file.close();
    }
    const dir = await open(realDirectory, "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
    return correlatePassiveTarget(encoded, expected);
  } catch {
    return;
  }
}
