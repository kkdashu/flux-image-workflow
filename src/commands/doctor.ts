import { statSync, statfsSync } from "node:fs";
import { totalmem } from "node:os";
import {
  CliError,
  DEFAULT_MODEL_ID,
  loadModelPreset,
  resolveModelDirectory,
  type CommandContext,
} from "../lib/config.ts";
import { resolveMfluxExecutable } from "../lib/mflux.ts";

export async function doctorCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  if (args.length > 0) {
    throw new CliError(`Unexpected argument for doctor: ${args[0]}`);
  }

  const model = loadModelPreset(context.projectRoot, DEFAULT_MODEL_ID);
  const modelDirectory = resolveModelDirectory(model.preset, context);
  const executable = resolveMfluxExecutable(model.preset, context.env, context.cwd);
  const modelExists = isDirectory(modelDirectory.resolvedPath);
  const executablePath = executable.resolvedPath ?? executable.candidate;

  let availableDiskBytes: number | null = null;
  try {
    const disk = statfsSync(context.projectRoot);
    availableDiskBytes = Number(disk.bavail) * Number(disk.bsize);
  } catch {
    availableDiskBytes = null;
  }

  let totalMemoryBytes: number | null = null;
  try {
    totalMemoryBytes = totalmem();
  } catch {
    totalMemoryBytes = null;
  }

  context.stdout(`Bun version: ${Bun.version}\n`);
  context.stdout(`Project root: ${context.projectRoot}\n`);
  context.stdout(
    `MFLUX executable: ${executablePath} (${executable.runnable ? "runnable" : "NOT runnable"})\n`,
  );
  context.stdout(`MFLUX executable source: ${executable.source}\n`);
  context.stdout(`Model preset: ${model.preset.id} (${model.relativePath})\n`);
  context.stdout(
    `Model directory: ${modelDirectory.resolvedPath} (${modelExists ? "available" : "MISSING"}, ` +
      `${modelDirectory.source} resolution)\n`,
  );
  context.stdout(
    `Available disk space: ${
      availableDiskBytes === null ? "unavailable" : formatBytes(availableDiskBytes)
    }\n`,
  );
  context.stdout(
    `Total system memory: ${
      totalMemoryBytes === null ? "unavailable" : formatBytes(totalMemoryBytes)
    }\n`,
  );

  if (executable.runnable && modelExists) {
    context.stdout("Doctor result: OK\n");
    return 0;
  }

  context.stdout("Doctor result: FAILED\n");
  context.stderr("Doctor found required local prerequisites missing.\n");
  if (!executable.runnable) {
    context.stderr(
      "MFLUX remediation: install MFLUX in a Python virtual environment and set " +
        "FLUX_WORKFLOW_MFLUX_BIN to its absolute mflux-generate-flux2-edit executable, " +
        "or add that virtual environment's bin directory to PATH.\n",
    );
  }
  if (!modelExists) {
    context.stderr(
      "Model remediation: place the downloaded FLUX.2 Klein 4B Q4 model in " +
        `${modelDirectory.resolvedPath}, or set FLUX_WORKFLOW_MODEL_DIR to an existing local model directory.\n`,
    );
  }
  context.stderr("Doctor is read-only and does not download model weights.\n");
  return 1;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function formatBytes(bytes: number): string {
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  if (bytes >= gib) {
    return `${(bytes / gib).toFixed(1)} GiB`;
  }
  return `${(bytes / mib).toFixed(1)} MiB`;
}
