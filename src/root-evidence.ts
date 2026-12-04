import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { type Server, type Socket, createConnection, createServer } from "node:net";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { acquireGuard } from "./ownership-guard.js";
import { resolveRecoveryRoot } from "./ownership-guard.js";
import { type PassiveTarget, decodePassiveTarget } from "./passive-target.js";
import type { createRootLaunchRegistry } from "./root-launch.js";

/**
 * Non-secret, Root-side evidence responder. It answers one question only: does
 * this live Root currently vouch for this launch? It carries no credentials, runs
 * no commands and is not a general RPC surface. Peer authentication is limited to
 * filesystem permissions (same-UID threat model, B02).
 */

type Owner = NonNullable<Awaited<ReturnType<typeof acquireGuard>>>;
type Registry = Pick<ReturnType<typeof createRootLaunchRegistry>, "launchEvidence">;

const MAX_REQUEST_BYTES = 1_024;
const MAX_RESPONSE_BYTES = 20_000;
const DEFAULT_TIMEOUT_MS = 2_000;
// sockaddr_un.sun_path is 108 bytes on Linux; stay well under it and fail closed.
const MAX_SOCKET_PATH_BYTES = 100;

async function evidenceDirectory(create: boolean): Promise<string | undefined> {
  if (process.platform !== "linux" || typeof process.getuid !== "function") return;
  try {
    const recovery = resolveRecoveryRoot(userInfo().homedir);
    if (!recovery) return;
    const directory = join(dirname(recovery), "root-evidence");
    if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o077) !== 0
    )
      return;
    return await realpath(directory);
  } catch {
    return;
  }
}

function socketPathIn(
  directory: string,
  rootSessionId: string,
  ownerGeneration: string,
): string | undefined {
  if (typeof process.getuid !== "function") return;
  const key = createHash("sha256")
    .update(JSON.stringify(["root-evidence", process.getuid(), rootSessionId, ownerGeneration]))
    .digest("hex")
    .slice(0, 24);
  const path = join(directory, `${key}.sock`);
  return Buffer.byteLength(path) < MAX_SOCKET_PATH_BYTES ? path : undefined;
}

/** Derived from the verified management directory and Root identity only, never from a handoff path. */
export async function rootEvidenceSocketPath(input: {
  readonly rootSessionId: string;
  readonly ownerGeneration: string;
}): Promise<string | undefined> {
  const directory = await evidenceDirectory(false);
  return directory && socketPathIn(directory, input.rootSessionId, input.ownerGeneration);
}

function requestedLaunchId(line: string): string | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record)
        .sort((left, right) => left.localeCompare(right))
        .join(",") !== "launchId,version" ||
      record.version !== 1 ||
      typeof record.launchId !== "string" ||
      record.launchId.length === 0 ||
      record.launchId.length > 1_024
    )
      return;
    return record.launchId;
  } catch {
    return;
  }
}

export async function startRootEvidenceResponder(deps: {
  readonly owner: Owner;
  readonly registry: Registry;
  readonly timeoutMs?: number;
}): Promise<{ stop(): Promise<void> } | undefined> {
  const directory = await evidenceDirectory(true);
  if (!directory) return;
  const binding = deps.owner.getBinding();
  const path = socketPathIn(directory, binding.session.id, deps.owner.generation);
  if (!path) return;
  const timeout = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const generation = deps.owner.generation;

  async function current(launchId: string): Promise<PassiveTarget | undefined> {
    try {
      if (!(await deps.owner.validate(generation)) || !deps.owner.isAccepting()) return;
      const target = await deps.registry.launchEvidence(launchId);
      if (
        !target ||
        target.launchId !== launchId ||
        target.ownerGeneration !== generation ||
        target.root.sessionId !== binding.session.id
      )
        return;
      return target;
    } catch {
      return;
    }
  }

  async function answer(launchId: string): Promise<string> {
    const first = await current(launchId);
    // Re-validate immediately before replying so a revocation in between is honoured.
    const second = first && (await current(launchId));
    if (!first || !second || JSON.stringify(first) !== JSON.stringify(second))
      return `${JSON.stringify({ version: 1, status: "denied" })}\n`;
    return `${JSON.stringify({ version: 1, status: "ok", target: second })}\n`;
  }

  const connections = new Set<Socket>();
  function handle(socket: Socket): void {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
    socket.setTimeout(timeout, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    let received = Buffer.alloc(0);
    let handled = false;
    socket.on("data", (chunk: Buffer) => {
      if (handled) return;
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      const end = received.indexOf(0x0a);
      if (end < 0) return;
      handled = true;
      const launchId = requestedLaunchId(received.subarray(0, end).toString("utf8"));
      const reply = launchId
        ? answer(launchId)
        : Promise.resolve(`${JSON.stringify({ version: 1, status: "denied" })}\n`);
      reply.then(
        (text) => socket.end(text),
        () => socket.destroy(),
      );
    });
  }

  const server: Server = createServer(handle);
  server.maxConnections = 8;
  const listening = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    // Never replace an existing path: an unknown file or socket is not ours to remove.
    server.listen(path, () => resolve(true));
  });
  if (!listening) return;
  try {
    await chmod(path, 0o600);
  } catch {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return;
  }
  let stopping: Promise<void> | undefined;
  return {
    stop(): Promise<void> {
      // Closing a listening pipe server unlinks only the path this server bound.
      stopping ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of connections) socket.destroy();
      });
      return stopping;
    },
  };
}

/** Product Launcher-side provider; evidence comes from the live Root, never from the handoff. */
export function createRootEvidenceProvider(input: {
  readonly encodedTarget: string | undefined;
  readonly timeoutMs?: number;
}): () => Promise<PassiveTarget | undefined> {
  const timeout = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return async () => {
    try {
      const handoff = decodePassiveTarget(input.encodedTarget);
      if (!handoff) return;
      const directory = await evidenceDirectory(false);
      const path =
        directory && socketPathIn(directory, handoff.root.sessionId, handoff.ownerGeneration);
      if (!path || typeof process.getuid !== "function") return;
      const info = await lstat(path);
      if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) return;
      const text = await exchange(path, handoff.launchId, timeout);
      if (text === undefined) return;
      const reply: unknown = JSON.parse(text);
      if (typeof reply !== "object" || reply === null || Array.isArray(reply)) return;
      const record = reply as Record<string, unknown>;
      if (
        Object.keys(record)
          .sort((left, right) => left.localeCompare(right))
          .join(",") !== "status,target,version" ||
        record.version !== 1 ||
        record.status !== "ok"
      )
        return;
      const target = decodePassiveTarget(JSON.stringify(record.target));
      if (!target || target.launchId !== handoff.launchId) return;
      return target;
    } catch {
      return;
    }
  };
}

function exchange(path: string, launchId: string, timeout: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let received = Buffer.alloc(0);
    const socket = createConnection(path);
    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), timeout);
    socket.on("error", () => finish(undefined));
    socket.on("close", () => finish(undefined));
    socket.on("connect", () => {
      socket.write(`${JSON.stringify({ version: 1, launchId })}\n`);
    });
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (received.length > MAX_RESPONSE_BYTES) return finish(undefined);
      const end = received.indexOf(0x0a);
      if (end >= 0) finish(received.subarray(0, end).toString("utf8"));
    });
  });
}
