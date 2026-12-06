import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  buildProbeEnvironment,
  resolveVerifiedChildExecutable,
  terminateUnverifiedChild,
  verifySpawnedExecutable,
} from "../src/child-executable.js";

const server = { pid: 42, version: "2.3.2" };
const verifiedExecutable = "/workspace/opencode-v2-2.3.2/opencode";
const executableFile = { isFile: true, executableBits: true };
const secrets = {
  PATH: "/usr/bin",
  HOME: "/home/test",
  TERM: "xterm-256color",
  XDG_STATE_HOME: "/home/test/.local/state",
  HERDR_ENV: "1",
  HERDR_CHILD_PANES_TARGET: "encoded-target",
  OPENCODE_PASSWORD: "must-not-propagate",
  OPENCODE_SERVER_PASSWORD: "must-not-propagate",
  AWS_SECRET_ACCESS_KEY: "must-not-propagate",
};

describe("child executable compatibility probe environment", () => {
  it("keeps credentials and passive handoff markers out of the probe environment (EXE-07)", () => {
    const environment = buildProbeEnvironment(secrets);
    expect(Object.keys(environment).sort()).toEqual(["HOME", "PATH"]);
    const serialized = JSON.stringify(environment);
    expect(serialized).not.toContain("must-not-propagate");
    expect(serialized).not.toContain("HERDR_");
    expect(serialized).not.toContain("XDG_");
    expect(serialized).not.toContain("TERM");
  });
});

describe("verified service executable selection", () => {
  it("allows the kernel-attested image of the authenticated service process (EXE-01)", async () => {
    const executable = await resolveVerifiedChildExecutable({
      server,
      parentEnvironment: secrets,
      deps: {
        readExecutableImage: async () => verifiedExecutable,
        inspectExecutableFile: async () => executableFile,
        reportVersion: async () => "opencode 2.3.2\n",
      },
    });
    expect(executable).toBe(verifiedExecutable);
  });

  it("passes only the allowlisted environment to the compatibility probe (EXE-07)", async () => {
    const reportVersion = vi.fn(async () => "opencode 2.3.2\n");
    await resolveVerifiedChildExecutable({
      server,
      parentEnvironment: secrets,
      deps: {
        readExecutableImage: async () => verifiedExecutable,
        inspectExecutableFile: async () => executableFile,
        reportVersion,
      },
    });
    expect(reportVersion).toHaveBeenCalledWith(verifiedExecutable, {
      PATH: "/usr/bin",
      HOME: "/home/test",
    });
  });

  it("rejects a wrapper interpreter image whose honest report carries no verified version (EXE-03)", async () => {
    const executable = await resolveVerifiedChildExecutable({
      server,
      parentEnvironment: secrets,
      deps: {
        // A wrapper that stays a script leaves the interpreter as the image;
        // the kernel therefore never exposes the wrapper itself.
        readExecutableImage: async () => "/usr/bin/bash",
        inspectExecutableFile: async () => executableFile,
        reportVersion: async (_executable, environment) => {
          expect(environment).toEqual({ PATH: "/usr/bin", HOME: "/home/test" });
          return "GNU bash, version 5.2.21(1)-release\n";
        },
      },
    });
    expect(executable).toBeUndefined();
  });

  it("rejects a non-matching or near-matching version report (EXE-04)", async () => {
    for (const reported of ["opencode 1.19.6\n", "opencode 2.3.28\n", "2.3.2-beta\n", "9.9.9\n"]) {
      const executable = await resolveVerifiedChildExecutable({
        server,
        parentEnvironment: secrets,
        deps: {
          readExecutableImage: async () => verifiedExecutable,
          inspectExecutableFile: async () => executableFile,
          reportVersion: async () => reported,
        },
      });
      expect(executable, reported).toBeUndefined();
    }
  });

  it("denies when the execution identity is unknown or unusable (EXE-05)", async () => {
    for (const image of [
      undefined,
      "opencode",
      "relative/opencode",
      "/workspace/opencode\x00evil",
      "/workspace/opencode\n--server",
    ]) {
      const executable = await resolveVerifiedChildExecutable({
        server,
        parentEnvironment: secrets,
        deps: {
          readExecutableImage: async () => image,
          inspectExecutableFile: async () => executableFile,
          reportVersion: async () => "opencode 2.3.2\n",
        },
      });
      expect(executable, image).toBeUndefined();
    }
  });

  it("denies when the executable file is absent or not runnable (EXE-05)", async () => {
    for (const file of [
      undefined,
      { isFile: false, executableBits: true },
      { isFile: true, executableBits: false },
    ]) {
      const executable = await resolveVerifiedChildExecutable({
        server,
        parentEnvironment: secrets,
        deps: {
          readExecutableImage: async () => verifiedExecutable,
          inspectExecutableFile: async () => file,
          reportVersion: async () => "opencode 2.3.2\n",
        },
      });
      expect(executable, JSON.stringify(file)).toBeUndefined();
    }
  });

  it("denies when the compatibility probe fails or times out (EXE-06)", async () => {
    for (const report of [undefined, Promise.reject(new Error("probe timed out"))]) {
      const executable = await resolveVerifiedChildExecutable({
        server,
        parentEnvironment: secrets,
        deps: {
          readExecutableImage: async () => verifiedExecutable,
          inspectExecutableFile: async () => executableFile,
          reportVersion: async () => report,
        },
      });
      expect(executable).toBeUndefined();
    }
  });

  it("selects through the real kernel image and version probe without credentials", async () => {
    const executable = await resolveVerifiedChildExecutable({
      server: { pid: process.pid, version: process.versions.node },
      parentEnvironment: secrets,
    });
    expect(executable).toBe(process.execPath);
  });

  it("denies a real image whose version report does not match the verified service", async () => {
    const executable = await resolveVerifiedChildExecutable({
      server: { pid: process.pid, version: "9.9.9-mismatch" },
      parentEnvironment: secrets,
    });
    expect(executable).toBeUndefined();
  });
});

