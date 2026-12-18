import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import {
  assertLocalModelDirectory,
  CliError,
  DEFAULT_MODEL_ID,
  errorMessage,
  loadDefaults,
  loadModelPreset,
  loadStylePreset,
  resolveModelDirectory,
  validatePresetId,
  type CommandContext,
  type ModelPreset,
  type PresetRecord,
  type ResolvedModelDirectory,
  type StylePreset,
} from "../lib/config.ts";
import {
  captureMfluxMetadataSidecar,
  createRunDirectory,
  formatUtcTimestamp,
  pathExists,
  regularFileSize,
  resolveInputFile,
  resolveWithinDirectory,
  validateSlug,
} from "../lib/assets.ts";
import { sha256File, sha256Text } from "../lib/hash.ts";
import {
  writeManifest,
  type RunArtifact,
  type RunCommandManifest,
  type RunHashes,
  type RunModelIdentity,
  type RunOutputArtifact,
  type RunRequest,
  type RunStyleIdentity,
} from "../lib/manifest.ts";
import {
  assertMfluxExecutable,
  buildFilteredEnvironment,
  buildMfluxArgv,
  executeProcess,
  getMfluxVersion,
  mergeSpawnEnvironment,
  resolveMfluxExecutable,
  type ExecutableResolution,
  type FilteredEnvironment,
} from "../lib/mflux.ts";
import { composePrompt } from "../lib/prompt.ts";

const GENERATE_VALUE_FLAGS = new Set([
  "--style",
  "--input",
  "--name",
  "--model",
  "--seed",
  "--width",
  "--height",
  "--steps",
  "--guidance",
  "--instruction",
]);

const GENERATE_JOB_KEYS = new Set([
  "style",
  "input",
  "name",
  "model",
  "seed",
  "width",
  "height",
  "steps",
  "guidance",
  "instruction",
]);

export interface GenerateOptions {
  style: string;
  input: string;
  name: string;
  model?: string;
  seed?: number;
  width?: number;
  height?: number;
  steps?: number;
  guidance?: number;
  instruction?: string;
  dryRun?: boolean;
}

export interface ResolvedGenerateOptions {
  style: string;
  input: string;
  name: string;
  model: string;
  seed: number;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  instruction: string | null;
}

export interface PreparedGeneration {
  options: ResolvedGenerateOptions;
  inputPath: string;
  inputSha256: string;
  prompt: string;
  promptSha256: string;
  outputFilename: string;
  style: PresetRecord<StylePreset>;
  model: PresetRecord<ModelPreset>;
  modelDirectory: ResolvedModelDirectory;
  executable: ExecutableResolution;
  environment: FilteredEnvironment;
  argv: string[];
}

export interface GenerationOutcome {
  runId: string;
  runDir: string;
  status: "succeeded" | "failed";
  artifact: RunArtifact;
}

export interface ExecuteRunCommandInput {
  runId: string;
  runDir: string;
  replayedFrom: string | null;
  request: RunRequest;
  command: RunCommandManifest;
  hashes: RunHashes;
}

export function parseGenerateArgs(args: string[]): GenerateOptions {
  const values: Record<string, string> = {};
  let dryRun = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) {
      continue;
    }
    if (argument === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (!argument.startsWith("--")) {
      throw new CliError(`Unexpected argument for generate: ${argument}`);
    }

    const equalsIndex = argument.indexOf("=");
    const flag = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
    const inlineValue = equalsIndex === -1 ? undefined : argument.slice(equalsIndex + 1);
    if (!GENERATE_VALUE_FLAGS.has(flag)) {
      throw new CliError(`Unknown generate option: ${flag}`);
    }
    if (Object.hasOwn(values, flag)) {
      throw new CliError(`Generate option was provided more than once: ${flag}`);
    }

    const value = inlineValue ?? args[index + 1];
    if (value === undefined) {
      throw new CliError(`Missing value for generate option: ${flag}`);
    }
    if (inlineValue === undefined) {
      index += 1;
    }
    values[flag.slice(2)] = value;
  }

  const options = parseGenerateValues(values, "generate options");
  if (dryRun) {
    options.dryRun = true;
  }
  return options;
}

export function parseGenerateJob(value: unknown, label: string): GenerateOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError(`${label} must be a JSON object.`);
  }

  const record = value as Record<string, unknown>;
  const values: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (!GENERATE_JOB_KEYS.has(key)) {
      throw new CliError(`${label} has unknown field "${key}".`);
    }
    values[key] = record[key];
  }

  return parseGenerateValues(values, label);
}

