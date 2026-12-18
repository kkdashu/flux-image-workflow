import { statSync, statfsSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MODEL_ID,
  loadModelPreset,
  resolveModelDirectory,
  type CommandContext,
} from "../lib/config.ts";
import {
  hasHelp,
  helpOption,
  jsonOption,
  parseOptions,
  rejectUnexpectedPositionals,
} from "../lib/args.ts";
import { resolveMfluxExecutable } from "../lib/mflux.ts";
import { printDoctorHelp } from "../lib/help.ts";

export async function doctorCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  const parsed = parseOptions(args, [jsonOption(), helpOption()], "doctor ");
  if (hasHelp(parsed)) {
    printDoctorHelp(context);
    return 0;
  }
  rejectUnexpectedPositionals(parsed, "doctor ");

  const model = loadModelPreset(context.projectRoot, DEFAULT_MODEL_ID);
  const modelDirectory = resolveModelDirectory(model.preset, context);
  const textExecutable = resolveMfluxExecutable(model.preset, context.env, context.cwd, "text");
  const editExecutable = resolveMfluxExecutable(model.preset, context.env, context.cwd, "edit");
  const modelExists = isDirectory(modelDirectory.resolvedPath);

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

  const warnings: string[] = [];
  if (availableDiskBytes !== null && availableDiskBytes < 10 * 1024 ** 3) {
    warnings.push("可用磁盘空间低于 10 GiB。");
  }
  if (totalMemoryBytes !== null && totalMemoryBytes < 16 * 1024 ** 3) {
    warnings.push("系统总内存低于 16 GiB，可能需要 --low-ram 并关闭其他内存占用。");
  }
  const prerequisitesOk =
    textExecutable.runnable && editExecutable.runnable && modelExists;
  const result = {
    schemaVersion: 1,
    status: prerequisitesOk ? "ok" : "failed",
    bunVersion: Bun.version,
    projectRoot: context.projectRoot,
    executables: {
      text: executableReport(textExecutable),
      edit: executableReport(editExecutable),
    },
    model: {
      presetId: model.preset.id,
      presetPath: model.relativePath,
      directory: modelDirectory.resolvedPath,
      source: modelDirectory.source,
      exists: modelExists,
    },
    disk: {
      availableBytes: availableDiskBytes,
      available: availableDiskBytes === null ? null : formatBytes(availableDiskBytes),
    },
    memory: {
      totalBytes: totalMemoryBytes,
      total: totalMemoryBytes === null ? null : formatBytes(totalMemoryBytes),
    },
    warnings,
    remediation: [] as string[],
  };

  if (!textExecutable.runnable) {
    result.remediation.push(
      `文生图 MFLUX 命令不可运行：${textExecutable.candidate}。安装包含 mflux-generate-flux2 的虚拟环境，` +
        "并设置 FLUX_WORKFLOW_MFLUX_TEXT_BIN 指向该可执行文件，或把其目录加入 PATH。",
    );
  }
  if (!editExecutable.runnable) {
    result.remediation.push(
      `图生图 MFLUX 命令不可运行：${editExecutable.candidate}。安装包含 mflux-generate-flux2-edit 的虚拟环境，` +
        "并设置 FLUX_WORKFLOW_MFLUX_EDIT_BIN 指向该可执行文件，或把其目录加入 PATH。",
    );
  }
  if (!modelExists) {
    result.remediation.push(
      `本地模型目录不存在：${modelDirectory.resolvedPath}。设置 FLUX_WORKFLOW_MODEL_DIR 指向现有目录，` +
        `或把本地模型放到 ${join(context.projectRoot, "models", "flux2-klein-4b-q4")}；doctor 不会下载模型权重。`,
    );
  }

  if (parsed.booleans.json) {
    context.stdout(`${JSON.stringify(result, null, 2)}\n`);
    return prerequisitesOk ? 0 : 1;
  }

  context.stdout(`Bun 版本: ${Bun.version}\n`);
  context.stdout(`项目根目录: ${context.projectRoot}\n`);
  printExecutable(context, "文生图 MFLUX", textExecutable);
  printExecutable(context, "图生图 MFLUX", editExecutable);
  context.stdout(`模型 preset: ${model.preset.id} (${model.relativePath})\n`);
  context.stdout(
    `模型目录: ${modelDirectory.resolvedPath} (${modelExists ? "可用" : "缺失"}，来源 ${modelDirectory.source})\n`,
  );
  context.stdout(
    `可用磁盘空间: ${availableDiskBytes === null ? "不可用" : formatBytes(availableDiskBytes)}\n`,
  );
  context.stdout(
    `系统总内存: ${totalMemoryBytes === null ? "不可用" : formatBytes(totalMemoryBytes)}\n`,
  );
  for (const warning of warnings) {
    context.stdout(`提示: ${warning}\n`);
  }

  if (prerequisitesOk) {
    context.stdout("Doctor result: OK\n");
    return 0;
  }

  context.stdout("Doctor result: FAILED\n");
  context.stderr("Doctor 发现必需本地条件缺失。\n");
  for (const item of result.remediation) {
    context.stderr(`修复建议: ${item}\n`);
  }
  context.stderr("Doctor 只读检查，不下载模型权重，也不执行推理。\n");
  return 1;
}

function executableReport(executable: ReturnType<typeof resolveMfluxExecutable>): {
  configured: string;
  candidate: string;
  resolvedPath: string | null;
  runnable: boolean;
  source: "environment" | "model";
} {
  return {
    configured: executable.configured,
    candidate: executable.candidate,
    resolvedPath: executable.resolvedPath,
    runnable: executable.runnable,
    source: executable.source,
  };
}

function printExecutable(
  context: CommandContext,
  label: string,
  executable: ReturnType<typeof resolveMfluxExecutable>,
): void {
  context.stdout(
    `${label}: ${executable.resolvedPath ?? executable.candidate} ` +
      `(${executable.runnable ? "可运行" : "不可运行"}，来源 ${executable.source})\n`,
  );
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
