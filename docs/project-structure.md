# Project Structure / 项目结构

```text
flux-image-workflow/
  package.json
  bun.lock
  tsconfig.json
  README.md
  AGENTS.md
  .gitignore
  src/
    cli.ts
    commands/
      doctor.ts
      generate.ts
      batch.ts
      approve.ts
      replay.ts
      run-show.ts
    lib/
      config.ts
      prompt.ts
      mflux.ts
      manifest.ts
      assets.ts
      hash.ts
  presets/
    defaults.json
    models/
      flux2-klein-4b-q4.json
    styles/
      cartoon.json
      ghibli.json
      cel-shaded.json
  characters/
    README.md
  inputs/
    README.md
  materials/
    README.md
    source/
    references/
    results/
  runs/
    .gitkeep
  jobs/
    example.json
  outputs/
    approved/
      .gitkeep
  tests/
    fixtures/
      sample-input.svg
    prompt.test.ts
    manifest.test.ts
    cli.test.ts
  docs/
    workflow.md
    project-structure.md
```

## Runtime and private directories

- `models/`: ignored local model directories. The default preset resolves `models/flux2-klein-4b-q4/` to an absolute path. No model weights are committed.
- `materials/source/`: private original photographs used as inputs.
- `materials/references/`: private style and character references.
- `materials/results/`: local generated comparisons.
- `materials/images/`: optional legacy private image bucket.
- `inputs/` and `characters/`: legacy private input locations, ignored except their READMEs.
- `runs/`: ignored generated run directories and batch summary files.
- `outputs/approved/`: ignored local approval snapshots.

## Source responsibilities

- `src/cli.ts`: command dispatch and user-facing help.
- `src/commands/doctor.ts`: read-only local prerequisite checks.
- `src/commands/generate.ts`: option parsing, preflight, command preparation, MFLUX execution, and run writing.
- `src/commands/batch.ts`: batch preflight, sequential execution, and summary output.
- `src/commands/replay.ts`: manifest-only reconstruction into a fresh run directory.
- `src/commands/run-show.ts`: read-only saved manifest display.
- `src/commands/approve.ts`: integrity-checked local approval snapshots.
- `src/lib/config.ts`: project root, preset loading/validation, local model resolution, and command context.
- `src/lib/mflux.ts`: executable resolution, exact argv construction, filtered environment, and direct process execution.
- `src/lib/prompt.ts`: deterministic style prompt composition.
- `src/lib/assets.ts`: slug/run ID validation, run allocation, output containment, and metadata sidecar capture.
- `src/lib/hash.ts`: streaming file SHA-256 and text SHA-256.
- `src/lib/manifest.ts`: manifest and artifact interfaces plus JSON read/write helpers.

## Run artifacts

Every real run contains:

- `request.json`: resolved style, model, input, output, prompt, and effective options.
- `command.json`: executable, exact argv, filtered environment, cwd, output argument, and replay origin.
- `prompt.txt`: exact prompt sent to MFLUX.
- `hashes.json`: input and prompt SHA-256 values.
- `run.log`: captured process output or startup error.
- `artifact.json`: execution result, timing, output hash, MFLUX version, model/style identity, and errors.
- `mflux.metadata.json`: captured MFLUX metadata sidecar when found.

The prompt and model/style files can change later; replay still uses the saved argv and manifest values from the original run.
