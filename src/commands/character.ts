import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CliError,
  errorMessage,
  listCharacters,
  loadCharacter,
  validateCharacterRecord,
  validatePresetId,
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
  printCharacterHelp,
  printCharacterListHelp,
  printCharacterNewHelp,
  printCharacterShowHelp,
  printCharacterValidateHelp,
} from "../lib/help.ts";

export async function characterCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const action = args[0];
  if (!action || action === "-h" || action === "--help") {
    printCharacterHelp(context);
    return 0;
  }
  if (action === "list") {
    return await listCommand(args.slice(1), context);
  }
  if (action === "show") {
    return await showCommand(args.slice(1), context);
  }
  if (action === "validate") {
    return await validateCommand(args.slice(1), context);
  }
  if (action === "new") {
    return await newCommand(args.slice(1), context);
  }
  throw new CliError(
    `character 的未知子命令："${action}"。\n\n` +
      "用法: bun run cli character <list|show|validate|new> [参数]",
  );
}

async function listCommand(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [jsonOption(), helpOption()], "character list ");
  if (hasHelp(parsed)) {
    printCharacterListHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "character list ");
  const records = listCharacters(context.projectRoot);
  if (parsed.booleans.json) {
    context.stdout(
      `${JSON.stringify(
        records.map((record) => ({
          ...record.character,
          configPath: record.relativePath,
          referencePaths: record.referencePaths,
        })),
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  if (records.length === 0) {
    context.stdout("暂无角色配置。使用 bun run cli character new <id> 创建骨架。\n");
    return 0;
  }
  context.stdout("角色配置:\n");
  for (const record of records) {
    context.stdout(
      `- ${record.character.id}: ${record.character.name}；默认画风 ` +
        `${record.character.defaultStyle ?? "(未设置)"}；参考图 ${record.character.references.length} 张\n`,
    );
  }
  return 0;
}

async function showCommand(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [helpOption()], "character show ");
  if (hasHelp(parsed)) {
    printCharacterShowHelp(context);
    return 0;
  }
  const id = requireOnePositional(parsed, "character show ");
  const record = loadCharacter(context.projectRoot, id);
  context.stdout(
    `${JSON.stringify(
      {
        ...record.character,
        configPath: record.relativePath,
        referencePaths: record.referencePaths,
      },
      null,
      2,
    )}\n`,
  );
  return 0;
}

async function validateCommand(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [helpOption()], "character validate ");
  if (hasHelp(parsed)) {
    printCharacterValidateHelp(context);
    return 0;
  }
  const id = requireOnePositional(parsed, "character validate ");
  let record;
  try {
    record = loadCharacter(context.projectRoot, id);
  } catch (error) {
    context.stderr(`角色 ${id}: 无效\nError: ${errorMessage(error)}\n`);
    return 1;
  }
  const errors = validateCharacterRecord(record);
  if (errors.length === 0) {
    context.stdout(`角色 ${id}: 有效 (${record.relativePath})\n`);
    return 0;
  }
  context.stderr(`角色 ${id}: 无效\n`);
  for (const error of errors) {
    context.stderr(`- ${error}\n`);
  }
  return 1;
}

async function newCommand(args: string[], context: CommandContext): Promise<number> {
  const parsed = parseOptions(args, [helpOption()], "character new ");
  if (hasHelp(parsed)) {
    printCharacterNewHelp(context);
    return 0;
  }
  const id = requireOnePositional(parsed, "character new ");
  validatePresetId(id, "character");
  const directory = join(context.projectRoot, "characters", id);
  const filePath = join(directory, "character.json");
  const skeleton = {
    id,
    name: id,
    identityPrompt: "",
    defaultStyle: "cartoon",
    references: [],
    defaults: {},
    lora: [],
  };

  try {
    await mkdir(directory, { recursive: true });
    await writeFile(filePath, `${JSON.stringify(skeleton, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "EEXIST"
    ) {
      throw new CliError(`角色配置已存在，拒绝覆盖：${filePath}`);
    }
    throw new CliError(`无法创建角色配置 ${filePath}：${errorMessage(error)}`);
  }

  context.stdout(`已创建角色骨架：${filePath}\n`);
  context.stdout("身份描述保持为空，请手动填写 identityPrompt、参考图和默认参数。\n");
  return 0;
}
