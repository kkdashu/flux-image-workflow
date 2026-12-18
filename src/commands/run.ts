import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CliError,
  errorMessage,
  type CommandContext,
} from "../lib/config.ts";
import {
  dryRunOption,
  hasHelp,
  helpOption,
  jsonOption,
  parseOptions,
  quietOption,
  rejectUnexpectedPositionals,
  requireOnePositional,
} from "../lib/args.ts";
import { resolveWithinDirectory } from "../lib/assets.ts";
import {
  printRunCleanHelp,
  printRunDiffHelp,
  printRunHelp,
  printRunListHelp,
  printRunShowHelp,
} from "../lib/help.ts";
import {
  listRuns,
  loadRun,
  type LoadedRun,
} from "../lib/run-store.ts";
import type { PromptFields } from "../lib/prompt.ts";

export async function runCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const action = args[0];
  if (!action || action === "-h" || action === "--help") {
    printRunHelp(context);
    return 0;
  }
  if (action === "show") {
    return await runShowCommand(args.slice(1), context);
  }
  if (action === "list") {
    return await runListCommand(args.slice(1), context);
  }
  if (action === "diff") {
    return await runDiffCommand(args.slice(1), context);
  }
  if (action === "clean") {
    return await runCleanCommand(args.slice(1), context);
  }
  throw new CliError(
    `run 的未知子命令："${action}"。\n\n用法: bun run cli run <show|list|diff|clean> [参数]`,
  );
}

export async function runShowCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(args, [jsonOption(), helpOption()], "run show ");
  if (hasHelp(parsed)) {
    printRunShowHelp(context);
    return 0;
  }
  const runId = requireOnePositional(parsed, "run show ");
  const loaded = await loadRun(context, runId);
  if (!loaded.normalized || !loaded.request) {
    throw new CliError(`无法读取 run ${runId}：${loaded.summary.error ?? "清单无效"}`);
  }
  if (parsed.booleans.json) {
    context.stdout(`${JSON.stringify({ request: loaded.request, artifact: loaded.artifact }, null, 2)}\n`);
    return 0;
  }

  const { normalized, artifact, summary } = loaded;
  const status = artifact?.status ?? "incomplete";
  const startedAt = artifact?.startedAt ?? loaded.request.createdAt;
  const endedAt = artifact?.endedAt ?? "(not finished)";
  const duration = artifact?.durationMs !== undefined ? `${artifact.durationMs} ms` : "(unknown)";
  const outputPath = artifact?.output && summary.outputPath
    ? summary.outputPath
    : artifact
      ? "(none)"
      : "(pending)";
  const outputHash = artifact?.output?.sha256 ?? "(none)";

  context.stdout(`Run ID: ${normalized.runId}\n`);
  context.stdout(`Run directory: ${summary.runDir}\n`);
  context.stdout(`Schema: v${normalized.schemaVersion}\n`);
  context.stdout(`Status: ${status}\n`);
  context.stdout(`Mode: ${normalized.mode}\n`);
  context.stdout(`Started: ${startedAt}\n`);
  context.stdout(`Ended: ${endedAt}\n`);
  context.stdout(`Duration: ${duration}\n`);
  context.stdout(`Model: ${normalized.model.id} (${normalized.model.baseModel})\n`);
  context.stdout(`Model path: ${normalized.model.resolvedModelPath}\n`);
  if (normalized.model.resolvedExecutable) {
    context.stdout(
      `MFLUX command: ${normalized.model.resolvedExecutable.executable} ` +
        `(${normalized.model.resolvedExecutable.mode})\n`,
    );
  }
  context.stdout(`Style: ${normalized.style.id}\n`);
  context.stdout(`Character: ${normalized.character?.id ?? "(none)"}\n`);
  if (normalized.recipe) {
    context.stdout(`Recipe: ${normalized.recipe.id}\n`);
  }
  context.stdout(`Seed: ${normalized.options.seed}\n`);
  context.stdout(`Dimensions: ${normalized.options.width}x${normalized.options.height}\n`);
  context.stdout(`Steps: ${normalized.options.steps}\n`);
  context.stdout(`Guidance: ${normalized.options.guidance}\n`);
  if (normalized.lora.length > 0) {
    context.stdout(
      `LoRA: ${normalized.lora.map((entry) => `${entry.path}:${entry.scale}`).join(", ")}\n`,
    );
  }
  context.stdout(`Prompt:\n${normalized.prompt}\n`);
  if (normalized.inputs.length === 0) {
    context.stdout("Input: (none; text-to-image)\n");
  } else {
    context.stdout(`Input: ${normalized.inputs[0]!.path}\n`);
    for (let index = 1; index < normalized.inputs.length; index += 1) {
      context.stdout(`Input ${index + 1}: ${normalized.inputs[index]!.path}\n`);
    }
  }
  printPromptFields(normalized.fields, context);
  context.stdout(`Output: ${outputPath}\n`);
  context.stdout(`Output SHA-256: ${outputHash}\n`);
  if (loaded.request.replayedFrom) {
    context.stdout(`Replayed from: ${loaded.request.replayedFrom}\n`);
  }
  if (artifact?.mfluxVersion) {
    context.stdout(`MFLUX version: ${artifact.mfluxVersion}\n`);
  }
  for (const warning of artifact?.warnings ?? []) {
    context.stdout(`Warning: ${warning}\n`);
  }
  if (artifact && artifact.errors.length > 0) {
    context.stdout(`Errors: ${artifact.errors.join("; ")}\n`);
  }
  return 0;
}

