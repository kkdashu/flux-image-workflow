import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  CliError,
  DEFAULT_MODEL_ID,
  DEFAULT_STYLE_ID,
  assertLocalModelDirectory,
  errorMessage,
  expandHome,
  loadCharacter,
  loadDefaults,
  loadModelPreset,
  loadRecipe,
  loadStylePreset,
  resolveModelDirectory,
  validatePresetId,
  type CharacterRecord,
  type CommandContext,
  type GenerationDefaultsPreset,
  type ModelPreset,
  type PresetRecord,
  type RecipeRecord,
  type ResolvedModelDirectory,
  type StylePreset,
} from "../lib/config.ts";
import {
  dryRunOption,
  hasHelp,
  helpOption,
  jsonOption,
  parseOptions,
  quietOption,
  rejectUnexpectedPositionals,
  type OptionSpec,
  type ParsedOptions,
} from "../lib/args.ts";
import {
  captureMfluxMetadataSidecar,
  createRunDirectory,
  formatUtcTimestamp,
  isSafeRelativeOutputPath,
  pathExists,
  regularFileSize,
  resolveInputFile,
  resolveWithinDirectory,
  slugifyName,
  validateSlug,
} from "../lib/assets.ts";
import { sha256File, sha256Text } from "../lib/hash.ts";
import {
  writeManifest,
  type RunArtifact,
  type RunCharacterSnapshot,
  type RunCommandManifest,
  type RunHashes,
  type RunInputIdentity,
  type RunLoraIdentity,
  type RunMode,
  type RunModelIdentity,
  type RunOutputArtifact,
  type RunRequestV2,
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
import {
  composeGenerationPrompt,
  type PromptFields,
} from "../lib/prompt.ts";
import { printGenHelp } from "../lib/help.ts";

const GENERATE_OPTIONS: OptionSpec[] = [
  { name: "style", kind: "value", short: "-s", valueName: "id" },
  { name: "input", kind: "repeat", short: "-i", valueName: "path" },
  { name: "character", kind: "value", short: "-c", valueName: "id" },
  { name: "recipe", kind: "value", valueName: "name" },
  { name: "prompt", kind: "value", short: "-p", valueName: "text" },
  { name: "prompt-file", kind: "value", valueName: "path" },
  { name: "scene", kind: "value", valueName: "text" },
  { name: "action", kind: "value", valueName: "text" },
  { name: "emotion", kind: "value", valueName: "text" },
  { name: "camera", kind: "value", valueName: "text" },
  { name: "instruction", kind: "value", valueName: "text" },
  { name: "name", kind: "value", short: "-n", valueName: "slug" },
  { name: "model", kind: "value", valueName: "preset-id" },
  { name: "quantize", kind: "value", valueName: "3|4|5|6|8" },
  { name: "seed", kind: "value", valueName: "n" },
  { name: "seeds", kind: "value", valueName: "a,b" },
  { name: "count", kind: "value", valueName: "n" },
  { name: "width", kind: "value", short: "-w", valueName: "px" },
  { name: "height", kind: "value", short: "-H", valueName: "px" },
  { name: "size", kind: "value", valueName: "portrait|landscape|square" },
  { name: "steps", kind: "value", valueName: "n" },
  { name: "guidance", kind: "value", valueName: "n" },
  { name: "lora", kind: "repeat", valueName: "path:scale" },
  { name: "output", kind: "value", short: "-o", valueName: "file" },
  dryRunOption(),
  quietOption(),
  jsonOption(),
  helpOption(),
];

const GENERATE_JOB_KEYS = new Set([
  "style",
  "input",
  "inputs",
  "character",
  "recipe",
  "prompt",
  "promptFile",
  "prompt-file",
  "scene",
  "action",
  "emotion",
  "camera",
  "instruction",
  "name",
  "model",
  "quantize",
  "seed",
  "seeds",
  "count",
  "width",
  "height",
  "size",
  "steps",
  "guidance",
  "lora",
  "output",
]);

export interface GenerateOptions {
  style?: string;
  inputs?: string[];
  character?: string;
  recipe?: string;
  prompt?: string;
  promptFile?: string;
  scene?: string;
  action?: string;
  emotion?: string;
  camera?: string;
  instruction?: string;
  name?: string;
  model?: string;
  quantize?: 3 | 4 | 5 | 6 | 8;
  seed?: number;
  seeds?: number[];
  count?: number;
  width?: number;
  height?: number;
  size?: "portrait" | "landscape" | "square";
  steps?: number;
  guidance?: number;
  lora?: string[];
  output?: string;
  dryRun?: boolean;
  quiet?: boolean;
  json?: boolean;
  help?: boolean;
}

export interface ResolvedGenerateOptions {
  mode: RunMode;
  style: string;
  inputs: string[];
  character: string | null;
  recipe: string | null;
  fields: PromptFields;
  name: string;
  model: string;
  quantize: number | null;
  seed: number;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  lora: RunLoraIdentity[];
  outputFilename: string;
}

export interface PreparedGeneration {
  options: ResolvedGenerateOptions;
  inputPaths: string[];
  inputs: RunInputIdentity[];
  inputPath: string | null;
  inputSha256: string;
  characterRecord: CharacterRecord | null;
  characterSnapshot: RunCharacterSnapshot | null;
  recipeRecord: RecipeRecord | null;
  prompt: string;
  promptSha256: string;
  outputFilename: string;
  style: PresetRecord<StylePreset>;
  model: PresetRecord<ModelPreset>;
  modelDirectory: ResolvedModelDirectory;
  executable: ExecutableResolution;
  environment: FilteredEnvironment;
  argv: string[];
  warnings: string[];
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
  request: RunRequestV2;
  command: RunCommandManifest;
  hashes: RunHashes;
  initialWarnings?: string[];
}

export function parseGenerateArgs(args: string[]): GenerateOptions {
  const parsed = parseOptions(args, GENERATE_OPTIONS, "gen / generate ");
  rejectUnexpectedPositionals(parsed, "gen / generate ");
  return parsedGenerateValues(parsed, "gen 参数");
}

export function parseGenerateJob(value: unknown, label: string): GenerateOptions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError(`${label} 必须是 JSON 对象。`);
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!GENERATE_JOB_KEYS.has(key)) {
      throw new CliError(`${label} 包含未知字段 "${key}"。`);
    }
  }

  const parsed: ParsedOptions = {
    booleans: {
      "dry-run": false,
      quiet: false,
      json: false,
      help: false,
    },
    values: {},
    repeats: {},
    positionals: [],
  };
  const valueKeys = [
    "style",
    "character",
    "recipe",
    "prompt",
    "scene",
    "action",
    "emotion",
    "camera",
    "instruction",
    "name",
    "model",
    "quantize",
    "seed",
    "count",
    "width",
    "height",
    "size",
    "steps",
    "guidance",
    "output",
  ];
  for (const key of valueKeys) {
    const raw = record[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string" || typeof raw === "number") {
      parsed.values[key] = String(raw);
    } else {
      throw new CliError(`${label}.${key} 必须是字符串或数字。`);
    }
  }

  const promptFile = record.promptFile ?? record["prompt-file"];
  if (promptFile !== undefined && promptFile !== null) {
    if (typeof promptFile !== "string") {
      throw new CliError(`${label}.promptFile 必须是字符串。`);
    }
    parsed.values["prompt-file"] = promptFile;
  }

  if (record.input !== undefined && record.input !== null) {
    if (typeof record.input !== "string") {
      throw new CliError(`${label}.input 必须是字符串。`);
    }
    parsed.repeats.input = [record.input];
  }
  if (record.inputs !== undefined && record.inputs !== null) {
    if (!Array.isArray(record.inputs) || record.inputs.some((item) => typeof item !== "string")) {
      throw new CliError(`${label}.inputs 必须是字符串数组。`);
    }
    if (parsed.repeats.input && record.inputs.length > 0) {
      throw new CliError(`${label} 不能同时提供 input 和 inputs。`);
    }
    parsed.repeats.input = record.inputs as string[];
  }
  if (record.lora !== undefined && record.lora !== null) {
    if (typeof record.lora === "string") {
      parsed.repeats.lora = [record.lora];
    } else if (
      Array.isArray(record.lora) &&
      record.lora.every((item) => typeof item === "string")
    ) {
      parsed.repeats.lora = record.lora as string[];
    } else {
      throw new CliError(`${label}.lora 必须是字符串或字符串数组。`);
    }
  }
  if (record.seeds !== undefined && record.seeds !== null) {
    if (typeof record.seeds === "string" || typeof record.seeds === "number") {
      parsed.values.seeds = String(record.seeds);
    } else if (
      Array.isArray(record.seeds) &&
      record.seeds.every((item) => typeof item === "number" || typeof item === "string")
    ) {
      parsed.values.seeds = record.seeds.join(",");
    } else {
      throw new CliError(`${label}.seeds 必须是逗号分隔字符串或数字数组。`);
    }
  }

  return parsedGenerateValues(parsed, label);
}

