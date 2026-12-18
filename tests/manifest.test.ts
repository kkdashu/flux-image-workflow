import { afterEach, describe, expect, test } from "bun:test";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256File, sha256Text } from "../src/lib/hash.ts";
import type {
  ApprovalRecord,
  LegacyRunRequest,
  RunArtifact,
  RunCommandManifest,
  RunHashes,
  RunRequestV2,
} from "../src/lib/manifest.ts";
import {
  FAKE_MFLUX_PATH,
  TestProjectTracker,
  clearFakeInvocations,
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

describe("v2 run manifests and fake MFLUX execution", () => {
  test("captures output, metadata sidecar, v2 request/hashes, logs, and artifact", async () => {
    const root = await projects.create();
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const modelPath = join(root, "models", "flux2-klein-4b-q4");

    const result = await runCliInProject(root, [
      "generate",
      "--style",
      "ghibli",
      "--input",
      inputPath,
      "--name",
      "ghibli-manifest-test",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("succeeded");
    expect(result.stderr).toBe("");

    const runIds = await listRunDirectories(root);
    expect(runIds).toHaveLength(1);
    const runId = runIds[0]!;
    expect(runId).toMatch(/^\d{8}T\d{9}Z-ghibli-manifest-test$/);
    const runDir = join(root, "runs", runId);

    const request = await readJsonFile<RunRequestV2>(join(runDir, "request.json"));
    const command = await readJsonFile<RunCommandManifest>(join(runDir, "command.json"));
    const hashes = await readJsonFile<RunHashes>(join(runDir, "hashes.json"));
    const artifact = await readJsonFile<RunArtifact>(join(runDir, "artifact.json"));
    const prompt = await readFile(join(runDir, "prompt.txt"), "utf8");
    const output = await readFile(join(runDir, "output.png"));
    const log = await readFile(join(runDir, "run.log"), "utf8");
    const expectedInputSha = await sha256File(inputPath);
    const expectedOutputSha = await sha256File(join(runDir, "output.png"));

    expect(request.schemaVersion).toBe(2);
    expect(request.runId).toBe(runId);
    expect(request.mode).toBe("edit");
    expect(request.style.id).toBe("ghibli");
    expect(request.style.prompt).toContain("Luminous hand-painted animated-film visual style");
    expect(request.model.id).toBe("flux2-klein-4b-q4");
    expect(request.model.resolvedModelPath).toBe(modelPath);
    expect(request.model.commands).toEqual({
      text: "mflux-generate-flux2",
      edit: "mflux-generate-flux2-edit",
    });
    expect(request.model.resolvedExecutable).toMatchObject({
      mode: "edit",
      executable: FAKE_MFLUX_PATH,
    });
    expect(request.inputs).toEqual([{ path: inputPath, sha256: expectedInputSha }]);
    expect(request.character).toBeNull();
    expect(request.recipe).toBeNull();
    expect(request.fields).toEqual({
      prompt: null,
      scene: null,
      action: null,
      emotion: null,
      camera: null,
      instruction: null,
    });
    expect(request.output).toEqual({ filename: "output.png", path: "output.png" });
    expect(request.options).toMatchObject({
      name: "ghibli-manifest-test",
      width: 1024,
      height: 1344,
      seed: 42,
      steps: 4,
      guidance: 1,
      quantize: null,
    });
    expect(prompt).toBe(request.prompt);
    expect(prompt).toContain("Visual style:");
    expect(prompt).toContain("Edit consistency: Preserve the original subject, pose, composition, and key objects");
    expect(sha256Text(prompt)).toBe(hashes.promptSha256);
    expect(hashes).toMatchObject({
      schemaVersion: 2,
      inputSha256: expectedInputSha,
      inputSha256s: [expectedInputSha],
    });

    expect(command.schemaVersion).toBe(2);
    expect(command.executable).toBe(FAKE_MFLUX_PATH);
    expect(command.cwd).toBe(runDir);
    expect(command.outputArgument).toBe("output.png");
    expect(command.environment).toEqual({ HF_ENDPOINT: "https://hf-mirror.com" });
    expect(command.unsetEnvironment).toEqual([]);
    expect(command.argv.slice(0, 8)).toEqual([
      "--model",
      modelPath,
      "--base-model",
      "flux2-klein-4b",
      "--image-paths",
      inputPath,
      "--prompt",
      prompt,
    ]);

    expect(artifact.schemaVersion).toBe(2);
    expect(artifact.mode).toBe("edit");
    expect(artifact.characterId).toBeNull();
    expect(artifact.status).toBe("succeeded");
    expect(artifact.exitCode).toBe(0);
    expect(artifact.errors).toEqual([]);
    expect(artifact.warnings).toEqual([
      "当前是纯画风图生图：仅应用风格预设与编辑一致性约束，建议补充 --prompt/--instruction 以获得更可控的结果。",
    ]);
    expect(artifact.mfluxVersion).toBe("fake-mflux 1.2.3");
    expect(artifact.mfluxMetadataPath).toBe("mflux.metadata.json");
    expect(artifact.inputSha256).toBe(expectedInputSha);
    expect(artifact.inputSha256s).toEqual([expectedInputSha]);
    expect(artifact.promptSha256).toBe(sha256Text(prompt));
    expect(artifact.output).toEqual({
      filename: "output.png",
      path: "output.png",
      sizeBytes: output.byteLength,
      sha256: expectedOutputSha,
    });
    expect(Date.parse(artifact.endedAt)).toBeGreaterThanOrEqual(Date.parse(artifact.startedAt));
    expect(artifact.durationMs).toBeGreaterThanOrEqual(0);

    expect(log).toContain("fake-mflux: generation complete");
    expect(log).toContain("fake-mflux: diagnostic line");
    const metadata = await readJsonFile<{ generator: string; argv: string[] }>(
      join(runDir, "mflux.metadata.json"),
    );
    expect(metadata.generator).toBe("fake-mflux");
    expect(metadata.argv).toEqual(command.argv);
  });

  test("uses text mode, cartoon defaults, and automatic naming when no input is supplied", async () => {
    const root = await projects.create();
    const result = await runCliInProject(root, [
      "gen",
      "-p",
      "A lantern at dawn",
      "--json",
      "--quiet",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const payload = JSON.parse(result.stdout) as {
      results: Array<{ runId: string; status: string }>;
    };
    expect(payload.results).toHaveLength(1);
    expect(payload.results[0]!.status).toBe("succeeded");
    expect(payload.results[0]!.runId).toMatch(/-a-lantern-at-dawn$/);

    const runId = (await listRunDirectories(root))[0]!;
    const runDir = join(root, "runs", runId);
    const request = await readJsonFile<RunRequestV2>(join(runDir, "request.json"));
    const command = await readJsonFile<RunCommandManifest>(join(runDir, "command.json"));
    const hashes = await readJsonFile<RunHashes>(join(runDir, "hashes.json"));
    expect(request.mode).toBe("text");
    expect(request.inputs).toEqual([]);
    expect(request.style.id).toBe("cartoon");
    expect(request.options.name).toBe("a-lantern-at-dawn");
    expect(request.options).toMatchObject({ width: 1024, height: 1344, seed: 42 });
    expect(request.fields.prompt).toBe("A lantern at dawn");
    expect(request.prompt).toContain("Subject: A lantern at dawn");
    expect(request.prompt).not.toContain("Edit consistency:");
    expect(command.argv).not.toContain("--image-paths");
    expect(request.model.resolvedExecutable?.mode).toBe("text");
    expect(hashes.inputSha256).toBe("");
    expect(hashes.inputSha256s).toEqual([]);
  });

  test("executes count and seeds variants sequentially and honors quiet JSON", async () => {
    const root = await projects.create();
    const counted = await runCliInProject(root, [
      "gen",
      "-p",
      "seed matrix",
      "--count",
      "2",
      "--json",
      "-q",
    ]);
    expect(counted.exitCode).toBe(0);
    expect(counted.stderr).toBe("");
    const countedPayload = JSON.parse(counted.stdout) as {
      results: Array<{ status: string; runId: string }>;
    };
    expect(countedPayload.results).toHaveLength(2);
    const countedRequests = await Promise.all(
      (await listRunDirectories(root)).map((runId) =>
        readJsonFile<RunRequestV2>(join(root, "runs", runId, "request.json")),
      ),
    );
    expect(countedRequests.map((request) => request.options.seed).sort((a, b) => a - b)).toEqual([
      42, 43,
    ]);

    await clearFakeInvocations(root);
    const seeded = await runCliInProject(root, [
      "gen",
      "-p",
      "seed list",
      "--seeds",
      "3,9",
      "--quiet",
    ]);
    expect(seeded.exitCode).toBe(0);
    expect(seeded.stdout).toBe("");
    expect(await readFakeInvocations(root)).toHaveLength(2);
    const allRequests = await Promise.all(
      (await listRunDirectories(root)).map((runId) =>
        readJsonFile<RunRequestV2>(join(root, "runs", runId, "request.json")),
      ),
    );
    expect(allRequests.map((request) => request.options.seed).sort((a, b) => a - b)).toEqual([
      3, 9, 42, 43,
    ]);

    const conflict = await runCliInProject(root, [
      "gen",
      "-p",
      "bad seeds",
      "--seeds",
      "1,2",
      "--count",
      "2",
      "--dry-run",
    ]);
    expect(conflict.exitCode).toBe(1);
    expect(conflict.stderr).toContain("seeds");
  });

  test("supports multiple references, landscape size, quantization, and LoRA scale", async () => {
    const root = await projects.create();
    const secondInput = join(root, "materials", "source", "reference-two.png");
    const loraPath = join(root, "materials", "style.safetensors");
    await writeFile(secondInput, "second synthetic image\n", "utf8");
    await writeFile(loraPath, "synthetic lora\n", "utf8");

    const result = await runCliInProject(root, [
      "gen",
      "-i",
      "materials/source/original-photo.png",
      "-i",
      "materials/source/reference-two.png",
      "-p",
      "two references",
      "-n",
      "multi-reference",
      "--size",
      "landscape",
      "--quantize",
      "4",
      "--lora",
      "materials/style.safetensors:0.65",
    ]);
    expect(result.exitCode).toBe(0);
    const runId = (await listRunDirectories(root))[0]!;
    const runDir = join(root, "runs", runId);
    const request = await readJsonFile<RunRequestV2>(join(runDir, "request.json"));
    const command = await readJsonFile<RunCommandManifest>(join(runDir, "command.json"));
    const inputOne = join(root, "materials", "source", "original-photo.png");
    expect(request.inputs.map((input) => input.path)).toEqual([inputOne, secondInput]);
    expect(request.options).toMatchObject({ width: 1344, height: 1024, quantize: 4 });
    expect(request.lora).toEqual([{ path: loraPath, scale: 0.65 }]);
    expect(command.argv.slice(command.argv.indexOf("--image-paths"), command.argv.indexOf("--prompt"))).toEqual([
      "--image-paths",
      inputOne,
      secondInput,
    ]);
    expect(command.argv.slice(command.argv.indexOf("--quantize"), command.argv.indexOf("--quantize") + 2)).toEqual([
      "--quantize",
      "4",
    ]);
    expect(command.argv.slice(command.argv.indexOf("--lora"), command.argv.indexOf("--lora") + 3)).toEqual([
      "--lora",
      loraPath,
      "0.65",
    ]);
  });

  test("preserves manifests, logs, and partial output on process failure", async () => {
    const root = await projects.create();
    const result = await runCliInProject(
      root,
      [
        "gen",
        "--style",
        "cartoon",
        "--input",
        "materials/source/original-photo.png",
        "--name",
        "cartoon-failure",
      ],
      { FAKE_MFLUX_FAIL: "1" },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("failed");
    expect(result.stderr).toContain("MFLUX exited with code 23");

    const runIds = await listRunDirectories(root);
    expect(runIds).toHaveLength(1);
    const runDir = join(root, "runs", runIds[0]!);
    const artifact = await readJsonFile<RunArtifact>(join(runDir, "artifact.json"));
    const log = await readFile(join(runDir, "run.log"), "utf8");
    const partialOutput = await readFile(join(runDir, "output.png"), "utf8");
    for (const filename of ["request.json", "command.json", "prompt.txt", "hashes.json", "run.log"]) {
      await access(join(runDir, filename));
    }
    expect(artifact.status).toBe("failed");
    expect(artifact.exitCode).toBe(23);
    expect(artifact.errors.join(" ")).toContain("MFLUX exited with code 23");
    expect(artifact.output?.path).toBe("output.png");
    expect(artifact.output?.sha256).toBe(await sha256File(join(runDir, "output.png")));
    expect(artifact.mfluxMetadataPath).toBeNull();
    expect(log).toContain("fake-mflux: simulated MFLUX failure");
    expect(partialOutput).toBe("partial-fake-output\n");
  });

  test("fails when MFLUX exits zero without creating the output", async () => {
    const root = await projects.create();
    const result = await runCliInProject(
      root,
      ["gen", "-i", "materials/source/original-photo.png", "-n", "missing-output"],
      { FAKE_MFLUX_NO_OUTPUT: "1" },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("did not create output");
    const runId = (await listRunDirectories(root))[0]!;
    const artifact = await readJsonFile<RunArtifact>(
      join(root, "runs", runId, "artifact.json"),
    );
    expect(artifact.status).toBe("failed");
    expect(artifact.exitCode).toBe(0);
    expect(artifact.output).toBeNull();
  });

  test("replays exact saved argv after current presets change", async () => {
    const root = await projects.create();
    const original = await runCliInProject(root, [
      "gen",
      "--style",
      "ghibli",
      "--input",
      "materials/source/original-photo.png",
      "--name",
      "replay-source",
      "--seed",
      "7",
      "--steps",
      "5",
      "--width",
      "640",
      "--height",
      "960",
    ]);
    expect(original.exitCode).toBe(0);
    const originalRunId = (await listRunDirectories(root))[0]!;
    const originalRunDir = join(root, "runs", originalRunId);
    const originalRequest = await readJsonFile<RunRequestV2>(
      join(originalRunDir, "request.json"),
    );
    const originalCommand = await readJsonFile<RunCommandManifest>(
      join(originalRunDir, "command.json"),
    );
    const originalArtifactBefore = await readFile(join(originalRunDir, "artifact.json"), "utf8");
    const originalOutputBefore = await readFile(join(originalRunDir, "output.png"), "utf8");

    const stylePath = join(root, "presets", "styles", "ghibli.json");
    const styleData = await readJsonFile<Record<string, unknown>>(stylePath);
    styleData.prompt = "CHANGED PROMPT THAT MUST NOT AFFECT REPLAY";
    await writeJsonFile(stylePath, styleData);
    const modelPath = join(root, "presets", "models", "flux2-klein-4b-q4.json");
    const modelData = await readJsonFile<Record<string, unknown>>(modelPath);
    modelData.steps = 99;
    modelData.model = "models/changed-model";
    await writeJsonFile(modelPath, modelData);

    const dryRun = await runCliInProject(root, ["replay", originalRunId, "--dry-run"]);
    expect(dryRun.exitCode).toBe(0);
    expect(dryRun.stdout).toContain("Replay dry run");
    expect(extractArgvFromDryRun(dryRun.stdout)).toEqual(originalCommand.argv);
    expect(await listRunDirectories(root)).toEqual([originalRunId]);

    await clearFakeInvocations(root);
    const replayResult = await runCliInProject(root, ["replay", originalRunId]);
    expect(replayResult.exitCode).toBe(0);
    expect(replayResult.stdout).toContain(`Replayed from: ${originalRunId}`);
    const allRuns = await listRunDirectories(root);
    expect(allRuns).toHaveLength(2);
    const replayedRunId = allRuns.find((runId) => runId !== originalRunId)!;
    const replayedRunDir = join(root, "runs", replayedRunId);
    const replayedRequest = await readJsonFile<RunRequestV2>(
      join(replayedRunDir, "request.json"),
    );
    const replayedCommand = await readJsonFile<RunCommandManifest>(
      join(replayedRunDir, "command.json"),
    );
    const replayedArtifact = await readJsonFile<RunArtifact>(
      join(replayedRunDir, "artifact.json"),
    );

    expect(replayedRequest.schemaVersion).toBe(2);
    expect(replayedRequest.replayedFrom).toBe(originalRunId);
    expect(replayedRequest.prompt).toBe(originalRequest.prompt);
    expect(replayedRequest.options).toEqual(originalRequest.options);
    expect(replayedArtifact.replayedFrom).toBe(originalRunId);
    expect(replayedCommand.argv).toEqual(originalCommand.argv);
    expect(replayedCommand.executable).toBe(originalCommand.executable);
    expect(replayedCommand.environment).toEqual(originalCommand.environment);
    expect(replayedCommand.cwd).toBe(replayedRunDir);
    expect(replayedCommand.cwd).not.toBe(originalRunDir);

    const invocations = await readFakeInvocations(root);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.argv).toEqual(originalCommand.argv);
    expect(invocations[0]!.cwd).toBe(replayedRunDir);
    expect(await readFile(join(originalRunDir, "artifact.json"), "utf8")).toBe(
      originalArtifactBefore,
    );
    expect(await readFile(join(originalRunDir, "output.png"), "utf8")).toBe(originalOutputBefore);
  });

  test("shows, replays, and approves a legacy v1 run without current presets", async () => {
    const root = await projects.create();
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const runId = "20261218T092240481Z-cli-smoke";
    const runDir = join(root, "runs", runId);
    await mkdir(runDir, { recursive: true });
    const modelPath = join(root, "models", "flux2-klein-4b-q4");
    const output = "legacy-output\n";
    const outputPath = join(runDir, "output.png");
    await writeFile(outputPath, output, "utf8");
    await writeFile(join(runDir, "run.log"), "[stdout]\nlegacy\n\n[stderr]\n", "utf8");
    await writeFile(join(runDir, "prompt.txt"), "legacy prompt", "utf8");
    const inputSha = await sha256File(inputPath);
    const outputSha = await sha256File(outputPath);
    const request: LegacyRunRequest = {
      schemaVersion: 1,
      runId,
      createdAt: "2026-12-18T09:22:40.481Z",
      replayedFrom: null,
      style: {
        id: "ghibli",
        presetPath: "presets/styles/ghibli.json",
        name: "Ghibli-inspired luminous painted frame",
      },
      model: {
        id: "flux2-klein-4b-q4",
        presetPath: "presets/models/flux2-klein-4b-q4.json",
        configuredModel: "models/flux2-klein-4b-q4",
        resolvedModelPath: modelPath,
        baseModel: "flux2-klein-4b",
      },
      input: { path: inputPath, sha256: inputSha },
      output: { filename: "legacy-output.png", path: "output.png" },
      options: {
        name: "cli-smoke",
        width: 1024,
        height: 1344,
        seed: 42,
        steps: 4,
        guidance: 1,
      },
      prompt: "legacy prompt",
      instruction: null,
    };
    const argv = [
      "--model",
      modelPath,
      "--base-model",
      "flux2-klein-4b",
      "--image-paths",
      inputPath,
      "--prompt",
      "legacy prompt",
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
    ];
    const command: RunCommandManifest = {
      schemaVersion: 1,
      executable: FAKE_MFLUX_PATH,
      argv,
      environment: { HF_ENDPOINT: "https://hf-mirror.com" },
      unsetEnvironment: [],
      cwd: runDir,
      outputArgument: "output.png",
      replayedFrom: null,
    };
    const hashes: RunHashes = {
      schemaVersion: 1,
      algorithm: "sha256",
      inputSha256: inputSha,
      promptSha256: sha256Text("legacy prompt"),
    };
    const artifact: RunArtifact = {
      schemaVersion: 1,
      runId,
      replayedFrom: null,
      status: "succeeded",
      exitCode: 0,
      signal: null,
      startedAt: "2026-12-18T09:22:40.482Z",
      endedAt: "2026-12-18T09:24:59.296Z",
      durationMs: 138814,
      output: {
        filename: "output.png",
        path: "output.png",
        sizeBytes: Buffer.byteLength(output),
        sha256: outputSha,
      },
      mfluxVersion: null,
      mfluxMetadataPath: null,
      model: request.model,
      style: request.style,
      inputSha256: inputSha,
      promptSha256: sha256Text("legacy prompt"),
      errors: [],
      warnings: [],
    };
    await writeJsonFile(join(runDir, "request.json"), request);
    await writeJsonFile(join(runDir, "command.json"), command);
    await writeJsonFile(join(runDir, "hashes.json"), hashes);
    await writeJsonFile(join(runDir, "artifact.json"), artifact);

    const shown = await runCliInProject(root, ["run", "show", runId]);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain("Schema: v1");
    expect(shown.stdout).toContain("Mode: edit");
    expect(shown.stdout).toContain(`Input: ${inputPath}`);
    expect(shown.stdout).toContain(`Output SHA-256: ${outputSha}`);

    const replayDry = await runCliInProject(root, ["replay", runId, "--dry-run"]);
    expect(replayDry.exitCode).toBe(0);
    expect(extractArgvFromDryRun(replayDry.stdout)).toEqual(argv);

    await clearFakeInvocations(root);
    const replayed = await runCliInProject(root, ["replay", runId]);
    expect(replayed.exitCode).toBe(0);
    const newRunId = (await listRunDirectories(root)).find((candidate) => candidate !== runId)!;
    const newRequest = await readJsonFile<RunRequestV2>(
      join(root, "runs", newRunId, "request.json"),
    );
    const newCommand = await readJsonFile<RunCommandManifest>(
      join(root, "runs", newRunId, "command.json"),
    );
    expect(newRequest.schemaVersion).toBe(2);
    expect(newRequest.legacySourceSchemaVersion).toBe(1);
    expect(newRequest.replayedFrom).toBe(runId);
    expect(newCommand.argv).toEqual(argv);
    expect((await readFakeInvocations(root))[0]!.argv).toEqual(argv);

    const approved = await runCliInProject(root, ["approve", runId, "--note", "legacy kept"]);
    expect(approved.exitCode).toBe(0);
    const approval = await readJsonFile<ApprovalRecord>(
      join(root, "outputs", "approved", runId, "approval.json"),
    );
    expect(approval.schemaVersion).toBe(1);
    expect(approval.note).toBe("legacy kept");
  });
});

describe("run show and approval", () => {
  test("run show reads saved artifacts after the input image is removed", async () => {
    const root = await projects.create();
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const generated = await runCliInProject(root, [
      "gen",
      "--style",
      "ghibli",
      "--input",
      inputPath,
      "--name",
      "show-after-delete",
    ]);
    expect(generated.exitCode).toBe(0);
    const runId = (await listRunDirectories(root))[0]!;
    const runDir = join(root, "runs", runId);
    const artifact = await readJsonFile<RunArtifact>(join(runDir, "artifact.json"));
    const request = await readJsonFile<RunRequestV2>(join(runDir, "request.json"));
    await rm(inputPath);

    const shown = await runCliInProject(root, ["run", "show", runId]);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain(`Run ID: ${runId}`);
    expect(shown.stdout).toContain("Schema: v2");
    expect(shown.stdout).toContain("Status: succeeded");
    expect(shown.stdout).toContain("Model: flux2-klein-4b-q4 (flux2-klein-4b)");
    expect(shown.stdout).toContain("Style: ghibli");
    expect(shown.stdout).toContain("Seed: 42");
    expect(shown.stdout).toContain("Dimensions: 1024x1344");
    expect(shown.stdout).toContain(`Prompt:\n${request.prompt}`);
    expect(shown.stdout).toContain(`Input: ${inputPath}`);
    expect(shown.stdout).toContain(`Output: ${join(runDir, "output.png")}`);
    expect(shown.stdout).toContain(`Output SHA-256: ${artifact.output!.sha256}`);
  });

  test("approve copies only successful outputs and refuses to overwrite an approval", async () => {
    const root = await projects.create();
    const successful = await runCliInProject(root, [
      "gen",
      "-i",
      "materials/source/original-photo.png",
      "-n",
      "approval-success",
    ]);
    expect(successful.exitCode).toBe(0);
    const successfulRunId = (await listRunDirectories(root))[0]!;
    const successfulRunDir = join(root, "runs", successfulRunId);

    const approval = await runCliInProject(root, [
      "approve",
      successfulRunId,
      "--note",
      "first approval note",
    ]);
    expect(approval.exitCode).toBe(0);
    const approvedDir = join(root, "outputs", "approved", successfulRunId);
    expect(await readFile(join(approvedDir, "output.png"))).toEqual(
      await readFile(join(successfulRunDir, "output.png")),
    );
    expect(await readFile(join(approvedDir, "artifact.json"), "utf8")).toBe(
      await readFile(join(successfulRunDir, "artifact.json"), "utf8"),
    );
    const record = await readJsonFile<ApprovalRecord>(join(approvedDir, "approval.json"));
    expect(record.note).toBe("first approval note");
    expect(record.runId).toBe(successfulRunId);
    expect(record.artifactSnapshot).toBe("artifact.json");

    const overwriteAttempt = await runCliInProject(root, [
      "approve",
      successfulRunId,
      "--note",
      "must not replace",
    ]);
    expect(overwriteAttempt.exitCode).toBe(1);
    expect(overwriteAttempt.stderr).toContain("Refusing to overwrite");
    expect(
      (await readJsonFile<ApprovalRecord>(join(approvedDir, "approval.json"))).note,
    ).toBe("first approval note");

    const failed = await runCliInProject(
      root,
      ["gen", "-i", "materials/source/original-photo.png", "-n", "approval-failure"],
      { FAKE_MFLUX_FAIL: "1" },
    );
    expect(failed.exitCode).toBe(1);
    const failedRunId = (await listRunDirectories(root)).find(
      (runId) => runId !== successfulRunId,
    )!;
    const failedApproval = await runCliInProject(root, ["approve", failedRunId]);
    expect(failedApproval.exitCode).toBe(1);
    expect(failedApproval.stderr).toContain('status is "failed"');
    await expect(access(join(root, "outputs", "approved", failedRunId))).rejects.toThrow();
  });
});