export async function runListCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(
    args,
    [
      { name: "status", kind: "value", valueName: "status" },
      { name: "style", kind: "value", valueName: "id" },
      { name: "character", kind: "value", valueName: "id|none" },
      { name: "fail", kind: "boolean" },
      { name: "limit", kind: "value", valueName: "n" },
      jsonOption(),
      quietOption(),
      helpOption(),
    ],
    "run list ",
  );
  if (hasHelp(parsed)) {
    printRunListHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "run list ");

  const statusFilter = parsed.values.status;
  if (
    statusFilter !== undefined &&
    !["succeeded", "failed", "incomplete", "invalid"].includes(statusFilter)
  ) {
    throw new CliError("--status 只能是 succeeded、failed、incomplete 或 invalid。");
  }
  let limit: number | null = null;
  if (parsed.values.limit !== undefined) {
    limit = Number(parsed.values.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new CliError("--limit 必须是正整数。");
    }
  }

  const runs = (await listRuns(context))
    .filter((run) => !statusFilter || run.summary.status === statusFilter)
    .filter((run) => !parsed.booleans.fail || run.summary.status === "failed")
    .filter((run) => parsed.values.style === undefined || run.summary.styleId === parsed.values.style)
    .filter((run) => {
      const filter = parsed.values.character;
      if (filter === undefined) {
        return true;
      }
      if (filter === "none") {
        return run.summary.characterId === null;
      }
      return run.summary.characterId === filter;
    })
    .sort((a, b) => compareRunsDescending(a, b));
  const selected = limit === null ? runs : runs.slice(0, limit);

  if (parsed.booleans.json) {
    context.stdout(`${JSON.stringify(selected.map((run) => run.summary), null, 2)}\n`);
    return 0;
  }
  if (selected.length === 0) {
    if (!parsed.booleans.quiet) {
      context.stdout("没有匹配的 run。\n");
    }
    return 0;
  }

  const rows = selected.map((run) => {
    const item = run.summary;
    return [
      item.runId,
      item.status,
      item.mode ?? "-",
      item.styleId ?? "-",
      item.characterId ?? "-",
      item.seed === null ? "-" : String(item.seed),
      item.width !== null && item.height !== null ? `${item.width}x${item.height}` : "-",
      item.createdAt ?? "-",
    ];
  });
  const headers = ["RUN ID", "STATUS", "MODE", "STYLE", "CHARACTER", "SEED", "SIZE", "CREATED"];
  const widths = headers.map((header, index) =>
    Math.min(48, Math.max(header.length, ...rows.map((row) => row[index]!.length))),
  );
  context.stdout(`${formatRow(headers, widths)}\n`);
  for (const row of rows) {
    context.stdout(`${formatRow(row, widths)}\n`);
  }
  return 0;
}