describe("spawned executable binding", () => {
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("confirms that the spawned child is exactly the verified executable (EXE-08)", async () => {
    let reads = 0;
    const check = await verifySpawnedExecutable({ pid: 4242 }, verifiedExecutable, {
      readExecutableImage: async () => {
        reads += 1;
        return reads === 1 ? "/usr/bin/node" : verifiedExecutable;
      },
      delay: () => Promise.resolve(),
      attempts: 3,
    });
    expect(check).toBe("match");
    expect(reads).toBe(2);
  });

  it("flags a spawned image that differs from the verified executable", async () => {
    const check = await verifySpawnedExecutable({ pid: 4242 }, verifiedExecutable, {
      readExecutableImage: async () => "/usr/bin/other-binary",
      delay: () => Promise.resolve(),
      attempts: 3,
    });
    expect(check).toBe("mismatch");
  });

  it("treats an ENOENT image read as an exited child (EXE-12)", async () => {
    const check = await verifySpawnedExecutable({ pid: 4242 }, verifiedExecutable, {
      readExecutableImage: async () => {
        throw Object.assign(new Error("process exited"), { code: "ENOENT" });
      },
      delay: () => Promise.resolve(),
      attempts: 2,
    });
    expect(check).toBe("exited");
  });

  it("treats a non-ENOENT image read failure as unverifiable (EXE-12)", async () => {
    const check = await verifySpawnedExecutable({ pid: 4242 }, verifiedExecutable, {
      readExecutableImage: async () => {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      },
      delay: () => Promise.resolve(),
      attempts: 2,
    });
    expect(check).toBe("unverifiable");
  });

  it.runIf(process.platform === "linux")("classifies a missing /proc image as exited", async () => {
    const check = await verifySpawnedExecutable(
      { pid: Number.MAX_SAFE_INTEGER },
      verifiedExecutable,
    );
    expect(check).toBe("exited");
  });

  it("terminates a spawned child when its executable image is unverifiable", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], {
      stdio: "ignore",
    });
    try {
      expect(terminateUnverifiedChild(child, "unverifiable")).toBe(true);
      const [code, signal] = await once(child, "exit");
      expect(code).toBeNull();
      expect(signal).toBe("SIGKILL");
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });

  it("treats an unreportable child as exited instead of mismatched (EXE-12)", async () => {
    const check = await verifySpawnedExecutable({}, verifiedExecutable);
    expect(check).toBe("exited");
  });

  it.runIf(process.platform === "linux")(
    "confirms the real kernel image of a spawned child process",
    async () => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], {
        stdio: "ignore",
      });
      try {
        const check = await verifySpawnedExecutable(child, process.execPath);
        expect(check).toBe("match");
      } finally {
        child.kill("SIGKILL");
      }
    },
  );

  it.runIf(process.platform === "linux")(
    "flags a real spawned child whose image differs from the verified target",
    async () => {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], {
        stdio: "ignore",
      });
      try {
        const check = await verifySpawnedExecutable(child, "/nonexistent/verified-opencode");
        expect(check).toBe("mismatch");
      } finally {
        child.kill("SIGKILL");
      }
    },
  );
});
