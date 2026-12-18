import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_MODEL_ID = "flux2-klein-4b-q4";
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
        ? "FLUX_WORKFLOW_MODEL_DIR points to a missing directory"
        : "place the local Q4 model directory there";
    throw new CliError(
      `Local model directory not found: ${resolution.resolvedPath} (${sourceHint}). ` +
        "Set FLUX_WORKFLOW_MODEL_DIR to an existing local model directory or populate models/flux2-klein-4b-q4/. " +
        "The CLI does not download model weights.",
    );
  }
}

export function validatePresetId(value: string, kind: "model" | "style"): void {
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