export async function prepareGenerationVariants(
  options: GenerateOptions,
  context: CommandContext,
  requirements: { requireModel?: boolean; requireExecutable?: boolean } = {},
): Promise<PreparedGeneration[]> {
  if (options.seeds && options.count !== undefined) {
    throw new CliError("--seeds 与 --count 不能同时使用。");
  }
  if (options.seeds && options.seed !== undefined) {
    throw new CliError("--seeds 与 --seed 不能同时使用。");
  }
  if (options.seeds) {
    if (options.seeds.length === 0) {
      throw new CliError("--seeds 至少需要一个种子。");
    }
    return await Promise.all(
      options.seeds.map((seed) =>
        prepareGeneration({ ...options, seeds: undefined, seed }, context, requirements),
      ),
    );
  }

  const count = options.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    throw new CliError("--count 必须是 1 到 100 之间的整数。");
  }
  const first = await prepareGeneration(options, context, requirements);
  if (count === 1) {
    return [first];
  }
  const variants = [first];
  for (let offset = 1; offset < count; offset += 1) {
    variants.push(
      await prepareGeneration(
        { ...options, count: undefined, seed: first.options.seed + offset },
        context,
        requirements,
      ),
    );
  }
  return variants;
}

export async function prepareGeneration(
  options: GenerateOptions,
  context: CommandContext,
  requirements: { requireModel?: boolean; requireExecutable?: boolean } = {},
): Promise<PreparedGeneration> {
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new CliError("--prompt 与 --prompt-file 不能同时使用。");
  }

  const defaults = loadDefaults(context.projectRoot);
  const recipeRecord = options.recipe
    ? loadRecipe(context.projectRoot, options.recipe)
    : null;
  const recipe = recipeRecord?.recipe ?? null;
  const characterId = options.character ?? recipe?.character ?? null;
  const characterRecord = characterId
    ? loadCharacter(context.projectRoot, characterId)
    : null;
  const character = characterRecord?.character ?? null;

  const styleId = options.style ?? recipe?.style ?? character?.defaultStyle ?? DEFAULT_STYLE_ID;
  const style = loadStylePreset(context.projectRoot, styleId);
  const modelId = options.model ?? recipe?.defaults.model ?? character?.defaults.model ?? DEFAULT_MODEL_ID;
  validatePresetId(modelId, "model");
  const model = loadModelPreset(context.projectRoot, modelId);

  const fields = await resolvePromptFields(options, recipe, context);
  const explicitInputs = options.inputs?.filter((item) => item.trim() !== "") ?? [];
  const inputSpecs = explicitInputs.length > 0
    ? explicitInputs.map((input) => ({ input, base: context.cwd }))
    : recipe && recipe.inputs.length > 0
      ? recipe.inputs.map((input) => ({ input, base: context.projectRoot }))
      : (characterRecord?.referencePaths ?? []).map((input) => ({ input, base: context.projectRoot }));

  const inputPaths: string[] = [];
  for (const spec of inputSpecs) {
    const inputPath = await resolveInputFile(spec.input, spec.base, context.env);
    if (!inputPaths.includes(inputPath)) {
      inputPaths.push(inputPath);
    }
  }
  const mode: RunMode = inputPaths.length > 0 ? "edit" : "text";

  const hasContent = Boolean(
    fields.prompt ||
      fields.scene ||
      fields.action ||
      fields.emotion ||
      fields.camera ||
      fields.instruction ||
      character ||
      recipe,
  );
  if (mode === "text" && !hasContent) {
    throw new CliError(
      "文生图模式必须有内容描述：请提供 --prompt/-p、--prompt-file、--scene/--action/--emotion/--camera、" +
        "--instruction、--character 或 --recipe。只传 --style 不足以生成图像。",
    );
  }

  const warnings: string[] = [];
  if (mode === "edit" && !fields.prompt && !fields.scene && !fields.action && !fields.emotion && !fields.camera && !fields.instruction && !character && !recipe) {
    warnings.push("当前是纯画风图生图：仅应用风格预设与编辑一致性约束，建议补充 --prompt/--instruction 以获得更可控的结果。");
  }

  const inputIdentities: RunInputIdentity[] = [];
  for (const inputPath of inputPaths) {
    inputIdentities.push({ path: inputPath, sha256: await sha256File(inputPath) });
  }

  const characterReferences: RunInputIdentity[] = [];
  for (const referencePath of characterRecord?.referencePaths ?? []) {
    const usedInput = inputIdentities.find((input) => input.path === referencePath);
    if (usedInput) {
      characterReferences.push({ ...usedInput });
      continue;
    }
    const resolvedReference = resolve(referencePath);
    if (await pathExists(resolvedReference)) {
      try {
        characterReferences.push({
          path: resolvedReference,
          sha256: await sha256File(resolvedReference),
        });
        continue;
      } catch {
        // An overridden character reference may be unavailable locally; preserve its path below.
      }
    }
    characterReferences.push({
      path: resolvedReference,
      sha256: "",
    });
  }

  const loraSources = options.lora && options.lora.length > 0
    ? options.lora.map((entry) => ({ entry, base: context.cwd }))
    : [
        ...(characterRecord?.character.lora.map((entry) => ({ entry, base: characterRecord.directory })) ?? []),
        ...((recipe?.lora ?? []).map((entry) => ({ entry, base: context.projectRoot }))),
      ];
  const lora = await resolveLoras(loraSources, context);

  const modelDirectory = resolveModelDirectory(model.preset, context);
  if (requirements.requireModel) {
    assertLocalModelDirectory(modelDirectory);
  }
  const executable = resolveMfluxExecutable(model.preset, context.env, context.cwd, mode);
  if (requirements.requireExecutable) {
    assertMfluxExecutable(executable);
  }

  const prompt = composeGenerationPrompt({
    style: style.preset,
    mode,
    fields,
    identityPrompt: character?.identityPrompt,
  });
  const promptSha256 = sha256Text(prompt);
  const resolvedDimensions = resolveDimensions(options, recipe?.defaults, character?.defaults, defaults);
  const outputFilename = options.output ?? defaults.outputFilename;
  if (
    !isSafeRelativeOutputPath(outputFilename) ||
    outputFilename === "." ||
    outputFilename.endsWith("/") ||
    outputFilename.endsWith("\\")
  ) {
    throw new CliError(`--output 必须是安全的相对路径：${outputFilename}`);
  }
  const seed = options.seed ?? recipe?.defaults.seed ?? character?.defaults.seed ?? defaults.seed;
  const steps = options.steps ?? recipe?.defaults.steps ?? character?.defaults.steps ?? model.preset.steps;
  const guidance = options.guidance ?? recipe?.defaults.guidance ?? character?.defaults.guidance ?? model.preset.guidance;
  const quantize = parseQuantize(options.quantize);
  const name = await resolveRunName(
    options.name,
    character?.id ?? null,
    fields.prompt,
    recipe?.id ?? null,
    style.preset.id,
  );
  const environment = buildFilteredEnvironment(model.preset, context.env);
  const argv = buildMfluxArgv({
    modelPath: modelDirectory.resolvedPath,
    baseModel: model.preset.baseModel,
    mode,
    inputPaths,
    prompt,
    width: resolvedDimensions.width,
    height: resolvedDimensions.height,
    steps,
    guidance,
    seed,
    lowRam: model.preset.lowRam,
    makeConf: model.preset.makeConf,
    outputFilename,
    lora,
    quantize,
  });

  return {
    options: {
      mode,
      style: style.preset.id,
      inputs: inputPaths,
      character: character?.id ?? null,
      recipe: recipe?.id ?? null,
      fields,
      name,
      model: model.preset.id,
      quantize,
      seed,
      width: resolvedDimensions.width,
      height: resolvedDimensions.height,
      steps,
      guidance,
      lora,
      outputFilename,
    },
    inputPaths,
    inputs: inputIdentities,
    inputPath: inputPaths[0] ?? null,
    inputSha256: inputIdentities[0]?.sha256 ?? "",
    characterRecord,
    characterSnapshot: characterRecord
      ? {
          id: characterRecord.character.id,
          name: characterRecord.character.name,
          configPath: characterRecord.relativePath,
          identityPrompt: characterRecord.character.identityPrompt,
          defaultStyle: characterRecord.character.defaultStyle,
          references: characterReferences,
          defaults: characterRecord.character.defaults,
          lora: characterRecord.character.lora,
        }
      : null,
    recipeRecord,
    prompt,
    promptSha256,
    outputFilename,
    style,
    model,
    modelDirectory,
    executable,
    environment,
    argv,
    warnings,
  };
}

