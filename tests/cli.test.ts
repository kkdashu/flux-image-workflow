import { afterEach, describe, expect, test } from "bun:test";
import { access, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TestProjectTracker,
  extractArgvFromDryRun,
  listRunDirectories,
  readFakeInvocations,
  readJsonFile,
  runCliInProject,
} from "./helpers.ts";

const projects = new TestProjectTracker();

afterEach(async () => {
  await projects.cleanup();
});

describe("CLI help, styles, and diagnostics", () => {
  test("prints help and lists/shows complete style presets", async () => {
    const root = await projects.create();

    const help = await runCliInProject(root, ["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("bun run cli doctor");
    expect(help.stdout).toContain("bun run cli generate");
    expect(help.stdout).toContain("bun run cli replay <run-id>");

    const list = await runCliInProject(root, ["style", "list"]);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("- cartoon:");
    expect(list.stdout).toContain("- ghibli:");

    const show = await runCliInProject(root, ["style", "show", "ghibli"]);
    expect(show.exitCode).toBe(0);
    const shownStyle = JSON.parse(show.stdout) as {
      id: string;
      name: string;
      description: string;
      prompt: string;
    };
    expect(shownStyle.id).toBe("ghibli");
    expect(shownStyle.prompt).toContain("luminous hand-painted Studio Ghibli-inspired");

    const unknown = await runCliInProject(root, ["style", "show", "unknown-style"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('Unknown style "unknown-style"');
  });

  test("doctor reports prerequisites and fails clearly when MFLUX or the local model is missing", async () => {
    const root = await projects.create({ withModel: true });
    const ok = await runCliInProject(root, ["doctor"]);
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout).toContain("Bun version:");
    expect(ok.stdout).toContain("MFLUX executable:");
    expect(ok.stdout).toContain("(runnable)");
    expect(ok.stdout).toContain("Model preset: flux2-klein-4b-q4");
    expect(ok.stdout).toContain("Available disk space:");
    expect(ok.stdout).toContain("Total system memory:");
    expect(ok.stdout).toContain("Doctor result: OK");

    const missingModelRoot = await projects.create({ withModel: false });
    const missingModel = await runCliInProject(missingModelRoot, ["doctor"]);
    expect(missingModel.exitCode).toBe(1);
    expect(missingModel.stdout).toContain("MISSING");
    expect(missingModel.stderr).toContain("Model remediation:");
    expect(missingModel.stderr).toContain("does not download model weights");

    const missingExecutable = await runCliInProject(root, ["doctor"], {
      FLUX_WORKFLOW_MFLUX_BIN: join(root, "missing-venv", "bin", "mflux-generate-flux2-edit"),
    });
    expect(missingExecutable.exitCode).toBe(1);
    expect(missingExecutable.stdout).toContain("NOT runnable");
    expect(missingExecutable.stderr).toContain("FLUX_WORKFLOW_MFLUX_BIN");
  });
});

describe("generate dry-run and validation", () => {
  test("prints exact argv for cartoon and ghibli without requiring local prerequisites or creating a run", async () => {
    const root = await projects.create({ withModel: false });
    const modelPath = join(root, "models", "flux2-klein-4b-q4");
    const inputPath = join(root, "materials", "source", "original-photo.png");

    for (const styleId of ["cartoon", "ghibli"] as const) {
      const preset = await readJsonFile<{ prompt: string }>(
        join(root, "presets", "styles", `${styleId}.json`),
      );
      const result = await runCliInProject(
        root,
        [
          "generate",
          "--style",
          styleId,
          "--input",
          inputPath,
          "--name",
          `${styleId}-dry-run`,
          "--dry-run",
        ],
        { FLUX_WORKFLOW_MFLUX_BIN: join(root, "not-installed", "mflux-generate-flux2-edit") },
      );

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Dry run: no files written");
      expect(result.stdout).toContain("(missing; not required for dry-run)");
      expect(result.stdout).toContain("(not runnable)");
      expect(extractArgvFromDryRun(result.stdout)).toEqual([
        "--model",
        modelPath,
        "--base-model",
        "flux2-klein-4b",
        "--image-paths",
        inputPath,
        "--prompt",
        preset.prompt,
        "--width",
        "1024",
        "--height",
        "1344",
        "--steps",
        "4",
        "--guidance",
        "1.0",
        "--seed",
        "42",
        "--low-ram",
        "--make-conf",
        "--output",
        "output.png",
      ]);
    }

    expect(await listRunDirectories(root)).toEqual([]);
  });

  test("applies CLI overrides only to the resolved invocation", async () => {
    const root = await projects.create({ withModel: false });
    const result = await runCliInProject(root, [
      "generate",
      "--style",
      "ghibli",
      "--input",
      "materials/source/original-photo.png",
      "--name",
      "override-dry-run",
      "--seed",
      "99",
      "--width",
      "512",
      "--height",
      "768",
      "--steps",
      "6",
      "--guidance",
      "1.5",
      "--instruction",
      "Keep the original pose.",
      "--dry-run",
    ]);
    expect(result.exitCode).toBe(0);
    const argv = extractArgvFromDryRun(result.stdout);
    expect(argv[argv.indexOf("--width") + 1]).toBe("512");
    expect(argv[argv.indexOf("--height") + 1]).toBe("768");
    expect(argv[argv.indexOf("--steps") + 1]).toBe("6");
    expect(argv[argv.indexOf("--guidance") + 1]).toBe("1.5");
    expect(argv[argv.indexOf("--seed") + 1]).toBe("99");
    expect(argv[argv.indexOf("--prompt") + 1]).toMatch(
      /\n\nAdditional instruction: Keep the original pose\.$/,
    );

    const presetAfter = await readJsonFile<{ width: number; seed: number }>(
      join(root, "presets", "defaults.json"),
    );
    expect(presetAfter).toMatchObject({ width: 1024, seed: 42 });
  });

  test("fails clearly for an unknown style, missing input, or missing local model", async () => {
    const root = await projects.create({ withModel: true });

    const unknownStyle = await runCliInProject(root, [
      "generate",
      "--style",
      "does-not-exist",
      "--input",
      "materials/source/original-photo.png",
      "--name",
      "bad-style",
    ]);
    expect(unknownStyle.exitCode).toBe(1);
    expect(unknownStyle.stderr).toContain('Unknown style "does-not-exist"');

    const missingInput = await runCliInProject(root, [
      "generate",
      "--style",
      "ghibli",
      "--input",
      "materials/source/missing.png",
      "--name",
      "bad-input",
    ]);
    expect(missingInput.exitCode).toBe(1);
    expect(missingInput.stderr).toContain("Input image does not exist");

    const missingModelRoot = await projects.create({ withModel: false });
    const missingModel = await runCliInProject(missingModelRoot, [
      "generate",
      "--style",
      "cartoon",
      "--input",
      "materials/source/original-photo.png",
      "--name",
      "missing-model",
    ]);
    expect(missingModel.exitCode).toBe(1);
    expect(missingModel.stderr).toContain("Local model directory not found");
    expect(missingModel.stderr).toContain("FLUX_WORKFLOW_MODEL_DIR");
    expect(await listRunDirectories(root)).toEqual([]);
    expect(await listRunDirectories(missingModelRoot)).toEqual([]);
  });
});

describe("batch processing", () => {
  test("preflights all jobs, continues after failures, runs valid jobs sequentially, and writes a summary", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const jobsPath = join(root, "jobs.json");
    await writeFile(
      jobsPath,
      `${JSON.stringify(
        {
          jobs: [
            {
              style: "unknown-style",
              input: inputPath,
              name: "bad-style",
            },
            {
              style: "cartoon",
              input: inputPath,
              name: "batch-cartoon",
              seed: 11,
            },
            {
              style: "ghibli",
              input: join(root, "materials", "source", "missing.png"),
              name: "bad-input",
            },
            {
              style: "ghibli",
              input: inputPath,
              name: "batch-ghibli",
              width: 768,
              height: 1024,
            },
          ],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Batch: failed (2 succeeded, 2 failed)");
    expect(result.stderr).toContain("bad-style: failed");
    expect(result.stderr).toContain("bad-input: failed");

    const runIds = await listRunDirectories(root);
    expect(runIds).toHaveLength(2);
    expect(runIds.some((runId) => runId.endsWith("-batch-cartoon"))).toBe(true);
    expect(runIds.some((runId) => runId.endsWith("-batch-ghibli"))).toBe(true);

    const runEntries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFiles = runEntries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name);
    expect(summaryFiles).toHaveLength(1);
    const summary = await readJsonFile<{
      status: string;
      totals: { total: number; succeeded: number; failed: number };
      jobs: Array<{ index: number; status: string; runId: string | null; error: string | null }>;
    }>(join(root, "runs", summaryFiles[0]!));
    expect(summary.status).toBe("failed");
    expect(summary.totals).toEqual({ total: 4, succeeded: 2, failed: 2 });
    expect(summary.jobs[0]).toMatchObject({ index: 0, status: "failed", runId: null });
    expect(summary.jobs[0]!.error).toContain('Unknown style "unknown-style"');
    expect(summary.jobs[1]).toMatchObject({ index: 1, status: "succeeded" });
    expect(summary.jobs[1]!.runId).toMatch(/-batch-cartoon$/);
    expect(summary.jobs[2]).toMatchObject({ index: 2, status: "failed", runId: null });
    expect(summary.jobs[2]!.error).toContain("Input image does not exist");
    expect(summary.jobs[3]).toMatchObject({ index: 3, status: "succeeded" });

    const invocations = await readFakeInvocations(root);
    expect(invocations).toHaveLength(2);
    expect(invocations[0]!.argv[invocations[0]!.argv.indexOf("--width") + 1]).toBe("1024");
    expect(invocations[1]!.argv[invocations[1]!.argv.indexOf("--width") + 1]).toBe("768");
  });

  test("records malformed jobs and continues valid jobs, but rejects malformed JSON", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const jobsPath = join(root, "malformed-jobs.json");
    await writeFile(
      jobsPath,
      `${JSON.stringify([
        { style: "cartoon", input: inputPath },
        { style: "cartoon", input: inputPath, name: "valid-after-malformed" },
      ])}\n`,
      "utf8",
    );

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("jobs[0].name must be a non-empty string");
    expect(await listRunDirectories(root)).toHaveLength(1);
    const runEntries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFile = runEntries.find(
      (entry) => entry.isFile() && entry.name.endsWith(".json"),
    );
    expect(summaryFile).toBeDefined();
    const summary = await readJsonFile<{
      jobs: Array<{ status: string; error: string | null }>;
    }>(join(root, "runs", summaryFile!.name));
    expect(summary.jobs[0]!.status).toBe("failed");
    expect(summary.jobs[0]!.error).toContain("jobs[0].name");
    expect(summary.jobs[1]!.status).toBe("succeeded");

    const invalidJsonRoot = await projects.create({ withModel: true });
    const invalidPath = join(invalidJsonRoot, "invalid.json");
    await writeFile(invalidPath, "{not-json\n", "utf8");
    const invalidResult = await runCliInProject(invalidJsonRoot, ["batch", invalidPath]);
    expect(invalidResult.exitCode).toBe(1);
    expect(invalidResult.stderr).toContain("Unable to read batch jobs file");
    await expect(access(join(invalidJsonRoot, "runs"))).rejects.toThrow();
  });

  test("continues sequential generation after a runtime MFLUX failure", async () => {
    const root = await projects.create({ withModel: true });
    const goodInput = join(root, "materials", "source", "original-photo.png");
    const failingInput = join(root, "materials", "source", "runtime-fail.png");
    await writeFile(failingInput, "runtime failure input\n", "utf8");
    const jobsPath = join(root, "runtime-failure-jobs.json");
    await writeFile(
      jobsPath,
      `${JSON.stringify([
        { style: "cartoon", input: goodInput, name: "before-failure" },
        { style: "ghibli", input: failingInput, name: "runtime-failure" },
        { style: "cartoon", input: goodInput, name: "after-failure" },
      ])}\n`,
      "utf8",
    );

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Batch: failed (2 succeeded, 1 failed)");

    const runIds = await listRunDirectories(root);
    expect(runIds).toHaveLength(3);
    const runEntries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFile = runEntries.find(
      (entry) => entry.isFile() && entry.name.endsWith(".json"),
    );
    const summary = await readJsonFile<{
      jobs: Array<{ status: string; runId: string | null; error: string | null }>;
    }>(join(root, "runs", summaryFile!.name));
    expect(summary.jobs[0]).toMatchObject({ status: "succeeded" });
    expect(summary.jobs[1]).toMatchObject({ status: "failed" });
    expect(summary.jobs[1]!.runId).toMatch(/-runtime-failure$/);
    expect(summary.jobs[1]!.error).toContain("exited with code 23");
    expect(summary.jobs[2]).toMatchObject({ status: "succeeded" });
    expect(await readFakeInvocations(root)).toHaveLength(3);
  });
});
