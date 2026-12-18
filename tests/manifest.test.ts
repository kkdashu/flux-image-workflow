import { afterEach, describe, expect, test } from "bun:test";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256File, sha256Text } from "../src/lib/hash.ts";
import type {
  ApprovalRecord,
  RunArtifact,
  RunCommandManifest,
  RunHashes,
  RunRequest,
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
} from "./helpers.ts";

const projects = new TestProjectTracker();

afterEach(async () => {
  await projects.cleanup();
});

describe("run manifests and fake MFLUX execution", () => {
  test("captures output, metadata sidecar, hashes, logs, and artifact for a successful run", async () => {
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

    const request = await readJsonFile<RunRequest>(join(runDir, "request.json"));
    const command = await readJsonFile<RunCommandManifest>(join(runDir, "command.json"));
    const hashes = await readJsonFile<RunHashes>(join(runDir, "hashes.json"));
    const artifact = await readJsonFile<RunArtifact>(join(runDir, "artifact.json"));
    const prompt = await readFile(join(runDir, "prompt.txt"), "utf8");
    const output = await readFile(join(runDir, "output.png"));
    const log = await readFile(join(runDir, "run.log"), "utf8");
    const expectedInputSha = await sha256File(inputPath);
    const expectedOutputSha = await sha256File(join(runDir, "output.png"));

    expect(request.runId).toBe(runId);
    expect(request.style.id).toBe("ghibli");
    expect(request.model.id).toBe("flux2-klein-4b-q4");
    expect(request.model.resolvedModelPath).toBe(modelPath);
    expect(request.input).toEqual({ path: inputPath, sha256: expectedInputSha });
    expect(request.output).toEqual({ filename: "output.png", path: "output.png" });
    expect(request.options).toMatchObject({
      name: "ghibli-manifest-test",
      width: 1024,
      height: 1344,
      seed: 42,
      steps: 4,
      guidance: 1,
    });
    expect(prompt).toBe(request.prompt);
    expect(sha256Text(prompt)).toBe(hashes.promptSha256);
    expect(hashes.inputSha256).toBe(expectedInputSha);

    expect(command.executable).toBe(FAKE_MFLUX_PATH);
    expect(command.cwd).toBe(runDir);
    expect(command.outputArgument).toBe("output.png");
    expect(command.environment).toEqual({ HF_ENDPOINT: "https://hf-mirror.com" });
    expect(command.unsetEnvironment).toEqual([]);
    expect(command.argv).toEqual([
      "--model",
      modelPath,
      "--base-model",
      "flux2-klein-4b",
      "--image-paths",
      inputPath,
      "--prompt",
      prompt,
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

    expect(artifact.status).toBe("succeeded");
    expect(artifact.exitCode).toBe(0);
    expect(artifact.errors).toEqual([]);
    expect(artifact.warnings).toEqual([]);
    expect(artifact.mfluxVersion).toBe("fake-mflux 1.2.3");
    expect(artifact.mfluxMetadataPath).toBe("mflux.metadata.json");
    expect(artifact.inputSha256).toBe(expectedInputSha);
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
    await expect(access(join(runDir, "output.metadata.json"))).rejects.toThrow();
  });

  test("preserves manifests, logs, and partial output on process failure", async () => {
    const root = await projects.create();

    const result = await runCliInProject(
      root,
      [
        "generate",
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
    expect(log).toContain("[stderr]");
    expect(partialOutput).toBe("partial-fake-output\n");
    await expect(access(join(runDir, "mflux.metadata.json"))).rejects.toThrow();
  });

  test("fails when MFLUX exits zero without creating the output", async () => {
    const root = await projects.create();

    const result = await runCliInProject(
      root,
      [
        "generate",
        "--style",
        "cartoon",
        "--input",
        "materials/source/original-photo.png",
        "--name",
        "missing-output",
      ],
      { FAKE_MFLUX_NO_OUTPUT: "1" },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("did not create output");

    const runIds = await listRunDirectories(root);
    const artifact = await readJsonFile<RunArtifact>(
      join(root, "runs", runIds[0]!, "artifact.json"),
    );
    expect(artifact.status).toBe("failed");
    expect(artifact.exitCode).toBe(0);
    expect(artifact.output).toBeNull();
  });

  test("replays exact saved argv after presets change without touching the original run", async () => {
    const root = await projects.create();
    const original = await runCliInProject(root, [
      "generate",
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

    const initialRuns = await listRunDirectories(root);
    expect(initialRuns).toHaveLength(1);
    const originalRunId = initialRuns[0]!;
    const originalRunDir = join(root, "runs", originalRunId);
    const originalRequest = await readJsonFile<RunRequest>(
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
    await writeFile(stylePath, `${JSON.stringify(styleData, null, 2)}\n`, "utf8");
    const modelPath = join(root, "presets", "models", "flux2-klein-4b-q4.json");
    const modelData = await readJsonFile<Record<string, unknown>>(modelPath);
    modelData.steps = 99;
    modelData.model = "models/changed-model";
    await writeFile(modelPath, `${JSON.stringify(modelData, null, 2)}\n`, "utf8");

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
    const replayedRequest = await readJsonFile<RunRequest>(
      join(replayedRunDir, "request.json"),
    );
    const replayedCommand = await readJsonFile<RunCommandManifest>(
      join(replayedRunDir, "command.json"),
    );
    const replayedArtifact = await readJsonFile<RunArtifact>(
      join(replayedRunDir, "artifact.json"),
    );

    expect(replayedRequest.replayedFrom).toBe(originalRunId);
    expect(replayedArtifact.replayedFrom).toBe(originalRunId);
    expect(replayedRequest.prompt).toBe(originalRequest.prompt);
    expect(replayedRequest.options).toEqual(originalRequest.options);
    expect(replayedCommand.argv).toEqual(originalCommand.argv);
    expect(replayedCommand.executable).toBe(originalCommand.executable);
    expect(replayedCommand.environment).toEqual(originalCommand.environment);
    expect(replayedCommand.cwd).toBe(replayedRunDir);
    expect(replayedCommand.cwd).not.toBe(originalRunDir);
    expect(replayedCommand.argv).toContain("output.png");

    const invocations = await readFakeInvocations(root);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]!.argv).toEqual(originalCommand.argv);
    expect(invocations[0]!.cwd).toBe(replayedRunDir);

    expect(await readFile(join(originalRunDir, "artifact.json"), "utf8")).toBe(
      originalArtifactBefore,
    );
    expect(await readFile(join(originalRunDir, "output.png"), "utf8")).toBe(originalOutputBefore);
  });
});

describe("run show and approval", () => {
  test("run show reads saved artifacts even after the input image is removed", async () => {
    const root = await projects.create();
    const inputPath = join(root, "materials", "source", "original-photo.png");
    const generated = await runCliInProject(root, [
      "generate",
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
    const request = await readJsonFile<RunRequest>(join(runDir, "request.json"));
    await rm(inputPath);

    const shown = await runCliInProject(root, ["run", "show", runId]);
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain(`Run ID: ${runId}`);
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
      "generate",
      "--style",
      "cartoon",
      "--input",
      "materials/source/original-photo.png",
      "--name",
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
    const unchangedRecord = await readJsonFile<ApprovalRecord>(
      join(approvedDir, "approval.json"),
    );
    expect(unchangedRecord.note).toBe("first approval note");

    const failed = await runCliInProject(
      root,
      [
        "generate",
        "--style",
        "ghibli",
        "--input",
        "materials/source/original-photo.png",
        "--name",
        "approval-failure",
      ],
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
