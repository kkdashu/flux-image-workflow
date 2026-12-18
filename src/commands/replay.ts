import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { CliError, type CommandContext } from "../lib/config.ts";
import {
  dryRunOption,
  hasHelp,
  helpOption,
  jsonOption,
  parseOptions,
  quietOption,
  requireOnePositional,
} from "../lib/args.ts";
import {
  createRunDirectory,
  formatUtcTimestamp,
  isSafeRelativeOutputPath,
} from "../lib/assets.ts";
import { printReplayHelp } from "../lib/help.ts";
import { sha256Text } from "../lib/hash.ts";
import {
  readManifest,
  writeManifest,
  type RunCommandManifest,
  type RunHashes,
  type RunRequestV2,
} from "../lib/manifest.ts";
import { loadRun } from "../lib/run-store.ts";
import {
  executeRunCommand,
  type GenerationOutcome,
} from "./generate.ts";

interface ReplayOptions {
  runId: string;
  dryRun: boolean;
  quiet: boolean;
  json: boolean;
}

export async function replayCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(
    args,
    [dryRunOption(), quietOption(), jsonOption(), helpOption()],
    "replay ",
  );
  if (hasHelp(parsed)) {
    printReplayHelp(context);
    return 0;
  }
  const options: ReplayOptions = {
    runId: requireOnePositional(parsed, "replay "),
    dryRun: parsed.booleans["dry-run"] === true,
    quiet: parsed.booleans.quiet === true,
    json: parsed.booleans.json === true,
  };

  const source = await loadRun(context, options.runId);
  if (!source.normalized) {
    throw new CliError(`无法重放 run ${options.runId}：${source.summary.error ?? "清单无效"}`);
  }
  const sourceCommand = await readManifest<RunCommandManifest>(
    join(source.summary.runDir, "command.json"),
    "command manifest",
  );
  validateReplayInputs(options.runId, source.normalized.mode, sourceCommand);

  const slug = source.normalized.options.name;
  const argv = [...sourceCommand.argv];
  const prompt = extractFlagValue(argv, "--prompt") ?? source.normalized.prompt;
  const outputArgument = sourceCommand.outputArgument;

  if (options.dryRun) {
    const plannedRunDir = join(
      context.projectRoot,
      "runs",
      `${formatUtcTimestamp(new Date())}-${slug}`,
    );
    if (options.json) {
      context.stdout(
        `${JSON.stringify(
          {
            dryRun: true,
            replayedFrom: options.runId,
            runDirectory: plannedRunDir,
            executable: sourceCommand.executable,
            argv,
            environment: sourceCommand.environment,
            cwd: plannedRunDir,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    if (!options.quiet) {
      context.stdout("Replay dry run: no files written and MFLUX was not executed.\n");
      context.stdout(`Replayed from: ${options.runId}\n`);
      context.stdout(`Run directory (planned): ${plannedRunDir}\n`);
      context.stdout(`Executable: ${sourceCommand.executable}\n`);
      context.stdout(`Argv: ${JSON.stringify(argv)}\n`);
      context.stdout(`Environment: ${JSON.stringify(sourceCommand.environment)}\n`);
      context.stdout(`Cwd (when executed): ${plannedRunDir}\n`);
    }
    return 0;
  }

  const created = await createRunDirectory(context.projectRoot, slug);
  const createdAt = new Date().toISOString();
  const mode = source.normalized.mode;
  const request: RunRequestV2 = {
    schemaVersion: 2,
    runId: created.runId,
    createdAt,
    replayedFrom: options.runId,
    ...(source.normalized.schemaVersion === 1 ? { legacySourceSchemaVersion: 1 as const } : {}),
    mode,
    inputs: source.normalized.inputs.map((input) => ({ ...input })),
    character: source.normalized.character
      ? {
          ...source.normalized.character,
          references: source.normalized.character.references.map((reference) => ({ ...reference })),
          defaults: { ...source.normalized.character.defaults },
          lora: [...source.normalized.character.lora],
        }
      : null,
    recipe: source.normalized.recipe ? { ...source.normalized.recipe } : null,
    style: { ...source.normalized.style },
    model: {
      ...source.normalized.model,
      commands: source.normalized.model.commands ?? {
        text: "mflux-generate-flux2",
        edit: "mflux-generate-flux2-edit",
      },
      resolvedExecutable: source.normalized.model.resolvedExecutable ?? {
        mode,
        configured: sourceCommand.executable,
        executable: sourceCommand.executable,
        source: "environment",
      },
    },
    fields: { ...source.normalized.fields },
    prompt,
    lora: source.normalized.lora.map((entry) => ({ ...entry })),
    output: {
      filename: basename(outputArgument),
      path: outputArgument,
    },
    options: { ...source.normalized.options },
  };
  const command: RunCommandManifest = {
    schemaVersion: 2,
    executable: sourceCommand.executable,
    argv,
    environment: { ...sourceCommand.environment },
    unsetEnvironment: [...sourceCommand.unsetEnvironment],
    cwd: created.runDir,
    outputArgument,
    replayedFrom: options.runId,
  };
  const hashes: RunHashes = {
    schemaVersion: 2,
    algorithm: "sha256",
    inputSha256: request.inputs[0]?.sha256 ?? "",
    inputSha256s: request.inputs.map((input) => input.sha256),
    promptSha256: sha256Text(prompt),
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
  if (options.json) {
    context.stdout(`${JSON.stringify(outcomeJson(outcome), null, 2)}\n`);
  } else if (!options.quiet || outcome.status === "failed") {
    printReplayOutcome(outcome, context);
  }
  return outcome.status === "succeeded" ? 0 : 1;
}

function validateReplayInputs(
  sourceRunId: string,
  _mode: "text" | "edit",
  command: RunCommandManifest,
): void {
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
    throw new CliError(`重放来源 ${sourceRunId} 的 command.json 无效。`);
  }

  if (!isSafeRelativeOutputPath(command.outputArgument)) {
    throw new CliError(
      `重放来源 ${sourceRunId} 使用了不安全的输出路径：${command.outputArgument}`,
    );
  }
  const argvOutput = extractFlagValue(command.argv, "--output");
  if (argvOutput !== command.outputArgument) {
    throw new CliError(
      `重放来源 ${sourceRunId} 的 --output 不一致：argv 为 ${JSON.stringify(argvOutput)}，` +
        `command.json 为 ${JSON.stringify(command.outputArgument)}。`,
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

function outcomeJson(outcome: GenerationOutcome): Record<string, unknown> {
  return {
    runId: outcome.runId,
    runDir: outcome.runDir,
    status: outcome.status,
    replayedFrom: outcome.artifact.replayedFrom,
    output: outcome.artifact.output,
    errors: outcome.artifact.errors,
    warnings: outcome.artifact.warnings,
  };
}
