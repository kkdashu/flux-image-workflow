import { CliError } from "./config.ts";

export type OptionKind = "boolean" | "value" | "repeat";

export interface OptionSpec {
  name: string;
  kind: OptionKind;
  short?: string;
  valueName?: string;
}

export interface ParsedOptions {
  booleans: Record<string, boolean>;
  values: Record<string, string>;
  repeats: Record<string, string[]>;
  positionals: string[];
}

export function parseOptions(
  args: string[],
  specs: OptionSpec[],
  label: string,
): ParsedOptions {
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const byShort = new Map(
    specs.filter((spec) => spec.short).map((spec) => [spec.short!, spec]),
  );
  const parsed: ParsedOptions = {
    booleans: {},
    values: {},
    repeats: {},
    positionals: [],
  };
  let positionalOnly = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) {
      continue;
    }
    if (positionalOnly) {
      parsed.positionals.push(argument);
      continue;
    }
    if (argument === "--") {
      positionalOnly = true;
      continue;
    }
    if (!argument.startsWith("-") || argument === "-") {
      parsed.positionals.push(argument);
      continue;
    }

    let spec: OptionSpec | undefined;
    let inlineValue: string | undefined;
    if (argument.startsWith("--")) {
      const equalsIndex = argument.indexOf("=");
      const rawName = equalsIndex === -1 ? argument.slice(2) : argument.slice(2, equalsIndex);
      inlineValue = equalsIndex === -1 ? undefined : argument.slice(equalsIndex + 1);
      spec = resolveLongOption(rawName, specs, byName, label);
    } else {
      const equalsIndex = argument.indexOf("=");
      const rawShort = equalsIndex === -1 ? argument : argument.slice(0, equalsIndex);
      inlineValue = equalsIndex === -1 ? undefined : argument.slice(equalsIndex + 1);
      spec = byShort.get(rawShort);
      if (!spec) {
        throw new CliError(
          rawShort.length > 2
            ? `${label}不支持合并短参数或未知短选项：${rawShort}。可使用 --help 查看全部参数。`
            : `${label}的未知选项：${rawShort}。可使用 --help 查看全部参数。`,
        );
      }
    }

    if (spec.kind === "boolean") {
      if (inlineValue !== undefined) {
        throw new CliError(`${label}的布尔选项 --${spec.name} 不接受值。`);
      }
      if (parsed.booleans[spec.name]) {
        throw new CliError(`${label}选项重复：--${spec.name}`);
      }
      parsed.booleans[spec.name] = true;
      continue;
    }

    const value = inlineValue ?? args[index + 1];
    if (value === undefined) {
      throw new CliError(`${label}选项 --${spec.name} 缺少值${spec.valueName ? ` <${spec.valueName}>` : ""}。`);
    }
    if (inlineValue === undefined) {
      index += 1;
    }

    if (spec.kind === "repeat") {
      const existing = parsed.repeats[spec.name] ?? [];
      existing.push(value);
      parsed.repeats[spec.name] = existing;
      continue;
    }

    if (Object.hasOwn(parsed.values, spec.name)) {
      throw new CliError(`${label}选项重复：--${spec.name}`);
    }
    parsed.values[spec.name] = value;
  }

  return parsed;
}

export function hasHelp(parsed: ParsedOptions): boolean {
  return parsed.booleans.help === true;
}

export function helpOption(): OptionSpec {
  return { name: "help", kind: "boolean", short: "-h" };
}

export function jsonOption(): OptionSpec {
  return { name: "json", kind: "boolean", short: "-j" };
}

export function quietOption(): OptionSpec {
  return { name: "quiet", kind: "boolean", short: "-q" };
}

export function dryRunOption(): OptionSpec {
  return { name: "dry-run", kind: "boolean", short: "-d" };
}

function resolveLongOption(
  rawName: string,
  specs: OptionSpec[],
  byName: Map<string, OptionSpec>,
  label: string,
): OptionSpec {
  if (rawName === "") {
    throw new CliError(`${label}包含无效的空长选项 "--"。`);
  }
  const exact = byName.get(rawName);
  if (exact) {
    return exact;
  }

  const candidates = specs.filter((spec) => spec.name.startsWith(rawName));
  if (candidates.length === 1) {
    return candidates[0]!;
  }
  if (candidates.length > 1) {
    const names = candidates.map((spec) => `--${spec.name}`).sort().join(", ");
    throw new CliError(`${label}选项 --${rawName} 有歧义，候选：${names}。请写出更完整的参数名。`);
  }
  throw new CliError(`${label}的未知选项：--${rawName}。可使用 --help 查看全部参数。`);
}

export function rejectUnexpectedPositionals(
  parsed: ParsedOptions,
  label: string,
): void {
  if (parsed.positionals.length > 0) {
    throw new CliError(`${label}收到多余参数："${parsed.positionals[0]}"。`);
  }
}

export function requireOnePositional(parsed: ParsedOptions, label: string): string {
  if (parsed.positionals.length === 0) {
    throw new CliError(`${label}缺少必需参数。`);
  }
  if (parsed.positionals.length > 1) {
    throw new CliError(`${label}收到多余参数："${parsed.positionals[1]}"。`);
  }
  return parsed.positionals[0]!;
}
