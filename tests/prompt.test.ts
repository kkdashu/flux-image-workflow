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
import { composeGenerationPrompt, composePrompt } from "../src/lib/prompt.ts";
import { REPO_ROOT } from "./helpers.ts";

const GHIBLI_PROMPT =
  "Luminous hand-painted animated-film visual style inspired by classic Japanese feature animation, combining clean 2D cel-animation subjects with fine warm ink outlines and richly detailed opaque gouache environments, radiant cumulus clouds, sunlit natural greens, clear cool shadows, a vibrant jewel-like palette, transparent color, lively contrast, and a warm nostalgic atmosphere.";

describe("prompt and style resolution", () => {
  test("style presets contain visual style only and no bound story content", () => {
    const styles = listStylePresets(REPO_ROOT);
    const ids = styles.map((record) => record.preset.id);
    expect(ids).toContain("cartoon");
    expect(ids).toContain("ghibli");
    expect(ids).toContain("cel-shaded");

    const ghibli = loadStylePreset(REPO_ROOT, "ghibli").preset;
    expect(ghibli.prompt).toBe(GHIBLI_PROMPT);
    expect(ghibli.prompt).not.toContain("two children");
    expect(ghibli.prompt).not.toContain("sugarcane");
    expect(ghibli.prompt).not.toContain("winter jackets");

    for (const record of styles) {
      expect(record.preset.prompt).not.toMatch(/original photograph|two children|sugarcane|winter jacket/i);
    }

    expect(composePrompt(ghibli)).toBe(GHIBLI_PROMPT);
    expect(composePrompt(ghibli, "  Keep the same hand placement.  ")).toBe(
      `${GHIBLI_PROMPT}\n\nAdditional instruction: Keep the same hand placement.`,
    );
    expect(composePrompt(ghibli, "   ")).toBe(GHIBLI_PROMPT);

    const cartoon = loadStylePreset(REPO_ROOT, "cartoon").preset;
    expect(cartoon.prompt).toContain("Bold-outline");
    expect(cartoon.prompt).toContain("flat solid colors");
  });

  test("composes content, identity, style, and the edit consistency constraint separately", () => {
    const style = loadStylePreset(REPO_ROOT, "ghibli").preset;
    const prompt = composeGenerationPrompt({
      style,
      mode: "edit",
      identityPrompt: "A silver-haired adult with round glasses.",
      fields: {
        prompt: "A traveler",
        scene: "a rainy train platform",
        action: "holding a lantern",
        emotion: "calm and alert",
        camera: "medium shot, eye level",
        instruction: "Keep the lantern in the right hand.",
      },
    });

    expect(prompt).toContain("Subject: A traveler");
    expect(prompt).toContain("Character identity: A silver-haired adult with round glasses.");
    expect(prompt).toContain("Scene: a rainy train platform");
    expect(prompt).toContain("Action: holding a lantern");
    expect(prompt).toContain("Emotion: calm and alert");
    expect(prompt).toContain("Camera: medium shot, eye level");
    expect(prompt).toContain("Additional instruction: Keep the lantern in the right hand.");
    expect(prompt).toContain(`Visual style: ${GHIBLI_PROMPT}`);
    expect(prompt).toContain("Preserve the original subject, pose, composition, and key objects");

    const textPrompt = composeGenerationPrompt({
      style,
      mode: "text",
      fields: {
        prompt: "A lighthouse at dawn",
        scene: null,
        action: null,
        emotion: null,
        camera: null,
        instruction: null,
      },
    });
    expect(textPrompt).toContain("Subject: A lighthouse at dawn");
    expect(textPrompt).not.toContain("Edit consistency:");
  });

  test("fails clearly for an unknown style", () => {
    expect(() => loadStylePreset(REPO_ROOT, "not-a-style")).toThrow(CliError);
    expect(() => loadStylePreset(REPO_ROOT, "not-a-style")).toThrow(
      /Unknown style "not-a-style".*cartoon.*ghibli/,
    );
  });
});

describe("deterministic MFLUX command construction", () => {
  test("uses the tested edit-mode option order, local model path, dimensions, seed, and flags", () => {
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
  });

  test("builds text, multi-reference, quantized, and LoRA arguments without a shell", () => {
    const argv = buildMfluxArgv({
      modelPath: "/local/model",
      baseModel: "flux2-klein-4b",
      mode: "edit",
      inputPaths: ["/input/one.png", "/input/two.png"],
      prompt: "multi reference edit",
      width: 1344,
      height: 1024,
      steps: 5,
      guidance: 1.25,
      seed: 7,
      lowRam: true,
      makeConf: true,
      outputFilename: "custom.png",
      quantize: 4,
      lora: [{ path: "/local/style.safetensors", scale: 0.7 }],
    });
    expect(argv.slice(argv.indexOf("--image-paths"), argv.indexOf("--prompt"))).toEqual([
      "--image-paths",
      "/input/one.png",
      "/input/two.png",
    ]);
    expect(argv.slice(argv.indexOf("--quantize"), argv.indexOf("--quantize") + 2)).toEqual([
      "--quantize",
      "4",
    ]);
    expect(argv.slice(argv.indexOf("--lora"), argv.indexOf("--lora") + 3)).toEqual([
      "--lora",
      "/local/style.safetensors",
      "0.7",
    ]);

    const textArgv = buildMfluxArgv({
      modelPath: "/local/model",
      baseModel: "flux2-klein-4b",
      mode: "text",
      prompt: "text only",
      width: 1024,
      height: 1024,
      steps: 4,
      guidance: 1,
      seed: 42,
      lowRam: true,
      makeConf: true,
      outputFilename: "output.png",
    });
    expect(textArgv).not.toContain("--image-paths");
    expect(textArgv.slice(0, 6)).toEqual([
      "--model",
      "/local/model",
      "--base-model",
      "flux2-klein-4b",
      "--prompt",
      "text only",
    ]);
  });

  test("supports mode-specific executable overrides and legacy common fallback", () => {
    const model = loadModelPreset(REPO_ROOT).preset;
    const env = cleanEnvironment({
      FLUX_WORKFLOW_MFLUX_BIN: "/legacy/mflux",
      FLUX_WORKFLOW_MFLUX_TEXT_BIN: "/text/mflux-generate-flux2",
      FLUX_WORKFLOW_MFLUX_EDIT_BIN: "/edit/mflux-generate-flux2-edit",
    });
    expect(resolveMfluxExecutable(model, env, REPO_ROOT, "text")).toMatchObject({
      configured: "/text/mflux-generate-flux2",
      candidate: "/text/mflux-generate-flux2",
      source: "environment",
    });
    expect(resolveMfluxExecutable(model, env, REPO_ROOT, "edit")).toMatchObject({
      configured: "/edit/mflux-generate-flux2-edit",
      candidate: "/edit/mflux-generate-flux2-edit",
      source: "environment",
    });

    const legacy = cleanEnvironment({ FLUX_WORKFLOW_MFLUX_BIN: "/legacy/mflux" });
    expect(resolveMfluxExecutable(model, legacy, REPO_ROOT, "text").configured).toBe("/legacy/mflux");
    expect(resolveMfluxExecutable(model, legacy, REPO_ROOT, "edit").configured).toBe("/legacy/mflux");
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
  delete env.FLUX_WORKFLOW_MFLUX_TEXT_BIN;
  delete env.FLUX_WORKFLOW_MFLUX_EDIT_BIN;
  delete env.FLUX_WORKFLOW_DISABLE_PRESET_ENV;
  delete env.HF_ENDPOINT;
  return { ...env, ...extra };
}