export async function prepareGeneration(
  options: GenerateOptions,
  context: CommandContext,
  requirements: { requireModel?: boolean; requireExecutable?: boolean } = {},
): Promise<PreparedGeneration> {
  const defaults = loadDefaults(context.projectRoot);
  const style = loadStylePreset(context.projectRoot, options.style);
  const modelId = options.model ?? DEFAULT_MODEL_ID;
  validatePresetId(modelId, "model");
  const model = loadModelPreset(context.projectRoot, modelId);
  const inputPath = await resolveInputFile(options.input, context.cwd, context.env);
  const modelDirectory = resolveModelDirectory(model.preset, context);

  if (requirements.requireModel) {
    assertLocalModelDirectory(modelDirectory);
  }

  const executable = resolveMfluxExecutable(model.preset, context.env, context.cwd);
  if (requirements.requireExecutable) {
    assertMfluxExecutable(executable);
  }

  const instruction = options.instruction?.trim() || null;
  const prompt = composePrompt(style.preset, instruction ?? undefined);
  const inputSha256 = await sha256File(inputPath);
  const promptSha256 = sha256Text(prompt);
  const environment = buildFilteredEnvironment(model.preset, context.env);
  const argv = buildMfluxArgv({
    modelPath: modelDirectory.resolvedPath,
    baseModel: model.preset.baseModel,
    inputPath,
    prompt,
    width: options.width ?? defaults.width,
    height: options.height ?? defaults.height,
    steps: options.steps ?? model.preset.steps,
    guidance: options.guidance ?? model.preset.guidance,
    seed: options.seed ?? defaults.seed,
    lowRam: model.preset.lowRam,
    makeConf: model.preset.makeConf,
    outputFilename: defaults.outputFilename,
  });

  return {
    options: {
      style: style.preset.id,
      input: options.input,
      name: options.name,
      model: model.preset.id,
      seed: options.seed ?? defaults.seed,
      width: options.width ?? defaults.width,
      height: options.height ?? defaults.height,
      steps: options.steps ?? model.preset.steps,
      guidance: options.guidance ?? model.preset.guidance,
      instruction,
    },
    inputPath,
    inputSha256,
    prompt,
    promptSha256,
    outputFilename: defaults.outputFilename,
    style,
    model,
    modelDirectory,
    executable,
    environment,
    argv,
  };
}

export async function executePreparedGeneration(
  prepared: PreparedGeneration,
  context: CommandContext,
): Promise<GenerationOutcome> {
  const created = await createRunDirectory(context.projectRoot, prepared.options.name);
  const createdAt = new Date().toISOString();
  const executable = prepared.executable.resolvedPath;
  if (!executable) {
    throw new CliError(`MFLUX executable is not runnable: ${prepared.executable.candidate}`);
  }

  const modelIdentity: RunModelIdentity = {
    id: prepared.model.preset.id,
    presetPath: prepared.model.relativePath,
    configuredModel: prepared.modelDirectory.configuredPath,
    resolvedModelPath: prepared.modelDirectory.resolvedPath,
    baseModel: prepared.model.preset.baseModel,
  };
  const styleIdentity: RunStyleIdentity = {
    id: prepared.style.preset.id,
    presetPath: prepared.style.relativePath,
    name: prepared.style.preset.name,
  };
  const request: RunRequest = {
    schemaVersion: 1,
    runId: created.runId,
    createdAt,
    replayedFrom: null,
    style: styleIdentity,
    model: modelIdentity,
    input: {
      path: prepared.inputPath,
      sha256: prepared.inputSha256,
    },
    output: {
      filename: prepared.outputFilename,
      path: prepared.outputFilename,
    },
    options: {
      name: prepared.options.name,
      width: prepared.options.width,
      height: prepared.options.height,
      seed: prepared.options.seed,
      steps: prepared.options.steps,
      guidance: prepared.options.guidance,
    },
    prompt: prepared.prompt,
    instruction: prepared.options.instruction,
  };
  const command: RunCommandManifest = {
    schemaVersion: 1,
    executable,
    argv: prepared.argv,
    environment: prepared.environment.set,
    unsetEnvironment: prepared.environment.unset,
    cwd: created.runDir,
    outputArgument: prepared.outputFilename,
    replayedFrom: null,
  };
  const hashes: RunHashes = {
    schemaVersion: 1,
    algorithm: "sha256",
    inputSha256: prepared.inputSha256,
    promptSha256: prepared.promptSha256,
  };

  await writeManifest(join(created.runDir, "request.json"), request);
  await writeManifest(join(created.runDir, "command.json"), command);
  await writeManifest(join(created.runDir, "hashes.json"), hashes);
  await writeFile(join(created.runDir, "prompt.txt"), prepared.prompt, "utf8");

  return await executeRunCommand(
    {
      runId: created.runId,
      runDir: created.runDir,
      replayedFrom: null,
      request,
      command,
      hashes,
    },
    context,
  );
}

