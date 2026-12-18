import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  TestProjectTracker,
  listRunDirectories,
  readJsonFile,
  runCliInProject,
  writeJsonFile,
} from "./helpers.ts";

const projects = new TestProjectTracker();

afterEach(async () => {
  await projects.cleanup();
});

describe("run list, diff, clean, and gallery", () => {
  test("lists and filters text, edit, failed, style, and character runs", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const characterDir = join(root, "characters", "dora");
    await mkdir(characterDir, { recursive: true });
    await writeJsonFile(join(characterDir, "character.json"), {
      id: "dora",
      name: "Dora",
      identityPrompt: "A short-haired illustrator wearing a yellow scarf.",
      defaultStyle: "cartoon",
      references: [],
      defaults: {},
      lora: [],
    });

    expect(
      (
        await runCliInProject(root, [
          "gen",
          "-p",
          "a lighthouse",
          "-s",
          "ghibli",
          "-n",
          "run-alpha",
        ])
      ).exitCode,
    ).toBe(0);
    expect(
      (
        await runCliInProject(
          root,
          ["gen", "-i", inputPath, "-n", "run-beta"],
          { FAKE_MFLUX_FAIL: "1" },
        )
      ).exitCode,
    ).toBe(1);
    expect(
      (
        await runCliInProject(root, [
          "gen",
          "-i",
          inputPath,
          "-s",
          "cartoon",
          "-n",
          "run-gamma",
          "--seed",
          "7",
        ])
      ).exitCode,
    ).toBe(0);
    expect(
      (
        await runCliInProject(root, [
          "gen",
          "-c",
          "dora",
          "-p",
          "a portrait",
          "-n",
          "run-dora",
        ])
      ).exitCode,
    ).toBe(0);

    const listed = await runCliInProject(root, ["run", "list"]);
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain("RUN ID");
    expect(listed.stdout).toContain("STATUS");
    expect(listed.stdout).toContain("run-alpha");
    expect(listed.stdout).toContain("run-beta");
    expect(listed.stdout).toContain("run-gamma");
    expect(listed.stdout).toContain("run-dora");

    const failed = await runCliInProject(root, ["run", "list", "--fail", "--json"]);
    expect(failed.exitCode).toBe(0);
    const failedRuns = JSON.parse(failed.stdout) as Array<{
      runId: string;
      status: string;
      mode: string;
    }>;
    expect(failedRuns).toHaveLength(1);
    expect(failedRuns[0]).toMatchObject({ runId: expect.stringMatching(/run-beta$/), status: "failed", mode: "edit" });

    const ghibli = await runCliInProject(root, ["run", "list", "--style", "ghibli", "--json"]);
    const ghibliRuns = JSON.parse(ghibli.stdout) as Array<{ runId: string }>;
    expect(ghibliRuns).toHaveLength(1);
    expect(ghibliRuns[0]!.runId).toMatch(/run-alpha$/);

    const byCharacter = await runCliInProject(root, [
      "run",
      "list",
      "--character",
      "dora",
      "--json",
    ]);
    const characterRuns = JSON.parse(byCharacter.stdout) as Array<{
      runId: string;
      characterId: string | null;
    }>;
    expect(characterRuns).toHaveLength(1);
    expect(characterRuns[0]).toMatchObject({
      runId: expect.stringMatching(/run-dora$/),
      characterId: "dora",
    });

    const noCharacter = await runCliInProject(root, [
      "run",
      "list",
      "--character",
      "none",
      "--json",
    ]);
    expect(JSON.parse(noCharacter.stdout)).toHaveLength(3);

    const limited = await runCliInProject(root, ["run", "list", "--limit", "1", "--json"]);
    expect(JSON.parse(limited.stdout)).toHaveLength(1);

    const invalidStatus = await runCliInProject(root, ["run", "list", "--status", "weird"]);
    expect(invalidStatus.exitCode).toBe(1);
    expect(invalidStatus.stderr).toContain("--status 只能是");
  });

  test("run diff compares prompt, parameters, model, character, inputs, and output hash", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    await runCliInProject(root, [
      "gen",
      "-p",
      "a red kite",
      "-s",
      "cartoon",
      "-n",
      "diff-one",
      "--seed",
      "1",
    ]);
    await runCliInProject(root, [
      "gen",
      "-i",
      inputPath,
      "-p",
      "a blue kite",
      "-s",
      "ghibli",
      "-n",
      "diff-two",
      "--seed",
      "2",
    ]);
    const runIds = await listRunDirectories(root);
    const one = runIds.find((runId) => runId.endsWith("-diff-one"))!;
    const two = runIds.find((runId) => runId.endsWith("-diff-two"))!;

    const jsonDiff = await runCliInProject(root, ["run", "diff", one, two, "--json"]);
    expect(jsonDiff.exitCode).toBe(0);
    const payload = JSON.parse(jsonDiff.stdout) as {
      differences: Array<{ field: string; equal: boolean; left: unknown; right: unknown }>;
    };
    const fields = Object.fromEntries(payload.differences.map((item) => [item.field, item]));
    expect(fields.prompt?.equal).toBe(false);
    expect(fields["options.seed"]).toMatchObject({ equal: false, left: 1, right: 2 });
    expect(fields["model.id"]?.equal).toBe(true);
    expect(fields["character.id"]?.equal).toBe(true);
    expect(fields["output.sha256"]?.equal).toBe(false);

    const humanDiff = await runCliInProject(root, ["run", "diff", one, two]);
    expect(humanDiff.exitCode).toBe(0);
    expect(humanDiff.stdout).toContain(`Diff: ${one} <-> ${two}`);
    expect(humanDiff.stdout).toContain("prompt: 不同");
    expect(humanDiff.stdout).toContain("options.seed: 不同");
    expect(humanDiff.stdout).toContain("output.sha256: 不同");
  });

  test("run clean previews by default, requires --yes to delete, and honors failed and age filters", async () => {
    const root = await projects.create({ withModel: true });
    await runCliInProject(root, ["gen", "-p", "clean alpha", "-n", "clean-alpha"]);
    await runCliInProject(
      root,
      ["gen", "-p", "clean failed", "-n", "clean-failed"],
      { FAKE_MFLUX_FAIL: "1" },
    );
    await runCliInProject(root, ["gen", "-p", "clean gamma", "-n", "clean-gamma"]);
    const before = await listRunDirectories(root);
    expect(before).toHaveLength(3);

    const preview = await runCliInProject(root, ["run", "clean"]);
    expect(preview.exitCode).toBe(0);
    expect(preview.stdout).toContain("清理预览");
    expect(preview.stdout).toContain("未传 --yes");
    expect(await listRunDirectories(root)).toHaveLength(3);

    const deletedFailed = await runCliInProject(root, [
      "run",
      "clean",
      "--failed",
      "--yes",
      "--json",
    ]);
    expect(deletedFailed.exitCode).toBe(0);
    const failedPayload = JSON.parse(deletedFailed.stdout) as {
      dryRun: boolean;
      deleted: string[];
    };
    expect(failedPayload.dryRun).toBe(false);
    expect(failedPayload.deleted).toHaveLength(1);
    expect(failedPayload.deleted[0]).toMatch(/clean-failed$/);
    const afterFailed = await listRunDirectories(root);
    expect(afterFailed).toHaveLength(2);

    const oldRunId = afterFailed.find((runId) => runId.endsWith("-clean-alpha"))!;
    const requestPath = join(root, "runs", oldRunId, "request.json");
    const oldRequest = await readJsonFile<{ createdAt: string }>(requestPath);
    oldRequest.createdAt = "2020-01-01T00:00:00.000Z";
    await writeJsonFile(requestPath, oldRequest);

    const agePreview = await runCliInProject(root, [
      "run",
      "clean",
      "--older-than",
      "7d",
      "--json",
    ]);
    expect(agePreview.exitCode).toBe(0);
    const agePayload = JSON.parse(agePreview.stdout) as {
      dryRun: boolean;
      matched: string[];
      deleted: string[];
    };
    expect(agePayload.dryRun).toBe(true);
    expect(agePayload.matched).toEqual([oldRunId]);
    expect(agePayload.deleted).toEqual([]);
    expect(await listRunDirectories(root)).toHaveLength(2);

    const badDuration = await runCliInProject(root, ["run", "clean", "--older-than", "soon"]);
    expect(badDuration.exitCode).toBe(1);
    expect(badDuration.stderr).toContain("--older-than");

    const ageDelete = await runCliInProject(root, [
      "run",
      "clean",
      "--older-than",
      "1d",
      "--yes",
      "--json",
    ]);
    expect(ageDelete.exitCode).toBe(0);
    expect((JSON.parse(ageDelete.stdout) as { deleted: string[] }).deleted).toEqual([oldRunId]);
    expect(await listRunDirectories(root)).toHaveLength(1);
  });

  test("gallery writes a static HTML contact sheet with local relative image references", async () => {
    const root = await projects.create({ withModel: true });
    await runCliInProject(root, ["gen", "-p", "gallery one", "-n", "gallery-one"]);
    await runCliInProject(root, [
      "gen",
      "-i",
      "materials/source/original-photo.png",
      "-p",
      "gallery two",
      "-s",
      "ghibli",
      "-n",
      "gallery-two",
    ]);
    const runs = await listRunDirectories(root);
    const outputDir = join(root, "contact-sheet");

    const generated = await runCliInProject(root, ["gallery", "--out", outputDir]);
    expect(generated.exitCode).toBe(0);
    const index = await readFile(join(outputDir, "index.html"), "utf8");
    expect(index).toContain("<!doctype html>");
    expect(index).toContain("FLUX Contact Sheet");
    for (const runId of runs) {
      expect(index).toContain(runId);
      expect(index).toContain(`../runs/${runId}/output.png`);
    }
    expect(index).toContain("SHA-256:");
    expect(index).not.toContain("http://");
    expect(index).not.toContain("https://");
    expect((await readdir(outputDir)).sort()).toEqual(["index.html"]);

    const overwrite = await runCliInProject(root, ["gallery", "--out", outputDir]);
    expect(overwrite.exitCode).toBe(1);
    expect(overwrite.stderr).toContain("拒绝覆盖");

    const unsafe = await runCliInProject(root, ["gallery", "--out", join(root, "runs", "bad")]);
    expect(unsafe.exitCode).toBe(1);
    expect(unsafe.stderr).toContain("不能指向 runs/");

    const defaultGallery = await runCliInProject(root, ["gallery"]);
    expect(defaultGallery.exitCode).toBe(0);
    expect(defaultGallery.stdout).toContain("Gallery 已生成");
    const galleryRoot = join(root, "outputs", "gallery");
    const directories = await readdir(galleryRoot, { withFileTypes: true });
    expect(directories.filter((entry) => entry.isDirectory())).toHaveLength(1);
  });
});
