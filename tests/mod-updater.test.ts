import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const vpkMod = await import(pathToFileURL(path.resolve(process.cwd(), 'scripts/lib/vpk.mjs')).href) as {
  vpkWrite(files: Record<string, Buffer>): Buffer;
};

const LAUNCHER = path.resolve(process.cwd(), 'scripts/sbc-launch.sh');

function makeModVpk(version: string, clientVersion: string, extraText = ''): Buffer {
  return vpkMod.vpkWrite({
    'addoninfo.txt': Buffer.from(
      `"AddonInfo"\n{\n    addontitle "Street Brawl Companion"\n    addonversion "${version}"\n    addonnote "street-brawl-companion-mod"\n    builtforclient "${clientVersion}"\n}\n`,
      'utf8',
    ),
    'panorama/scripts/marker.vjs_c': Buffer.from(`// sbc ${version} ${extraText}`, 'utf8'),
  });
}

function makeForeignVpk(note: string): Buffer {
  return vpkMod.vpkWrite({
    'addoninfo.txt': Buffer.from(`"AddonInfo"\n{\n    addontitle "Foreign"\n    addonnote "${note}"\n}\n`, 'utf8'),
  });
}

const STOCK_GAMEINFO_CRLF = [
  '"GameInfo"',
  '{',
  '\tFileSystem',
  '\t{',
  '\t\tSearchPaths',
  '\t\t{',
  '\t\t\tGame_UILanguage\t\tcitadel_*LANGUAGE*',
  '\t\t\tGame_LowViolence\tcitadel_lv',
  '\t\t\tGame\t\t\t\tcitadel',
  '\t\t\tGame\t\t\t\tcore',
  '\t\t}',
  '\t}',
  '}',
  '',
].join('\r\n');

const COMPLOCK_GAMEINFO = [
  '"GameInfo"',
  '{',
  '\tFileSystem',
  '\t{',
  '\t\tSearchPaths',
  '\t\t{',
  '\t\t\tMod\t\t\t\tcitadel',
  '\t\t\tWrite\t\t\t\tcitadel',
  '\t\t\tGame\t\t\t\tcitadel/addons',
  '\t\t\tGame\t\t\t\tcitadel',
  '\t\t}',
  '\t}',
  '}',
  '',
].join('\n');

