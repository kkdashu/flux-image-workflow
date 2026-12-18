# Local Materials

This directory keeps private working imagery outside Git.

- `materials/source/`: original photographs used as CLI inputs.
- `materials/references/`: style, character, or visual reference images.
- `materials/results/`: locally generated test images.
- `materials/images/`: optional legacy image bucket, also ignored.

Only this README is tracked. All other material files and subdirectories, including PNG, JPEG, WebP, HEIC, TIFF, and BMP images, are ignored. Never commit personal images or model files.

Example:

```bash
bun run cli generate --style ghibli --input materials/source/original-photo.png --name ghibli-test
```
