import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "herdr-runtime-lab-test-"));
  directories.push(path);
  return path;
}

describe("runtime lab operations", () => {
  it("lists only the supported, scoped lab operations", () => {
    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "help"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("preflight");
    expect(result.stdout).toContain("build");
    expect(result.stdout).toContain("start");
    expect(result.stdout).toContain("smoke");
    expect(result.stdout).toContain("evidence");
    expect(result.stdout).toContain("stop");
    expect(result.stdout).toContain("cleanup");
    expect(result.stdout).not.toContain("prune");
  });

  it("starts OpenCode in the isolated root session instead of leaving it on Home", async () => {
    const rootShell = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab/root-shell.sh", "utf8"),
    );

    expect(rootShell).toContain("opencode api session.create");
    expect(rootShell).toContain('\\"location\\":{\\"directory\\":\\"/work\\"}');
    expect(rootShell).toContain('opencode --session "ses_issue68_$ISSUE68_RUN_ID"');
    expect(rootShell).toContain('opencode --session "ses_issue68_$ISSUE68_RUN_ID" /work');
  });

  it("uses a generic Herdr shell and reserves the Root launcher for the Root pane", async () => {
    const [entrypoint, labScript] = await Promise.all([
      import("node:fs/promises").then(({ readFile }) =>
        readFile("scripts/runtime-lab/container-entrypoint.sh", "utf8"),
      ),
      import("node:fs/promises").then(({ readFile }) => readFile("scripts/runtime-lab.sh", "utf8")),
    ]);

    expect(entrypoint).toContain('default_shell = "/bin/sh"');
    expect(entrypoint).not.toContain(
      'default_shell = "/opt/herdr-issue68-runtime-lab/root-shell.sh"',
    );
    expect(labScript).toContain("root) start_root ;;");
    expect(labScript).toContain(
      'herdr pane run "$pane_id" /opt/herdr-issue68-runtime-lab/root-shell.sh',
    );
  });

  it("collects per-instance diagnostics without overwriting a prior evidence bundle", async () => {
    const labScript = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab.sh", "utf8"),
    );

    expect(labScript).toContain("diagnostics/instances");
    expect(labScript).toContain("runtime-diagnostics-instances.tar");
    expect(labScript).toContain("evidence destination already exists; refusing to overwrite");
    expect(labScript).not.toContain("docker cp");
  });

  it("keeps the isolated recovery marker directory private", async () => {
    const entrypoint = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab/container-entrypoint.sh", "utf8"),
    );

    expect(entrypoint).toContain(
      'chmod 0700 "$HOME/.local/state/opencode-herdr-child-panes/recovery"',
    );
  });

  it("uses a passwd home that keeps the Root evidence socket under the Linux path limit", async () => {
    const [dockerfile, script] = await Promise.all([
      import("node:fs/promises").then(({ readFile }) =>
        readFile("scripts/runtime-lab/Dockerfile", "utf8"),
      ),
      import("node:fs/promises").then(({ readFile }) => readFile("scripts/runtime-lab.sh", "utf8")),
    ]);
    const socketPath = `/tmp/h/.local/state/opencode-herdr-child-panes/root-evidence/${"a".repeat(24)}.sock`;

    expect(dockerfile).toContain("Issue 68 isolated runtime:/tmp/h:/bin/sh");
    expect(script).toContain("--env HOME=/tmp/h");
    expect(Buffer.byteLength(socketPath)).toBeLessThan(100);
  });

  it("keeps copied Runtime Lab resources owned by root", async () => {
    const dockerfile = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab/Dockerfile", "utf8"),
    );

    expect(dockerfile).toContain("COPY --chown=0:0 plugin/");
    expect(dockerfile).toContain("COPY --chown=0:0 provider/");
    expect(dockerfile).toContain("COPY --chown=0:0 container-entrypoint.sh");
    expect(dockerfile).not.toContain("--chown=1001:1001");
  });

  it("loads the event observer from the isolated image's installed SDK", async () => {
    const observer = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab/event-observer.mjs", "utf8"),
    );

    expect(observer).toContain(
      '"/opt/herdr-issue68-runtime-lab/node_modules/@opencode/client/dist/promise/service.js"',
    );
  });

  it("keeps the Dummy Provider child run below the attach-completion deadline", async () => {
    const script = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab.sh", "utf8"),
    );
    const configured = script.match(/DUMMY_CHILD_HOLD_MS:-([0-9]+)/);

    expect(configured).not.toBeNull();
    expect(Number(configured?.[1])).toBeLessThan(30_000);
  });

  it("rejects an incomplete isolated build before invoking Docker", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const marker = join(temporary, "docker-called");
    const fakeDocker = join(bin, "docker");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
    await writeFile(fakeDocker, `#!/bin/sh\n: > "${marker}"\nexit 0\n`);
    chmodSync(fakeDocker, 0o700);

    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "preflight"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_BUILD_DIR: join(temporary, "missing-build"),
        HERDR_RUNTIME_LAB_ID: "test-preflight",
      },
    });

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("missing isolated build artifact");
    expect(
      await import("node:fs/promises").then(({ access }) =>
        access(marker).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false);
  });

  it("rejects invalid Lab IDs before Docker or Lab directory operations", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const marker = join(temporary, "docker-called");
    const fakeDocker = join(bin, "docker");
    const labRoot = join(temporary, "labs");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
    await writeFile(fakeDocker, `#!/bin/sh\n: > "${marker}"\nexit 0\n`);
    chmodSync(fakeDocker, 0o700);

    const invalidIds: Array<string | undefined> = [undefined, "", "../invalid", "a".repeat(49)];
    for (const id of invalidIds) {
      for (const operation of ["stop", "cleanup"]) {
        const env = {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          HERDR_RUNTIME_LAB_ROOT: labRoot,
          HERDR_RUNTIME_EVIDENCE_ROOT: join(temporary, "evidence"),
        };
        if (id === undefined) env.HERDR_RUNTIME_LAB_ID = undefined;
        else env.HERDR_RUNTIME_LAB_ID = id;

        const result = spawnSync("bash", ["scripts/runtime-lab.sh", operation], {
          cwd: process.cwd(),
          encoding: "utf8",
          env,
        });

        expect(result.status, `${operation} with Lab ID ${String(id)}`).not.toBe(0);
        expect(
          await import("node:fs/promises").then(({ access }) =>
            access(marker).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
        expect(
          await import("node:fs/promises").then(({ access }) =>
            access(labRoot).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
      }
    }
  });

  it("preserves valid Lab ID naming for Docker targets", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const argumentsFile = join(temporary, "docker-arguments");
    const fakeDocker = join(bin, "docker");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
    await writeFile(fakeDocker, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${argumentsFile}"\n`);
    chmodSync(fakeDocker, 0o700);

    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "stop"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_LAB_ID: "valid-lab_1",
      },
    });

    expect(result.status).toBe(0);
    const dockerArguments = await import("node:fs/promises").then(({ readFile }) =>
      readFile(argumentsFile, "utf8"),
    );
    expect(dockerArguments).toContain("herdr-opencode251-runtime-lab-valid-lab_1");
  });
});