export async function executeRunCommand(
  input: ExecuteRunCommandInput,
  context: CommandContext,
): Promise<GenerationOutcome> {
  const filteredEnvironment: FilteredEnvironment = {
    set: input.command.environment,
    unset: input.command.unsetEnvironment,
  };
  const spawnEnvironment = mergeSpawnEnvironment(context.env, filteredEnvironment);
  const outputPath = resolveWithinDirectory(input.runDir, input.command.outputArgument);

  const startedDate = new Date();
  const processResult = await executeProcess(input.command.executable, input.command.argv, {
    cwd: input.command.cwd,
    env: spawnEnvironment,
  });
  const endedDate = new Date();
  const durationMs = Math.max(0, endedDate.getTime() - startedDate.getTime());

  await writeFile(
    join(input.runDir, "run.log"),
    formatProcessLog(processResult),
    "utf8",
  );

  const errors: string[] = [];
  const warnings: string[] = [];
  if (processResult.error) {
    errors.push(`Failed to start MFLUX: ${processResult.error}`);
  } else if (processResult.signal) {
    errors.push(`MFLUX terminated by signal ${processResult.signal}`);
  } else if (processResult.exitCode !== 0) {
    errors.push(`MFLUX exited with code ${processResult.exitCode ?? "unknown"}`);
  }

  const processSucceeded = errors.length === 0;
  const outputExists = await pathExists(outputPath);
  let outputArtifact: RunOutputArtifact | null = null;
  if (outputExists) {
    const sizeBytes = await regularFileSize(outputPath);
    if (sizeBytes !== null) {
      outputArtifact = {
        filename: basename(outputPath),
        path: relative(input.runDir, outputPath),
        sizeBytes,
        sha256: await sha256File(outputPath),
      };
    }
  }

  if (processSucceeded && !outputArtifact) {
    errors.push(`MFLUX completed successfully but did not create output: ${outputPath}`);
  }

  let metadataPath: string | null = null;
  if (processSucceeded && outputArtifact) {
    try {
      const capturedMetadata = await captureMfluxMetadataSidecar(outputPath, input.runDir);
      if (capturedMetadata) {
        metadataPath = relative(input.runDir, capturedMetadata);
      } else {
        warnings.push("MFLUX metadata sidecar was not found.");
      }
    } catch (error) {
      errors.push(`Unable to capture MFLUX metadata sidecar: ${errorMessage(error)}`);
    }
  }

  const mfluxVersion = await getMfluxVersion(
    input.command.executable,
    spawnEnvironment,
    input.runDir,
  );
  const status = errors.length === 0 ? "succeeded" : "failed";
  const artifact: RunArtifact = {
    schemaVersion: 1,
    runId: input.runId,
    replayedFrom: input.replayedFrom,
    status,
    exitCode: processResult.exitCode,
    signal: processResult.signal,
    startedAt: startedDate.toISOString(),
    endedAt: endedDate.toISOString(),
    durationMs,
    output: outputArtifact,
    mfluxVersion,
    mfluxMetadataPath: metadataPath,
    model: input.request.model,
    style: input.request.style,
    inputSha256: input.hashes.inputSha256,
    promptSha256: input.hashes.promptSha256,
    errors,
    warnings,
  };

  await writeManifest(join(input.runDir, "artifact.json"), artifact);
  return {
    runId: input.runId,
    runDir: input.runDir,
    status,
    artifact,
  };
}

export async function generateCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const options = parseGenerateArgs(args);
  if (options.dryRun) {
    const prepared = await prepareGeneration(options, context, {
      requireModel: false,
      requireExecutable: false,
    });
    printDryRun(prepared, context);
    return 0;
  }

  const prepared = await prepareGeneration(options, context, {
    requireModel: true,
    requireExecutable: true,
  });
  const outcome = await executePreparedGeneration(prepared, context);
  printGenerationOutcome(outcome, context);
  return outcome.status === "succeeded" ? 0 : 1;
}

