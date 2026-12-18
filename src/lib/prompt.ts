import type { StylePreset } from "./config.ts";

export interface PromptFields {
  prompt: string | null;
  scene: string | null;
  action: string | null;
  emotion: string | null;
  camera: string | null;
  instruction: string | null;
}

export interface ComposeGenerationPromptInput {
  style: StylePreset;
  mode: "text" | "edit";
  fields: PromptFields;
  identityPrompt?: string | null;
}

const EDIT_CONSISTENCY_PROMPT =
  "Edit consistency: Preserve the original subject, pose, composition, and key objects from the supplied input image or images. Do not add unrelated people or objects.";

export function composeGenerationPrompt(input: ComposeGenerationPromptInput): string {
  const blocks: string[] = [];
  const prompt = normalize(input.fields.prompt);
  const identityPrompt = normalize(input.identityPrompt);
  const scene = normalize(input.fields.scene);
  const action = normalize(input.fields.action);
  const emotion = normalize(input.fields.emotion);
  const camera = normalize(input.fields.camera);
  const instruction = normalize(input.fields.instruction);

  if (prompt) {
    blocks.push(`Subject: ${prompt}`);
  }
  if (identityPrompt) {
    blocks.push(`Character identity: ${identityPrompt}`);
  }

  const fieldLines = [
    scene ? `Scene: ${scene}` : null,
    action ? `Action: ${action}` : null,
    emotion ? `Emotion: ${emotion}` : null,
    camera ? `Camera: ${camera}` : null,
  ].filter((line): line is string => line !== null);
  if (fieldLines.length > 0) {
    blocks.push(fieldLines.join("\n"));
  }
  if (instruction) {
    blocks.push(`Additional instruction: ${instruction}`);
  }

  blocks.push(`Visual style: ${input.style.prompt.trim()}`);
  if (input.mode === "edit") {
    blocks.push(EDIT_CONSISTENCY_PROMPT);
  }
  return blocks.join("\n\n");
}

export function composePrompt(style: StylePreset, instruction?: string): string {
  const basePrompt = style.prompt.trim();
  const normalizedInstruction = instruction?.trim();
  if (!normalizedInstruction) {
    return basePrompt;
  }
  return `${basePrompt}\n\nAdditional instruction: ${normalizedInstruction}`;
}

function normalize(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}
