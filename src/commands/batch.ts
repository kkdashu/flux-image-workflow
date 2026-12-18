import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  CliError,
  errorMessage,
  type CommandContext,
} from "../lib/config.ts";
import {
  formatUtcTimestamp,
} from "../lib/assets.ts";
import { writeManifestExclusive } from "../lib/manifest.ts";
import {
  executePreparedGeneration,
  parseGenerateJob,
  prepareGeneration,
  type PreparedGeneration,
} from "./generate.ts";

interface BatchJobSummary {
  index: number;
  name: string | null;
  style: string | null;
  input: string | null;
  runId: string | null;
  runDirectory: string | null;
  status: "succeeded" | "failed";
  error: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
}

interface BatchSummary {
  schemaVersion: 1;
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

interface BatchEntry {
  summary: BatchJobSummary;
  prepared: PreparedGeneration | null;
}

export async function batchCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  if (args.length === 0) {
    throw new CliError("Usage: bun run cli batch <jobs.json>");
  }
  if (args.length > 1) {
    throw new CliError(`Unexpected argument for batch: ${args[1]}`);
  }
  const jobsArgument = args[0];
  if (!jobsArgument || jobsArgument.startsWith("-")) {
    throw new CliError("Usage: bun run cli batch <jobs.json>");
  }

  const jobsFile = resolve(context.cwd, jobsArgument);
  const rawJobs = await readJobsFile(jobsFile);
  const batchStarted = new Date();
  const entries: BatchEntry[] = [];

  // Parse and preflight every job before starting any potentially expensive generation.
  for (let index = 0; index < rawJobs.length; index += 1) {
    const rawJob = rawJobs[index];
    const style = extractDisplayField(rawJob, "style");
    const input = extractDisplayField(rawJob, "input");
    const name = extractDisplayField(rawJob, "name");
    const entry: BatchEntry = {
      summary: {
        index,
        name,
        style,
        input,
        runId: null,
        runDirectory: null,
        status: "failed",
        error: null,
        startedAt: null,
        endedAt: null,
        durationMs: null,
      },
      prepared: null,
    };

    try {
      const options = parseGenerateJob(rawJob, `jobs[${index}]`);
      entry.prepared = await prepareGeneration(options, context, {
        requireModel: true,
        requireExecutable: true,
      });
    } catch (error) {
      entry.summary.error = errorMessage(error);
    }
    entries.push(entry);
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
    schemaVersion: 1,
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
  return summary.status === "succeeded" ? 0 : 1;
}

async function readJobsFile(filePath: string): Promise<unknown[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    throw new CliError(`Unable to read batch jobs file ${filePath}: ${errorMessage(error)}`);
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      throw new CliError(`Batch jobs file is empty: ${filePath}`);
    }
    return parsed;
  }

  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "jobs" in parsed &&
    Array.isArray((parsed as { jobs?: unknown }).jobs)
  ) {
    const jobs = (parsed as { jobs: unknown[] }).jobs;
    if (jobs.length === 0) {
      throw new CliError(`Batch jobs file has no jobs: ${filePath}`);
    }
    return jobs;
  }

  throw new CliError(
    `Batch jobs file must contain a JSON array or an object with a "jobs" array: ${filePath}`,
  );
}

function extractDisplayField(value: unknown, field: string): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = (value as Record<string, unknown>)[field];
  return typeof candidate === "string" ? candidate : null;
}
