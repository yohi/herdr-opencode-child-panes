import { spawnSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(process.cwd(), ".herdr-runtime-lab-test-"));
  directories.push(path);
  return path;
}

async function runRootShellPreflight(
  observedVersion: string,
  observedProtocol: string,
  expectedVersion?: string,
) {
  const temporary = await temporaryDirectory();
  const bin = join(temporary, "bin");
  const evidence = join(temporary, "preflight.json");
  const opencodeCalled = join(temporary, "opencode-called");
  const script = join(temporary, "root-shell.sh");
  const herdr = join(bin, "herdr");
  const opencode = join(bin, "opencode");
  await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
  const rootShell = await import("node:fs/promises").then(({ readFile }) =>
    readFile("scripts/runtime-lab/root-shell.sh", "utf8"),
  );
  await writeFile(
    script,
    rootShell
      .replace("/evidence/preflight.json", evidence)
      .replaceAll("/usr/local/bin/opencode", opencode),
  );
  await writeFile(
    herdr,
    `#!/bin/sh
if [ "$1" = "status" ] && [ "$2" = "server" ]; then
  printf 'status: running\\nversion: ${observedVersion}\\nprivate_protocol: ${observedProtocol}\\n'
  exit 0
fi
exit 2
`,
  );
  await writeFile(
    opencode,
    `#!/bin/sh
: > "${opencodeCalled}"
exit 0
`,
  );
  chmodSync(script, 0o700);
  chmodSync(herdr, 0o700);
  chmodSync(opencode, 0o700);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p1",
    HERDR_SOCKET_PATH: join(temporary, "herdr.sock"),
    ISSUE68_RUN_ID: "root-shell-test",
    HERDR_RUNTIME_PREFLIGHT_ID: "root-shell-test-request",
  };
  if (expectedVersion === undefined) env.HERDR_RUNTIME_EXPECTED_HERDR_VERSION = undefined;
  else env.HERDR_RUNTIME_EXPECTED_HERDR_VERSION = expectedVersion;
  const result = spawnSync("sh", [script], { cwd: process.cwd(), encoding: "utf8", env });
  const preflight = await import("node:fs/promises").then(({ readFile }) =>
    readFile(evidence, "utf8"),
  );
  const opencodeWasCalled = await import("node:fs/promises").then(({ access }) =>
    access(opencodeCalled).then(
      () => true,
      () => false,
    ),
  );
  return { result, preflight, opencodeWasCalled };
}

async function runEntryIdentity(buildMode: string, startMode: string) {
  const temporary = await temporaryDirectory();
  const bin = join(temporary, "bin");
  const build = join(temporary, "build");
  const labRoot = join(temporary, "labs");
  const state = join(temporary, "image-entry");
  const runMarker = join(temporary, "docker-run-called");
  await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(bin), mkdir(build)]));
  await Promise.all([
    writeFile(join(build, buildMode === "lab" ? "lab-tui.js" : "tui.js"), "export {};\n"),
    writeFile(join(build, "passive-launcher.js"), "export {};\n"),
  ]);
  const fakeDocker = join(bin, "docker");
  await writeFile(
    fakeDocker,
    `#!/bin/sh
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  if [ "\${3:-}" = "--format" ]; then cat "${state}"; exit 0; fi
  case "$3" in
    herdr-opencode251-issue68:*) exit 0 ;;
    herdr-opencode251-runtime-lab:*) [ -f "${state}" ] && exit 0 || exit 1 ;;
    *) exit 1 ;;
  esac
fi
if [ "$1" = "container" ] && [ "$2" = "inspect" ]; then exit 1; fi
if [ "$1" = "build" ]; then
  for arg in "$@"; do case "$arg" in org.herdr.runtime.entry=*) printf '%s' "\${arg#*=}" > "${state}" ;; esac; done
  exit 0
fi
if [ "$1" = "run" ]; then : > "${runMarker}"; exit 0; fi
if [ "$1" = "inspect" ]; then exit 0; fi
exit 2
`,
  );
  chmodSync(fakeDocker, 0o700);
  const commonEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    HERDR_RUNTIME_LAB_ID: "entry-identity-test",
    HERDR_RUNTIME_LAB_ROOT: labRoot,
    HERDR_RUNTIME_BUILD_DIR: build,
  };
  const built = spawnSync("bash", ["scripts/runtime-lab.sh", "build"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...commonEnv, HERDR_RUNTIME_ENTRY: buildMode },
  });
  const started = spawnSync("bash", ["scripts/runtime-lab.sh", "start"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...commonEnv, HERDR_RUNTIME_ENTRY: startMode },
  });
  const ran = await import("node:fs/promises").then(({ access }) =>
    access(runMarker).then(
      () => true,
      () => false,
    ),
  );
  return { built, started, ran };
}

