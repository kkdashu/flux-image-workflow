import {
  CliError,
  listStylePresets,
  loadStylePreset,
  type CommandContext,
} from "../lib/config.ts";
import {
  hasHelp,
  helpOption,
  jsonOption,
  parseOptions,
  rejectUnexpectedPositionals,
  requireOnePositional,
} from "../lib/args.ts";
import {
  printStyleHelp,
  printStyleListHelp,
  printStyleShowHelp,
} from "../lib/help.ts";

export async function styleCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const action = args[0];
  if (!action || action === "-h" || action === "--help") {
    printStyleHelp(context);
    return 0;
  }

  if (action === "list") {
    return await styleList(args.slice(1), context);
  }
  if (action === "show") {
    return await styleShow(args.slice(1), context);
  }

  throw new CliError(
    `style 的未知子命令："${action}"。\n\n${styleSubcommandUsage()}`,
  );
}

async function styleList(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [jsonOption(), helpOption()], "style list ");
  if (hasHelp(parsed)) {
    printStyleListHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "style list ");
  const records = listStylePresets(context.projectRoot);
  if (parsed.booleans.json) {
    context.stdout(`${JSON.stringify(records.map((record) => record.preset), null, 2)}\n`);
    return 0;
  }
  context.stdout("可用画风:\n");
  for (const record of records) {
    context.stdout(`- ${record.preset.id}: ${record.preset.name} - ${record.preset.description}\n`);
  }
  return 0;
}

async function styleShow(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [helpOption()], "style show ");
  if (hasHelp(parsed)) {
    printStyleShowHelp(context);
    return 0;
  }
  const styleId = requireOnePositional(parsed, "style show ");
  const record = loadStylePreset(context.projectRoot, styleId);
  context.stdout(`${JSON.stringify(record.preset, null, 2)}\n`);
  return 0;
}

function styleSubcommandUsage(): string {
  return [
    "用法: bun run cli style <list|show> [参数]",
    "  style list",
    "  style show <style-id>",
  ].join("\n");
}
