#!/usr/bin/env bun
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

const argv = process.argv.slice(2);

if (argv.length === 1 && argv[0] === "--version") {
  process.stdout.write("fake-mflux 1.2.3\n");
  process.exit(0);
}

const invocationLog = process.env.FAKE_MFLUX_INVOCATION_LOG;
if (invocationLog) {
  appendFileSync(
    invocationLog,
    `${JSON.stringify({ argv, cwd: process.cwd() })}\n`,
    "utf8",
  );
}

const outputFlagIndex = argv.indexOf("--output");
const outputArgument = outputFlagIndex >= 0 ? argv[outputFlagIndex + 1] : undefined;
if (!outputArgument) {
  process.stderr.write("fake-mflux: missing --output\n");
  process.exit(2);
}

const outputPath = resolve(process.cwd(), outputArgument);
mkdirSync(dirname(outputPath), { recursive: true });
const inputFlagIndex = argv.indexOf("--image-paths");
const inputArgument = inputFlagIndex >= 0 ? (argv[inputFlagIndex + 1] ?? "") : "";
const simulatedFailure =
  process.env.FAKE_MFLUX_FAIL === "1" || inputArgument.includes("runtime-fail");

if (simulatedFailure) {
  writeFileSync(outputPath, "partial-fake-output\n", "utf8");
  process.stdout.write("fake-mflux: generation started\n");
  process.stderr.write("fake-mflux: simulated MFLUX failure\n");
  process.exitCode = 23;
} else if (process.env.FAKE_MFLUX_NO_OUTPUT === "1") {
  process.stdout.write("fake-mflux: completed without writing output\n");
} else {
  const modelFlagIndex = argv.indexOf("--model");
  const modelPath = modelFlagIndex >= 0 ? (argv[modelFlagIndex + 1] ?? "") : "";
  writeFileSync(outputPath, `fake-image:${modelPath}:${argv.join("|")}\n`, "utf8");

  const extension = extname(outputPath);
  const outputName = basename(outputPath);
  const outputStem = extension ? outputName.slice(0, -extension.length) : outputName;
  const metadataPath = join(dirname(outputPath), `${outputStem}.metadata.json`);
  writeFileSync(
    metadataPath,
    `${JSON.stringify({ generator: "fake-mflux", cwd: process.cwd(), argv }, null, 2)}\n`,
    "utf8",
  );

  process.stdout.write("fake-mflux: generation complete\n");
  process.stderr.write("fake-mflux: diagnostic line\n");
}
