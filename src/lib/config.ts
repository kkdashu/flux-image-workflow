import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MODEL_ID = "flux2-klein-4b-q4";
export const DEFAULT_STYLE_ID = "cartoon";
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export class CliError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "CliError";
    this.exitCode = exitCode;
  }
}

export interface CommandContext {
  projectRoot: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface ContextOverrides {
  projectRoot?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

export interface DefaultsPreset {
  width: number;
  height: number;
  seed: number;
  outputFilename: string;
}

export interface ModelPreset {
  id: string;
  name: string;
  command: string;
  textCommand: string;
  model: string;
  baseModel: string;
  steps: number;
  guidance: number;
  lowRam: boolean;
  makeConf: boolean;
  environment?: Record<string, string>;
}

export interface StylePreset {
  id: string;
  name: string;
  description: string;
  prompt: string;
}

export interface GenerationDefaultsPreset {
  model?: string;
  size?: "portrait" | "landscape" | "square";
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  guidance?: number;
}

export interface CharacterConfig {
  id: string;
  name: string;
  identityPrompt: string;
  defaultStyle: string | null;
  references: string[];
  defaults: GenerationDefaultsPreset;
  lora: string[];
}

export interface CharacterRecord {
  character: CharacterConfig;
  projectRoot: string;
  absolutePath: string;
  relativePath: string;
  directory: string;
  referencePaths: string[];
}

export interface RecipePreset {
  id: string;
  name: string;
  description: string;
  style: string | null;
  character: string | null;
  prompt: string | null;
  scene: string | null;
  action: string | null;
  emotion: string | null;
  camera: string | null;
  instruction: string | null;
  inputs: string[];
  defaults: GenerationDefaultsPreset;
  lora: string[];
}

export interface RecipeRecord {
  recipe: RecipePreset;
  absolutePath: string;
  relativePath: string;
}

export interface PresetRecord<T> {
  preset: T;
  absolutePath: string;
  relativePath: string;
}

export interface ResolvedModelDirectory {
  configuredPath: string;
  resolvedPath: string;
  source: "environment" | "preset";
}

export function expandHome(input: string, env: NodeJS.ProcessEnv = process.env): string {
  if (input === "~") {
    return env.HOME ?? input;
  }
  if (input.startsWith("~/") && env.HOME) {
    return join(env.HOME, input.slice(2));
  }
  return input;
}

export function createContext(overrides: ContextOverrides = {}): CommandContext {
  const cwd = resolve(overrides.cwd ?? process.cwd());
  const env = overrides.env ?? process.env;
  const projectRoot = overrides.projectRoot
    ? resolve(cwd, overrides.projectRoot)
    : resolveProjectRoot(cwd, env);

  return {
    projectRoot,
    cwd,
    env,
    stdout: overrides.stdout ?? ((text) => process.stdout.write(text)),
    stderr: overrides.stderr ?? ((text) => process.stderr.write(text)),
  };
}

export function resolveProjectRoot(cwd: string, env: NodeJS.ProcessEnv): string {
  const configuredRoot = env.FLUX_WORKFLOW_ROOT?.trim();
  if (configuredRoot) {
    return resolve(cwd, expandHome(configuredRoot, env));
  }

  let current = resolve(cwd);
  while (true) {
    if (existsSync(join(current, "presets", "defaults.json"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return PACKAGE_ROOT;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function loadDefaults(projectRoot: string): DefaultsPreset {
  const record = readPresetJson<DefaultsPreset>(projectRoot, "presets/defaults.json");
  const data = asObject(record, "presets/defaults.json");

  return {
    width: requiredPositiveInteger(data, "width", "presets/defaults.json"),
    height: requiredPositiveInteger(data, "height", "presets/defaults.json"),
    seed: requiredNonNegativeInteger(data, "seed", "presets/defaults.json"),
    outputFilename: requiredSafeFilename(data, "outputFilename", "presets/defaults.json"),
  };
}

export function loadModelPreset(
  projectRoot: string,
  modelId = DEFAULT_MODEL_ID,
): PresetRecord<ModelPreset> {
  validatePresetId(modelId, "model");
  const relativePath = `presets/models/${modelId}.json`;
  const absolutePath = join(projectRoot, relativePath);
  if (!existsSync(absolutePath)) {
    throw new CliError(`Unknown model preset "${modelId}". Expected ${relativePath}.`);
  }

  const data = asObject(readPresetJson<unknown>(projectRoot, relativePath), relativePath);
  const preset: ModelPreset = {
    id: requiredString(data, "id", relativePath),
    name: requiredString(data, "name", relativePath),
    command: requiredString(data, "command", relativePath),
    textCommand:
      data.textCommand === undefined
        ? "mflux-generate-flux2"
        : requiredString(data, "textCommand", relativePath),
    model: requiredString(data, "model", relativePath),
    baseModel: requiredString(data, "baseModel", relativePath),
    steps: requiredPositiveInteger(data, "steps", relativePath),
    guidance: requiredNonNegativeNumber(data, "guidance", relativePath),
    lowRam: requiredBoolean(data, "lowRam", relativePath),
    makeConf: requiredBoolean(data, "makeConf", relativePath),
  };

  if (preset.id !== modelId) {
    throw new CliError(
      `Invalid preset ${relativePath}: id "${preset.id}" does not match filename "${modelId}".`,
    );
  }

  if (data.environment !== undefined) {
    const environment = asObject(data.environment, `${relativePath}:environment`);
    const parsedEnvironment: Record<string, string> = {};
    for (const [key, value] of Object.entries(environment)) {
      if (typeof value !== "string" || key.trim() === "") {
        throw new CliError(
          `Invalid preset ${relativePath}: environment values must be strings with non-empty keys.`,
        );
      }
      parsedEnvironment[key] = value;
    }
    preset.environment = parsedEnvironment;
  }

  return { preset, absolutePath, relativePath };
}

export function loadCharacter(
  projectRoot: string,
  characterId: string,
): CharacterRecord {
  validatePresetId(characterId, "character");
  const relativePath = `characters/${characterId}/character.json`;
  const absolutePath = join(projectRoot, relativePath);
  if (!existsSync(absolutePath)) {
    throw new CliError(`未知角色 "${characterId}"。未找到 ${relativePath}。`);
  }

  const data = asObject(readPresetJson<unknown>(projectRoot, relativePath), relativePath);
  assertKnownKeys(
    data,
    new Set([
      "id",
      "name",
      "description",
      "identityPrompt",
      "defaultStyle",
      "references",
      "defaults",
      "lora",
    ]),
    relativePath,
  );
  const id = requiredString(data, "id", relativePath);
  if (id !== characterId) {
    throw new CliError(
      `Invalid ${relativePath}: id "${id}" does not match directory "${characterId}".`,
    );
  }
  const name = data.name === undefined ? id : requiredString(data, "name", relativePath);
  const identityPrompt = parseIdentityPrompt(data.identityPrompt, `${relativePath}:identityPrompt`);
  const defaultStyle =
    data.defaultStyle === undefined
      ? null
      : requiredString(data, "defaultStyle", relativePath);
  if (defaultStyle) {
    validatePresetId(defaultStyle, "style");
  }
  const references = optionalStringArray(data.references, "references", relativePath);
  const defaults = parseGenerationDefaults(data.defaults, `${relativePath}:defaults`);
  const lora = optionalLoraList(data.lora, `${relativePath}:lora`);
  const directory = join(projectRoot, "characters", characterId);
  const referencePaths = references.map((reference) => {
    const expanded = expandHome(reference);
    return isAbsolute(expanded) ? resolve(expanded) : resolve(directory, expanded);
  });

  return {
    character: {
      id,
      name,
      identityPrompt,
      defaultStyle,
      references,
      defaults,
      lora,
    },
    projectRoot,
    absolutePath,
    relativePath,
    directory,
    referencePaths,
  };
}

export function listCharacters(projectRoot: string): CharacterRecord[] {
  const charactersDirectory = join(projectRoot, "characters");
  let entries: Dirent[];
  try {
    entries = readdirSync(charactersDirectory, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((id) => existsSync(join(charactersDirectory, id, "character.json")))
    .sort()
    .map((id) => loadCharacter(projectRoot, id));
}

export function validateCharacterRecord(record: CharacterRecord): string[] {
  const errors: string[] = [];
  if (record.character.identityPrompt.trim() === "") {
    errors.push("identityPrompt 不能为空。");
  }
  if (record.character.defaultStyle) {
    try {
      loadStylePreset(record.projectRoot, record.character.defaultStyle);
    } catch (error) {
      errors.push(`defaultStyle 无效：${errorMessage(error)}`);
    }
  }
  if (record.character.defaults.model) {
    try {
      validatePresetId(record.character.defaults.model, "model");
      loadModelPreset(record.projectRoot, record.character.defaults.model);
    } catch (error) {
      errors.push(`defaults.model 无效：${errorMessage(error)}`);
    }
  }
  for (let index = 0; index < record.referencePaths.length; index += 1) {
    const referencePath = record.referencePaths[index]!;
    if (!existsSync(referencePath)) {
      errors.push(`references[${index}] 文件不存在：${referencePath}`);
      continue;
    }
    try {
      if (!statSync(referencePath).isFile()) {
        errors.push(`references[${index}] 不是普通文件：${referencePath}`);
      }
    } catch (error) {
      errors.push(`references[${index}] 无法读取：${errorMessage(error)}`);
    }
  }
  record.character.lora.forEach((entry, index) => {
    const loraError = validateLoraEntry(entry, record.directory);
    if (loraError) {
      errors.push(`lora[${index}] 无效：${loraError}`);
    }
  });
  return errors;
}

export function loadRecipe(projectRoot: string, recipeId: string): RecipeRecord {
  validatePresetId(recipeId, "recipe");
  const relativePath = `presets/recipes/${recipeId}.json`;
  const absolutePath = join(projectRoot, relativePath);
  if (!existsSync(absolutePath)) {
    throw new CliError(`未知配方 "${recipeId}"。未找到 ${relativePath}。`);
  }

  const data = asObject(readPresetJson<unknown>(projectRoot, relativePath), relativePath);
  assertKnownKeys(
    data,
    new Set([
      "id",
      "name",
      "description",
      "style",
      "character",
      "prompt",
      "scene",
      "action",
      "emotion",
      "camera",
      "instruction",
      "inputs",
      "references",
      "defaults",
      "lora",
    ]),
    relativePath,
  );
  const id = requiredString(data, "id", relativePath);
  if (id !== recipeId) {
    throw new CliError(
      `Invalid ${relativePath}: id "${id}" does not match filename "${recipeId}".`,
    );
  }
  const style = optionalString(data, "style", relativePath);
  const character = optionalString(data, "character", relativePath);
  if (style) {
    validatePresetId(style, "style");
  }
  if (character) {
    validatePresetId(character, "character");
  }
  const inputs = optionalStringArray(data.inputs, "inputs", relativePath);
  const legacyReferences = optionalStringArray(data.references, "references", relativePath);
  return {
    recipe: {
      id,
      name: data.name === undefined ? id : requiredString(data, "name", relativePath),
      description:
        data.description === undefined
          ? ""
          : requiredString(data, "description", relativePath),
      style,
      character,
      prompt: optionalString(data, "prompt", relativePath),
      scene: optionalString(data, "scene", relativePath),
      action: optionalString(data, "action", relativePath),
      emotion: optionalString(data, "emotion", relativePath),
      camera: optionalString(data, "camera", relativePath),
      instruction: optionalString(data, "instruction", relativePath),
      inputs: [...inputs, ...legacyReferences],
      defaults: parseGenerationDefaults(data.defaults, `${relativePath}:defaults`),
      lora: optionalLoraList(data.lora, `${relativePath}:lora`),
    },
    absolutePath,
    relativePath,
  };
}

export function listRecipes(projectRoot: string): RecipeRecord[] {
  const recipesDirectory = join(projectRoot, "presets", "recipes");
  let entries: Dirent[];
  try {
    entries = readdirSync(recipesDirectory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name.slice(0, -".json".length))
    .sort()
    .map((id) => loadRecipe(projectRoot, id));
}

function validateLoraEntry(entry: string, baseDirectory: string): string | null {
  const colon = entry.lastIndexOf(":");
  let rawPath = entry.trim();
  if (colon > 0) {
    const maybeScale = entry.slice(colon + 1);
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(maybeScale)) {
      const scale = Number(maybeScale);
      if (!Number.isFinite(scale) || scale < 0) {
        return `scale 必须是非负数字：${entry}`;
      }
      rawPath = entry.slice(0, colon).trim();
    }
  }
  if (!rawPath) {
    return "路径不能为空。";
  }
  const expanded = expandHome(rawPath);
  const localPath = isAbsolute(expanded) ? resolve(expanded) : resolve(baseDirectory, expanded);
  const looksLikeRepo = /^[^/]+\/[^/]+$/.test(rawPath) && !rawPath.endsWith(".safetensors");
  if (looksLikeRepo) {
    return null;
  }
  if (!existsSync(localPath)) {
    return `本地文件不存在：${localPath}`;
  }
  if (!statSync(localPath).isFile()) {
    return `路径不是普通文件：${localPath}`;
  }
  return null;
}

export function loadStylePreset(
  projectRoot: string,
  styleId: string,
): PresetRecord<StylePreset> {
  validatePresetId(styleId, "style");
  const styles = listStylePresets(projectRoot);
  const found = styles.find((record) => record.preset.id === styleId);
  if (!found) {
    const available = styles.map((record) => record.preset.id).join(", ") || "(none)";
    throw new CliError(`Unknown style "${styleId}". Available styles: ${available}.`);
  }
  return found;
}

export function listStylePresets(projectRoot: string): PresetRecord<StylePreset>[] {
  const stylesDirectory = join(projectRoot, "presets", "styles");
  let filenames: string[];
  try {
    filenames = readdirSync(stylesDirectory)
      .filter((filename) => filename.endsWith(".json"))
      .sort();
  } catch (error) {
    throw new CliError(`Unable to read style presets at ${stylesDirectory}: ${errorMessage(error)}`);
  }

  return filenames.map((filename) => {
    const relativePath = `presets/styles/${filename}`;
    const absolutePath = join(stylesDirectory, filename);
    const expectedId = filename.slice(0, -".json".length);
    const data = asObject(readPresetJson<unknown>(projectRoot, relativePath), relativePath);
    const preset: StylePreset = {
      id: requiredString(data, "id", relativePath),
      name: requiredString(data, "name", relativePath),
      description: requiredString(data, "description", relativePath),
      prompt: requiredString(data, "prompt", relativePath),
    };
    if (preset.id !== expectedId) {
      throw new CliError(
        `Invalid preset ${relativePath}: id "${preset.id}" does not match filename "${expectedId}".`,
      );
    }
    return { preset, absolutePath, relativePath };
  });
}

export function resolveModelDirectory(
  modelPreset: ModelPreset,
  context: CommandContext,
): ResolvedModelDirectory {
  const environmentOverride = context.env.FLUX_WORKFLOW_MODEL_DIR?.trim();
  if (environmentOverride) {
    const expanded = expandHome(environmentOverride, context.env);
    return {
      configuredPath: environmentOverride,
      resolvedPath: isAbsolute(expanded) ? resolve(expanded) : resolve(context.cwd, expanded),
      source: "environment",
    };
  }

  const expanded = expandHome(modelPreset.model, context.env);
  return {
    configuredPath: modelPreset.model,
    resolvedPath: isAbsolute(expanded)
      ? resolve(expanded)
      : resolve(context.projectRoot, expanded),
    source: "preset",
  };
}

export function assertLocalModelDirectory(resolution: ResolvedModelDirectory): void {
  let isDirectory = false;
  try {
    isDirectory = statSync(resolution.resolvedPath).isDirectory();
  } catch {
    isDirectory = false;
  }

  if (!isDirectory) {
    const sourceHint =
      resolution.source === "environment"
        ? "FLUX_WORKFLOW_MODEL_DIR 指向了不存在的目录"
        : "请把本地 Q4 模型目录放到这里";
    throw new CliError(
      `本地模型目录不存在：${resolution.resolvedPath}（${sourceHint}）。` +
        "请设置 FLUX_WORKFLOW_MODEL_DIR 指向现有目录，或填充 models/flux2-klein-4b-q4/；CLI 不会自动下载模型权重。",
    );
  }
}

export function validatePresetId(
  value: string,
  kind: "model" | "style" | "character" | "recipe",
): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw new CliError(
      `Invalid ${kind} id "${value}". Use lowercase letters, digits, and single hyphens.`,
    );
  }
}

function readPresetJson<T>(projectRoot: string, relativePath: string): T {
  const absolutePath = join(projectRoot, relativePath);
  try {
    return JSON.parse(readFileSync(absolutePath, "utf8")) as T;
  } catch (error) {
    throw new CliError(`Unable to parse ${relativePath}: ${errorMessage(error)}`);
  }
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError(`Invalid ${label}: expected a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function requiredString(data: Record<string, unknown>, key: string, label: string): string {
  const value = data[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(`Invalid ${label}: "${key}" must be a non-empty string.`);
  }
  return value;
}

function requiredBoolean(data: Record<string, unknown>, key: string, label: string): boolean {
  const value = data[key];
  if (typeof value !== "boolean") {
    throw new CliError(`Invalid ${label}: "${key}" must be a boolean.`);
  }
  return value;
}

function requiredNonNegativeNumber(
  data: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new CliError(`Invalid ${label}: "${key}" must be a non-negative number.`);
  }
  return value;
}

function requiredPositiveInteger(
  data: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new CliError(`Invalid ${label}: "${key}" must be a positive integer.`);
  }
  return value;
}

function requiredNonNegativeInteger(
  data: Record<string, unknown>,
  key: string,
  label: string,
): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new CliError(`Invalid ${label}: "${key}" must be a non-negative integer.`);
  }
  return value;
}

function requiredSafeFilename(
  data: Record<string, unknown>,
  key: string,
  label: string,
): string {
  const value = requiredString(data, key, label);
  if (value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
    throw new CliError(`Invalid ${label}: "${key}" must be a filename without directory separators.`);
  }
  return value;
}

function parseIdentityPrompt(value: unknown, label: string): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value !== "string") {
    throw new CliError(`Invalid ${label}: expected a string.`);
  }
  return value;
}

function optionalString(
  data: Record<string, unknown>,
  key: string,
  label: string,
): string | null {
  const value = data[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(`Invalid ${label}: "${key}" must be a non-empty string when provided.`);
  }
  return value.trim();
}

function optionalStringArray(
  value: unknown,
  key: string,
  label: string,
): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new CliError(`Invalid ${label}: "${key}" must be an array of non-empty strings.`);
  }
  return value.map((item) => (item as string).trim());
}

function optionalLoraList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (typeof value === "string" && value.trim() !== "") {
    return [value.trim()];
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim() !== "")) {
    return value.map((item) => (item as string).trim());
  }
  throw new CliError(`Invalid ${label}: expected "path:scale", a string, or an array of strings.`);
}

function parseGenerationDefaults(value: unknown, label: string): GenerationDefaultsPreset {
  if (value === undefined) {
    return {};
  }
  const data = asObject(value, label);
  assertKnownKeys(
    data,
    new Set(["model", "size", "width", "height", "seed", "steps", "guidance"]),
    label,
  );
  const defaults: GenerationDefaultsPreset = {};
  if (data.model !== undefined) {
    defaults.model = requiredString(data, "model", label);
  }
  if (data.size !== undefined) {
    const size = requiredString(data, "size", label);
    if (size !== "portrait" && size !== "landscape" && size !== "square") {
      throw new CliError(`Invalid ${label}: "size" must be portrait, landscape, or square.`);
    }
    defaults.size = size;
  }
  if (data.width !== undefined) {
    defaults.width = requiredPositiveInteger(data, "width", label);
  }
  if (data.height !== undefined) {
    defaults.height = requiredPositiveInteger(data, "height", label);
  }
  if (data.seed !== undefined) {
    defaults.seed = requiredNonNegativeInteger(data, "seed", label);
  }
  if (data.steps !== undefined) {
    defaults.steps = requiredPositiveInteger(data, "steps", label);
  }
  if (data.guidance !== undefined) {
    defaults.guidance = requiredNonNegativeNumber(data, "guidance", label);
  }
  return defaults;
}

function assertKnownKeys(
  data: Record<string, unknown>,
  allowed: Set<string>,
  label: string,
): void {
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) {
      throw new CliError(`Invalid ${label}: unknown field "${key}".`);
    }
  }
}
