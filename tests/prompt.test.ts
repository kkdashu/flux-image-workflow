import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  CliError,
  createContext,
  listStylePresets,
  loadDefaults,
  loadModelPreset,
  loadStylePreset,
  resolveModelDirectory,
} from "../src/lib/config.ts";
import {
  buildFilteredEnvironment,
  buildMfluxArgv,
  resolveMfluxExecutable,
} from "../src/lib/mflux.ts";
import { composePrompt } from "../src/lib/prompt.ts";
import { REPO_ROOT } from "./helpers.ts";

const GHIBLI_PROMPT =
  "Redraw this entire photograph as a luminous hand-painted Studio Ghibli-inspired animated film frame set on a bright clear summer afternoon. Draw the two children as crisp clean 2D cel-animation characters with fine warm dark-brown ink outlines, simple rounded faces, large clear expressive eyes, warm peach skin and clean flat character colors, clearly separated from the painted background. Preserve that they are the same two children, their poses, hand placement, winter jackets and the metal sugarcane press. Repaint the background in rich opaque gouache with vivid emerald and sunlit yellow-green grass, deep cobalt-blue sky, towering luminous white cumulus clouds, golden sunlight, crisp cool blue-green cast shadows, dense layered foliage, a weathered wooden fence and a nostalgic Japanese rural landscape. Use a vibrant, saturated, luminous palette of jewel greens, clear blue, warm cream highlights, rich browns and a vivid vermilion-red jacket. Strong bright sunlight and deep clear shadows, clear transparent color, lively contrast, richly detailed painterly background layered behind clean cel-animated characters. Keep the original vertical 3:4 composition and spatial relationships. Detailed classic feature-animation production still, warm nostalgic summer atmosphere, no typography.";

describe("prompt and style resolution", () => {
  test("lists primary styles and preserves the exact Ghibli prompt", () => {
    const styles = listStylePresets(REPO_ROOT);
    const ids = styles.map((record) => record.preset.id);
    expect(ids).toContain("cartoon");
    expect(ids).toContain("ghibli");
    expect(ids).toContain("cel-shaded");

    const ghibli = loadStylePreset(REPO_ROOT, "ghibli").preset;
    expect(ghibli.prompt).toBe(GHIBLI_PROMPT);
    expect(composePrompt(ghibli)).toBe(GHIBLI_PROMPT);
    expect(composePrompt(ghibli, "  Keep the same hand placement.  ")).toBe(
      `${GHIBLI_PROMPT}\n\nAdditional instruction: Keep the same hand placement.`,
    );
    expect(composePrompt(ghibli, "   ")).toBe(GHIBLI_PROMPT);

    const cartoon = loadStylePreset(REPO_ROOT, "cartoon").preset;
    expect(cartoon.prompt).toContain("bold-outline");
    expect(cartoon.prompt).toContain("flat-color");
    expect(cartoon.prompt).toContain("simplified color blocks");
  });

  test("fails clearly for an unknown style", () => {
    expect(() => loadStylePreset(REPO_ROOT, "not-a-style")).toThrow(CliError);
    expect(() => loadStylePreset(REPO_ROOT, "not-a-style")).toThrow(
      /Unknown style "not-a-style".*cartoon.*ghibli/,
    );
  });
});

describe("deterministic MFLUX command construction", () => {
  test("uses the tested option order, local model path, dimensions, seed, and flags", () => {
    const env = cleanEnvironment();
    const context = createContext({ projectRoot: REPO_ROOT, cwd: REPO_ROOT, env });
    const defaults = loadDefaults(REPO_ROOT);
    const model = loadModelPreset(REPO_ROOT);
    const modelDirectory = resolveModelDirectory(model.preset, context);
    const expectedModelPath = join(REPO_ROOT, "models", "flux2-klein-4b-q4");
    expect(modelDirectory.resolvedPath).toBe(expectedModelPath);
    expect(modelDirectory.source).toBe("preset");

    const inputPath = join(REPO_ROOT, "tests", "fixtures", "sample-input.svg");
    const argv = buildMfluxArgv({
      modelPath: modelDirectory.resolvedPath,
      baseModel: model.preset.baseModel,
      inputPath,
      prompt: "deterministic prompt",
      width: defaults.width,
      height: defaults.height,
      steps: model.preset.steps,
      guidance: model.preset.guidance,
      seed: defaults.seed,
      lowRam: model.preset.lowRam,
      makeConf: model.preset.makeConf,
      outputFilename: defaults.outputFilename,
    });

    expect(argv).toEqual([
      "--model",
      expectedModelPath,
      "--base-model",
      "flux2-klein-4b",
      "--image-paths",
      inputPath,
      "--prompt",
      "deterministic prompt",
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

    const repeat = buildMfluxArgv({
      modelPath: modelDirectory.resolvedPath,
      baseModel: model.preset.baseModel,
      inputPath,
      prompt: "deterministic prompt",
      width: defaults.width,
      height: defaults.height,
      steps: model.preset.steps,
      guidance: model.preset.guidance,
      seed: defaults.seed,
      lowRam: model.preset.lowRam,
      makeConf: model.preset.makeConf,
      outputFilename: defaults.outputFilename,
    });
    expect(repeat).toEqual(argv);
  });

  test("supports local model directory and executable environment overrides", () => {
    const env = cleanEnvironment({
      FLUX_WORKFLOW_MODEL_DIR: "relative-models/flux-local",
      FLUX_WORKFLOW_MFLUX_BIN: "/opt/mflux/bin/mflux-generate-flux2-edit",
    });
    const context = createContext({ projectRoot: REPO_ROOT, cwd: REPO_ROOT, env });
    const model = loadModelPreset(REPO_ROOT);
    const modelDirectory = resolveModelDirectory(model.preset, context);
    expect(modelDirectory.source).toBe("environment");
    expect(modelDirectory.resolvedPath).toBe(join(REPO_ROOT, "relative-models", "flux-local"));

    const executable = resolveMfluxExecutable(model.preset, env, REPO_ROOT);
    expect(executable.source).toBe("environment");
    expect(executable.candidate).toBe("/opt/mflux/bin/mflux-generate-flux2-edit");
    expect(executable.runnable).toBe(false);
  });

  test("filters only preset environment variables and honors override and disable settings", () => {
    const model = loadModelPreset(REPO_ROOT).preset;
    const defaultFiltered = buildFilteredEnvironment(model, {});
    expect(defaultFiltered).toEqual({
      set: { HF_ENDPOINT: "https://hf-mirror.com" },
      unset: [],
    });

    const overridden = buildFilteredEnvironment(model, {
      HF_ENDPOINT: "https://example.invalid/mirror",
      SECRET_TOKEN: "not-recorded",
    });
    expect(overridden.set).toEqual({ HF_ENDPOINT: "https://example.invalid/mirror" });
    expect(JSON.stringify(overridden)).not.toContain("SECRET_TOKEN");
    expect(JSON.stringify(overridden)).not.toContain("not-recorded");

    const disabled = buildFilteredEnvironment(model, {
      FLUX_WORKFLOW_DISABLE_PRESET_ENV: "1",
    });
    expect(disabled).toEqual({ set: {}, unset: ["HF_ENDPOINT"] });
  });
});

function cleanEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.FLUX_WORKFLOW_MODEL_DIR;
  delete env.FLUX_WORKFLOW_MFLUX_BIN;
  delete env.FLUX_WORKFLOW_DISABLE_PRESET_ENV;
  delete env.HF_ENDPOINT;
  return { ...env, ...extra };
}
