import { join } from "node:path";
import { CliError, type CommandContext } from "../lib/config.ts";
import { pathExists, resolveRunDirectory } from "../lib/assets.ts";
import {
  readManifest,
  type RunArtifact,
  type RunRequest,
} from "../lib/manifest.ts";

export async function runShowCommand(
  args: string[],
  context: CommandContext,
): Promise<number> {
  if (args.length === 0) {
    throw new CliError("Usage: bun run cli run show <run-id>");
  }
  if (args.length > 1) {
    throw new CliError(`Unexpected argument for run show: ${args[1]}`);
  }

  const runId = args[0];
  if (!runId || runId.startsWith("-")) {
    throw new CliError("Usage: bun run cli run show <run-id>");
  }

  const runDir = await resolveRunDirectory(context.projectRoot, runId);
  const request = await readManifest<RunRequest>(
    join(runDir, "request.json"),
    "request manifest",
  );

  const artifactPath = join(runDir, "artifact.json");
  let artifact: RunArtifact | null = null;
  if (await pathExists(artifactPath)) {
    artifact = await readManifest<RunArtifact>(artifactPath, "artifact manifest");
  }

  const status = artifact?.status ?? "incomplete";
  const startedAt = artifact?.startedAt ?? request.createdAt;
  const endedAt = artifact?.endedAt ?? "(not finished)";
  const duration =
    artifact?.durationMs !== undefined ? `${artifact.durationMs} ms` : "(unknown)";
  const outputPath = artifact?.output
    ? join(runDir, artifact.output.path)
    : artifact
      ? "(none)"
      : "(pending)";
  const outputHash = artifact?.output?.sha256 ?? "(none)";

  context.stdout(`Run ID: ${request.runId}\n`);
  context.stdout(`Run directory: ${runDir}\n`);
  context.stdout(`Status: ${status}\n`);
  context.stdout(`Started: ${startedAt}\n`);
  context.stdout(`Ended: ${endedAt}\n`);
  context.stdout(`Duration: ${duration}\n`);
  context.stdout(`Model: ${request.model.id} (${request.model.baseModel})\n`);
  context.stdout(`Model path: ${request.model.resolvedModelPath}\n`);
  context.stdout(`Style: ${request.style.id}\n`);
  context.stdout(`Seed: ${request.options.seed}\n`);
  context.stdout(`Dimensions: ${request.options.width}x${request.options.height}\n`);
  context.stdout(`Prompt:\n${request.prompt}\n`);
  context.stdout(`Input: ${request.input.path}\n`);
  context.stdout(`Output: ${outputPath}\n`);
  context.stdout(`Output SHA-256: ${outputHash}\n`);
  if (request.replayedFrom) {
    context.stdout(`Replayed from: ${request.replayedFrom}\n`);
  }
  if (artifact?.mfluxVersion) {
    context.stdout(`MFLUX version: ${artifact.mfluxVersion}\n`);
  }
  if (artifact && artifact.errors.length > 0) {
    context.stdout(`Errors: ${artifact.errors.join("; ")}\n`);
  }

  return 0;
}