describe('Steam launch auto-updater (scripts/sbc-launch.sh)', () => {
  let server: http.Server;
  let baseUrl = '';
  let servedManifest: Record<string, unknown> = {};
  let servedVpk: Buffer = Buffer.alloc(0);
  let vpkStatus = 200;
  let manifestStatus = 200;
  let downloadCount = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const reqPath = (req.url ?? '/').split('?')[0];
      if (reqPath === '/version.json') {
        if (manifestStatus !== 200) {
          res.writeHead(manifestStatus);
          res.end('error');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(servedManifest));
        return;
      }
      if (reqPath === '/street_brawl_companion_dir.vpk') {
        downloadCount++;
        if (vpkStatus !== 200) {
          res.writeHead(vpkStatus);
          res.end('fail');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(servedVpk);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>(resolve => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  function makeFakeGame(opts?: { gameinfo?: string }) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-updater-test-'));
    const citadel = path.join(root, 'game', 'citadel');
    const addons = path.join(citadel, 'addons');
    const state = path.join(root, 'state');
    fs.mkdirSync(addons, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(citadel, 'pak01_dir.vpk'), makeForeignVpk('stock'));
    fs.writeFileSync(path.join(citadel, 'gameinfo.gi'), opts?.gameinfo ?? COMPLOCK_GAMEINFO, 'utf8');
    return { root, citadel, addons, state };
  }

  function baseEnv(stateDir: string) {
    return {
      ...process.env,
      SBC_STATE_DIR: stateDir,
      SBC_NO_NOTIFY: '1',
      SBC_ALLOW_LOCALHOST: '1',
      SBC_ALLOW_SMALL_VPK: '1',
      SBC_CONNECT_TIMEOUT: '2',
      SBC_MANIFEST_TIMEOUT: '3',
      SBC_DOWNLOAD_TIMEOUT: '5',
    };
  }

  it('upgrades an outdated mod VPK atomically, keeps foreign paks untouched, repairs stock CRLF gameinfo.gi, and preserves wrapped command + Steam env', async () => {
    const game = makeFakeGame({ gameinfo: STOCK_GAMEINFO_CRLF });
    try {
      const foreign = makeForeignVpk('complock-hudpp');
      const oldMod = makeModVpk('0.9.0', '6894', 'old');
      const newMod = makeModVpk('0.9.1', '6895', 'new');
      const newSha = crypto.createHash('sha256').update(newMod).digest('hex');

      fs.writeFileSync(path.join(game.addons, 'pak01_dir.vpk'), foreign);
      fs.writeFileSync(path.join(game.addons, 'pak02_dir.vpk'), oldMod);

      servedVpk = newMod;
      vpkStatus = 200;
      manifestStatus = 200;
      downloadCount = 0;
      servedManifest = {
        version: '0.9.1',
        tag: 'v0.9.1',
        clientVersion: '6895',
        downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        sha256: newSha,
      };

      const markerOut = path.join(game.root, 'wrapped-cmd.json');
      const { stdout } = await execFileAsync(
        LAUNCHER,
        [
          '--game', game.root,
          '--manifest-url', `${baseUrl}/version.json`,
          '--',
          process.execPath, '-e',
          `require('fs').writeFileSync(${JSON.stringify(markerOut)}, JSON.stringify({ argv: process.argv.slice(1), ld: process.env.LD_PRELOAD, lib: process.env.LD_LIBRARY_PATH }))`,
          '--', '--game-arg', '-condebug',
        ],
        {
          env: {
            ...baseEnv(game.state),
            LD_PRELOAD: '/fake/gameoverlayrenderer.so',
            LD_LIBRARY_PATH: '/fake/steam/runtime',
          },
        },
      );
      expect(stdout).toBe('');

      expect(downloadCount).toBe(1);
      expect(fs.readFileSync(path.join(game.addons, 'pak01_dir.vpk')).equals(foreign)).toBe(true);
      expect(fs.readFileSync(path.join(game.addons, 'pak02_dir.vpk')).equals(newMod)).toBe(true);

      const repairedGi = fs.readFileSync(path.join(game.citadel, 'gameinfo.gi'), 'utf8');
      expect(repairedGi).toContain('\r\n');
      expect(repairedGi).toMatch(/Mod\s+citadel/);
      expect(repairedGi).toMatch(/Write\s+citadel/);
      expect(repairedGi).toMatch(/Game\s+citadel\/addons[\s\S]*Game\s+citadel/);

      const wrapped = JSON.parse(fs.readFileSync(markerOut, 'utf8')) as { argv: string[]; ld: string; lib: string };
      expect(wrapped.argv).toEqual(['--game-arg', '-condebug']);
      expect(wrapped.ld).toBe('/fake/gameoverlayrenderer.so');
      expect(wrapped.lib).toBe('/fake/steam/runtime');
    } finally {
      fs.rmSync(game.root, { recursive: true, force: true });
    }
  });

  it('skips download when already up to date and leaves configured gameinfo.gi byte-identical', async () => {
    const game = makeFakeGame({ gameinfo: COMPLOCK_GAMEINFO });
    try {
      const current = makeModVpk('0.9.1', '6895');
      fs.writeFileSync(path.join(game.addons, 'pak03_dir.vpk'), current);
      servedVpk = current;
      manifestStatus = 200;
      downloadCount = 0;
      servedManifest = {
        version: '0.9.1',
        clientVersion: '6895',
        downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        sha256: crypto.createHash('sha256').update(current).digest('hex'),
      };

      const { stdout } = await execFileAsync(
        LAUNCHER,
        ['--update-only', '--game', game.root, '--manifest-url', `${baseUrl}/version.json`],
        { env: baseEnv(game.state) },
      );
      expect(downloadCount).toBe(0);
      expect(stdout).toContain('Up to date');
      expect(fs.readFileSync(path.join(game.citadel, 'gameinfo.gi'), 'utf8')).toBe(COMPLOCK_GAMEINFO);
    } finally {
      fs.rmSync(game.root, { recursive: true, force: true });
    }
  });

  it('installs into the first free pakNN slot when mod VPK is missing', async () => {
    const game = makeFakeGame();
    try {
      fs.writeFileSync(path.join(game.addons, 'pak01_dir.vpk'), makeForeignVpk('complock-hudpp'));
      const fresh = makeModVpk('0.9.1', '6895');
      servedVpk = fresh;
      vpkStatus = 200;
      manifestStatus = 200;
      downloadCount = 0;
      servedManifest = {
        version: '0.9.1',
        clientVersion: '6895',
        downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        sha256: crypto.createHash('sha256').update(fresh).digest('hex'),
      };

      const { stdout } = await execFileAsync(
        LAUNCHER,
        ['--update-only', '--game', game.root, '--manifest-url', `${baseUrl}/version.json`],
        { env: baseEnv(game.state) },
      );
      expect(downloadCount).toBe(1);
      expect(stdout).toContain('Updated pak02_dir.vpk');
      expect(fs.readFileSync(path.join(game.addons, 'pak02_dir.vpk')).equals(fresh)).toBe(true);
    } finally {
      fs.rmSync(game.root, { recursive: true, force: true });
    }
  });

  it('keeps existing VPK intact and still launches game on bad SHA-256, corrupt magic, or offline server', async () => {
    const game = makeFakeGame();
    try {
      const oldMod = makeModVpk('0.9.0', '6894', 'keep');
      fs.writeFileSync(path.join(game.addons, 'pak02_dir.vpk'), oldMod);

      // 1. Bad SHA-256
      servedVpk = makeModVpk('0.9.1', '6895', 'tampered');
      vpkStatus = 200;
      manifestStatus = 200;
      servedManifest = {
        version: '0.9.1',
        clientVersion: '6895',
        downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        sha256: '0'.repeat(64),
      };
      const ran1 = path.join(game.root, 'ran1');
      await execFileAsync(
        LAUNCHER,
        ['--game', game.root, '--manifest-url', `${baseUrl}/version.json`, '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(ran1)}, 'ok')`],
        { env: baseEnv(game.state) },
      );
      expect(fs.existsSync(ran1)).toBe(true);
      expect(fs.readFileSync(path.join(game.addons, 'pak02_dir.vpk')).equals(oldMod)).toBe(true);

      // 2. Corrupt non-VPK bytes
      servedVpk = Buffer.from('not a real vpk payload at all '.repeat(4), 'utf8');
      servedManifest = {
        version: '0.9.1',
        clientVersion: '6895',
        downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        sha256: crypto.createHash('sha256').update(servedVpk).digest('hex'),
      };
      await execFileAsync(
        LAUNCHER,
        ['--update-only', '--game', game.root, '--manifest-url', `${baseUrl}/version.json`],
        { env: baseEnv(game.state) },
      );
      expect(fs.readFileSync(path.join(game.addons, 'pak02_dir.vpk')).equals(oldMod)).toBe(true);

      // 3. Offline / HTTP 500 manifest -> still launches cleanly
      manifestStatus = 500;
      const ran3 = path.join(game.root, 'ran3');
      await execFileAsync(
        LAUNCHER,
        ['--game', game.root, '--manifest-url', `${baseUrl}/version.json`, '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(ran3)}, 'ok')`],
        { env: baseEnv(game.state) },
      );
      expect(fs.existsSync(ran3)).toBe(true);
      expect(fs.readFileSync(path.join(game.addons, 'pak02_dir.vpk')).equals(oldMod)).toBe(true);
    } finally {
      fs.rmSync(game.root, { recursive: true, force: true });
    }
  });

  it('fails closed when manifest sha256 is missing, empty, or malformed and leaves no temp VPK behind', async () => {
    const game = makeFakeGame();
    try {
      const oldMod = makeModVpk('0.9.0', '6894', 'keep');
      const newMod = makeModVpk('0.9.1', '6895', 'valid-vpk-without-trust');
      const vpkPath = path.join(game.addons, 'pak02_dir.vpk');
      fs.writeFileSync(vpkPath, oldMod);

      servedVpk = newMod;
      vpkStatus = 200;
      manifestStatus = 200;

      const badShas: (string | undefined)[] = [
        undefined,
        '',
        'not-a-sha256',
        '0'.repeat(63),
        'g'.repeat(64),
        `${'0'.repeat(64)}extra`,
      ];

      for (let i = 0; i < badShas.length; i++) {
        const manifest: Record<string, unknown> = {
          version: '0.9.1',
          clientVersion: '6895',
          downloadUrl: `${baseUrl}/street_brawl_companion_dir.vpk`,
        };
        if (badShas[i] !== undefined) manifest.sha256 = badShas[i];
        servedManifest = manifest;

        const { stdout } = await execFileAsync(
          LAUNCHER,
          ['--update-only', '--game', game.root, '--manifest-url', `${baseUrl}/version.json`],
          { env: baseEnv(game.state) },
        );
        expect(stdout).toContain('Missing or invalid manifest SHA-256');
        expect(fs.readFileSync(vpkPath).equals(oldMod)).toBe(true);

        const ranMarker = path.join(game.root, `ran-bad-sha-${i}`);
        await execFileAsync(
          LAUNCHER,
          ['--game', game.root, '--manifest-url', `${baseUrl}/version.json`, '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(ranMarker)}, 'ok')`],
          { env: baseEnv(game.state) },
        );
        expect(fs.existsSync(ranMarker)).toBe(true);
        expect(fs.readFileSync(vpkPath).equals(oldMod)).toBe(true);

        const leftovers = fs.readdirSync(game.addons).filter(name => name.startsWith('.sbc-update.'));
        expect(leftovers).toEqual([]);
      }

      const logText = fs.readFileSync(path.join(game.state, 'updater.log'), 'utf8');
      expect(logText).toContain('Missing or invalid manifest SHA-256');
    } finally {
      fs.rmSync(game.root, { recursive: true, force: true });
    }
  });

  it('uses generic placeholder paths in usage comments without machine-local home paths', () => {
    const sh = fs.readFileSync(LAUNCHER, 'utf8');
    expect(sh).not.toMatch(/\/home\/[a-z0-9_-]+/i);
    expect(sh).toContain('/path/to/sbc-launch.sh');
  });
});

describe('Windows launch auto-updater (scripts/sbc-launch.ps1)', () => {
  const ps1Path = path.resolve(process.cwd(), 'scripts/sbc-launch.ps1');
  const cmdPath = path.resolve(process.cwd(), 'scripts/sbc-launch.cmd');

  it('keeps cmd wrapper and PowerShell script structure consistent', () => {
    const cmd = fs.readFileSync(cmdPath, 'utf8');
    expect(cmd).toContain('sbc-launch.ps1');
    expect(cmd).toContain('%*');

    const ps1 = fs.readFileSync(ps1Path, 'utf8');
    expect(ps1).toContain('$DefaultUpdateUrl = "https://rndaom.github.io/StreetBrawlCompanion/version.json"');
    expect(ps1).toContain('$RepoUrlPrefix = "https://github.com/rndaom/StreetBrawlCompanion/"');
    expect(ps1).toContain('$MarkMod = "street-brawl-companion-mod"');

    expect(ps1).toContain('"${env:ProgramFiles(x86)}\\Steam"');
    expect(ps1).toContain('Join-Path $PSScriptRoot "..\\..\\.."');

    // Verify balanced curly braces and parentheses outside string literals/comments
    let depthBrace = 0;
    let depthParen = 0;
    let inSingle = false;
    let inDouble = false;
    for (const line of ps1.split(/\r?\n/)) {
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]!;
        if (inSingle) {
          if (ch === "'" && line[i + 1] === "'") { i++; continue; }
          if (ch === "'") inSingle = false;
          continue;
        }
        if (inDouble) {
          if (ch === '`') { i++; continue; }
          if (ch === '"') inDouble = false;
          continue;
        }
        if (ch === '#') break;
        if (ch === "'") { inSingle = true; continue; }
        if (ch === '"') { inDouble = true; continue; }
        if (ch === '{') depthBrace++;
        else if (ch === '}') depthBrace--;
        else if (ch === '(') depthParen++;
        else if (ch === ')') depthParen--;
        expect(depthBrace).toBeGreaterThanOrEqual(0);
        expect(depthParen).toBeGreaterThanOrEqual(0);
      }
    }
    expect(inSingle).toBe(false);
    expect(inDouble).toBe(false);
    expect(depthBrace).toBe(0);
    expect(depthParen).toBe(0);
  });

  it('enforces fail-closed SHA-256 verification before installing the downloaded VPK', () => {
    const ps1 = fs.readFileSync(ps1Path, 'utf8');

    // Must not skip SHA-256 verification behind an optional positive -match guard
    expect(ps1).not.toMatch(/if\s*\(\s*\$remoteSha\s+-match\s/);

    const formatGuardIdx = ps1.search(/if\s*\(\s*\$remoteSha\s+-notmatch\s+'\^\[0-9a-fA-F\]\{64\}\\z'\s*\)/);
    expect(formatGuardIdx).toBeGreaterThan(-1);

    const hashIdx = ps1.indexOf('Get-FileHash -LiteralPath $tmpVpk -Algorithm SHA256');
    expect(hashIdx).toBeGreaterThan(formatGuardIdx);

    const mismatchIdx = ps1.indexOf('$gotSha -ne $remoteSha.ToLowerInvariant()');
    expect(mismatchIdx).toBeGreaterThan(hashIdx);

    const installIdx = ps1.indexOf('Move-Item -Force -LiteralPath $tmpVpk -Destination $dstVpk');
    expect(installIdx).toBeGreaterThan(mismatchIdx);

    const guardBlock = ps1.slice(formatGuardIdx, hashIdx);
    expect(guardBlock).toContain('exit 0');

    const mismatchBlock = ps1.slice(mismatchIdx, installIdx);
    expect(mismatchBlock).toContain('exit 0');
  });

  const pwsh = process.env.SBC_TEST_PWSH ?? 'pwsh';
  const hasPwsh = spawnSync(pwsh, ['-NoProfile', '-Command', 'exit 0']).status === 0;

  it.skipIf(!hasPwsh)('updates the mod, and gives up on a stalled download without touching it', async () => {
    const oldMod = makeModVpk('0.9.5', '6913');
    const newMod = makeModVpk('0.9.6', '6950');
    let stall = true;
    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/version.json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          version: '0.9.6', clientVersion: '6950', downloadUrl: `${baseUrl}/mod.vpk`,
          sha256: crypto.createHash('sha256').update(newMod).digest('hex'),
        }));
      } else if (stall) {
        res.writeHead(200, { 'Content-Length': newMod.length });
        res.write(newMod.subarray(0, 32));
      } else res.end(newMod);
    });
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', () => resolve()); });
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // Brackets are wildcards to PowerShell unless paths are passed literally.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-updater-[test]-'));
    try {
      const addons = path.join(root, 'game', 'citadel', 'addons');
      fs.mkdirSync(addons, { recursive: true });
      fs.writeFileSync(path.join(root, 'game', 'citadel', 'pak01_dir.vpk'), makeForeignVpk('stock'));
      fs.writeFileSync(path.join(root, 'game', 'citadel', 'gameinfo.gi'), STOCK_GAMEINFO_CRLF);
      const installed = path.join(addons, 'pak01_dir.vpk');
      fs.writeFileSync(installed, oldMod);
      const run = () => execFileAsync(pwsh, ['-NoProfile', '-File', ps1Path, '-GameDir', root, '-ManifestUrl', `${baseUrl}/version.json`], {
        env: { ...process.env, SBC_STATE_DIR: path.join(root, 'state'), SBC_ALLOW_LOCALHOST: '1', SBC_ALLOW_SMALL_VPK: '1', SBC_DOWNLOAD_TIMEOUT: '2' },
        timeout: 20_000,
      });

      await run();
      expect(fs.readFileSync(installed).equals(oldMod)).toBe(true);
      expect(fs.readdirSync(addons)).toEqual(['pak01_dir.vpk']);

      stall = false;
      await run();
      expect(fs.readFileSync(installed).equals(newMod)).toBe(true);
      expect(fs.readFileSync(path.join(root, 'game', 'citadel', 'gameinfo.gi'), 'utf8')).toMatch(/Game\t+citadel\/addons\r\n/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 45_000);
});
