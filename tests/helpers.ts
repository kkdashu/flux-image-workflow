import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dir, "..");
export const CLI_PATH = join(REPO_ROOT, "src", "cli.ts");
export const FAKE_MFLUX_PATH = join(REPO_ROOT, "tests", "fixtures", "fake-mflux.ts");
export const SAMPLE_FIXTURE_PATH = join(REPO_ROOT, "tests", "fixtures", "sample-input.svg");

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface FakeInvocation {
  argv: string[];
  cwd: string;
}

export class TestProjectTracker {
  private readonly roots: string[] = [];

  async create(options: { withModel?: boolean } = {}): Promise<string> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "flux-image-workflow-test-")));
    this.roots.push(root);

    await cp(join(REPO_ROOT, "presets"), join(root, "presets"), { recursive: true });
    await mkdir(join(root, "materials", "source"), { recursive: true });
    await writeFile(
      join(root, "materials", "source", "original-photo.png"),
      "synthetic-input-image\n",
      "utf8",
    );
    if (options.withModel !== false) {
      await mkdir(join(root, "models", "flux2-klein-4b-q4"), { recursive: true });
    }
    return root;
  }

  async cleanup(): Promise<void> {
    const roots = this.roots.splice(0);
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  }
}

export function createTestEnv(
  projectRoot: string,
  overrides: Record<string, string | undefined> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }

  const clearedKeys = [
    "FLUX_WORKFLOW_ROOT",
    "FLUX_WORKFLOW_MFLUX_BIN",
    "FLUX_WORKFLOW_MFLUX_TEXT_BIN",
    "FLUX_WORKFLOW_MFLUX_EDIT_BIN",
    "FLUX_WORKFLOW_MODEL_DIR",
    "FLUX_WORKFLOW_DISABLE_PRESET_ENV",
    "FAKE_MFLUX_FAIL",
    "FAKE_MFLUX_NO_OUTPUT",
    "FAKE_MFLUX_INVOCATION_LOG",
    "HF_ENDPOINT",
  ];
  for (const key of clearedKeys) {
    delete env[key];
  }

  env.FLUX_WORKFLOW_ROOT = projectRoot;
  env.FLUX_WORKFLOW_MFLUX_BIN = FAKE_MFLUX_PATH;
  env.FLUX_WORKFLOW_MODEL_DIR = join(projectRoot, "models", "flux2-klein-4b-q4");
  env.FAKE_MFLUX_INVOCATION_LOG = join(projectRoot, "fake-invocations.jsonl");

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

export async function runCliInProject(
  projectRoot: string,
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<CliResult> {
  const child = Bun.spawn([process.execPath, CLI_PATH, ...args], {
    cwd: projectRoot,
    env: createTestEnv(projectRoot, envOverrides),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

export async function listRunDirectories(projectRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(join(projectRoot, "runs"), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export async function readJsonFile<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

export async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export async function readFakeInvocations(projectRoot: string): Promise<FakeInvocation[]> {
  const logPath = join(projectRoot, "fake-invocations.jsonl");
  try {
    const content = await readFile(logPath, "utf8");
    return content
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as FakeInvocation);
  } catch {
    return [];
  }
}

export async function clearFakeInvocations(projectRoot: string): Promise<void> {
  await writeFile(join(projectRoot, "fake-invocations.jsonl"), "", "utf8");
}

export function extractArgvFromDryRun(stdout: string): string[] {
  const line = stdout
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith("Argv: "));
  if (!line) {
    throw new Error(`Dry-run output did not contain an Argv line:\n${stdout}`);
  }
  return JSON.parse(line.slice("Argv: ".length)) as string[];
}
