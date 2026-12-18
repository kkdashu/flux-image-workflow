import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TestProjectTracker,
  extractArgvFromDryRun,
  listRunDirectories,
  readFakeInvocations,
  readJsonFile,
  runCliInProject,
  writeJsonFile,
} from "./helpers.ts";

const projects = new TestProjectTracker();

afterEach(async () => {
  await projects.cleanup();
});

describe("Chinese help, styles, and diagnostics", () => {
  test("prints Chinese top-level and per-command help from all documented forms", async () => {
    const root = await projects.create();
    const top = await runCliInProject(root, ["--help"]);
    expect(top.exitCode).toBe(0);
    expect(top.stdout).toContain("flux-image-workflow：本地、可复现");
    expect(top.stdout).toContain("gen (别名 generate)");
    expect(top.stdout).toContain("bun run cli doctor");
    expect(top.stdout).toContain("bun run cli gallery");
    expect(top.stdout).toContain("唯一长前缀缩写");

    const gen = await runCliInProject(root, ["help", "gen"]);
    expect(gen.exitCode).toBe(0);
    expect(gen.stdout).toContain("用法: bun run cli gen [选项]");
    expect(gen.stdout).toContain("无 -i/--input：文生图，调用 mflux-generate-flux2");
    expect(gen.stdout).toContain("--image-paths <p1> <p2> ...");
    for (const option of [
      "-s, --style",
      "-i, --input",
      "-c, --character",
      "--recipe",
      "-p, --prompt",
      "--prompt-file",
      "--scene",
      "--action",
      "--emotion",
      "--camera",
      "--instruction",
      "-n, --name",
      "--model",
      "--quantize",
      "--seed",
      "--seeds",
      "--count",
      "-w, --width",
      "-H, --height",
      "--size",
      "--steps",
      "--guidance",
      "--lora",
      "-o, --output",
      "-d, --dry-run",
      "-q, --quiet",
      "-j, --json",
      "-h, --help",
    ]) {
      expect(gen.stdout).toContain(option);
    }
    expect(gen.stdout).toContain("默认值与优先级");
    expect(gen.stdout).toContain("环境变量");
    expect(gen.stdout).toContain("退出码");

    const helpForms: Array<{ args: string[]; expected: string }> = [
      { args: ["gen", "-h"], expected: "用法: bun run cli gen" },
      { args: ["generate", "--help"], expected: "用法: bun run cli gen" },
      { args: ["doctor", "-h"], expected: "用法: bun run cli doctor" },
      { args: ["style", "-h"], expected: "用法: bun run cli style" },
      { args: ["style", "list", "-h"], expected: "用法: bun run cli style list" },
      { args: ["style", "show", "-h"], expected: "用法: bun run cli style show" },
      { args: ["character", "-h"], expected: "用法: bun run cli character" },
      { args: ["character", "list", "-h"], expected: "用法: bun run cli character list" },
      { args: ["character", "show", "-h"], expected: "用法: bun run cli character show" },
      { args: ["character", "validate", "-h"], expected: "用法: bun run cli character validate" },
      { args: ["character", "new", "-h"], expected: "用法: bun run cli character new" },
      { args: ["batch", "-h"], expected: "用法: bun run cli batch" },
      { args: ["run", "-h"], expected: "用法: bun run cli run" },
      { args: ["run", "show", "-h"], expected: "用法: bun run cli run show" },
      { args: ["run", "list", "-h"], expected: "用法: bun run cli run list" },
      { args: ["run", "diff", "-h"], expected: "用法: bun run cli run diff" },
      { args: ["run", "clean", "-h"], expected: "用法: bun run cli run clean" },
      { args: ["replay", "-h"], expected: "用法: bun run cli replay" },
      { args: ["approve", "-h"], expected: "用法: bun run cli approve" },
      { args: ["gallery", "-h"], expected: "用法: bun run cli gallery" },
    ];
    for (const form of helpForms) {
      const result = await runCliInProject(root, form.args);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(form.expected);
      expect(result.stdout).toContain("-h, --help");
    }

    const noArgs = await runCliInProject(root, []);
    expect(noArgs.exitCode).toBe(0);
    expect(noArgs.stdout).toContain("核心命令:");

    const unknown = await runCliInProject(root, ["g"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('未知命令 "g"');
    expect(unknown.stderr).toContain("核心命令:");
  });

  test("lists and shows pure style presets", async () => {
    const root = await projects.create();
    const list = await runCliInProject(root, ["style", "list"]);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("- cartoon:");
    expect(list.stdout).toContain("- ghibli:");
    expect(list.stdout).toContain("- cel-shaded:");

    const listJson = await runCliInProject(root, ["style", "list", "--json"]);
    expect(listJson.exitCode).toBe(0);
    expect((JSON.parse(listJson.stdout) as Array<{ id: string }>).map((item) => item.id)).toEqual([
      "cartoon",
      "cel-shaded",
      "ghibli",
    ]);

    const show = await runCliInProject(root, ["style", "show", "ghibli"]);
    expect(show.exitCode).toBe(0);
    const shownStyle = JSON.parse(show.stdout) as { id: string; prompt: string };
    expect(shownStyle.id).toBe("ghibli");
    expect(shownStyle.prompt).toContain("Luminous hand-painted animated-film visual style");
    expect(shownStyle.prompt).not.toContain("two children");

    const unknown = await runCliInProject(root, ["style", "show", "unknown-style"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('Unknown style "unknown-style"');
  });

  test("doctor checks both MFLUX commands, model, disk, and memory with JSON support", async () => {
    const root = await projects.create({ withModel: true });
    const ok = await runCliInProject(root, ["doctor"]);
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout).toContain("文生图 MFLUX:");
    expect(ok.stdout).toContain("图生图 MFLUX:");
    expect(ok.stdout).toContain("模型 preset: flux2-klein-4b-q4");
    expect(ok.stdout).toContain("可用磁盘空间:");
    expect(ok.stdout).toContain("系统总内存:");
    expect(ok.stdout).toContain("Doctor result: OK");

    const jsonResult = await runCliInProject(root, ["doctor", "--json"]);
    expect(jsonResult.exitCode).toBe(0);
    const report = JSON.parse(jsonResult.stdout) as {
      status: string;
      executables: { text: { runnable: boolean }; edit: { runnable: boolean } };
      model: { exists: boolean };
      disk: { availableBytes: number | null };
      memory: { totalBytes: number | null };
    };
    expect(report.status).toBe("ok");
    expect(report.executables.text.runnable).toBe(true);
    expect(report.executables.edit.runnable).toBe(true);
    expect(report.model.exists).toBe(true);
    expect(report.disk.availableBytes).not.toBeNull();
    expect(report.memory.totalBytes).not.toBeNull();

    const missingModelRoot = await projects.create({ withModel: false });
    const missingModel = await runCliInProject(missingModelRoot, ["doctor"]);
    expect(missingModel.exitCode).toBe(1);
    expect(missingModel.stdout).toContain("缺失");
    expect(missingModel.stderr).toContain("修复建议");
    expect(missingModel.stderr).toContain("不会下载模型权重");

    const missingEdit = await runCliInProject(root, ["doctor", "--json"], {
      FLUX_WORKFLOW_MFLUX_EDIT_BIN: join(root, "missing-venv", "bin", "mflux-generate-flux2-edit"),
    });
    expect(missingEdit.exitCode).toBe(1);
    const failedReport = JSON.parse(missingEdit.stdout) as {
      executables: { text: { runnable: boolean }; edit: { runnable: boolean } };
      remediation: string[];
    };
    expect(failedReport.executables.text.runnable).toBe(true);
    expect(failedReport.executables.edit.runnable).toBe(false);
    expect(failedReport.remediation.join(" ")).toContain("FLUX_WORKFLOW_MFLUX_EDIT_BIN");
    expect(failedReport.remediation.join(" ")).not.toContain("FLUX_WORKFLOW_MFLUX_TEXT_BIN");
  });
});

describe("gen dry-run, compatibility, and option parsing", () => {
  test("automatically prints text and edit argv with defaults and legacy full parameters", async () => {
    const root = await projects.create({ withModel: false });
    const modelPath = join(root, "models", "flux2-klein-4b-q4");
    const inputPath = join(root, "materials", "source", "original-photo.png");

    const text = await runCliInProject(root, [
      "gen",
      "-p",
      "A lighthouse at dawn",
      "--dry-run",
    ]);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("模式: 文生图 (text)");
    expect(text.stdout).toContain("missing; not required for dry-run");
    const textArgv = extractArgvFromDryRun(text.stdout);
    expect(textArgv.slice(0, 5)).toEqual([
      "--model",
      modelPath,
      "--base-model",
      "flux2-klein-4b",
      "--prompt",
    ]);
    expect(textArgv).not.toContain("--image-paths");
    expect(textArgv[textArgv.indexOf("--prompt") + 1]).toContain("Subject: A lighthouse at dawn");
    expect(textArgv.slice(textArgv.indexOf("--width"))).toEqual([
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

    const edit = await runCliInProject(root, [
      "generate",
      "--style",
      "ghibli",
      "--input",
      inputPath,
      "--name",
      "legacy-full-options",
      "--dry-run",
    ]);
    expect(edit.exitCode).toBe(0);
    expect(edit.stdout).toContain("模式: 图生图 / 多参考编辑 (edit)");
    const editArgv = extractArgvFromDryRun(edit.stdout);
    expect(editArgv.slice(editArgv.indexOf("--image-paths"), editArgv.indexOf("--prompt"))).toEqual([
      "--image-paths",
      inputPath,
    ]);
    const editPrompt = editArgv[editArgv.indexOf("--prompt") + 1]!;
    expect(editPrompt).toContain("Visual style: Luminous hand-painted animated-film visual style");
    expect(editPrompt).toContain("Edit consistency: Preserve the original subject, pose, composition, and key objects");
    expect(await listRunDirectories(root)).toEqual([]);
  });

  test("supports defaults, automatic names, unique long prefixes, and rejects ambiguity or merged shorts", async () => {
    const root = await projects.create({ withModel: false });
    const inputPath = join(root, "materials", "source", "original-photo.png");

    const plainEdit = await runCliInProject(root, ["gen", "-i", inputPath, "--dry-run"]);
    expect(plainEdit.exitCode).toBe(0);
    expect(plainEdit.stdout).toContain("风格: cartoon");
    expect(plainEdit.stdout).toMatch(/runs\/\d{8}T\d{9}Z-cartoon\n/);
    expect(plainEdit.stdout).toContain("当前是纯画风图生图");

    const preface = await runCliInProject(root, [
      "gen",
      "--sty",
      "ghibli",
      "-p",
      "Prefix Test",
      "-w",
      "640",
      "-H",
      "960",
      "--dry",
      "--json",
    ]);
    expect(preface.exitCode).toBe(0);
    const payload = JSON.parse(preface.stdout) as {
      variants: Array<{ name: string; style: string; argv: string[] }>;
    };
    expect(payload.variants[0]!.name).toBe("prefix-test");
    expect(payload.variants[0]!.style).toBe("ghibli");
    expect(payload.variants[0]!.argv[payload.variants[0]!.argv.indexOf("--width") + 1]).toBe("640");
    expect(payload.variants[0]!.argv[payload.variants[0]!.argv.indexOf("--height") + 1]).toBe("960");

    const ambiguous = await runCliInProject(root, ["gen", "--st", "cartoon", "-p", "x", "--dry-run"]);
    expect(ambiguous.exitCode).toBe(1);
    expect(ambiguous.stderr).toContain("有歧义");
    expect(ambiguous.stderr).toContain("--steps");
    expect(ambiguous.stderr).toContain("--style");

    const merged = await runCliInProject(root, ["gen", "-si", "x", "--dry-run"]);
    expect(merged.exitCode).toBe(1);
    expect(merged.stderr).toContain("不支持合并短参数");
  });

  test("fails clearly for missing text content, missing inputs, conflicting prompts, and missing model", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");

    const noContent = await runCliInProject(root, ["gen", "-s", "cartoon", "--dry-run"]);
    expect(noContent.exitCode).toBe(1);
    expect(noContent.stderr).toContain("文生图模式必须有内容描述");
    expect(noContent.stderr).toContain("--prompt");

    const unknownStyle = await runCliInProject(root, ["gen", "-i", inputPath, "-s", "nope"]);
    expect(unknownStyle.exitCode).toBe(1);
    expect(unknownStyle.stderr).toContain('Unknown style "nope"');

    const missingInput = await runCliInProject(root, [
      "gen",
      "-i",
      "materials/source/missing.png",
      "-p",
      "x",
    ]);
    expect(missingInput.exitCode).toBe(1);
    expect(missingInput.stderr).toContain("Input image does not exist");

    const promptFile = join(root, "prompt.txt");
    await writeFile(promptFile, "file prompt\n", "utf8");
    const conflict = await runCliInProject(root, [
      "gen",
      "-p",
      "inline prompt",
      "--prompt-file",
      promptFile,
      "--dry-run",
    ]);
    expect(conflict.exitCode).toBe(1);
    expect(conflict.stderr).toContain("不能同时提供 prompt 与 prompt-file");

    const missingModelRoot = await projects.create({ withModel: false });
    const missingModel = await runCliInProject(missingModelRoot, [
      "gen",
      "-p",
      "missing model test",
      "-n",
      "missing-model",
    ]);
    expect(missingModel.exitCode).toBe(1);
    expect(missingModel.stderr).toContain("本地模型目录不存在");
    expect(missingModel.stderr).toContain("FLUX_WORKFLOW_MODEL_DIR");
    expect(await listRunDirectories(missingModelRoot)).toEqual([]);
  });

  test("reads prompt files and generates names from prompt or recipe/style fallbacks", async () => {
    const root = await projects.create({ withModel: false });
    const promptFile = join(root, "subject.txt");
    await writeFile(promptFile, "A paper lantern by the door\n", "utf8");
    const result = await runCliInProject(root, [
      "gen",
      "--prompt-file",
      promptFile,
      "--dry-run",
      "--json",
    ]);
    expect(result.exitCode).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      variants: Array<{ name: string; fields: { prompt: string } }>;
    };
    expect(payload.variants[0]!.name).toBe("a-paper-lantern-by-the-door");
    expect(payload.variants[0]!.fields.prompt).toBe("A paper lantern by the door");

    const chinese = await runCliInProject(root, [
      "gen",
      "-p",
      "海边的灯塔",
      "--dry-run",
      "--json",
    ]);
    expect(chinese.exitCode).toBe(0);
    const fallback = JSON.parse(chinese.stdout) as { variants: Array<{ name: string }> };
    expect(fallback.variants[0]!.name).toBe("cartoon");
  });
});

describe("characters, recipes, and variable-driven generation", () => {
  test("manages character skeletons and injects identity, references, defaults, style, and LoRA", async () => {
    const root = await projects.create({ withModel: true });
    const characterDir = join(root, "characters", "alice");
    const referencePath = join(characterDir, "alice-reference.png");
    const loraPath = join(characterDir, "alice-style.safetensors");
    await mkdir(characterDir, { recursive: true });
    await writeFile(referencePath, "alice reference\n", "utf8");
    await writeFile(loraPath, "alice lora\n", "utf8");
    await writeJsonFile(join(characterDir, "character.json"), {
      id: "alice",
      name: "Alice",
      identityPrompt: "A silver-haired adult with round glasses and a teal coat.",
      defaultStyle: "ghibli",
      references: ["alice-reference.png"],
      defaults: { seed: 17, width: 768, height: 1024, steps: 3, guidance: 0.5 },
      lora: ["alice-style.safetensors:0.6"],
    });

    const list = await runCliInProject(root, ["character", "list"]);
    expect(list.exitCode).toBe(0);
    expect(list.stdout).toContain("- alice: Alice；默认画风 ghibli；参考图 1 张");

    const shown = await runCliInProject(root, ["character", "show", "alice"]);
    expect(shown.exitCode).toBe(0);
    expect(JSON.parse(shown.stdout)).toMatchObject({
      id: "alice",
      name: "Alice",
      referencePaths: [referencePath],
    });

    const valid = await runCliInProject(root, ["character", "validate", "alice"]);
    expect(valid.exitCode).toBe(0);
    expect(valid.stdout).toContain("有效");

    const generated = await runCliInProject(root, [
      "gen",
      "-c",
      "alice",
      "--scene",
      "a quiet park",
      "--dry-run",
      "--json",
    ]);
    expect(generated.exitCode).toBe(0);
    const variant = (JSON.parse(generated.stdout) as {
      variants: Array<{
        mode: string;
        name: string;
        style: string;
        inputs: Array<{ path: string }>;
        prompt: string;
        options: {
          seed: number;
          width: number;
          height: number;
          steps: number;
          guidance: number;
          lora: Array<{ path: string; scale: number }>;
        };
      }>;
    }).variants[0]!;
    expect(variant.mode).toBe("edit");
    expect(variant.name).toBe("alice");
    expect(variant.style).toBe("ghibli");
    expect(variant.inputs.map((input) => input.path)).toEqual([referencePath]);
    expect(variant.prompt).toContain("Character identity: A silver-haired adult");
    expect(variant.prompt).toContain("Scene: a quiet park");
    expect(variant.prompt).toContain("Visual style: Luminous hand-painted");
    expect(variant.prompt).toContain("Edit consistency:");
    expect(variant.options).toMatchObject({
      seed: 17,
      width: 768,
      height: 1024,
      steps: 3,
      guidance: 0.5,
      lora: [{ path: loraPath, scale: 0.6 }],
    });

    const overrideInput = join(root, "materials", "source", "override.png");
    const overrideLora = join(root, "materials", "override.safetensors");
    await writeFile(overrideInput, "override input\n", "utf8");
    await writeFile(overrideLora, "override lora\n", "utf8");
    const overridden = await runCliInProject(root, [
      "gen",
      "-c",
      "alice",
      "-i",
      overrideInput,
      "-s",
      "cartoon",
      "--seed",
      "99",
      "--size",
      "landscape",
      "--lora",
      `${overrideLora}:0.25`,
      "--dry-run",
      "--json",
    ]);
    expect(overridden.exitCode).toBe(0);
    const overriddenVariant = (JSON.parse(overridden.stdout) as {
      variants: Array<{
        style: string;
        inputs: Array<{ path: string }>;
        options: {
          seed: number;
          width: number;
          height: number;
          lora: Array<{ path: string; scale: number }>;
        };
      }>;
    }).variants[0]!;
    expect(overriddenVariant.style).toBe("cartoon");
    expect(overriddenVariant.inputs.map((input) => input.path)).toEqual([overrideInput]);
    expect(overriddenVariant.options).toMatchObject({
      seed: 99,
      width: 1344,
      height: 1024,
      lora: [{ path: overrideLora, scale: 0.25 }],
    });

    const created = await runCliInProject(root, ["character", "new", "bob"]);
    expect(created.exitCode).toBe(0);
    expect(created.stdout).toContain("身份描述保持为空");
    const duplicate = await runCliInProject(root, ["character", "new", "bob"]);
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr).toContain("拒绝覆盖");
    const invalidSkeleton = await runCliInProject(root, ["character", "validate", "bob"]);
    expect(invalidSkeleton.exitCode).toBe(1);
    expect(invalidSkeleton.stderr).toContain("identityPrompt 不能为空");
  });

  test("loads project recipes and lets explicit fields override recipe values", async () => {
    const root = await projects.create({ withModel: false });
    const example = await runCliInProject(root, ["gen", "--recipe", "portrait-park", "--dry-run", "--json"]);
    expect(example.exitCode).toBe(0);
    const exampleVariant = (JSON.parse(example.stdout) as {
      variants: Array<{ mode: string; style: string; prompt: string; options: { seed: number } }>;
    }).variants[0]!;
    expect(exampleVariant.mode).toBe("text");
    expect(exampleVariant.style).toBe("ghibli");
    expect(exampleVariant.options.seed).toBe(42);
    expect(exampleVariant.prompt).toContain("Subject: A natural portrait of an adult");
    expect(exampleVariant.prompt).toContain("Scene: a quiet neighborhood park");

    const recipe = {
      id: "night-walk",
      name: "Night Walk",
      style: "cel-shaded",
      prompt: "A detective walking home",
      scene: "a wet neon street",
      camera: "wide shot",
      defaults: { size: "square", seed: 5, steps: 6, guidance: 1.2 },
    };
    await writeJsonFile(join(root, "presets", "recipes", "night-walk.json"), recipe);
    const custom = await runCliInProject(root, [
      "gen",
      "--recipe",
      "night-walk",
      "--scene",
      "a quiet rooftop",
      "--seed",
      "8",
      "--dry-run",
      "--json",
    ]);
    expect(custom.exitCode).toBe(0);
    const customVariant = (JSON.parse(custom.stdout) as {
      variants: Array<{
        style: string;
        prompt: string;
        options: { seed: number; width: number; height: number; steps: number; guidance: number };
      }>;
    }).variants[0]!;
    expect(customVariant.style).toBe("cel-shaded");
    expect(customVariant.prompt).toContain("Scene: a quiet rooftop");
    expect(customVariant.prompt).not.toContain("wet neon street");
    expect(customVariant.options).toMatchObject({
      seed: 8,
      width: 1024,
      height: 1024,
      steps: 6,
      guidance: 1.2,
    });
  });

  test("batch applies file defaults and job matrices to text and edit jobs", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const jobsPath = join(root, "matrix-jobs.json");
    await writeJsonFile(jobsPath, {
      defaults: { style: "cartoon", seed: 10 },
      jobs: [
        {
          prompt: "A studio portrait",
          name: "text-matrix",
          matrix: { scene: ["studio", "park"], seed: [1, 2] },
        },
        {
          input: inputPath,
          name: "edit-matrix",
          style: "ghibli",
          matrix: { camera: ["wide shot", "close up"] },
        },
      ],
    });

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Batch: succeeded (6 succeeded, 0 failed)");
    expect(await listRunDirectories(root)).toHaveLength(6);
    const entries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFile = entries.find((entry) => entry.isFile() && entry.name.endsWith(".json"));
    expect(summaryFile).toBeDefined();
    const summary = await readJsonFile<{
      schemaVersion: number;
      status: string;
      totals: { total: number; succeeded: number; failed: number };
      jobs: Array<{ mode: string; style: string; runId: string | null }>;
    }>(join(root, "runs", summaryFile!.name));
    expect(summary.schemaVersion).toBe(2);
    expect(summary.totals).toEqual({ total: 6, succeeded: 6, failed: 0 });
    expect(summary.jobs.filter((job) => job.mode === "text")).toHaveLength(4);
    expect(summary.jobs.filter((job) => job.mode === "edit")).toHaveLength(2);
    expect(summary.jobs.filter((job) => job.style === "ghibli")).toHaveLength(2);

    const requests = await Promise.all(
      (await listRunDirectories(root)).map((runId) =>
        readJsonFile<{ mode: string; prompt: string; options: { seed: number } }>(
          join(root, "runs", runId, "request.json"),
        ),
      ),
    );
    expect(requests.filter((request) => request.mode === "text").every((request) => request.prompt.includes("Scene:"))).toBe(true);
    expect(requests.filter((request) => request.mode === "text").map((request) => request.options.seed).sort((a, b) => a - b)).toEqual([1, 1, 2, 2]);
    expect(requests.filter((request) => request.mode === "edit").every((request) => request.prompt.includes("Camera:"))).toBe(true);
    expect(await readFakeInvocations(root)).toHaveLength(6);
  });

  test("batch records malformed combinations, continues valid jobs, and rejects malformed JSON", async () => {
    const root = await projects.create({ withModel: true });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const jobsPath = join(root, "malformed-jobs.json");
    await writeJsonFile(jobsPath, [
      { style: "cartoon", input: inputPath, unknownField: true },
      { style: "cartoon", input: inputPath },
    ]);

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('jobs[0] 包含未知字段 "unknownField"');
    expect(await listRunDirectories(root)).toHaveLength(1);
    const entries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFile = entries.find((entry) => entry.isFile() && entry.name.endsWith(".json"));
    const summary = await readJsonFile<{
      jobs: Array<{ status: string; error: string | null; name: string | null }>;
    }>(join(root, "runs", summaryFile!.name));
    expect(summary.jobs[0]!.status).toBe("failed");
    expect(summary.jobs[0]!.error).toContain("unknownField");
    expect(summary.jobs[1]).toMatchObject({ status: "succeeded", name: "cartoon" });

    const invalidJsonRoot = await projects.create({ withModel: true });
    const invalidPath = join(invalidJsonRoot, "invalid.json");
    await writeFile(invalidPath, "{not-json\n", "utf8");
    const invalidResult = await runCliInProject(invalidJsonRoot, ["batch", invalidPath]);
    expect(invalidResult.exitCode).toBe(1);
    expect(invalidResult.stderr).toContain("无法读取批量任务文件");
    await expect(access(join(invalidJsonRoot, "runs"))).rejects.toThrow();
  });

  test("batch dry-run preflights text and edit modes without writing run directories", async () => {
    const root = await projects.create({ withModel: false });
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const jobsPath = join(root, "dry-jobs.json");
    await writeJsonFile(jobsPath, {
      defaults: { style: "cartoon" },
      jobs: [{ prompt: "text job", name: "text-job" }, { input: inputPath, name: "edit-job" }],
    });
    const dry = await runCliInProject(root, ["batch", jobsPath, "--dry-run", "--json"]);
    expect(dry.exitCode).toBe(0);
    const payload = JSON.parse(dry.stdout) as {
      dryRun: boolean;
      jobs: Array<{ mode: string; argv: string[] }>;
    };
    expect(payload.dryRun).toBe(true);
    expect(payload.jobs).toHaveLength(2);
    expect(payload.jobs[0]!.mode).toBe("text");
    expect(payload.jobs[0]!.argv).not.toContain("--image-paths");
    expect(payload.jobs[1]!.mode).toBe("edit");
    expect(payload.jobs[1]!.argv).toContain("--image-paths");
    expect(await listRunDirectories(root)).toEqual([]);
  });

  test("batch continues after a runtime MFLUX failure", async () => {
    const root = await projects.create({ withModel: true });
    const goodInput = join(root, "materials", "source", "original-photo.png");
    const failingInput = join(root, "materials", "source", "runtime-fail.png");
    await writeFile(failingInput, "runtime failure input\n", "utf8");
    const jobsPath = join(root, "runtime-failure-jobs.json");
    await writeJsonFile(jobsPath, [
      { input: goodInput, name: "before-failure" },
      { input: failingInput, name: "runtime-failure" },
      { input: goodInput, name: "after-failure" },
    ]);

    const result = await runCliInProject(root, ["batch", jobsPath]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("Batch: failed (2 succeeded, 1 failed)");
    expect(await listRunDirectories(root)).toHaveLength(3);
    const entries = await readdir(join(root, "runs"), { withFileTypes: true });
    const summaryFile = entries.find((entry) => entry.isFile() && entry.name.endsWith(".json"));
    const summary = await readJsonFile<{
      jobs: Array<{ status: string; runId: string | null; error: string | null }>;
    }>(join(root, "runs", summaryFile!.name));
    expect(summary.jobs[0]).toMatchObject({ status: "succeeded" });
    expect(summary.jobs[1]).toMatchObject({ status: "failed" });
    expect(summary.jobs[1]!.error).toContain("exited with code 23");
    expect(summary.jobs[2]).toMatchObject({ status: "succeeded" });
    expect(await readFakeInvocations(root)).toHaveLength(3);
  });
});
