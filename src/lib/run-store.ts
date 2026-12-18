import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CliError,
  errorMessage,
  type CommandContext,
} from "./config.ts";
import { pathExists, resolveRunDirectory, resolveWithinDirectory } from "./assets.ts";
import {
  readManifest,
  type LegacyRunRequest,
  type RunArtifact,
  type RunCharacterSnapshot,
  type RunInputIdentity,
  type RunLoraIdentity,
  type RunMode,
  type RunModelIdentity,
  type RunRecipeSnapshot,
  type RunRequest,
  type RunRequestV2,
  type RunStyleIdentity,
} from "./manifest.ts";
import type { PromptFields } from "./prompt.ts";

export type RunDisplayStatus = "succeeded" | "failed" | "incomplete" | "invalid";

export interface RunSummary {
  runId: string;
  runDir: string;
  schemaVersion: 1 | 2 | null;
  status: RunDisplayStatus;
  mode: RunMode | null;
  styleId: string | null;
  characterId: string | null;
  recipeId: string | null;
  modelId: string | null;
  seed: number | null;
  width: number | null;
  height: number | null;
  createdAt: string | null;
  prompt: string | null;
  inputPaths: string[];
  outputPath: string | null;
  outputSha256: string | null;
  error: string | null;
}

export interface LoadedRun {
  summary: RunSummary;
  request: RunRequest | null;
  artifact: RunArtifact | null;
  normalized: NormalizedRun | null;
}

export interface NormalizedRun {
  runId: string;
  schemaVersion: 1 | 2;
  mode: RunMode;
  inputs: RunInputIdentity[];
  character: RunCharacterSnapshot | null;
  recipe: RunRecipeSnapshot | null;
  style: RunStyleIdentity;
  model: RunModelIdentity;
  fields: PromptFields;
  prompt: string;
  lora: RunLoraIdentity[];
  output: { filename: string; path: string };
  options: {
    name: string;
    width: number;
    height: number;
    seed: number;
    steps: number;
    guidance: number;
  };
}

export async function loadRun(context: CommandContext, runId: string): Promise<LoadedRun> {
  const runDir = await resolveRunDirectory(context.projectRoot, runId);
  return await loadRunFromDirectory(runId, runDir);
}

export async function loadRunFromDirectory(runId: string, runDir: string): Promise<LoadedRun> {
  try {
    const request = await readManifest<RunRequest>(
      join(runDir, "request.json"),
      "request manifest",
    );
    const normalized = normalizeRequest(runId, request);
    const artifactPath = join(runDir, "artifact.json");
    const artifact = (await pathExists(artifactPath))
      ? await readManifest<RunArtifact>(artifactPath, "artifact manifest")
      : null;
    const status: RunDisplayStatus = artifact?.status ?? "incomplete";
    const outputPath = artifact?.output
      ? resolveWithinDirectory(runDir, artifact.output.path)
      : null;
    return {
      summary: {
        runId,
        runDir,
        schemaVersion: normalized.schemaVersion,
        status,
        mode: normalized.mode,
        styleId: normalized.style.id,
        characterId: normalized.character?.id ?? null,
        recipeId: normalized.recipe?.id ?? null,
        modelId: normalized.model.id,
        seed: normalized.options.seed,
        width: normalized.options.width,
        height: normalized.options.height,
        createdAt: request.createdAt,
        prompt: normalized.prompt,
        inputPaths: normalized.inputs.map((input) => input.path),
        outputPath,
        outputSha256: artifact?.output?.sha256 ?? null,
        error: artifact?.errors.join("; ") || null,
      },
      request,
      artifact,
      normalized,
    };
  } catch (error) {
    return {
      summary: {
        runId,
        runDir,
        schemaVersion: null,
        status: "invalid",
        mode: null,
        styleId: null,
        characterId: null,
        recipeId: null,
        modelId: null,
        seed: null,
        width: null,
        height: null,
        createdAt: null,
        prompt: null,
        inputPaths: [],
        outputPath: null,
        outputSha256: null,
        error: errorMessage(error),
      },
      request: null,
      artifact: null,
      normalized: null,
    };
  }
}

export async function listRuns(context: CommandContext): Promise<LoadedRun[]> {
  const runsRoot = join(context.projectRoot, "runs");
  let entries: Dirent[];
  try {
    entries = await readdir(runsRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const runIds = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .reverse();
  const loaded: LoadedRun[] = [];
  for (const runId of runIds) {
    loaded.push(await loadRunFromDirectory(runId, join(runsRoot, runId)));
  }
  return loaded;
}

export function normalizeRequest(runId: string, request: RunRequest): NormalizedRun {
  if (typeof request !== "object" || request === null) {
    throw new CliError(`Run ${runId} 的 request.json 无效。`);
  }
  if (request.schemaVersion === 2) {
    validateV2(request);
    return {
      runId,
      schemaVersion: 2,
      mode: request.mode,
      inputs: request.inputs,
      character: request.character,
      recipe: request.recipe,
      style: request.style,
      model: request.model,
      fields: request.fields,
      prompt: request.prompt,
      lora: request.lora,
      output: request.output,
      options: request.options,
    };
  }
  if (request.schemaVersion === 1) {
    validateV1(request);
    return normalizeV1(request);
  }
  throw new CliError(`Run ${runId} 使用不支持的 request schemaVersion。`);
}

export function normalizeV1(request: LegacyRunRequest): NormalizedRun {
  return {
    runId: request.runId,
    schemaVersion: 1,
    mode: "edit",
    inputs: [{ ...request.input }],
    character: null,
    recipe: null,
    style: { ...request.style },
    model: { ...request.model },
    fields: {
      prompt: null,
      scene: null,
      action: null,
      emotion: null,
      camera: null,
      instruction: request.instruction,
    },
    prompt: request.prompt,
    lora: [],
    output: { ...request.output },
    options: { ...request.options },
  };
}

function validateV1(request: LegacyRunRequest): void {
  if (
    typeof request.runId !== "string" ||
    typeof request.prompt !== "string" ||
    typeof request.input?.path !== "string" ||
    typeof request.input?.sha256 !== "string" ||
    typeof request.options?.name !== "string" ||
    typeof request.style?.id !== "string" ||
    typeof request.model?.id !== "string"
  ) {
    throw new CliError("request.json 不符合 v1 结构。");
  }
}

function validateV2(request: RunRequestV2): void {
  if (
    typeof request.runId !== "string" ||
    (request.mode !== "text" && request.mode !== "edit") ||
    !Array.isArray(request.inputs) ||
    typeof request.prompt !== "string" ||
    typeof request.options?.name !== "string" ||
    typeof request.style?.id !== "string" ||
    typeof request.model?.id !== "string" ||
    typeof request.fields !== "object" ||
    request.fields === null ||
    !Array.isArray(request.lora)
  ) {
    throw new CliError("request.json 不符合 v2 结构。");
  }
}
