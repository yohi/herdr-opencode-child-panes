import { z } from "zod";
import type { Logger } from "./logger.js";
import { type MutationResult, classifyMutation } from "./mutation-result.js";
import { runCommand } from "./run-command.js";
import {
  type ManagedLayout,
  managedLayoutSchema,
  paneInfoResponseSchema,
  paneLayoutSchema,
  splitPaneResponseSchema,
} from "./schemas.js";
import type {
  HerdrClient,
  PaneInfo,
  PaneLayout,
  ResizePaneInput,
  SplitPaneInput,
} from "./types.js";

const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function classifyError(error: unknown): { readonly code: string } {
  if (
    error instanceof Error &&
    "code" in error &&
    (typeof error.code === "string" || typeof error.code === "number")
  ) {
    return { code: String(error.code) };
  }
  return { code: "UNKNOWN" };
}

export function subcommandName(argv: readonly string[]): string {
  if (argv.length >= 2) {
    return `${argv[0]} ${argv[1]}`;
  }
  return argv[0] ?? "herdr";
}

export type Runner = (
  herdrPath: string,
  argv: readonly string[],
  timeoutMs: number,
) => Promise<string>;

function defaultRunner(
  herdrPath: string,
  argv: readonly string[],
  timeoutMs: number,
): Promise<string> {
  return runCommand(herdrPath, argv, timeoutMs);
}

type TypedMutation = {
  readonly kind: "split" | "run" | "resize" | "close";
  readonly paneId: string;
  readonly command?: string;
  readonly direction?: "up" | "down" | "right";
  readonly amount?: number;
  readonly ratio?: number;
  readonly noFocus?: boolean;
};

export type TypedMutationEvidence = {
  readonly kind: TypedMutation["kind"];
  readonly pane?: PaneInfo;
  readonly phase?: "command-admission";
};

function validPaneId(value: string): boolean {
  return value.trim().length > 0 && !value.startsWith("-") && !value.includes("\0");
}

export type PaneReadResult =
  | { readonly status: "found"; readonly pane: PaneInfo }
  | { readonly status: "absent" }
  | { readonly status: "unknown"; readonly reason: string };

function confirmedMissing(error: unknown): boolean {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    error.code !== 1 ||
    ("signal" in error && error.signal) ||
    ("killed" in error && error.killed)
  )
    return false;
  // Herdr 0.9.4 prints the structured error on standard error; stdout is checked first
  // only so a runner that reports it there keeps working.
  const streams = ["stdout", "stderr"].map((key) =>
    key in error && typeof (error as Record<string, unknown>)[key] === "string"
      ? ((error as Record<string, unknown>)[key] as string)
      : "",
  );
  const body = streams.find((text) => text.trim() !== "");
  if (body === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    return z
      .object({
        id: z.string().min(1),
        error: z.object({ code: z.literal("pane_not_found"), message: z.string() }),
      })
      .safeParse(parsed).success;
  } catch {
    return false;
  }
}

/**
 * Safety boundary for future guards. Verification must use authoritative,
 * operation-specific evidence; notably run verification is command admission,
 * never proof of Child TUI startup. No retry or cleanup is performed here.
 */
