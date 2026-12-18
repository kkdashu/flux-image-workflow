import { constants } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { CliError, errorMessage, type CommandContext } from "../lib/config.ts";
import {
  pathExists,
  regularFileSize,
  resolveRunDirectory,
  resolveWithinDirectory,
} from "../lib/assets.ts";
import { sha256File } from "../lib/hash.ts";
import {
  readManifest,
  writeManifestExclusive,
  type ApprovalRecord,
  type RunArtifact,
} from "../lib/manifest.ts";

interface ApproveOptions {
  runId: string;
  note: string | null;
}

export async function approveCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const options = parseApproveArgs(args);
  const runDir = await resolveRunDirectory(context.projectRoot, options.runId);
  const artifactPath = join(runDir, "artifact.json");
  const artifact = await readManifest<RunArtifact>(artifactPath, "artifact manifest");

  if (artifact.status !== "succeeded") {
    throw new CliError(
      `Run ${options.runId} cannot be approved because its status is "${artifact.status}".`,
    );
  }
  if (!artifact.output) {
    throw new CliError(`Run ${options.runId} has no recorded output artifact.`);
  }

  const sourceOutputPath = resolveWithinDirectory(runDir, artifact.output.path);
  if (!(await pathExists(sourceOutputPath))) {
    throw new CliError(`Run ${options.runId} output does not exist: ${sourceOutputPath}`);
  }
  const actualSize = await regularFileSize(sourceOutputPath);
  if (actualSize === null) {
    throw new CliError(`Run ${options.runId} output is not a regular file: ${sourceOutputPath}`);
  }
  const actualHash = await sha256File(sourceOutputPath);
  if (actualHash !== artifact.output.sha256 || actualSize !== artifact.output.sizeBytes) {
    throw new CliError(
      `Run ${options.runId} output does not match its artifact manifest; refusing to approve.`,
    );
  }

  const approvedRoot = join(context.projectRoot, "outputs", "approved");
  await mkdir(approvedRoot, { recursive: true });
  const approvalDir = join(approvedRoot, options.runId);
  if (await pathExists(approvalDir)) {
    throw new CliError(
      `Approval already exists for run ${options.runId}: ${approvalDir}. Refusing to overwrite.`,
    );
  }

  try {
    await mkdir(approvalDir);
  } catch (error) {
    if (isAlreadyExists(error)) {
      throw new CliError(
        `Approval already exists for run ${options.runId}: ${approvalDir}. Refusing to overwrite.`,
      );
    }
    throw new CliError(`Unable to create approval directory ${approvalDir}: ${errorMessage(error)}`);
  }

  try {
    const outputFilename = basename(sourceOutputPath);
    await copyFile(sourceOutputPath, join(approvalDir, outputFilename), constants.COPYFILE_EXCL);
    await copyFile(artifactPath, join(approvalDir, "artifact.json"), constants.COPYFILE_EXCL);

    const approval: ApprovalRecord = {
      schemaVersion: 1,
      approvedAt: new Date().toISOString(),
      runId: options.runId,
      replayedFrom: artifact.replayedFrom,
      note: options.note,
      sourceRunDirectory: `runs/${options.runId}`,
      output: { ...artifact.output },
      artifactSnapshot: "artifact.json",
    };
    await writeManifestExclusive(join(approvalDir, "approval.json"), approval);
  } catch (error) {
    await rm(approvalDir, { recursive: true, force: true });
    throw new CliError(`Unable to approve run ${options.runId}: ${errorMessage(error)}`);
  }

  context.stdout(`Approved run: ${options.runId}\n`);
  context.stdout(`Approval directory: ${approvalDir}\n`);
  context.stdout(`Output: ${join(approvalDir, basename(sourceOutputPath))}\n`);
  context.stdout(`Approval record: ${join(approvalDir, "approval.json")}\n`);
  return 0;
}

function parseApproveArgs(args: string[]): ApproveOptions {
  let runId: string | null = null;
  let note: string | null = null;
  let noteProvided = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) {
      continue;
    }
    if (argument === "--note" || argument.startsWith("--note=")) {
      if (noteProvided) {
        throw new CliError("Approve option was provided more than once: --note");
      }
      const inlineValue = argument.startsWith("--note=")
        ? argument.slice("--note=".length)
        : undefined;
      const value = inlineValue ?? args[index + 1];
      if (value === undefined) {
        throw new CliError("Missing value for approve option: --note");
      }
      if (inlineValue === undefined) {
        index += 1;
      }
      noteProvided = true;
      note = value.trim() || null;
      continue;
    }
    if (argument.startsWith("-")) {
      throw new CliError(`Unknown approve option: ${argument}`);
    }
    if (runId !== null) {
      throw new CliError(`Unexpected argument for approve: ${argument}`);
    }
    runId = argument;
  }

  if (!runId) {
    throw new CliError("Usage: bun run cli approve <run-id> [--note <text>]");
  }
  return { runId, note };
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EEXIST"
  );
}
