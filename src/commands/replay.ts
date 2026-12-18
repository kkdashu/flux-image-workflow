import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  CliError,
  type CommandContext,
} from "../lib/config.ts";
import {
  createRunDirectory,
  formatUtcTimestamp,
  isSafeRelativeOutputPath,
  resolveRunDirectory,
  validateSlug,
} from "../lib/assets.ts";
import { sha256Text } from "../lib/hash.ts";
import {
  readManifest,
  writeManifest,
  type RunCommandManifest,
  type RunHashes,
  type RunRequest,
} from "../lib/manifest.ts";
import {
  executeRunCommand,
  type GenerationOutcome,
} from "./generate.ts";

interface ReplayOptions {
  runId: string;
  dryRun: boolean;
}

export async function replayCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const options = parseReplayArgs(args);
  const sourceRunDir = await resolveRunDirectory(context.projectRoot, options.runId);
  const sourceRequest = await readManifest<RunRequest>(
    join(sourceRunDir, "request.json"),
    "request manifest",
  );
  const sourceCommand = await readManifest<RunCommandManifest>(
    join(sourceRunDir, "command.json"),
    "command manifest",
  );

  validateReplayInputs(options.runId, sourceRequest, sourceCommand);

  const slug = sourceRequest.options.name;
  const argv = [...sourceCommand.argv];
  const prompt = extractFlagValue(argv, "--prompt") ?? sourceRequest.prompt;
  const outputArgument = sourceCommand.outputArgument;
  const inputSha256 = sourceRequest.input.sha256;
  const promptSha256 = sha256Text(prompt);

  if (options.dryRun) {
    const plannedRunDir = join(
      context.projectRoot,
      "runs",
      `${formatUtcTimestamp(new Date())}-${slug}`,
    );
    context.stdout("Replay dry run: no files written and MFLUX was not executed.\n");
    context.stdout(`Replayed from: ${options.runId}\n`);
    context.stdout(`Run directory (planned): ${plannedRunDir}\n`);
    context.stdout(`Executable: ${sourceCommand.executable}\n`);
    context.stdout(`Argv: ${JSON.stringify(argv)}\n`);
    context.stdout(`Environment: ${JSON.stringify(sourceCommand.environment)}\n`);
    context.stdout(`Cwd (when executed): ${plannedRunDir}\n`);
    return 0;
  }

  const created = await createRunDirectory(context.projectRoot, slug);
  const createdAt = new Date().toISOString();
  const request: RunRequest = {
    ...sourceRequest,
    runId: created.runId,
    createdAt,
    replayedFrom: options.runId,
    output: {
      filename: basename(outputArgument),
      path: outputArgument,
    },
    prompt,
    input: {
      ...sourceRequest.input,
      sha256: inputSha256,
    },
  };
  const command: RunCommandManifest = {
    schemaVersion: 1,
    executable: sourceCommand.executable,
    argv,
    environment: { ...sourceCommand.environment },
    unsetEnvironment: [...sourceCommand.unsetEnvironment],
    cwd: created.runDir,
    outputArgument,
    replayedFrom: options.runId,
  };
  const hashes: RunHashes = {
    schemaVersion: 1,
    algorithm: "sha256",
    inputSha256,
    promptSha256,
  };

  await writeManifest(join(created.runDir, "request.json"), request);
  await writeManifest(join(created.runDir, "command.json"), command);
  await writeManifest(join(created.runDir, "hashes.json"), hashes);
  await writeFile(join(created.runDir, "prompt.txt"), prompt, "utf8");

  const outcome = await executeRunCommand(
    {
      runId: created.runId,
      runDir: created.runDir,
      replayedFrom: options.runId,
      request,
      command,
      hashes,
    },
    context,
  );
  printReplayOutcome(outcome, context);
  return outcome.status === "succeeded" ? 0 : 1;
}

function parseReplayArgs(args: string[]): ReplayOptions {
  let runId: string | null = null;
  let dryRun = false;

  for (const argument of args) {
    if (argument === "--dry-run") {
      if (dryRun) {
        throw new CliError("Replay option was provided more than once: --dry-run");
      }
      dryRun = true;
      continue;
    }
    if (argument.startsWith("-")) {
      throw new CliError(`Unknown replay option: ${argument}`);
    }
    if (runId !== null) {
      throw new CliError(`Unexpected argument for replay: ${argument}`);
    }
    runId = argument;
  }

  if (!runId) {
    throw new CliError("Usage: bun run cli replay <run-id> [--dry-run]");
  }
  return { runId, dryRun };
}

function validateReplayInputs(
  sourceRunId: string,
  request: RunRequest,
  command: RunCommandManifest,
): void {
  if (
    typeof request !== "object" ||
    request === null ||
    typeof request.options?.name !== "string"
  ) {
    throw new CliError(`Replay source ${sourceRunId} has an invalid request manifest.`);
  }
  validateSlug(request.options.name);

  if (
    typeof command !== "object" ||
    command === null ||
    typeof command.executable !== "string" ||
    command.executable.trim() === "" ||
    !Array.isArray(command.argv) ||
    command.argv.some((argument) => typeof argument !== "string") ||
    typeof command.environment !== "object" ||
    command.environment === null ||
    Array.isArray(command.environment) ||
    !Array.isArray(command.unsetEnvironment) ||
    command.unsetEnvironment.some((key) => typeof key !== "string") ||
    typeof command.outputArgument !== "string"
  ) {
    throw new CliError(`Replay source ${sourceRunId} has an invalid command manifest.`);
  }

  if (!isSafeRelativeOutputPath(command.outputArgument)) {
    throw new CliError(
      `Replay source ${sourceRunId} uses an unsafe output path: ${command.outputArgument}`,
    );
  }
  const argvOutput = extractFlagValue(command.argv, "--output");
  if (argvOutput !== command.outputArgument) {
    throw new CliError(
      `Replay source ${sourceRunId} has inconsistent --output metadata: ` +
        `argv has ${JSON.stringify(argvOutput)}, command manifest has ${JSON.stringify(command.outputArgument)}.`,
    );
  }
}

function extractFlagValue(argv: string[], flag: string): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === flag) {
      return argv[index + 1] ?? null;
    }
    if (argument?.startsWith(`${flag}=`)) {
      return argument.slice(flag.length + 1);
    }
  }
  return null;
}

function printReplayOutcome(outcome: GenerationOutcome, context: CommandContext): void {
  if (outcome.status === "succeeded") {
    context.stdout(`Replay ${outcome.runId}: succeeded\n`);
    context.stdout(`Replayed from: ${outcome.artifact.replayedFrom ?? "unknown"}\n`);
    context.stdout(`Run directory: ${outcome.runDir}\n`);
    if (outcome.artifact.output) {
      context.stdout(`Output: ${join(outcome.runDir, outcome.artifact.output.path)}\n`);
      context.stdout(`Output SHA-256: ${outcome.artifact.output.sha256}\n`);
    }
    return;
  }

  context.stderr(`Replay ${outcome.runId}: failed\n`);
  context.stderr(`Run directory: ${outcome.runDir}\n`);
  for (const error of outcome.artifact.errors) {
    context.stderr(`Error: ${error}\n`);
  }
}