function parseGenerateValues(
  values: Record<string, unknown>,
  label: string,
): GenerateOptions {
  const style = requiredStringValue(values.style, `${label}.style`);
  const input = requiredStringValue(values.input, `${label}.input`);
  const name = requiredStringValue(values.name, `${label}.name`);
  validateSlug(name);

  const options: GenerateOptions = { style, input, name };

  if (values.model !== undefined) {
    options.model = requiredStringValue(values.model, `${label}.model`);
  }
  if (values.seed !== undefined) {
    options.seed = parseIntegerValue(values.seed, `${label}.seed`, 0);
  }
  if (values.width !== undefined) {
    options.width = parseIntegerValue(values.width, `${label}.width`, 1);
  }
  if (values.height !== undefined) {
    options.height = parseIntegerValue(values.height, `${label}.height`, 1);
  }
  if (values.steps !== undefined) {
    options.steps = parseIntegerValue(values.steps, `${label}.steps`, 1);
  }
  if (values.guidance !== undefined) {
    options.guidance = parseNumberValue(values.guidance, `${label}.guidance`, 0);
  }
  if (values.instruction !== undefined) {
    if (typeof values.instruction !== "string") {
      throw new CliError(`${label}.instruction must be a string.`);
    }
    options.instruction = values.instruction;
  }

  return options;
}

function printDryRun(prepared: PreparedGeneration, context: CommandContext): void {
  const plannedRunDir = join(
    context.projectRoot,
    "runs",
    `${formatUtcTimestamp(new Date())}-${prepared.options.name}`,
  );
  const executable = prepared.executable.resolvedPath ?? prepared.executable.candidate;
  const modelExists = existsSync(prepared.modelDirectory.resolvedPath);

  context.stdout("Dry run: no files written and MFLUX was not executed.\n");
  context.stdout(`Run directory (planned): ${plannedRunDir}\n`);
  context.stdout(
    `Model directory: ${prepared.modelDirectory.resolvedPath}${
      modelExists ? "" : " (missing; not required for dry-run)"
    }\n`,
  );
  context.stdout(
    `MFLUX executable: ${executable}${
      prepared.executable.runnable ? "" : " (not runnable)"
    }\n`,
  );
  context.stdout(`Executable: ${executable}\n`);
  context.stdout(`Argv: ${JSON.stringify(prepared.argv)}\n`);
  context.stdout(`Environment: ${JSON.stringify(prepared.environment.set)}\n`);
  context.stdout(`Cwd (when executed): ${plannedRunDir}\n`);
}

function printGenerationOutcome(outcome: GenerationOutcome, context: CommandContext): void {
  if (outcome.status === "succeeded") {
    context.stdout(`Run ${outcome.runId}: succeeded\n`);
    context.stdout(`Run directory: ${outcome.runDir}\n`);
    if (outcome.artifact.output) {
      context.stdout(`Output: ${join(outcome.runDir, outcome.artifact.output.path)}\n`);
      context.stdout(`Output SHA-256: ${outcome.artifact.output.sha256}\n`);
    }
    return;
  }

  context.stderr(`Run ${outcome.runId}: failed\n`);
  context.stderr(`Run directory: ${outcome.runDir}\n`);
  for (const error of outcome.artifact.errors) {
    context.stderr(`Error: ${error}\n`);
  }
}

function formatProcessLog(result: Awaited<ReturnType<typeof executeProcess>>): string {
  const sections: string[] = [];
  if (result.error) {
    sections.push(`[spawn error]\n${result.error}`.trimEnd());
  }
  sections.push(`[stdout]\n${result.stdout}`.trimEnd());
  sections.push(`[stderr]\n${result.stderr}`.trimEnd());
  return `${sections.join("\n\n")}\n`;
}

function requiredStringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function parseIntegerValue(value: unknown, label: string, minimum: number): number {
  const parsed = parseNumericValue(value, label);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new CliError(`${label} must be an integer greater than or equal to ${minimum}.`);
  }
  return parsed;
}

function parseNumberValue(value: unknown, label: string, minimum: number): number {
  const parsed = parseNumericValue(value, label);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new CliError(`${label} must be a number greater than or equal to ${minimum}.`);
  }
  return parsed;
}

function parseNumericValue(value: unknown, label: string): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return Number(value);
  }
  throw new CliError(`${label} must be a number.`);
}
