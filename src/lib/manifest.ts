import { readFile, writeFile } from "node:fs/promises";
import { CliError, errorMessage } from "./config.ts";

export interface RunModelIdentity {
  id: string;
  presetPath: string;
  configuredModel: string;
  resolvedModelPath: string;
  baseModel: string;
}

export interface RunStyleIdentity {
  id: string;
  presetPath: string;
  name: string;
}

export interface RunRequest {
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

export interface RunCommandManifest {
  schemaVersion: 1;
  executable: string;
  argv: string[];
  environment: Record<string, string>;
  unsetEnvironment: string[];
  cwd: string;
  outputArgument: string;
  replayedFrom: string | null;
}

export interface RunHashes {
  schemaVersion: 1;
  algorithm: "sha256";
  inputSha256: string;
  promptSha256: string;
}

export interface RunOutputArtifact {
  filename: string;
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface RunArtifact {
  schemaVersion: 1;
  runId: string;
  replayedFrom: string | null;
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
  inputSha256: string;
  promptSha256: string;
  errors: string[];
  warnings: string[];
}

export interface ApprovalRecord {
  schemaVersion: 1;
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
