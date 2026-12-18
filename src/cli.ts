#!/usr/bin/env bun
import {
  CliError,
  createContext,
  errorMessage,
  listStylePresets,
  loadStylePreset,
  type CommandContext,
} from "./lib/config.ts";
import { approveCommand } from "./commands/approve.ts";
import { batchCommand } from "./commands/batch.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { generateCommand } from "./commands/generate.ts";
import { replayCommand } from "./commands/replay.ts";
import { runShowCommand } from "./commands/run-show.ts";

export async function runCli(
  args: string[],
  context: CommandContext = createContext(),
): Promise<number> {
  try {
    return await dispatch(args, context);
  } catch (error) {
    if (error instanceof CliError) {
      context.stderr(`Error: ${error.message}\n`);
      return error.exitCode;
    }
    context.stderr(`Error: ${errorMessage(error)}\n`);
    return 1;
  }
}

async function dispatch(args: string[], context: CommandContext): Promise<number> {
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h" || args[0] === "help") {
    printUsage(context);
    return 0;
  }

  const command = args[0];
  const rest = args.slice(1);

  switch (command) {
    case "doctor":
      return await doctorCommand(rest, context);
    case "style":
      return await styleCommand(rest, context);
    case "generate":
      return await generateCommand(rest, context);
    case "batch":
      return await batchCommand(rest, context);
    case "run":
      if (rest[0] !== "show") {
        throw new CliError("Usage: bun run cli run show <run-id>");
      }
      return await runShowCommand(rest.slice(1), context);
    case "replay":
      return await replayCommand(rest, context);
    case "approve":
      return await approveCommand(rest, context);
    default:
      throw new CliError(`Unknown command "${command}". Run "bun run cli --help" for usage.`);
  }
}

async function styleCommand(args: string[], context: CommandContext): Promise<number> {
  const action = args[0];
  if (action === "list") {
    if (args.length > 1) {
      throw new CliError(`Unexpected argument for style list: ${args[1]}`);
    }
    const styles = listStylePresets(context.projectRoot);
    context.stdout("Available styles:\n");
    for (const record of styles) {
      context.stdout(`- ${record.preset.id}: ${record.preset.name} - ${record.preset.description}\n`);
    }
    return 0;
  }

  if (action === "show") {
    if (args.length < 2) {
      throw new CliError("Usage: bun run cli style show <style-id>");
    }
    if (args.length > 2) {
      throw new CliError(`Unexpected argument for style show: ${args[2]}`);
    }
    const styleId = args[1];
    if (!styleId) {
      throw new CliError("Usage: bun run cli style show <style-id>");
    }
    const record = loadStylePreset(context.projectRoot, styleId);
    context.stdout(`${JSON.stringify(record.preset, null, 2)}\n`);
    return 0;
  }

  throw new CliError("Usage: bun run cli style <list|show> [style-id]");
}

function printUsage(context: CommandContext): void {
  context.stdout(
    [
      "FLUX image workflow CLI",
      "",
      "Usage:",
      "  bun run cli doctor",
      "  bun run cli style list",
      "  bun run cli style show <style-id>",
      "  bun run cli generate --style <id> --input <path> --name <slug> [--seed 42] [--width 1024] [--height 1344] [--steps 4] [--guidance 1.0] [--model <id>] [--instruction <text>] [--dry-run]",
      "  bun run cli batch <jobs.json>",
      "  bun run cli run show <run-id>",
      "  bun run cli replay <run-id> [--dry-run]",
      "  bun run cli approve <run-id> [--note <text>]",
      "",
      "Environment:",
      "  FLUX_WORKFLOW_MFLUX_BIN       Override the MFLUX executable",
      "  FLUX_WORKFLOW_MODEL_DIR       Override the local model directory",
      "  FLUX_WORKFLOW_DISABLE_PRESET_ENV=1  Do not apply preset environment defaults",
      "",
      "Run `bun run cli generate ... --dry-run` to inspect exact argv without writing or running MFLUX.",
      "",
    ].join("\n"),
  );
}

if (import.meta.main) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
