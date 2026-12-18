import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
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
import { formatUtcTimestamp } from "../lib/assets.ts";
import { printBatchHelp } from "../lib/help.ts";
import { writeManifestExclusive } from "../lib/manifest.ts";
import {
  executePreparedGeneration,
  parseGenerateJob,
  prepareGenerationVariants,
  type GenerateOptions,
  type PreparedGeneration,
} from "./generate.ts";

interface BatchJobSummary {
  index: number;
  name: string | null;
  mode: "text" | "edit" | null;
  style: string | null;
  character: string | null;
  inputs: string[];
  runId: string | null;
  runDirectory: string | null;
  status: "succeeded" | "failed";
  error: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
}

interface BatchSummary {
  schemaVersion: 2;
  batchId: string;
  jobsFile: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  status: "succeeded" | "failed";
  totals: {
    total: number;
    succeeded: number;
    failed: number;
  };
  jobs: BatchJobSummary[];
}

interface RawBatch {
  jobs: unknown[];
  defaults: Record<string, unknown>;
  matrix: Record<string, unknown[]>;
}

interface BatchEntry {
  summary: BatchJobSummary;
  prepared: PreparedGeneration | null;
}

export async function batchCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(
    args,
    [dryRunOption(), quietOption(), jsonOption(), helpOption()],
    "batch ",
  );
  if (hasHelp(parsed)) {
    printBatchHelp(context);
    return 0;
  }
  const jobsArgument = requireOnePositional(parsed, "batch ");
  const dryRun = parsed.booleans["dry-run"] === true;
  const quiet = parsed.booleans.quiet === true;
  const json = parsed.booleans.json === true;

  const jobsFile = resolve(context.cwd, jobsArgument);
  const batchFile = await readBatchFile(jobsFile);
  const batchStarted = new Date();
  const entries: BatchEntry[] = [];

  // Expand matrices and preflight every resulting generation before starting any inference.
  for (const [rawOffset, rawJob] of batchFile.jobs.entries()) {
    const expandedJobs = expandJobVariants(rawJob, batchFile.defaults, batchFile.matrix, rawOffset);
    for (const expanded of expandedJobs) {
      if (expanded.error || !expanded.value) {
        entries.push({
          summary: createFailedSummary(entries.length, rawJob, expanded.error ?? "任务无效。"),
          prepared: null,
        });
        continue;
      }

      try {
        const options = parseGenerateJob(expanded.value, `jobs[${expanded.sourceIndex}]`);
        const variants = await prepareGenerationVariants(options, context, {
          requireModel: !dryRun,
          requireExecutable: !dryRun,
        });
        for (const prepared of variants) {
          entries.push({
            summary: summaryFromPrepared(entries.length, prepared),
            prepared,
          });
        }
      } catch (error) {
        entries.push({
          summary: createFailedSummary(
            entries.length,
            expanded.value,
            errorMessage(error),
          ),
          prepared: null,
        });
      }
    }
  }

  if (dryRun) {
    const summaries = entries.map((entry) => entry.summary);
    if (json) {
      context.stdout(
        `${JSON.stringify(
          {
            dryRun: true,
            status: entries.every((entry) => entry.prepared) ? "ok" : "failed",
            jobs: entries.map((entry) =>
              entry.prepared
                ? {
                    ...entry.summary,
                    prompt: entry.prepared.prompt,
                    argv: entry.prepared.argv,
                    executable:
                      entry.prepared.executable.resolvedPath ??
                      entry.prepared.executable.candidate,
                    warnings: entry.prepared.warnings,
                  }
                : entry.summary,
            ),
          },
          null,
          2,
        )}\n`,
      );
    } else if (!quiet) {
      for (const entry of entries) {
        if (entry.prepared) {
          const { summary } = entry;
          context.stdout(
            `[${summary.index + 1}/${entries.length}] ${summary.name ?? "auto"}: ` +
              `${summary.mode ?? "unknown"} / ${summary.style ?? "unknown"}\n`,
          );
          context.stdout(`Prompt: ${entry.prepared.prompt}\n`);
          context.stdout(`Argv: ${JSON.stringify(entry.prepared.argv)}\n`);
        } else {
          context.stderr(
            `[${entry.summary.index + 1}/${entries.length}] ${entry.summary.name ?? "auto"}: ` +
              `failed preflight - ${entry.summary.error}\n`,
          );
        }
      }
    }
    return entries.every((entry) => entry.prepared) ? 0 : 1;
  }

  for (const entry of entries) {
    if (!entry.prepared) {
      continue;
    }
    const startedAt = new Date();
    try {
      const outcome = await executePreparedGeneration(entry.prepared, context);
      entry.summary.runId = outcome.runId;
      entry.summary.runDirectory = `runs/${outcome.runId}`;
      entry.summary.status = outcome.status;
      entry.summary.error = outcome.artifact.errors.join("; ") || null;
    } catch (error) {
      entry.summary.status = "failed";
      entry.summary.error = errorMessage(error);
    }
    const endedAt = new Date();
    entry.summary.startedAt = startedAt.toISOString();
    entry.summary.endedAt = endedAt.toISOString();
    entry.summary.durationMs = Math.max(0, endedAt.getTime() - startedAt.getTime());
  }

  const succeeded = entries.filter((entry) => entry.summary.status === "succeeded").length;
  const failed = entries.length - succeeded;
  const batchEnded = new Date();
  const batchId = `${formatUtcTimestamp(batchStarted)}-batch-${randomUUID().slice(0, 8)}`;
  const summary: BatchSummary = {
    schemaVersion: 2,
    batchId,
    jobsFile,
    startedAt: batchStarted.toISOString(),
    endedAt: batchEnded.toISOString(),
    durationMs: Math.max(0, batchEnded.getTime() - batchStarted.getTime()),
    status: failed === 0 ? "succeeded" : "failed",
    totals: {
      total: entries.length,
      succeeded,
      failed,
    },
    jobs: entries.map((entry) => entry.summary),
  };

  const runsDirectory = join(context.projectRoot, "runs");
  await mkdir(runsDirectory, { recursive: true });
  const summaryPath = join(runsDirectory, `${batchId}.json`);
  await writeManifestExclusive(summaryPath, summary);

  if (!quiet && !json) {
    for (const entry of entries) {
      const displayName = entry.summary.name ?? `job-${entry.summary.index + 1}`;
      if (entry.summary.status === "succeeded") {
        context.stdout(
          `[${entry.summary.index + 1}/${entries.length}] ${displayName}: succeeded (${entry.summary.runId})\n`,
        );
      } else {
        context.stderr(
          `[${entry.summary.index + 1}/${entries.length}] ${displayName}: failed` +
            `${entry.summary.error ? ` - ${entry.summary.error}` : ""}` +
            `${entry.summary.runId ? ` (${entry.summary.runId})` : ""}\n`,
        );
      }
    }
    context.stdout(`Batch: ${summary.status} (${succeeded} succeeded, ${failed} failed)\n`);
    context.stdout(`Batch summary: ${summaryPath}\n`);
  }
  if (json) {
    context.stdout(`${JSON.stringify({ ...summary, summaryPath }, null, 2)}\n`);
  }
  return summary.status === "succeeded" ? 0 : 1;
}

