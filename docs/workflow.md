# Workflow Guide / 工作流说明

## 1. Diagnose local prerequisites

Run `bun run cli doctor`. The command is read-only. It reports Bun, the resolved MFLUX executable, whether that executable can run, the resolved model preset and local model directory, available disk space, and total system memory.

Expected local model location:

```text
models/flux2-klein-4b-q4/
```

Use `FLUX_WORKFLOW_MODEL_DIR` to point to another existing directory. The CLI resolves the model directory to an absolute path and passes it to MFLUX with `--model`.

Use `FLUX_WORKFLOW_MFLUX_BIN` when MFLUX lives in an isolated Python virtual environment instead of `PATH`.

## 2. Preview the exact command

Use `--dry-run` before running inference:

```bash
bun run cli generate --style cartoon --input materials/source/original-photo.png --name cartoon-test --dry-run
```

The dry run resolves the style, model preset, defaults, input path, local model path, filtered environment, and deterministic argv. It writes no run directory and does not execute MFLUX. The argv line is a JSON array, not a shell-composed command.

The default argument order is:

```text
--model <absolute-local-model-dir>
--base-model flux2-klein-4b
--image-paths <absolute-input-path>
--prompt <composed-prompt>
--width 1024 --height 1344
--steps 4 --guidance 1.0 --seed 42
--low-ram --make-conf
--output output.png
```

CLI overrides replace defaults only for the current invocation. Preset and defaults files are never mutated.

## 3. Run generation

```bash
bun run cli generate --style ghibli --input materials/source/original-photo.png --name ghibli-test
```

Before MFLUX starts, the CLI creates a unique run directory and writes `request.json`, `command.json`, `prompt.txt`, and `hashes.json`. MFLUX receives the executable and argv as separate process arguments without a shell.

After MFLUX exits, stdout and stderr are written to `run.log`. On success the CLI verifies `output.png`, hashes it, captures a metadata sidecar as `mflux.metadata.json`, probes the MFLUX version when possible, and writes `artifact.json`.

If MFLUX cannot start, exits non-zero, or completes without the expected output, `artifact.json` records `status: "failed"` and the error list. Existing manifests, logs, and partial outputs remain available and the command exits non-zero.

## 4. Inspect runs

```bash
bun run cli run show <run-id>
```

`run show` reads only saved manifests under `runs/<run-id>/`. It prints status, timestamps, model and style identities, seed, dimensions, prompt, recorded input/output paths, output SHA-256, replay origin, MFLUX version, and errors. It does not require the original input image to still exist.

## 5. Replay without current presets

```bash
bun run cli replay <run-id> --dry-run
bun run cli replay <run-id>
```

Replay reads `command.json` and `request.json` from the original run. It does not reload style, model, or default presets. The original executable, argv array, filtered environment, model/style identities, prompt, and hashes are preserved in a new run directory with `replayedFrom` set to the source run ID.

The stored `--output` argument is run-local (`output.png`). Replay keeps the exact saved argv but changes cwd to the newly allocated run directory. This prevents overwriting the original run while preserving exact argument values. A manifest with an absolute or escaping output argument is rejected.

## 6. Batch sequentially

`jobs/example.json` demonstrates the accepted schema. A batch file may also be a JSON array of generate job objects.

```bash
bun run cli batch jobs/example.json
```

All job shapes are parsed and preflighted before any generation starts. Valid jobs then execute sequentially. A failed preflight or failed MFLUX run does not stop subsequent valid jobs. The final summary is written to `runs/<timestamp>-batch-<suffix>.json`, including each job's status, run ID, run directory, timing, and error. The batch exits non-zero if any job fails.

Downstream jobs do not consume outputs from earlier jobs in this MVP; each job uses the same generate options and input paths.

## 7. Approve successful output

```bash
bun run cli approve <run-id> --note "keep for comparison"
```

Approval requires `artifact.json` with `status: "succeeded"`, a recorded output, and an existing file whose size and SHA-256 still match the artifact. The CLI copies the output and an exact `artifact.json` snapshot into `outputs/approved/<run-id>/`, plus `approval.json` with the timestamp and optional note. Re-approving the same run fails rather than overwrite the directory.

## Reproducibility boundaries

- The CLI never downloads model files and never trains LoRA.
- Model weights and private images are ignored by Git.
- `command.json` records only relevant filtered preset environment entries, not the full process environment, so credentials and unrelated variables are not persisted.
- Runtime infrastructure variables such as `PATH` remain inherited from the invoking process; persistent MFLUX-related settings are stored in the command manifest.
- MFLUX version discovery is best effort and has a bounded timeout. A missing version probe does not discard a successful image run.