async function runRootStartupPreflight(
  scenario: "delayed-ready" | "timeout" | "blocked",
  seedStaleReady = false,
) {
  const temporary = await temporaryDirectory();
  const bin = join(temporary, "bin");
  const evidence = join(temporary, "evidence");
  const preflight = join(temporary, "preflight.json");
  const rootShell = join(temporary, "root-shell.sh");
  const rootRuns = join(temporary, "root-runs");
  const polls = join(temporary, "preflight-polls");
  await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(bin), mkdir(evidence)]));

  const source = await import("node:fs/promises").then(({ readFile }) =>
    readFile("scripts/runtime-lab/root-shell.sh", "utf8"),
  );
  await writeFile(
    rootShell,
    source
      .replace("/evidence/preflight.json", preflight)
      .replaceAll("/usr/local/bin/opencode", join(bin, "opencode")),
  );
  await writeFile(
    join(bin, "herdr"),
    `#!/bin/sh
if [ "$1" = "status" ] && [ "$2" = "server" ]; then
  printf 'status: running\\nversion: %s\\nprivate_protocol: 22\\n' \
    "${scenario === "blocked" ? "0.9.4" : "0.9.5"}"
  exit 0
fi
exit 2
`,
  );
  await writeFile(join(bin, "opencode"), "#!/bin/sh\nexit 0\n");
  await writeFile(
    join(bin, "docker"),
    `#!/bin/sh
if [ "$1" = "exec" ]; then
  case " $* " in
    *" herdr api snapshot "*)
      printf '%s' '{"id":"cli:api:snapshot","result":{"snapshot":{"panes":[{"pane_id":"w1:p1","agent":null}],"focused_pane_id":"w1:p1"}}}'
      exit 0
      ;;
    *" herdr pane run "*)
      printf 'run\\n' >> "${rootRuns}"
      request_id=
      expected_version=
      in_pane_command=false
      for arg in "$@"; do
        if [ "$arg" = "run" ]; then
          in_pane_command=true
        elif [ "$in_pane_command" = true ]; then
          case "$arg" in
            *HERDR_RUNTIME_PREFLIGHT_ID=*)
              request_id=\${arg#HERDR_RUNTIME_PREFLIGHT_ID=}
              request_id=\${request_id%% *}
              ;;
          esac
          case "$arg" in
            *HERDR_RUNTIME_EXPECTED_HERDR_VERSION=*)
              expected_version=\${arg#*HERDR_RUNTIME_EXPECTED_HERDR_VERSION=}
              expected_version=\${expected_version%% *}
              ;;
          esac
        fi
      done
      if [ "${scenario}" = delayed-ready ]; then
        (
          while [ ! -e "${polls}.first" ]; do sleep 0.01; done
          env -i PATH="${bin}:$PATH" HERDR_ENV=1 HERDR_PANE_ID=w1:p1 \\
            HERDR_SOCKET_PATH=/tmp/herdr.sock ISSUE68_RUN_ID=delayed-ready \\
            HERDR_RUNTIME_EXPECTED_HERDR_VERSION="$expected_version" \\
            HERDR_RUNTIME_PREFLIGHT_ID="$request_id" sh "${rootShell}"
        ) >/dev/null 2>&1 &
      elif [ "${scenario}" = blocked ]; then
        env -i PATH="${bin}:$PATH" HERDR_ENV=1 HERDR_PANE_ID=w1:p1 \\
          HERDR_SOCKET_PATH=/tmp/herdr.sock ISSUE68_RUN_ID=blocked \\
          HERDR_RUNTIME_EXPECTED_HERDR_VERSION="$expected_version" \\
          HERDR_RUNTIME_PREFLIGHT_ID="$request_id" sh "${rootShell}" >/dev/null 2>&1 || true
      fi
      exit 0
      ;;
    *" cat /evidence/preflight.json "*)
      printf 'poll\\n' >> "${polls}"
      if [ ! -e "${polls}.first" ]; then
        : > "${polls}.first"
        exit 0
      fi
      cat "${preflight}"
      exit $?
      ;;
  esac
fi
exit 2
`,
  );
  chmodSync(join(bin, "herdr"), 0o700);
  chmodSync(join(bin, "opencode"), 0o700);
  chmodSync(join(bin, "docker"), 0o700);
  if (seedStaleReady) {
    await writeFile(
      preflight,
      '{"event":"root-shell-preflight","status":"ready","requestId":"stale-request"}\n',
    );
  }

  const result = spawnSync("bash", ["scripts/runtime-lab.sh", "root"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HERDR_RUNTIME_LAB_ID: `root-preflight-${scenario}`,
      HERDR_RUNTIME_EVIDENCE_ROOT: evidence,
      HERDR_RUNTIME_EXPECTED_HERDR_VERSION: "0.9.5",
      HERDR_RUNTIME_SERVER_READY_TIMEOUT_SEC: "1",
    },
  });
  const { readdir, readFile } = await import("node:fs/promises");
  const evidenceName = (await readdir(evidence)).find((name) =>
    name.startsWith(`root-startup-root-preflight-${scenario}-`),
  );
  if (!evidenceName) throw new Error("Root startup evidence was not written.");
  const startupEvidence = await readFile(join(evidence, evidenceName), "utf8");
  const countLines = async (path: string) =>
    import("node:fs/promises").then(({ readFile }) =>
      readFile(path, "utf8").then(
        (value) => value.trim().split("\n").filter(Boolean).length,
        () => 0,
      ),
    );
  return {
    result,
    startupEvidence,
    rootRunCount: await countLines(rootRuns),
    pollCount: await countLines(polls),
  };
}