async function readBatchFile(filePath: string): Promise<RawBatch> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new CliError(`无法读取批量任务文件 ${filePath}：${errorMessage(error)}`);
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new CliError(`批量任务文件为空：${filePath}`);
    }
    return { jobs: parsed, defaults: {}, matrix: {} };
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new CliError(
      `批量任务文件必须是 JSON 数组，或包含 jobs 数组的对象：${filePath}`,
    );
  }
  const record = parsed as Record<string, unknown>;
  const allowed = new Set(["jobs", "defaults", "matrix", "variables"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new CliError(`批量任务文件包含未知顶层字段 "${key}"：${filePath}`);
    }
  }
  if (!Array.isArray(record.jobs)) {
    throw new CliError(`批量任务文件必须包含 jobs 数组：${filePath}`);
  }
  if (record.jobs.length === 0) {
    throw new CliError(`批量任务文件没有任务：${filePath}`);
  }
  const defaults = record.defaults === undefined ? {} : asObject(record.defaults, "defaults");
  const matrixValue = record.matrix ?? record.variables;
  return {
    jobs: record.jobs,
    defaults,
    matrix: matrixValue === undefined ? {} : asMatrix(matrixValue, "matrix"),
  };
}

function expandJobVariants(
  rawJob: unknown,
  defaults: Record<string, unknown>,
  topMatrix: Record<string, unknown[]>,
  sourceIndex: number,
): Array<{ value: Record<string, unknown> | null; sourceIndex: number; error: string | null }> {
  if (typeof rawJob !== "object" || rawJob === null || Array.isArray(rawJob)) {
    return [{ value: null, sourceIndex, error: `jobs[${sourceIndex}] 必须是 JSON 对象。` }];
  }
  const job = { ...(rawJob as Record<string, unknown>) };
  let jobMatrix: Record<string, unknown[]> = {};
  if (job.matrix !== undefined) {
    try {
      jobMatrix = asMatrix(job.matrix, `jobs[${sourceIndex}].matrix`);
    } catch (error) {
      return [{ value: null, sourceIndex, error: errorMessage(error) }];
    }
    delete job.matrix;
  }

  const merged: Record<string, unknown> = { ...defaults, ...job };
  if (Object.hasOwn(job, "inputs") && !Object.hasOwn(job, "input")) {
    delete merged.input;
  }
  if (Object.hasOwn(job, "input") && !Object.hasOwn(job, "inputs")) {
    delete merged.inputs;
  }
  if (Object.hasOwn(job, "prompt") && !Object.hasOwn(job, "promptFile") && !Object.hasOwn(job, "prompt-file")) {
    delete merged.promptFile;
    delete merged["prompt-file"];
  }
  if (
    (Object.hasOwn(job, "promptFile") || Object.hasOwn(job, "prompt-file")) &&
    !Object.hasOwn(job, "prompt")
  ) {
    delete merged.prompt;
  }

  const matrix = { ...topMatrix, ...jobMatrix };
  const keys = Object.keys(matrix).filter((key) => key !== "matrix");
  const combinations = cartesianMatrix(matrix, keys);
  return combinations.map((combination) => ({
    value: { ...merged, ...combination },
    sourceIndex,
    error: null,
  }));
}