export function createTypedHerdrClient(options: CreateHerdrClientOptions = {}) {
  const path = options.herdrPath ?? "herdr";
  const timeout = options.timeoutMs ?? 5000;
  const runner = options.runner ?? defaultRunner;
  const invoke = (args: readonly string[]) => runner(path, args, timeout);
  return {
    async getLayoutSnapshot(paneId: string): Promise<ManagedLayout | undefined> {
      if (!validPaneId(paneId)) return;
      try {
        const response = z
          .object({ result: z.object({ layout: managedLayoutSchema }) })
          .parse(JSON.parse(await invoke(["pane", "layout", "--pane", paneId])));
        const layout = response.result.layout;
        if (!layout.panes.some((pane) => pane.pane_id === paneId)) return;
        return layout;
      } catch {
        return;
      }
    },
    async getLayout(
      paneId: string,
    ): Promise<
      | { readonly status: "found"; readonly paneIds: readonly string[] }
      | { readonly status: "unknown" }
    > {
      if (!validPaneId(paneId)) return { status: "unknown" };
      try {
        const response = paneLayoutSchema.parse(
          JSON.parse(await invoke(["pane", "layout", "--pane", paneId])),
        );
        const paneIds = response.result.layout.panes.map((pane) => pane.pane_id);
        if (!paneIds.includes(paneId) || new Set(paneIds).size !== paneIds.length)
          return { status: "unknown" };
        return { status: "found", paneIds };
      } catch {
        return { status: "unknown" };
      }
    },
    async getPane(paneId: string): Promise<PaneReadResult> {
      if (!validPaneId(paneId)) return { status: "unknown", reason: "invalid-pane" };
      try {
        const response = paneInfoResponseSchema.parse(
          JSON.parse(await invoke(["pane", "get", paneId])),
        );
        if (response.result.pane.pane_id !== paneId)
          return { status: "unknown", reason: "pane-mismatch" };
        return { status: "found", pane: response.result.pane };
      } catch (error) {
        return confirmedMissing(error)
          ? { status: "absent" }
          : { status: "unknown", reason: "pane-read-failed" };
      }
    },
    async mutate(
      input: TypedMutation,
      verify: (result: TypedMutationEvidence) => Promise<boolean>,
    ): Promise<MutationResult<TypedMutationEvidence>> {
      if (
        !["split", "run", "resize", "close"].includes(input.kind) ||
        !validPaneId(input.paneId) ||
        (input.kind === "run" && !input.command?.trim()) ||
        (input.kind === "resize" &&
          (!input.direction ||
            !["up", "down"].includes(input.direction) ||
            !Number.isFinite(input.amount) ||
            (input.amount ?? 0) <= 0)) ||
        (input.kind === "split" &&
          input.direction &&
          !["right", "down"].includes(input.direction)) ||
        (input.kind === "split" &&
          input.ratio !== undefined &&
          (!Number.isFinite(input.ratio) || input.ratio <= 0 || input.ratio >= 1))
      ) {
        return { status: "rejected", reason: "invalid-input" };
      }
      const argv =
        input.kind === "split"
          ? [
              "pane",
              "split",
              "--pane",
              input.paneId,
              ...(input.direction ? ["--direction", input.direction] : []),
              ...(input.ratio === undefined ? [] : ["--ratio", String(input.ratio)]),
              ...(input.noFocus ? ["--no-focus"] : []),
            ]
          : input.kind === "run"
            ? ["pane", "run", input.paneId, input.command ?? ""]
            : input.kind === "resize"
              ? [
                  "pane",
                  "resize",
                  "--pane",
                  input.paneId,
                  "--direction",
                  input.direction ?? "",
                  "--amount",
                  String(input.amount),
                ]
              : ["pane", "close", input.paneId];
      let evidence: TypedMutationEvidence =
        input.kind === "run" ? { kind: "run", phase: "command-admission" } : { kind: input.kind };
      return classifyMutation(
        async () => {
          const output = await invoke(argv);
          if (input.kind === "split") {
            const parsed = splitPaneResponseSchema.parse(JSON.parse(output));
            if (!parsed.result.pane.terminal_id || parsed.result.pane.pane_id === input.paneId)
              throw new Error("invalid-split-identity");
            evidence = { kind: input.kind, pane: parsed.result.pane };
          } else if (input.kind === "resize") {
            const parsed = z
              .object({
                result: z.object({
                  type: z.literal("pane_resize"),
                  resize: z.object({
                    pane_id: z.string(),
                    changed: z.boolean(),
                    focused_pane_id: z.string(),
                    layout: paneLayoutSchema.shape.result.shape.layout.extend({
                      workspace_id: z.string().min(1),
                      tab_id: z.string().min(1),
                      zoomed: z.boolean(),
                      focused_pane_id: z.string().min(1),
                      area: z.object({
                        x: z.number().int().nonnegative(),
                        y: z.number().int().nonnegative(),
                        width: z.number().int().nonnegative(),
                        height: z.number().int().nonnegative(),
                      }),
                    }),
                  }),
                }),
              })
              .parse(JSON.parse(output));
            if (parsed.result.resize.pane_id !== input.paneId) throw new Error("pane-mismatch");
            if (!parsed.result.resize.changed) return { kind: "not-applied" as const };
          } else if (input.kind === "close") {
            z.object({ result: z.object({ type: z.literal("ok") }) }).parse(JSON.parse(output));
          } else if (output.trim() !== "") {
            throw new Error("unexpected-run-output");
          }
          return { kind: "admitted" as const };
        },
        async () => ((await verify(evidence)) === true ? evidence : undefined),
      );
    },
  };
}