describe("runtime lab operations", () => {
  it.each([
    ["default", undefined, "0.9.4", 0],
    ["explicit 0.9.5", "0.9.5", "0.9.5", 0],
    ["empty", "", "", 1],
    ["unsupported", "0.9.6", "0.9.6", 1],
  ])(
    "validates the %s expected Herdr version before Docker access",
    async (_label, expected, output, code) => {
      const temporary = await temporaryDirectory();
      const bin = join(temporary, "bin");
      const build = join(temporary, "build");
      const marker = join(temporary, "docker-called");
      const fakeDocker = join(bin, "docker");
      await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(bin), mkdir(build)]));
      await Promise.all([
        writeFile(join(build, "tui.js"), "export {};\n"),
        writeFile(join(build, "passive-launcher.js"), "export {};\n"),
      ]);
      await writeFile(
        fakeDocker,
        `#!/bin/sh
: > "${marker}"
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then exit 0; fi
if [ "$1" = "container" ] && [ "$2" = "inspect" ]; then exit 1; fi
exit 2
`,
      );
      chmodSync(fakeDocker, 0o700);
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_ENTRY: "product",
        HERDR_RUNTIME_BUILD_DIR: build,
        HERDR_RUNTIME_LAB_ID: "expected-version-test",
      };
      if (expected === undefined) env.HERDR_RUNTIME_EXPECTED_HERDR_VERSION = undefined;
      else env.HERDR_RUNTIME_EXPECTED_HERDR_VERSION = expected;

      const result = spawnSync("bash", ["scripts/runtime-lab.sh", "preflight"], {
        cwd: process.cwd(),
        encoding: "utf8",
        env,
      });
      const dockerWasCalled = await import("node:fs/promises").then(({ access }) =>
        access(marker).then(
          () => true,
          () => false,
        ),
      );

      if (code === 0) {
        expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
        expect(result.stdout).toContain(`expected_herdr_version=${output}`);
        expect(dockerWasCalled).toBe(true);
      } else {
        expect(result.status).not.toBe(0);
        expect(`${result.stdout}\n${result.stderr}`).toContain(
          "HERDR_RUNTIME_EXPECTED_HERDR_VERSION",
        );
        expect(dockerWasCalled).toBe(false);
      }
    },
  );

  it("uses exact expected-version and Protocol 22 checks in the Root helper", async () => {
    const rootShell = await import("node:fs/promises").then(({ readFile }) =>
      readFile("scripts/runtime-lab/root-shell.sh", "utf8"),
    );

    expect(rootShell).toContain("HERDR_RUNTIME_EXPECTED_HERDR_VERSION");
    expect(rootShell).toMatch(/version"\s*!=\s*"\$expected_version"/);
    expect(rootShell).toMatch(/protocol"\s*!=\s*"22"/);
  });

  it.each([
    ["default 0.9.4", "0.9.4", "22", undefined, true],
    ["explicit 0.9.5", "0.9.5", "22", "0.9.5", true],
    ["version mismatch", "0.9.4", "22", "0.9.5", false],
    ["Protocol mismatch", "0.9.5", "21", "0.9.5", false],
    ["unsupported expectation", "0.9.5", "22", "0.9.6", false],
    ["empty expectation", "0.9.5", "22", "", false],
  ])("records Root helper evidence for %s", async (_label, version, protocol, expected, passes) => {
    const { result, preflight, opencodeWasCalled } = await runRootShellPreflight(
      version,
      protocol,
      expected,
    );

    if (passes) {
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
      expect(preflight).toContain('"status":"ready"');
      expect(preflight).toContain('"requestId":"root-shell-test-request"');
      expect(opencodeWasCalled).toBe(true);
    } else {
      expect(result.status).not.toBe(0);
      expect(preflight).toContain('"status":"blocked"');
      expect(opencodeWasCalled).toBe(false);
    }
  });

  it("preserves a separate startup record and allows retry after server readiness timeout", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const evidence = join(temporary, "evidence");
    const fakeDocker = join(bin, "docker");
    await import("node:fs/promises").then(({ mkdir }) =>
      Promise.all([mkdir(bin), mkdir(evidence)]),
    );
    await writeFile(
      fakeDocker,
      `#!/bin/sh
if [ "$1" = "exec" ]; then
  echo '{"id":"cli:api:snapshot","error":{"code":"server_not_running","message":"no herdr server is running"}}' >&2
  exit 1
fi
exit 2
`,
    );
    chmodSync(fakeDocker, 0o700);

    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HERDR_RUNTIME_LAB_ID: "not-ready-test",
      HERDR_RUNTIME_EVIDENCE_ROOT: evidence,
      HERDR_RUNTIME_SERVER_READY_TIMEOUT_SEC: "1",
    };
    const runRoot = () =>
      spawnSync("bash", ["scripts/runtime-lab.sh", "root"], {
        cwd: process.cwd(),
        encoding: "utf8",
        env,
      });
    const first = runRoot();
    const second = runRoot();
    const { readdir, readFile } = await import("node:fs/promises");
    const evidenceNames = (await readdir(evidence)).filter((name) =>
      name.startsWith("root-startup-not-ready-test-"),
    );
    const startupEvidence = await Promise.all(
      evidenceNames.map((name) => readFile(join(evidence, name), "utf8")),
    );

    expect(first.status).not.toBe(0);
    expect(`${first.stdout}\n${first.stderr}`).toContain("server readiness");
    expect(second.status).not.toBe(0);
    expect(`${second.stdout}\n${second.stderr}`).toContain("server readiness");
    expect(evidenceNames).toHaveLength(2);
    expect(startupEvidence.every((record) => record.includes("server_not_running"))).toBe(true);
    expect(startupEvidence.every((record) => record.includes("readiness=timeout"))).toBe(true);
  });

  it("does not retry when a previous accepted Root helper timed out without terminal evidence", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const evidence = join(temporary, "evidence");
    const dockerCalled = join(temporary, "docker-called");
    await import("node:fs/promises").then(({ mkdir }) =>
      Promise.all([mkdir(bin), mkdir(evidence)]),
    );
    await writeFile(
      join(evidence, "root-startup-uncertain-root-old-attempt.log"),
      "root_helper_input=accepted\nroot_helper_preflight=timeout\n",
    );
    await writeFile(
      join(bin, "docker"),
      `#!/bin/sh
: > "${dockerCalled}"
exit 2
`,
    );
    chmodSync(join(bin, "docker"), 0o700);

    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "root"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_LAB_ID: "uncertain-root",
        HERDR_RUNTIME_EVIDENCE_ROOT: evidence,
      },
    });
    const dockerWasCalled = await import("node:fs/promises").then(({ access }) =>
      access(dockerCalled).then(
        () => true,
        () => false,
      ),
    );

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      "previous Root helper may still be active",
    );
    expect(dockerWasCalled).toBe(false);
  });

  it("rejects a Root helper that records blocked even when herdr pane run exits successfully", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const evidence = join(temporary, "evidence");
    const rootStarted = join(temporary, "root-helper-started");
    const rootFailedOnce = join(temporary, "root-helper-first-failure");
    const rootRequestId = join(temporary, "root-request-id");
    const rootExpectedVersion = join(temporary, "root-expected-version");
    const fakeDocker = join(bin, "docker");
    await import("node:fs/promises").then(({ mkdir }) =>
      Promise.all([mkdir(bin), mkdir(evidence)]),
    );
    await writeFile(
      fakeDocker,
      `#!/bin/sh
case " $* " in
  *" herdr api snapshot "*)
    printf '%s' '{"id":"cli:api:snapshot","result":{"snapshot":{"panes":[{"pane_id":"w1:p1","agent":null}],"focused_pane_id":"w1:p1"}}}'
    exit 0
    ;;
    *" herdr pane run "*)
      if [ ! -e "${rootFailedOnce}" ]; then
        : > "${rootFailedOnce}"
        exit 23
      fi
      : > "${rootStarted}"
      request_id=
      in_pane_command=false
      for arg in "$@"; do
        if [ "$arg" = "run" ]; then
          in_pane_command=true
        elif [ "$in_pane_command" = true ]; then
          case "$arg" in
            *HERDR_RUNTIME_PREFLIGHT_ID=*)
              request_id=\${arg#HERDR_RUNTIME_PREFLIGHT_ID=}
              request_id=\${request_id%% *}
              ;;
          esac
          case "$arg" in
            *HERDR_RUNTIME_EXPECTED_HERDR_VERSION=*)
              expected_version=\${arg#*HERDR_RUNTIME_EXPECTED_HERDR_VERSION=}
              expected_version=\${expected_version%% *}
              ;;
          esac
        fi
      done
      printf '%s' "$request_id" > "${rootRequestId}"
      printf '%s' "$expected_version" > "${rootExpectedVersion}"
      exit 0
      ;;
    *" cat /evidence/preflight.json "*)
      request_id=$(cat "${rootRequestId}")
      printf '{"event":"root-shell-preflight","status":"blocked","herdrVersion":"0.9.5","protocol":22,"requestId":"%s"}\\n' "$request_id"
      exit 0
      ;;
esac
exit 2
`,
    );
    chmodSync(fakeDocker, 0o700);

    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HERDR_RUNTIME_LAB_ID: "blocked-root-test",
      HERDR_RUNTIME_EVIDENCE_ROOT: evidence,
      HERDR_RUNTIME_EXPECTED_HERDR_VERSION: "0.9.5",
    };
    const runRoot = () =>
      spawnSync("bash", ["scripts/runtime-lab.sh", "root"], {
        cwd: process.cwd(),
        encoding: "utf8",
        env,
      });
    const first = runRoot();
    const result = runRoot();

    expect(first.status).toBe(23);
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("explicitly blocked");
    expect(
      await import("node:fs/promises").then(({ access }) =>
        access(rootStarted).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(true);
    const startupEvidenceNames = (
      await import("node:fs/promises").then(({ readdir }) => readdir(evidence))
    ).filter((name) => name.startsWith("root-startup-blocked-root-test-"));
    expect(startupEvidenceNames).toHaveLength(2);
    if (startupEvidenceNames.length !== 2)
      throw new Error("Root startup evidence was not written.");
    const startupEvidence = await Promise.all(
      startupEvidenceNames.map((name) =>
        import("node:fs/promises").then(({ readFile }) => readFile(join(evidence, name), "utf8")),
      ),
    );
    expect(startupEvidence.some((record) => record.includes("root_helper_preflight=blocked"))).toBe(
      true,
    );
    expect(
      startupEvidence.some((record) => record.includes("root_helper_input=not-confirmed")),
    ).toBe(true);
    expect(
      await import("node:fs/promises").then(({ readFile }) =>
        readFile(rootExpectedVersion, "utf8"),
      ),
    ).toBe("0.9.5");
  });

  it("waits for this Root attempt's delayed ready record and ignores stale ready evidence", async () => {
    const { result, startupEvidence, rootRunCount, pollCount } = await runRootStartupPreflight(
      "delayed-ready",
      true,
    );

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(startupEvidence).toContain("root_helper_preflight=ready");
    expect(startupEvidence).not.toContain("stale-request");
    expect(startupEvidence).toContain("root_helper_input=accepted");
    expect(rootRunCount).toBe(1);
    expect(pollCount).toBeGreaterThan(1);
  });

  it("distinguishes an explicit blocked record from an unrecorded timeout", async () => {
    const blocked = await runRootStartupPreflight("blocked");
    expect(blocked.result.status).not.toBe(0);
    expect(blocked.startupEvidence).toContain("root_helper_preflight=blocked");
    expect(blocked.rootRunCount).toBe(1);

    const timeout = await runRootStartupPreflight("timeout");
    expect(timeout.result.status).not.toBe(0);
    expect(timeout.startupEvidence).toContain("root_helper_preflight=timeout");
    expect(timeout.startupEvidence).not.toContain("root_helper_preflight=blocked");
    expect(timeout.rootRunCount).toBe(1);
  });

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
      '"HERDR_RUNTIME_PREFLIGHT_ID=$preflight_id HERDR_RUNTIME_EXPECTED_HERDR_VERSION=$EXPECTED_HERDR_VERSION /opt/herdr-issue68-runtime-lab/root-shell.sh"',
    );
    expect(labScript).toContain(
      '--env "HERDR_RUNTIME_EXPECTED_HERDR_VERSION=$EXPECTED_HERDR_VERSION"',
    );
    expect(labScript).toContain('--env "HERDR_SOCKET_PATH=$socket" "$container" herdr --session');
    expect(labScript).toContain("root_helper_preflight=%s");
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

    expect(observer).toContain('from "@opencode/client/service"');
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

  it("builds the ordinary product TUI entry for an explicitly requested isolated trial", async () => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const build = join(temporary, "product-build");
    const labRoot = join(temporary, "labs");
    const evidenceRoot = join(temporary, "evidence");
    const marker = join(temporary, "docker-build-called");
    await import("node:fs/promises").then(({ mkdir }) => Promise.all([mkdir(bin), mkdir(build)]));
    await Promise.all([
      writeFile(join(build, "tui.js"), "export default {};\n"),
      writeFile(join(build, "passive-launcher.js"), "export {};\n"),
    ]);
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      `#!/bin/sh
if [ "$1" = "build" ]; then
  : > "${marker}"
  exit 0
fi
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  case "$3" in
    herdr-opencode251-issue68:*) exit 0 ;;
    *) exit 1 ;;
  esac
fi
if [ "$1" = "container" ] && [ "$2" = "inspect" ]; then exit 1; fi
exit 2
`,
    );
    chmodSync(fakeDocker, 0o700);

    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "build"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_ENTRY: "product",
        HERDR_RUNTIME_BUILD_DIR: build,
        HERDR_RUNTIME_LAB_ID: "product-entry-test",
        HERDR_RUNTIME_LAB_ROOT: labRoot,
        HERDR_RUNTIME_EVIDENCE_ROOT: evidenceRoot,
      },
    });

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(
      await import("node:fs/promises").then(({ access }) =>
        access(marker).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(true);
    const context = join(labRoot, "build-context-product-entry-test");
    const manifest = JSON.parse(
      await import("node:fs/promises").then(({ readFile }) =>
        readFile(join(context, "plugin", "package.json"), "utf8"),
      ),
    ) as { exports: { "./tui": { default: string } } };
    expect(manifest.exports["./tui"].default).toBe("./dist/tui.js");
    expect(
      await import("node:fs/promises").then(({ readdir }) =>
        readdir(join(context, "plugin", "dist")),
      ),
    ).toEqual(["passive-launcher.js", "tui.js"]);
  });

  it.each([
    ["lab", "product"],
    ["product", "lab"],
  ])("checks the %s to %s entry identity before Docker run", async (buildMode, startMode) => {
    const { built, started, ran } = await runEntryIdentity(buildMode, startMode);
    expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0);
    if (buildMode === startMode) {
      expect(started.status, `${started.stdout}\n${started.stderr}`).toBe(0);
      expect(ran).toBe(true);
    } else {
      expect(started.status).not.toBe(0);
      expect(`${started.stdout}\n${started.stderr}`).toContain("entry mode mismatch");
      expect(ran).toBe(false);
    }
  });

  it.each([
    ["missing", "", 0],
    ["unknown", "other", 0],
    ["unavailable", "", 1],
  ])("fails closed for %s image entry metadata", async (_condition, label, inspectFails) => {
    const temporary = await temporaryDirectory();
    const bin = join(temporary, "bin");
    const runMarker = join(temporary, "docker-run-called");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(bin));
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      `#!/bin/sh
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  if [ "\${3:-}" = "--format" ]; then
    [ "${inspectFails}" = "1" ] && exit 1
    printf '%s' "${label}"
    exit 0
  fi
  exit 0
fi
if [ "$1" = "container" ] && [ "$2" = "inspect" ]; then exit 1; fi
if [ "$1" = "run" ]; then : > "${runMarker}"; exit 0; fi
exit 2
`,
    );
    chmodSync(fakeDocker, 0o700);

    const result = spawnSync("bash", ["scripts/runtime-lab.sh", "start"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HERDR_RUNTIME_ENTRY: "lab",
        HERDR_RUNTIME_LAB_ID: "missing-identity-test",
      },
    });

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain("entry mode");
    expect(
      await import("node:fs/promises").then(({ access }) =>
        access(runMarker).then(
          () => true,
          () => false,
        ),
      ),
    ).toBe(false);
  });
});