export async function executePreparedGeneration(
  prepared: PreparedGeneration,
  context: CommandContext,
): Promise<GenerationOutcome> {
  const executable = prepared.executable.resolvedPath;
  if (!executable) {
    throw new CliError(`MFLUX 可执行文件不可运行：${prepared.executable.candidate}`);
  }
  const created = await createRunDirectory(context.projectRoot, prepared.options.name);
  const createdAt = new Date().toISOString();
  const modelIdentity: RunModelIdentity = {
    id: prepared.model.preset.id,
    presetPath: prepared.model.relativePath,
    configuredModel: prepared.modelDirectory.configuredPath,
    resolvedModelPath: prepared.modelDirectory.resolvedPath,
    baseModel: prepared.model.preset.baseModel,
    commands: {
      text: prepared.model.preset.textCommand,
      edit: prepared.model.preset.command,
    },
    resolvedExecutable: {
      mode: prepared.options.mode,
      configured: prepared.executable.configured,
      executable,
      source: prepared.executable.source,
    },
  };
  const styleIdentity: RunStyleIdentity = {
    id: prepared.style.preset.id,
    presetPath: prepared.style.relativePath,
    name: prepared.style.preset.name,
    prompt: prepared.style.preset.prompt,
  };
  const request: RunRequestV2 = {
    schemaVersion: 2,
    runId: created.runId,
    createdAt,
    replayedFrom: null,
    mode: prepared.options.mode,
    inputs: prepared.inputs.map((input) => ({ ...input })),
    character: prepared.characterSnapshot
      ? {
          ...prepared.characterSnapshot,
          references: prepared.characterSnapshot.references.map((reference) => ({ ...reference })),
          defaults: { ...prepared.characterSnapshot.defaults },
          lora: [...prepared.characterSnapshot.lora],
        }
      : null,
    recipe: prepared.recipeRecord
      ? { id: prepared.recipeRecord.recipe.id, presetPath: prepared.recipeRecord.relativePath }
      : null,
    style: styleIdentity,
    model: modelIdentity,
    fields: { ...prepared.options.fields },
    prompt: prepared.prompt,
    lora: prepared.options.lora.map((entry) => ({ ...entry })),
    output: {
      filename: basename(prepared.outputFilename),
      path: prepared.outputFilename,
    },
    options: {
      name: prepared.options.name,
      width: prepared.options.width,
      height: prepared.options.height,
      seed: prepared.options.seed,
      steps: prepared.options.steps,
      guidance: prepared.options.guidance,
      quantize: prepared.options.quantize,
    },
  };
  const command: RunCommandManifest = {
    schemaVersion: 2,
    executable,
    argv: prepared.argv,
    environment: prepared.environment.set,
    unsetEnvironment: prepared.environment.unset,
    cwd: created.runDir,
    outputArgument: prepared.outputFilename,
    replayedFrom: null,
  };
  const hashes: RunHashes = {
    schemaVersion: 2,
    algorithm: "sha256",
    inputSha256: prepared.inputSha256,
    inputSha256s: prepared.inputs.map((input) => input.sha256),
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
      initialWarnings: prepared.warnings,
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

  await writeFile(join(input.runDir, "run.log"), formatProcessLog(processResult), "utf8");

  const errors: string[] = [];
  const warnings = [...(input.initialWarnings ?? [])];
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
    schemaVersion: 2,
    runId: input.runId,
    replayedFrom: input.replayedFrom,
    mode: input.request.mode,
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
    characterId: input.request.character?.id ?? null,
    inputSha256: input.hashes.inputSha256,
    inputSha256s: input.hashes.inputSha256s ?? [input.hashes.inputSha256],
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
  const parsedOptions = parseGenerateArgs(args);
  if (parsedOptions.help) {
    printGenHelp(context);
    return 0;
  }
  const prepared = parsedOptions.dryRun
    ? await prepareGenerationVariants(parsedOptions, context, {
        requireModel: false,
        requireExecutable: false,
      })
    : await prepareGenerationVariants(parsedOptions, context, {
        requireModel: true,
        requireExecutable: true,
      });

  if (parsedOptions.dryRun) {
    if (parsedOptions.json) {
      context.stdout(`${JSON.stringify({ dryRun: true, variants: prepared.map(dryRunJson) }, null, 2)}\n`);
    } else {
      for (const item of prepared) {
        printDryRun(item, context);
      }
    }
    return 0;
  }

  const outcomes: GenerationOutcome[] = [];
  for (const item of prepared) {
    const outcome = await executePreparedGeneration(item, context);
    outcomes.push(outcome);
    if (!parsedOptions.json && (!parsedOptions.quiet || outcome.status === "failed")) {
      printGenerationOutcome(outcome, context);
    }
  }
  if (parsedOptions.json) {
    context.stdout(`${JSON.stringify({ results: outcomes.map(outcomeJson) }, null, 2)}\n`);
  }
  return outcomes.every((outcome) => outcome.status === "succeeded") ? 0 : 1;
}

export async function runGenerateWithHelp(
  args: string[],
  context: CommandContext,
): Promise<number> {
  return await generateCommand(args, context);
}

async function resolvePromptFields(
  options: GenerateOptions,
  recipe: import("../lib/config.ts").RecipePreset | null,
  context: CommandContext,
): Promise<PromptFields> {
  let prompt = options.prompt?.trim() || recipe?.prompt || null;
  if (options.promptFile !== undefined) {
    const promptFile = resolve(context.cwd, expandHome(options.promptFile, context.env));
    try {
      prompt = (await readFile(promptFile, "utf8")).trim();
    } catch (error) {
      throw new CliError(`无法读取提示词文件 ${promptFile}：${errorMessage(error)}`);
    }
    if (!prompt) {
      throw new CliError(`提示词文件为空：${promptFile}`);
    }
  }
  return {
    prompt: prompt || null,
    scene: normalizeText(options.scene ?? recipe?.scene),
    action: normalizeText(options.action ?? recipe?.action),
    emotion: normalizeText(options.emotion ?? recipe?.emotion),
    camera: normalizeText(options.camera ?? recipe?.camera),
    instruction: normalizeText(options.instruction ?? recipe?.instruction),
  };
}

function parsedGenerateValues(parsed: ParsedOptions, label: string): GenerateOptions {
  const options: GenerateOptions = {};
  const values = parsed.values;
  const assignString = (name: keyof GenerateOptions, key = name): void => {
    const value = values[key];
    if (value !== undefined) {
      if (value.trim() === "") {
        throw new CliError(`${label}.${key} 必须是非空字符串。`);
      }
      (options as Record<string, unknown>)[name] = value.trim();
    }
  };
  assignString("style");
  assignString("character");
  assignString("recipe");
  assignString("prompt");
  if (values["prompt-file"] !== undefined) {
    if (values["prompt-file"]!.trim() === "") {
      throw new CliError(`${label}.prompt-file 必须是非空字符串。`);
    }
    options.promptFile = values["prompt-file"]!.trim();
  }
  assignString("scene");
  assignString("action");
  assignString("emotion");
  assignString("camera");
  assignString("instruction");
  assignString("name");
  assignString("model");
  assignString("output");

  if (parsed.repeats.input?.length) {
    options.inputs = parsed.repeats.input.map((value) => value.trim()).filter(Boolean);
    if (options.inputs.length === 0) {
      throw new CliError(`${label}.input 必须是非空路径。`);
    }
  }
  if (parsed.repeats.lora?.length) {
    options.lora = parsed.repeats.lora.map((value) => value.trim()).filter(Boolean);
  }
  if (values.seed !== undefined) {
    options.seed = parseIntegerValue(values.seed, `${label}.seed`, 0);
  }
  if (values.seeds !== undefined) {
    const parts = values.seeds.split(",").map((part) => part.trim());
    if (parts.length === 0 || parts.some((part) => part === "")) {
      throw new CliError(`${label}.seeds 必须是以逗号分隔的整数列表。`);
    }
    options.seeds = parts.map((part) => parseIntegerValue(part, `${label}.seeds`, 0));
  }
  if (values.count !== undefined) {
    options.count = parseIntegerValue(values.count, `${label}.count`, 1);
  }
  if (options.seeds && options.count !== undefined) {
    throw new CliError(`${label} 不能同时提供 seeds 与 count。`);
  }
  if (values.width !== undefined) {
    options.width = parseIntegerValue(values.width, `${label}.width`, 1);
  }
  if (values.height !== undefined) {
    options.height = parseIntegerValue(values.height, `${label}.height`, 1);
  }
  if (values.size !== undefined) {
    if (values.size !== "portrait" && values.size !== "landscape" && values.size !== "square") {
      throw new CliError(`${label}.size 只能是 portrait、landscape 或 square。`);
    }
    options.size = values.size;
  }
  if (values.steps !== undefined) {
    options.steps = parseIntegerValue(values.steps, `${label}.steps`, 1);
  }
  if (values.guidance !== undefined) {
    options.guidance = parseNumberValue(values.guidance, `${label}.guidance`, 0);
  }
  if (values.quantize !== undefined) {
    const quantize = parseQuantize(values.quantize);
    if (quantize === null) {
      throw new CliError(`${label}.quantize 必须是 3、4、5、6 或 8。`);
    }
    options.quantize = quantize;
  }
  if (options.prompt !== undefined && options.promptFile !== undefined) {
    throw new CliError(`${label} 不能同时提供 prompt 与 prompt-file。`);
  }
  if (parsed.booleans["dry-run"]) {
    options.dryRun = true;
  }
  if (parsed.booleans.quiet) {
    options.quiet = true;
  }
  if (parsed.booleans.json) {
    options.json = true;
  }
  if (parsed.booleans.help) {
    options.help = true;
  }
  return options;
}

async function resolveLoras(
  entries: Array<{ entry: string; base: string }>,
  context: CommandContext,
): Promise<RunLoraIdentity[]> {
  const result: RunLoraIdentity[] = [];
  const indexes = new Map<string, number>();
  for (const { entry, base } of entries) {
    const parsed = parseLoraEntry(entry);
    const expandedPath = expandHome(parsed.path, context.env);
    const localPath = isAbsolute(expandedPath) ? resolve(expandedPath) : resolve(base, expandedPath);
    const looksLikeRepo = !existsSync(localPath) && /^[^/]+\/[^/]+$/.test(parsed.path) && !extname(parsed.path);
    const loraPath = looksLikeRepo ? parsed.path : localPath;
    if (!looksLikeRepo && !existsSync(loraPath)) {
      throw new CliError(`LoRA 文件不存在：${loraPath}`);
    }
    const identity: RunLoraIdentity = { path: loraPath, scale: parsed.scale };
    const existingIndex = indexes.get(loraPath);
    if (existingIndex === undefined) {
      indexes.set(loraPath, result.length);
      result.push(identity);
    } else {
      result[existingIndex] = identity;
    }
  }
  return result;
}

function parseLoraEntry(entry: string): { path: string; scale: number } {
  const trimmed = entry.trim();
  if (!trimmed) {
    throw new CliError("--lora 需要 path:scale 或 path。");
  }
  const separator = trimmed.lastIndexOf(":");
  if (separator > 0 && separator < trimmed.length - 1) {
    const maybePath = trimmed.slice(0, separator);
    const scaleText = trimmed.slice(separator + 1);
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(scaleText)) {
      const scale = Number(scaleText);
      if (!Number.isFinite(scale) || scale < 0) {
        throw new CliError(`LoRA scale 必须是非负数字：${entry}`);
      }
      return { path: maybePath, scale };
    }
  }
  return { path: trimmed, scale: 1 };
}

