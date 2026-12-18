import { accessSync, constants, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { delimiter, isAbsolute, normalize, resolve } from "node:path";
import { CliError, expandHome, type ModelPreset } from "./config.ts";

export interface ExecutableResolution {
  configured: string;
  candidate: string;
  resolvedPath: string | null;
  runnable: boolean;
  source: "environment" | "model";
}

export interface MfluxArgumentInput {
  modelPath: string;
  baseModel: string;
  inputPath: string;
  prompt: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number;
  lowRam: boolean;
  makeConf: boolean;
  outputFilename: string;
}

export interface FilteredEnvironment {
  set: Record<string, string>;
  unset: string[];
}

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  error: string | null;
}

export function resolveMfluxExecutable(
  modelPreset: ModelPreset,
  env: NodeJS.ProcessEnv,
  cwd: string,
): ExecutableResolution {
  const environmentOverride = env.FLUX_WORKFLOW_MFLUX_BIN?.trim();
  const configured = environmentOverride || modelPreset.command;
  const source = environmentOverride ? "environment" : "model";
  const pathLike = configured.includes("/") || configured.includes("\\") || isAbsolute(configured);

  if (pathLike) {
    const expanded = expandHome(configured, env);
    const candidate = isAbsolute(expanded) ? normalize(resolve(expanded)) : resolve(cwd, expanded);
    const runnable = isExecutableFile(candidate);
    return {
      configured,
      candidate,
      resolvedPath: runnable ? candidate : null,
      runnable,
      source,
    };
  }

  const resolvedFromPath = findOnPath(configured, env.PATH ?? "");
  return {
    configured,
    candidate: configured,
    resolvedPath: resolvedFromPath,
    runnable: resolvedFromPath !== null,
    source,
  };
}

export function assertMfluxExecutable(resolution: ExecutableResolution): void {
  if (resolution.runnable && resolution.resolvedPath) {
    return;
  }

  throw new CliError(
    `MFLUX executable is not runnable: ${resolution.candidate}. ` +
      "Set FLUX_WORKFLOW_MFLUX_BIN to the executable in your MFLUX virtual environment " +
      "(for example, the virtualenv bin directory's mflux-generate-flux2-edit), or add it to PATH.",
  );
}

export function buildMfluxArgv(input: MfluxArgumentInput): string[] {
  const argv = [
    "--model",
    input.modelPath,
    "--base-model",
    input.baseModel,
    "--image-paths",
    input.inputPath,
    "--prompt",
    input.prompt,
    "--width",
    String(input.width),
    "--height",
    String(input.height),
    "--steps",
    String(input.steps),
    "--guidance",
    formatGuidance(input.guidance),
    "--seed",
    String(input.seed),
  ];

  if (input.lowRam) {
    argv.push("--low-ram");
  }
  if (input.makeConf) {
    argv.push("--make-conf");
  }

  argv.push("--output", input.outputFilename);
  return argv;
}

export function buildFilteredEnvironment(
  modelPreset: ModelPreset,
  processEnvironment: NodeJS.ProcessEnv,
): FilteredEnvironment {
  const presetEnvironment = modelPreset.environment ?? {};
  const disablePresetEnvironment = isTruthy(
    processEnvironment.FLUX_WORKFLOW_DISABLE_PRESET_ENV,
  );
  const set: Record<string, string> = {};
  const unset: string[] = [];

  for (const key of Object.keys(presetEnvironment).sort()) {
    const processValue = processEnvironment[key];
    const presetValue = presetEnvironment[key];
    if (processValue !== undefined) {
      set[key] = processValue;
    } else if (!disablePresetEnvironment && presetValue !== undefined) {
      set[key] = presetValue;
    } else {
      unset.push(key);
    }
  }

  return { set, unset };
}

export function mergeSpawnEnvironment(
  baseEnvironment: NodeJS.ProcessEnv,
  filteredEnvironment: FilteredEnvironment,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnvironment)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  for (const key of filteredEnvironment.unset) {
    delete merged[key];
  }
  for (const [key, value] of Object.entries(filteredEnvironment.set)) {
    merged[key] = value;
  }
  return merged;
}

export async function executeProcess(
  executable: string,
  argv: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs?: number },
): Promise<ProcessResult> {
  return await new Promise<ProcessResult>((resolveResult) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const finish = (result: ProcessResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolveResult(result);
    };

    try {
      const child = spawn(executable, argv, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        ...(options.timeoutMs
          ? { timeout: options.timeoutMs, killSignal: "SIGTERM" as const }
          : {}),
      });

      child.stdout?.on("data", (chunk: Buffer | string) => {
        stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      child.once("error", (error) => {
        finish({
          exitCode: null,
          signal: null,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          error: error.message,
        });
      });
      child.once("close", (code, signal) => {
        finish({
          exitCode: code,
          signal,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          error: null,
        });
      });
    } catch (error) {
      finish({
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export async function getMfluxVersion(
  executable: string,
  environment: Record<string, string>,
  cwd: string,
): Promise<string | null> {
  const result = await executeProcess(executable, ["--version"], {
    cwd,
    env: environment,
    timeoutMs: 5_000,
  });
  if (result.error || result.exitCode !== 0) {
    return null;
  }

  const output = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return output ? output.slice(0, 240) : null;
}

function isExecutableFile(candidate: string): boolean {
  try {
    const candidateStat = statSync(candidate);
    if (!candidateStat.isFile()) {
      return false;
    }
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(command: string, pathValue: string): string | null {
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) {
      continue;
    }
    const candidate = resolve(directory, command);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isTruthy(value: string | undefined): boolean {
  if (value === undefined) {
    return false;
  }
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function formatGuidance(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}
