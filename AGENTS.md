# AGENTS.md

This repository is a local, reproducible Bun CLI around MFLUX and the distilled FLUX.2 Klein 4B Q4 image-edit model.

## Working rules

- Use Bun and the scripts in `package.json`: `bun run cli`, `bun test`, and `bun run typecheck`.
- Keep MFLUX invocation argument-array based; never pass user values through a shell.
- Treat files in `runs/`, `outputs/approved/`, `models/`, and `materials/` as private local state. Do not force-add them.
- Never commit model weights, personal photographs, generated images, secrets, or machine-specific absolute paths.
- Keep presets under `presets/` as the source of configurable prompts and model settings. Current preset edits must not affect replay of an existing run.
- Preserve existing run artifacts on failure and never overwrite an existing run or approval directory.
- Run `bun test`, `bun run typecheck`, and at least one `--dry-run` command after behavior changes.
