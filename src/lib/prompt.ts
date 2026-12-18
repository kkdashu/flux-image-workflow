import type { StylePreset } from "./config.ts";

export function composePrompt(style: StylePreset, instruction?: string): string {
  const basePrompt = style.prompt.trim();
  const normalizedInstruction = instruction?.trim();
  if (!normalizedInstruction) {
    return basePrompt;
  }
  return `${basePrompt}\n\nAdditional instruction: ${normalizedInstruction}`;
}