export async function runDiffCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(args, [jsonOption(), helpOption()], "run diff ");
  if (hasHelp(parsed)) {
    printRunDiffHelp(context);
    return 0;
  }
  if (parsed.positionals.length !== 2) {
    throw new CliError("用法: bun run cli run diff <run-a> <run-b> [选项]");
  }
  const [leftId, rightId] = parsed.positionals as [string, string];
  const [left, right] = await Promise.all([
    loadValidRun(context, leftId),
    loadValidRun(context, rightId),
  ]);
  const differences = buildDifferences(left, right);
  if (parsed.booleans.json) {
    context.stdout(
      `${JSON.stringify({ left: left.summary, right: right.summary, differences }, null, 2)}\n`,
    );
    return 0;
  }

  context.stdout(`Diff: ${leftId} <-> ${rightId}\n`);
  for (const difference of differences) {
    context.stdout(`${difference.field}: ${difference.equal ? "相同" : "不同"}\n`);
    if (!difference.equal || ["prompt", "model.id", "character.id", "output.sha256"].includes(difference.field)) {
      context.stdout(`  A: ${formatDiffValue(difference.left)}\n`);
      context.stdout(`  B: ${formatDiffValue(difference.right)}\n`);
    }
  }
  return 0;
}

export async function runCleanCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(
    args,
    [
      { name: "failed", kind: "boolean" },
      { name: "older-than", kind: "value", valueName: "duration" },
      { name: "yes", kind: "boolean" },
      dryRunOption(),
      jsonOption(),
      quietOption(),
      helpOption(),
    ],
    "run clean ",
  );
  if (hasHelp(parsed)) {
    printRunCleanHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "run clean ");

  const olderThan = parsed.values["older-than"];
  const cutoff = olderThan === undefined ? null : Date.now() - parseDurationMs(olderThan);
  const dryRun = parsed.booleans["dry-run"] === true || parsed.booleans.yes !== true;
  const runs = await listRuns(context);
  const selected = runs.filter((run) => {
    if (parsed.booleans.failed && run.summary.status !== "failed") {
      return false;
    }
    if (cutoff !== null) {
      const created = run.summary.createdAt ? Date.parse(run.summary.createdAt) : Number.NaN;
      if (!Number.isFinite(created) || created > cutoff) {
        return false;
      }
    }
    return true;
  });

  const deleted: string[] = [];
  if (!dryRun) {
    const runsRoot = join(context.projectRoot, "runs");
    for (const run of selected) {
      const safeTarget = resolveWithinDirectory(runsRoot, run.summary.runDir);
      try {
        await rm(safeTarget, { recursive: true, force: false });
        deleted.push(run.summary.runId);
      } catch (error) {
        throw new CliError(`清理 run ${run.summary.runId} 失败：${errorMessage(error)}`);
      }
    }
  }

  if (parsed.booleans.json) {
    context.stdout(
      `${JSON.stringify(
        {
          dryRun,
          filters: {
            failed: Boolean(parsed.booleans.failed),
            olderThan: olderThan ?? null,
          },
          matched: selected.map((run) => run.summary.runId),
          deleted,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  if (!parsed.booleans.quiet) {
    if (selected.length === 0) {
      context.stdout("没有匹配的 run 需要清理。\n");
    } else {
      context.stdout(dryRun ? "清理预览（未传 --yes，不会删除）：\n" : "已删除 run：\n");
      for (const run of selected) {
        context.stdout(`- ${run.summary.runId} (${run.summary.status})\n`);
      }
      context.stdout(`${dryRun ? "将删除" : "已删除"} ${selected.length} 个 run 目录。\n`);
    }
  }
  return 0;
}

async function loadValidRun(context: CommandContext, runId: string): Promise<LoadedRun> {
  const loaded = await loadRun(context, runId);
  if (!loaded.normalized) {
    throw new CliError(`无法读取 run ${runId}：${loaded.summary.error ?? "清单无效"}`);
  }
  return loaded;
}

function buildDifferences(left: LoadedRun, right: LoadedRun): Array<{
  field: string;
  equal: boolean;
  left: unknown;
  right: unknown;
}> {
  const a = left.normalized!;
  const b = right.normalized!;
  const pairs: Array<[string, unknown, unknown]> = [
    ["prompt", a.prompt, b.prompt],
    ["mode", a.mode, b.mode],
    ["style.id", a.style.id, b.style.id],
    ["model.id", a.model.id, b.model.id],
    ["model.baseModel", a.model.baseModel, b.model.baseModel],
    ["model.resolvedModelPath", a.model.resolvedModelPath, b.model.resolvedModelPath],
    ["character.id", a.character?.id ?? null, b.character?.id ?? null],
    ["character.identityPrompt", a.character?.identityPrompt ?? null, b.character?.identityPrompt ?? null],
    ["options.width", a.options.width, b.options.width],
    ["options.height", a.options.height, b.options.height],
    ["options.seed", a.options.seed, b.options.seed],
    ["options.steps", a.options.steps, b.options.steps],
    ["options.guidance", a.options.guidance, b.options.guidance],
    ["inputs.sha256", a.inputs.map((item) => item.sha256), b.inputs.map((item) => item.sha256)],
    [
      "output.sha256",
      left.artifact?.output?.sha256 ?? null,
      right.artifact?.output?.sha256 ?? null,
    ],
  ];
  return pairs.map(([field, leftValue, rightValue]) => ({
    field,
    equal: stableStringify(leftValue) === stableStringify(rightValue),
    left: leftValue,
    right: rightValue,
  }));
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value);
}

function formatDiffValue(value: unknown): string {
  if (value === null) {
    return "(none)";
  }
  if (typeof value === "string") {
    return value.includes("\n") ? JSON.stringify(value) : value;
  }
  return JSON.stringify(value);
}

function printPromptFields(
  fields: PromptFields,
  context: CommandContext,
): void {
  const labels: Array<[string, string | null]> = [
    ["Scene", fields.scene],
    ["Action", fields.action],
    ["Emotion", fields.emotion],
    ["Camera", fields.camera],
    ["Instruction", fields.instruction],
  ];
  for (const [label, value] of labels) {
    if (value) {
      context.stdout(`${label}: ${value}\n`);
    }
  }
}

function compareRunsDescending(a: LoadedRun, b: LoadedRun): number {
  const aTime = a.summary.createdAt ? Date.parse(a.summary.createdAt) : Number.NaN;
  const bTime = b.summary.createdAt ? Date.parse(b.summary.createdAt) : Number.NaN;
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
    return bTime - aTime;
  }
  return b.summary.runId.localeCompare(a.summary.runId);
}

function formatRow(row: string[], widths: number[]): string {
  return row
    .map((value, index) => {
      const width = widths[index]!;
      const text = value.length > width ? `${value.slice(0, Math.max(0, width - 1))}…` : value;
      return text.padEnd(width, " ");
    })
    .join("  ")
    .trimEnd();
}

function parseDurationMs(value: string): number {
  const match = /^(\d+)([mhdw])$/.exec(value.trim());
  if (!match) {
    throw new CliError("--older-than 必须形如 30m、12h、7d 或 2w。");
  }
  const amount = Number(match[1]);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new CliError("--older-than 的数值必须是正整数。");
  }
  const unit = match[2];
  const multiplier =
    unit === "m"
      ? 60_000
      : unit === "h"
        ? 3_600_000
        : unit === "d"
          ? 86_400_000
          : 604_800_000;
  return amount * multiplier;
}