function resolveDimensions(
  options: GenerateOptions,
  recipeDefaults: GenerationDefaultsPreset | undefined,
  characterDefaults: GenerationDefaultsPreset | undefined,
  defaults: { width: number; height: number },
): { width: number; height: number } {
  const layers: GenerationDefaultsPreset[] = [
    { size: options.size, width: options.width, height: options.height },
    recipeDefaults ?? {},
    characterDefaults ?? {},
  ];
  let width: number | undefined;
  let height: number | undefined;
  for (const layer of layers) {
    const fromSize = layer.size ? sizeToDimensions(layer.size) : null;
    width ??= layer.width ?? fromSize?.width;
    height ??= layer.height ?? fromSize?.height;
  }
  return {
    width: width ?? defaults.width,
    height: height ?? defaults.height,
  };
}

function sizeToDimensions(size: "portrait" | "landscape" | "square"): { width: number; height: number } {
  if (size === "landscape") {
    return { width: 1344, height: 1024 };
  }
  if (size === "square") {
    return { width: 1024, height: 1024 };
  }
  return { width: 1024, height: 1344 };
}

async function resolveRunName(
  explicitName: string | undefined,
  characterId: string | null,
  prompt: string | null,
  recipeId: string | null,
  styleId: string,
): Promise<string> {
  if (explicitName) {
    validateSlug(explicitName);
    return explicitName;
  }
  let name = "image";
  for (const candidate of [characterId, prompt, recipeId, styleId]) {
    if (!candidate) {
      continue;
    }
    const slug = slugifyName(candidate);
    if (slug) {
      name = slug;
      break;
    }
  }
  validateSlug(name);
  return name;
}

