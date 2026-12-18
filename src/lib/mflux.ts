import { accessSync, constants, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { delimiter, isAbsolute, normalize, resolve } from "node:path";
import { CliError, expandHome, type ModelPreset } from "./config.ts";

export type GenerationMode = "text" | "edit";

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
  mode?: GenerationMode;
  inputPath?: string;
  inputPaths?: string[];
  prompt: string;
  width: number;
  height: number;
  steps: number;
  guidance: number;
  seed: number;
  lowRam: boolean;
  makeConf: boolean;
  outputFilename: string;
  lora?: Array<{ path: string; scale?: number }>;
  quantize?: number | string | null;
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
  mode: GenerationMode = "edit",
): ExecutableResolution {
  const modeOverride = (
    mode === "text"
      ? env.FLUX_WORKFLOW_MFLUX_TEXT_BIN
      : env.FLUX_WORKFLOW_MFLUX_EDIT_BIN
  )?.trim();
  const legacyOverride = env.FLUX_WORKFLOW_MFLUX_BIN?.trim();
  const environmentOverride = modeOverride || legacyOverride;
  const configured =
    environmentOverride || (mode === "text" ? modelPreset.textCommand : modelPreset.command);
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
      "Set FLUX_WORKFLOW_MFLUX_TEXT_BIN or FLUX_WORKFLOW_MFLUX_EDIT_BIN to the matching executable " +
      "in your MFLUX virtual environment (or use FLUX_WORKFLOW_MFLUX_BIN for both), or add it to PATH.",
  );
}

export function buildMfluxArgv(input: MfluxArgumentInput): string[] {
  const inputPaths = input.inputPaths ?? (input.inputPath ? [input.inputPath] : []);
  const mode = input.mode ?? (inputPaths.length > 0 ? "edit" : "text");
  if (mode === "edit" && inputPaths.length === 0) {
    throw new CliError("图生图 / 多参考编辑模式至少需要一个输入图片。");
  }

  const argv = [
    "--model",
    input.modelPath,
    "--base-model",
    input.baseModel,
  ];

  if (input.quantize !== undefined && input.quantize !== null) {
    argv.push("--quantize", String(input.quantize));
  }
  if (mode === "edit") {
    argv.push("--image-paths", ...inputPaths);
  }
  argv.push(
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
  );

  for (const lora of input.lora ?? []) {
    argv.push("--lora", lora.path);
    if (lora.scale !== undefined) {
      argv.push(formatScale(lora.scale));
    }
  }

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

function formatScale(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}
