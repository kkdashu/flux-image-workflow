#!/usr/bin/env bun
import {
  CliError,
  createContext,
  errorMessage,
  type CommandContext,
} from "./lib/config.ts";
import {
  printApproveHelp,
  printBatchHelp,
  printCharacterHelp,
  printCharacterListHelp,
  printCharacterNewHelp,
  printCharacterShowHelp,
  printCharacterValidateHelp,
  printDoctorHelp,
  printGalleryHelp,
  printGenHelp,
  printReplayHelp,
  printRunCleanHelp,
  printRunDiffHelp,
  printRunHelp,
  printRunListHelp,
  printRunShowHelp,
  printStyleHelp,
  printStyleListHelp,
  printStyleShowHelp,
  printTopHelp,
  topHelpText,
} from "./lib/help.ts";
import { approveCommand } from "./commands/approve.ts";
import { batchCommand } from "./commands/batch.ts";
import { characterCommand } from "./commands/character.ts";
import { doctorCommand } from "./commands/doctor.ts";
import { galleryCommand } from "./commands/gallery.ts";
import { runGenerateWithHelp } from "./commands/generate.ts";
import { replayCommand } from "./commands/replay.ts";
import { runCommand } from "./commands/run.ts";
import { styleCommand } from "./commands/style.ts";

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
  if (
    args.length === 0 ||
    args[0] === "--help" ||
    args[0] === "-h" ||
    args[0] === "help"
  ) {
    if (args[0] === "help" && args.length > 1) {
      return await dispatchHelp(args.slice(1), context);
    }
    printTopHelp(context);
    return 0;
  }

  const command = args[0]!;
  const rest = args.slice(1);
  switch (command) {
    case "gen":
    case "generate":
      return await runGenerateWithHelp(rest, context);
    case "doctor":
      return await doctorCommand(rest, context);
    case "style":
      return await styleCommand(rest, context);
    case "character":
      return await characterCommand(rest, context);
    case "batch":
      return await batchCommand(rest, context);
    case "run":
      return await runCommand(rest, context);
    case "replay":
      return await replayCommand(rest, context);
    case "approve":
      return await approveCommand(rest, context);
    case "gallery":
      return await galleryCommand(rest, context);
    default:
      throw new CliError(
        `未知命令 "${command}"。\n\n${topHelpText()}`,
      );
  }
}

async function dispatchHelp(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const [command, subcommand] = args;
  if (!command) {
    printTopHelp(context);
    return 0;
  }
  if (command === "gen" || command === "generate") {
    printGenHelp(context);
    return 0;
  }
  if (command === "doctor") {
    printDoctorHelp(context);
    return 0;
  }
  if (command === "style") {
    if (subcommand === "list") {
      printStyleListHelp(context);
    } else if (subcommand === "show") {
      printStyleShowHelp(context);
    } else {
      printStyleHelp(context);
    }
    return 0;
  }
  if (command === "character") {
    if (subcommand === "list") {
      printCharacterListHelp(context);
    } else if (subcommand === "show") {
      printCharacterShowHelp(context);
    } else if (subcommand === "validate") {
      printCharacterValidateHelp(context);
    } else if (subcommand === "new") {
      printCharacterNewHelp(context);
    } else {
      printCharacterHelp(context);
    }
    return 0;
  }
  if (command === "batch") {
    printBatchHelp(context);
    return 0;
  }
  if (command === "run") {
    if (subcommand === "show") {
      printRunShowHelp(context);
    } else if (subcommand === "list") {
      printRunListHelp(context);
    } else if (subcommand === "diff") {
      printRunDiffHelp(context);
    } else if (subcommand === "clean") {
      printRunCleanHelp(context);
    } else {
      printRunHelp(context);
    }
    return 0;
  }
  if (command === "replay") {
    printReplayHelp(context);
    return 0;
  }
  if (command === "approve") {
    printApproveHelp(context);
    return 0;
  }
  if (command === "gallery") {
    printGalleryHelp(context);
    return 0;
  }
  throw new CliError(`未知帮助主题 "${command}"。\n\n${topHelpText()}`);
}

if (import.meta.main) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