function parseQuantize(value: unknown): 3 | 4 | 5 | 6 | 8 | null {
  if (value === undefined || value === null || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number(String(value));
  if (![3, 4, 5, 6, 8].includes(parsed)) {
    throw new CliError("--quantize 只能是 3、4、5、6 或 8。");
  }
  return parsed as 3 | 4 | 5 | 6 | 8;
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
  context.stdout(`模式: ${prepared.options.mode === "text" ? "文生图 (text)" : "图生图 / 多参考编辑 (edit)"}\n`);
  context.stdout(`风格: ${prepared.options.style}\n`);
  context.stdout(`角色: ${prepared.options.character ?? "(none)"}\n`);
  context.stdout(`输入: ${prepared.inputPaths.length > 0 ? prepared.inputPaths.join(", ") : "(none)"}\n`);
  context.stdout(`提示词:\n${prepared.prompt}\n`);
  context.stdout(`Run directory (planned): ${plannedRunDir}\n`);
  context.stdout(
    `Model directory: ${prepared.modelDirectory.resolvedPath}${
      modelExists ? "" : " (missing; not required for dry-run)"
    }\n`,
  );
  context.stdout(
    `MFLUX executable: ${executable}${prepared.executable.runnable ? "" : " (not runnable)"}\n`,
  );
  context.stdout(`Executable: ${executable}\n`);
  context.stdout(`Argv: ${JSON.stringify(prepared.argv)}\n`);
  context.stdout(`Environment: ${JSON.stringify(prepared.environment.set)}\n`);
  context.stdout(`Cwd (when executed): ${plannedRunDir}\n`);
  for (const warning of prepared.warnings) {
    context.stdout(`提示: ${warning}\n`);
  }
}

function dryRunJson(prepared: PreparedGeneration): Record<string, unknown> {
  return {
    mode: prepared.options.mode,
    name: prepared.options.name,
    style: prepared.options.style,
    character: prepared.options.character,
    recipe: prepared.options.recipe,
    inputs: prepared.inputs,
    fields: prepared.options.fields,
    prompt: prepared.prompt,
    model: prepared.options.model,
    modelDirectory: prepared.modelDirectory.resolvedPath,
    executable: prepared.executable.resolvedPath ?? prepared.executable.candidate,
    runnable: prepared.executable.runnable,
    argv: prepared.argv,
    environment: prepared.environment.set,
    options: {
      width: prepared.options.width,
      height: prepared.options.height,
      seed: prepared.options.seed,
      steps: prepared.options.steps,
      guidance: prepared.options.guidance,
      quantize: prepared.options.quantize,
      lora: prepared.options.lora,
      output: prepared.outputFilename,
    },
    warnings: prepared.warnings,
  };
}

function printGenerationOutcome(outcome: GenerationOutcome, context: CommandContext): void {
  if (outcome.status === "succeeded") {
    context.stdout(`Run ${outcome.runId}: succeeded\n`);
    context.stdout(`Run directory: ${outcome.runDir}\n`);
    if (outcome.artifact.output) {
      context.stdout(`Output: ${join(outcome.runDir, outcome.artifact.output.path)}\n`);
      context.stdout(`Output SHA-256: ${outcome.artifact.output.sha256}\n`);
    }
    for (const warning of outcome.artifact.warnings) {
      context.stdout(`提示: ${warning}\n`);
    }
    return;
  }

  context.stderr(`Run ${outcome.runId}: failed\n`);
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
    output: outcome.artifact.output,
    errors: outcome.artifact.errors,
    warnings: outcome.artifact.warnings,
  };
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

function normalizeText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function parseIntegerValue(value: unknown, label: string, minimum: number): number {
  const parsed = parseNumericValue(value, label);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new CliError(`${label} 必须是大于等于 ${minimum} 的整数。`);
  }
  return parsed;
}

function parseNumberValue(value: unknown, label: string, minimum: number): number {
  const parsed = parseNumericValue(value, label);
  if (!Number.isFinite(parsed) || parsed < minimum) {
    throw new CliError(`${label} 必须是大于等于 ${minimum} 的数字。`);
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
  throw new CliError(`${label} 必须是数字。`);
}
