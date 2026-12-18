import { constants } from "node:fs";
import {
  access,
  copyFile,
  mkdir,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { CliError, expandHome, errorMessage } from "./config.ts";

export interface CreatedRunDirectory {
  runId: string;
  runDir: string;
}

export function validateSlug(name: string): void {
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
    throw new CliError(
      `Invalid name "${name}". Use 1-64 lowercase letters, digits, and single hyphens, for example "summer-scene".`,
    );
  }
}

export function slugifyName(value: string, maxLength = 48): string | null {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || null;
}

export function validateRunId(runId: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId)) {
    throw new CliError(`Invalid run id "${runId}".`);
  }
}

export function formatUtcTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(".", "");
}

export async function resolveInputFile(
  input: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const expanded = expandHome(input, env);
  const absolutePath = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);

  let inputStat;
  try {
    inputStat = await stat(absolutePath);
    await access(absolutePath, constants.R_OK);
  } catch {
    throw new CliError(`Input image does not exist or is not readable: ${absolutePath}`);
  }

  if (!inputStat.isFile()) {
    throw new CliError(`Input image is not a regular file: ${absolutePath}`);
  }

  return absolutePath;
}

export async function createRunDirectory(
  projectRoot: string,
  slug: string,
  now = new Date(),
): Promise<CreatedRunDirectory> {
  validateSlug(slug);
  const runsDirectory = join(projectRoot, "runs");
  await mkdir(runsDirectory, { recursive: true });

  const baseId = `${formatUtcTimestamp(now)}-${slug}`;
  for (let attempt = 1; attempt <= 10_000; attempt += 1) {
    const runId = attempt === 1 ? baseId : `${baseId}-${attempt}`;
    const runDir = join(runsDirectory, runId);
    try {
      await mkdir(runDir);
      return { runId, runDir };
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) {
        continue;
      }
      throw new CliError(`Unable to create run directory ${runDir}: ${errorMessage(error)}`);
    }
  }

  throw new CliError(`Unable to allocate a unique run directory for "${slug}".`);
}

export async function resolveRunDirectory(
  projectRoot: string,
  runId: string,
): Promise<string> {
  validateRunId(runId);
  const runDir = resolve(projectRoot, "runs", runId);
  const runsRoot = resolve(projectRoot, "runs");
  if (!isPathInside(runsRoot, runDir)) {
    throw new CliError(`Invalid run id "${runId}".`);
  }

  let runStat;
  try {
    runStat = await stat(runDir);
  } catch {
    throw new CliError(`Run not found: ${runId}`);
  }
  if (!runStat.isDirectory()) {
    throw new CliError(`Run path is not a directory: ${runDir}`);
  }
  return runDir;
}

export function resolveWithinDirectory(directory: string, candidate: string): string {
  const resolvedDirectory = resolve(directory);
  const resolvedCandidate = isAbsolute(candidate)
    ? resolve(candidate)
    : resolve(resolvedDirectory, candidate);
  if (!isPathInside(resolvedDirectory, resolvedCandidate)) {
    throw new CliError(`Path escapes its allowed directory: ${candidate}`);
  }
  return resolvedCandidate;
}

export function isPathInside(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export function isSafeRelativeOutputPath(outputPath: string): boolean {
  if (!outputPath || isAbsolute(outputPath)) {
    return false;
  }
  const pathSegments = outputPath.split(/[\\/]/);
  if (pathSegments.some((segment) => segment === "..")) {
    return false;
  }
  const placeholder = resolve("/flux-workflow-output-root");
  const resolved = resolve(placeholder, outputPath);
  const rel = relative(placeholder, resolved);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function captureMfluxMetadataSidecar(
  outputPath: string,
  runDir: string,
): Promise<string | null> {
  const source = await locateMfluxMetadataSidecar(outputPath, runDir);
  if (!source) {
    return null;
  }

  const destination = join(runDir, "mflux.metadata.json");
  if (resolve(source) === resolve(destination)) {
    return destination;
  }

  await copyFile(source, destination, constants.COPYFILE_EXCL);
  await rm(source);
  return destination;
}

async function locateMfluxMetadataSidecar(
  outputPath: string,
  runDir: string,
): Promise<string | null> {
  const outputDir = dirname(outputPath);
  const outputName = basename(outputPath);
  const outputExtension = extname(outputName);
  const outputStem = outputExtension ? outputName.slice(0, -outputExtension.length) : outputName;
  const destination = join(runDir, "mflux.metadata.json");

  const preferredCandidates = uniquePaths([
    join(outputDir, `${outputStem}.metadata.json`),
    join(outputDir, `${outputName}.metadata.json`),
    join(runDir, `${outputStem}.metadata.json`),
    join(runDir, `${outputName}.metadata.json`),
    destination,
  ]);

  for (const candidate of preferredCandidates) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }

  const discovered: string[] = [];
  for (const directory of uniquePaths([outputDir, runDir])) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".metadata.json")) {
        discovered.push(join(directory, entry.name));
      }
    }
  }

  discovered.sort();
  return discovered[0] ?? null;
}

export async function regularFileSize(filePath: string): Promise<number | null> {
  try {
    const fileStat = await stat(filePath);
    return fileStat.isFile() ? fileStat.size : null;
  } catch {
    return null;
  }
}

function uniquePaths(paths: string[]): string[] {
  return [...new Set(paths.map((item) => resolve(item)))];
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
