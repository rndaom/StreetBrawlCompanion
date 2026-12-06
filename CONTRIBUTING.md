# Contributing

Contributions to **Deadlock Street Brawl Companion** are welcome.

## Prerequisites

- **Node.js 22.15+** (CI runs on Node 24)
- **shellcheck** (for validating `scripts/sbc-launch.sh`)
- **Local Deadlock install** (only required for full VPK packaging via `npm run mod:build` / `npm run mod:install`)

## Development Workflow

```bash
npm ci
npm run typecheck
npm test
shellcheck scripts/sbc-launch.sh
node scripts/build-mod.mjs --skeleton /tmp/sbc-skel.json
```

If you have Deadlock installed locally, you can build and test-install the VPK pack with:

```bash
npm run mod:install
```

## Guidelines

- **No proprietary Valve files or assets:** Never commit extracted `.vpk`, `.vxml_c`, `.vcss_c`, `.vjs_c`, or game binary assets. `scripts/build-mod.mjs` patches stock layouts directly from the user's local `pak01_dir.vpk` at build time.
- **CompLock HUD++ compatibility:** Avoid overriding Panorama files shipped by lower-numbered addons (`pak01`–`pak07`). `npm run mod:install` enforces a collision check automatically.
- **Read-only in-game behavior:** Mod scripts only inspect Panorama UI state and render guidance overlays; never automate inputs or transmit match telemetry.
- **Tests:** Add or update Vitest coverage in `tests/` for scoring, catalog, packager, or launcher updater changes.
- **Pull requests:** Keep changes focused on one concern and include verification notes in the PR description.
