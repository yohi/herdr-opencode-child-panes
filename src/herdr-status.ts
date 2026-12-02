import { execFile } from "node:child_process";

export interface HerdrStatus {
  readonly version: string;
  readonly protocol: number;
}

/** Parses the `key: value` output of `herdr status server`; anything else is unknown. */
export function parseHerdrStatus(text: string): HerdrStatus | undefined {
  const version = /^version:\s*(\S+)\s*$/m.exec(text)?.[1];
  const protocol = /^private_protocol:\s*(\d+)\s*$/m.exec(text)?.[1];
  if (!version || !protocol) return;
  return { version, protocol: Number(protocol) };
}

function defaultRun(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("herdr", ["status", "server"], { encoding: "utf8", timeout: 3_000 }, (error, out) =>
      error ? reject(error) : resolve(out),
    );
  });
}

/** Read-only observation of the running Herdr server's version and private protocol. */
export async function readHerdrStatus(
  run: () => Promise<string> = defaultRun,
): Promise<HerdrStatus | undefined> {
  try {
    return parseHerdrStatus(await run());
  } catch {
    return;
  }
}