function cartesianMatrix(
  matrix: Record<string, unknown[]>,
  keys: string[],
): Array<Record<string, unknown>> {
  if (keys.length === 0) {
    return [{}];
  }
  let combinations: Array<Record<string, unknown>> = [{}];
  for (const key of keys) {
    const values = matrix[key];
    if (!Array.isArray(values) || values.length === 0) {
      throw new CliError(`matrix.${key} 必须是非空数组。`);
    }
    const next: Array<Record<string, unknown>> = [];
    for (const base of combinations) {
      for (const value of values) {
        next.push({ ...base, [key]: value });
      }
    }
    combinations = next;
  }
  return combinations;
}

function summaryFromPrepared(index: number, prepared: PreparedGeneration): BatchJobSummary {
  return {
    index,
    name: prepared.options.name,
    mode: prepared.options.mode,
    style: prepared.options.style,
    character: prepared.options.character,
    inputs: [...prepared.inputPaths],
    runId: null,
    runDirectory: null,
    status: "failed",
    error: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
  };
}

function createFailedSummary(index: number, raw: unknown, error: string): BatchJobSummary {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const stringField = (key: string): string | null =>
    typeof record[key] === "string" ? (record[key] as string) : null;
  return {
    index,
    name: stringField("name"),
    mode: null,
    style: stringField("style"),
    character: stringField("character"),
    inputs: [],
    runId: null,
    runDirectory: null,
    status: "failed",
    error,
    startedAt: null,
    endedAt: null,
    durationMs: null,
  };
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError(`${label} 必须是 JSON 对象。`);
  }
  return value as Record<string, unknown>;
}

function asMatrix(value: unknown, label: string): Record<string, unknown[]> {
  const object = asObject(value, label);
  const result: Record<string, unknown[]> = {};
  for (const [key, entries] of Object.entries(object)) {
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new CliError(`${label}.${key} 必须是非空数组。`);
    }
    if (
      entries.some(
        (entry) =>
          (typeof entry !== "string" && typeof entry !== "number") ||
          (typeof entry === "number" && !Number.isFinite(entry)),
      )
    ) {
      throw new CliError(`${label}.${key} 只能包含字符串或有限数字。`);
    }
    result[key] = entries;
  }
  return result;
}
