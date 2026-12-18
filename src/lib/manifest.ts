import { readFile, writeFile } from "node:fs/promises";
import {
  CliError,
  errorMessage,
  type GenerationDefaultsPreset,
} from "./config.ts";
import type { PromptFields } from "./prompt.ts";

export type RunMode = "text" | "edit";

export interface RunInputIdentity {
  path: string;
  sha256: string;
}

export interface RunModelIdentity {
  id: string;
  presetPath: string;
  configuredModel: string;
  resolvedModelPath: string;
  baseModel: string;
  commands?: {
    text: string;
    edit: string;
  };
  resolvedExecutable?: {
    mode: RunMode;
    configured: string;
    executable: string;
    source: "environment" | "model";
  };
}

export interface RunStyleIdentity {
  id: string;
  presetPath: string;
  name: string;
  prompt?: string;
}

export interface RunCharacterSnapshot {
  id: string;
  name: string;
  configPath: string;
  identityPrompt: string;
  defaultStyle: string | null;
  references: RunInputIdentity[];
  defaults: GenerationDefaultsPreset;
  lora: string[];
}

export interface RunRecipeSnapshot {
  id: string;
  presetPath: string;
}

export interface RunLoraIdentity {
  path: string;
  scale: number;
}

export interface LegacyRunRequest {
  schemaVersion: 1;
  runId: string;
  createdAt: string;
  replayedFrom: string | null;
  style: RunStyleIdentity;
  model: RunModelIdentity;
  input: {
    path: string;
    sha256: string;
  };
  output: {
    filename: string;
    path: string;
  };
  options: {
    name: string;
    width: number;
    height: number;
    seed: number;
    steps: number;
    guidance: number;
  };
  prompt: string;
  instruction: string | null;
}

export interface RunRequestV2 {
  schemaVersion: 2;
  runId: string;
  createdAt: string;
  replayedFrom: string | null;
  legacySourceSchemaVersion?: 1;
  mode: RunMode;
  inputs: RunInputIdentity[];
  character: RunCharacterSnapshot | null;
  recipe: RunRecipeSnapshot | null;
  style: RunStyleIdentity;
  model: RunModelIdentity;
  fields: PromptFields;
  prompt: string;
  lora: RunLoraIdentity[];
  output: {
    filename: string;
    path: string;
  };
  options: {
    name: string;
    width: number;
    height: number;
    seed: number;
    steps: number;
    guidance: number;
    quantize?: number | null;
  };
}

export type RunRequest = LegacyRunRequest | RunRequestV2;

export interface RunCommandManifest {
  schemaVersion: 1 | 2;
  executable: string;
  argv: string[];
  environment: Record<string, string>;
  unsetEnvironment: string[];
  cwd: string;
  outputArgument: string;
  replayedFrom: string | null;
}

export interface RunHashes {
  schemaVersion: 1 | 2;
  algorithm: "sha256";
  inputSha256: string;
  inputSha256s?: string[];
  promptSha256: string;
}

export interface RunOutputArtifact {
  filename: string;
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface RunArtifact {
  schemaVersion: 1 | 2;
  runId: string;
  replayedFrom: string | null;
  mode?: RunMode;
  status: "succeeded" | "failed";
  exitCode: number | null;
  signal: string | null;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  output: RunOutputArtifact | null;
  mfluxVersion: string | null;
  mfluxMetadataPath: string | null;
  model: RunModelIdentity;
  style: RunStyleIdentity;
  characterId?: string | null;
  inputSha256: string;
  inputSha256s?: string[];
  promptSha256: string;
  errors: string[];
  warnings: string[];
}

export interface ApprovalRecord {
  schemaVersion: 1 | 2;
  approvedAt: string;
  runId: string;
  replayedFrom: string | null;
  note: string | null;
  sourceRunDirectory: string;
  output: RunOutputArtifact;
  artifactSnapshot: string;
}

export async function writeManifest(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function writeManifestExclusive(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
  });
}

export async function readManifest<T>(filePath: string, label: string): Promise<T> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    throw new CliError(`Unable to read ${label} at ${filePath}: ${errorMessage(error)}`);
  }
}

export async function readRunRequest(filePath: string): Promise<RunRequest> {
  return readManifest<RunRequest>(filePath, "request manifest");
}

export async function readRunCommand(filePath: string): Promise<RunCommandManifest> {
  return readManifest<RunCommandManifest>(filePath, "command manifest");
}

export async function readRunHashes(filePath: string): Promise<RunHashes> {
  return readManifest<RunHashes>(filePath, "hashes manifest");
}

export async function readRunArtifact(filePath: string): Promise<RunArtifact> {
  return readManifest<RunArtifact>(filePath, "artifact manifest");
}