export interface CreateHerdrClientOptions {
  readonly herdrPath?: string;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
  readonly runner?: Runner;
}

export function createHerdrClient(options: CreateHerdrClientOptions = {}): HerdrClient {
  const herdrPath = options.herdrPath ?? "herdr";
  const timeoutMs = options.timeoutMs ?? 5000;
  const logger = options.logger ?? noopLogger;
  const runner = options.runner ?? defaultRunner;

  async function run(argv: readonly string[]): Promise<string> {
    return runner(herdrPath, argv, timeoutMs);
  }

  async function runJson<T>(argv: readonly string[], schema: z.ZodType<T>): Promise<T | null> {
    let stdout: string;
    try {
      stdout = await run(argv);
    } catch (error) {
      const { code } = classifyError(error);
      logger.warn(`Herdr ${subcommandName(argv)} command failed`, {
        code,
      });
      return null;
    }

    try {
      const raw: unknown = JSON.parse(stdout);
      return schema.parse(raw);
    } catch (error) {
      const code =
        error instanceof SyntaxError
          ? "INVALID_JSON"
          : error instanceof z.ZodError
            ? "INVALID_RESPONSE"
            : "UNKNOWN";
      logger.warn(`Herdr ${subcommandName(argv)} command failed`, {
        code,
      });
      return null;
    }
  }

  async function runVoid(argv: readonly string[]): Promise<boolean> {
    try {
      await run(argv);
      return true;
    } catch (error) {
      const { code } = classifyError(error);
      logger.warn(`Herdr ${subcommandName(argv)} command failed`, {
        code,
      });
      return false;
    }
  }

  return {
    async getPane(paneId: string): Promise<PaneInfo | null> {
      const response = await runJson(["pane", "get", paneId], paneInfoResponseSchema);
      return response?.result.pane ?? null;
    },

    async getPaneLayout(paneId: string): Promise<PaneLayout | null> {
      const response = await runJson(["pane", "layout", "--pane", paneId], paneLayoutSchema);
      if (!response) {
        return null;
      }
      const layout = response.result.layout;
      const pane = layout.panes.find((candidate) => candidate.pane_id === paneId);
      if (!pane) {
        return null;
      }
      const direction = layout.splits[0]?.direction;
      return {
        paneId,
        width: pane.rect.width,
        height: pane.rect.height,
        ...(direction === undefined ? {} : { direction }),
      };
    },

    async splitPane(input: SplitPaneInput): Promise<string | null> {
      const argv = ["pane", "split", "--pane", input.paneId];
      if (input.direction !== undefined && input.direction !== "auto") {
        argv.push("--direction", input.direction);
      }
      if (input.ratio !== undefined) {
        argv.push("--ratio", String(input.ratio));
      }
      if (input.command !== undefined) {
        argv.push("--command", input.command);
      }
      for (const [key, value] of Object.entries(input.env ?? {})) {
        argv.push("--env", `${key}=${value}`);
      }
      if (input.noFocus) {
        argv.push("--no-focus");
      }
      const result = await runJson(argv, splitPaneResponseSchema);
      return result?.result.pane.pane_id ?? null;
    },

    async resizePane(input: ResizePaneInput): Promise<boolean> {
      return runVoid([
        "pane",
        "resize",
        "--pane",
        input.paneId,
        "--direction",
        input.direction,
        "--amount",
        String(input.amount),
      ]);
    },

    async runInPane(paneId: string, command: string): Promise<boolean> {
      return runVoid(["pane", "run", paneId, command]);
    },

    async closePane(paneId: string): Promise<boolean> {
      return runVoid(["pane", "close", paneId]);
    },
  };
}
