# Deadlock Street Brawl Companion

An in-game Panorama mod for Deadlock's Street Brawl mode (TypeScript + esbuild + Node.js VPK/KV3 packager). See `README.md` and `NOTES.md`.

## Commands
- `npm run typecheck` — TypeScript check
- `npm test` — Vitest suite
- `npm run mod:build` — bundle scripts and pack `mod/dist/street_brawl_companion_dir.vpk`
- `npm run mod:install` — build and install into Deadlock's `game/citadel/addons/`
- `npm run data:refresh` — refresh game catalog & Street Brawl statistics for a new Deadlock client

## Cleanup
- **Disposable build output (gitignored):** `node_modules/`, `mod/dist/`, `coverage/`. Rebuild with `npm ci` and `npm run mod:build`.
- **Local evidence (keep):** `evidence/`, `research/`, `optimization/`, and `data/` hold historical captures and pinned patch archives. Do not delete them as cleanup.
- **Installed mod:** `npm run mod:install` writes `pakNN_dir.vpk` under `<Deadlock>/game/citadel/addons/`. Delete that file to remove the mod. Never override a layout owned by CompLock HUD++ (`pak01_dir.vpk`).
- **Temp files:** screenshots, scratch scripts, and test captures go in the session scratchpad, never the repo root.
- **Log what you leave:** the local, git-excluded `CLEANUP.md` at the repo root tracks leftovers and pending items. Read it when you start and offer to clear items that are due.
