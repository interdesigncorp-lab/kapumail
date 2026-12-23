'use strict';
// A Linuxos tar.gz kiadási csatorna tesztjei (desktop/updater.js): csomagválasztás, kibontás, csere és teljes frissítési kör.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  LINUX_SWAP_SCRIPT,
  parseLatestRelease,
  pickArtifact,
  linuxPackageKind,
  linuxInstallDir,
  detectReplaceable,
  stageLinuxUpdate,
  createUpdater,
} = require('../updater');

const VALID_SHA = 'b'.repeat(64);
const MANIFEST = {
  version: '0.3.0',
  date: '2026-11-22',
  notes: 'https://kapumail.hu/#letoltes',
  described: true,
  download: 'https://kapumail.hu/#letoltes',
  linux: {
    x64: { url: 'https://kapumail.hu/letoltes/KapuMail-0.3.0-x86_64.AppImage', sha256: VALID_SHA, bytes: 100 },
    x64Tar: { url: 'https://kapumail.hu/letoltes/KapuMail-0.3.0-linux-x64.tar.gz', sha256: VALID_SHA, bytes: 200 },
  },
};

/** Egy kiadási tarballt utánzó csomag: <top>/kapumail (futtatható), resources/app.asar, VERSION. */
function makeTarball(dir, { version = '0.3.0', top = `KapuMail-${version}-linux-x64`, withBin = true, versionFile = version } = {}) {
  const src = fs.mkdtempSync(path.join(dir, 'src-'));
  const root = path.join(src, top);
  fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(root, 'resources', 'app.asar'), 'asar');
  if (withBin) {
    fs.writeFileSync(path.join(root, 'kapumail'), '#!/bin/sh\nexit 0\n');
    fs.chmodSync(path.join(root, 'kapumail'), 0o755);
  }
  if (versionFile !== null) fs.writeFileSync(path.join(root, 'VERSION'), `${versionFile}\n`);
  const out = path.join(dir, `pkg-${crypto.randomBytes(4).toString('hex')}.tar.gz`);
  execFileSync('tar', ['-czf', out, '-C', src, top]);
  fs.rmSync(src, { recursive: true, force: true });
  return out;
}

test('parseLatestRelease és pickArtifact: AppImage-futás az .AppImage-et, tar.gz-telepítés a linux.x64Tar csomagot kapja', () => {
  const parsed = parseLatestRelease(MANIFEST);
  assert.ok(parsed, 'csak Linuxos csomagokkal is érvényes a jegyzék');
  assert.match(pickArtifact(parsed, { platform: 'linux', arch: 'x64', linuxKind: 'appimage' }).url, /\.AppImage$/);
  assert.match(pickArtifact(parsed, { platform: 'linux', arch: 'x64', linuxKind: 'tarball' }).url, /linux-x64\.tar\.gz$/);
  assert.match(pickArtifact(parsed, { platform: 'linux', arch: 'x64' }).url, /\.AppImage$/, 'alapértelmezés: AppImage (régi viselkedés)');
  assert.equal(pickArtifact(parsed, { platform: 'linux', arch: 'arm64', linuxKind: 'tarball' }), null);

  // Csak .tar.gz kiterjesztés és csak kapumail.hu forrás fogadható el
  const wrongExt = structuredClone(MANIFEST);
  wrongExt.linux.x64Tar.url = 'https://kapumail.hu/letoltes/KapuMail-0.3.0-linux-x64.zip';
  assert.equal(pickArtifact(parseLatestRelease(wrongExt), { platform: 'linux', arch: 'x64', linuxKind: 'tarball' }), null);
  const evil = structuredClone(MANIFEST);
  evil.linux.x64Tar.url = 'https://evil.example.com/KapuMail-0.3.0-linux-x64.tar.gz';
  assert.equal(pickArtifact(parseLatestRelease(evil), { platform: 'linux', arch: 'x64', linuxKind: 'tarball' }), null);

  // Régi (csak AppImage-es) jegyzéknél a tar.gz-telepítés nem kap ajánlatot
  const old = structuredClone(MANIFEST);
  delete old.linux.x64Tar;
  assert.equal(pickArtifact(parseLatestRelease(old), { platform: 'linux', arch: 'x64', linuxKind: 'tarball' }), null);
});

test('linuxPackageKind, linuxInstallDir és detectReplaceable: csak írható, kicsomagolt telepítés cserélhető helyben', async () => {
  assert.equal(linuxPackageKind('/home/a/KapuMail.AppImage'), 'appimage');
  assert.equal(linuxPackageKind(''), 'tarball');
  assert.equal(linuxPackageKind(undefined), 'tarball');
  assert.equal(linuxInstallDir('/opt/KapuMail/kapumail', ''), '/opt/KapuMail');
  assert.equal(linuxInstallDir('/tmp/.mount_x/kapumail', '/home/a/K.AppImage'), null);
  assert.equal(linuxInstallDir('/usr/bin/electron', ''), null);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kapumail-linux-detect-'));
  try {
    const dir = path.join(tmp, 'KapuMail');
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
    const execPath = path.join(dir, 'kapumail');
    const r = await detectReplaceable({ platform: 'linux', execPath, appImage: '' });
    assert.deepEqual(r, { bundle: dir, team: null, kind: 'linux-tarball' });
    assert.equal(await detectReplaceable({ platform: 'linux', execPath, appImage: '/x/K.AppImage' }), null);
    const ro = await detectReplaceable({ platform: 'linux', execPath, appImage: '', accessFn: () => { throw new Error('EACCES'); } });
    assert.equal(ro, null, 'írásvédett mappánál (pl. root-tulajdonú /opt) nincs helybeni csere');
    assert.equal(await detectReplaceable({ platform: 'linux', execPath: path.join(tmp, 'nincs', 'kapumail'), appImage: '' }), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('stageLinuxUpdate: a tar.gz-t a telepítés mellé bontja, és elutasítja a hibás csomagot', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kapumail-linux-stage-'));
  try {
    const bundle = path.join(tmp, 'KapuMail');
    fs.mkdirSync(bundle);
    const good = makeTarball(tmp);
    const staged = await stageLinuxUpdate({ tarPath: good, bundle, version: '0.3.0' });
    assert.equal(staged, path.join(tmp, '.KapuMail-0.3.0'));
    assert.ok(fs.statSync(path.join(staged, 'kapumail')).mode & 0o111);
    assert.equal(fs.readFileSync(path.join(staged, 'VERSION'), 'utf8').trim(), '0.3.0');
    assert.deepEqual(fs.readdirSync(tmp).filter(n => n.startsWith('.kapumail-update-')), [], 'az ideiglenes mappa eltűnik');

    await assert.rejects(stageLinuxUpdate({ tarPath: makeTarball(tmp, { versionFile: '0.2.9' }), bundle, version: '0.3.0' }), /verziója \(0\.2\.9\)/);
    await assert.rejects(stageLinuxUpdate({ tarPath: makeTarball(tmp, { versionFile: null }), bundle, version: '0.3.0' }), /ismeretlen/);
    await assert.rejects(stageLinuxUpdate({ tarPath: makeTarball(tmp, { withBin: false }), bundle, version: '0.3.0' }), /futtatható kapumail/);
    assert.deepEqual(fs.readdirSync(tmp).filter(n => n.startsWith('.kapumail-update-')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LINUX_SWAP_SCRIPT: kilépés után kicseréli a telepítési mappát, a régi tartalom nem marad meg', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kapumail-linux-swap-'));
  try {
    const app = path.join(tmp, 'KapuMail');
    const staged = path.join(tmp, '.KapuMail-0.3.0');
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, 'VERSION'), '0.2.8\n');
    fs.mkdirSync(staged);
    fs.writeFileSync(path.join(staged, 'VERSION'), '0.3.0\n');
    // 999999-es PID nem fut, így a várakozás azonnal véget ér; újraindítás nélkül.
    const r = spawnSync('/bin/sh', ['-c', LINUX_SWAP_SCRIPT, 'kapumail-update', '999999', app, staged, `${staged}.old`, '0']);
    assert.equal(r.status, 0);
    assert.equal(fs.readFileSync(path.join(app, 'VERSION'), 'utf8').trim(), '0.3.0');
    assert.equal(fs.existsSync(staged), false);
    assert.equal(fs.existsSync(`${staged}.old`), false);
    assert.match(LINUX_SWAP_SCRIPT, /nohup "\$app\/kapumail"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createUpdater (Linux tar.gz): letöltés, kibontás, majd kilépéskori csere a Linuxos szkripttel', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kapumail-linux-upd-'));
  try {
    const bundle = path.join(tmp, 'KapuMail');
    fs.mkdirSync(bundle);
    const payload = fs.readFileSync(makeTarball(tmp));
    const sha = crypto.createHash('sha256').update(payload).digest('hex');
    const manifest = structuredClone(MANIFEST);
    manifest.linux.x64Tar.sha256 = sha;
    manifest.linux.x64Tar.bytes = payload.length;
    const swaps = [];
    const phases = [];
    const fetched = [];
    const upd = createUpdater({
      currentVersion: '0.2.8',
      isPackaged: true,
      platform: 'linux',
      arch: 'x64',
      appImage: '',
      userDataDir: tmp,
      tempDir: path.join(tmp, 'temp'),
      downloadsDir: path.join(tmp, 'Letöltések'),
      replaceablePromise: Promise.resolve({ bundle, team: null, kind: 'linux-tarball' }),
      fetchImpl: async url => {
        fetched.push(url);
        if (url.endsWith('latest.json')) return { ok: true, status: 200, text: async () => JSON.stringify(manifest) };
        return { ok: true, status: 200, url, headers: { get: () => String(payload.length) }, async arrayBuffer() { return payload; } };
      },
      swapFn: opts => swaps.push(opts),
      onProgress: p => phases.push(p.phase),
    });

    const st = await upd.check();
    assert.equal(st.available, true);
    assert.equal(st.canInstall, true);
    assert.match(st.latest.download, /linux-x64\.tar\.gz$/);

    const res = await upd.install();
    assert.deepEqual(res, { ok: true, version: '0.3.0', mode: 'replace' });
    assert.ok(fetched.some(u => u.endsWith('KapuMail-0.3.0-linux-x64.tar.gz')));
    assert.deepEqual(phases.slice(-2), ['verifying', 'ready']);
    assert.ok(fs.existsSync(path.join(tmp, '.KapuMail-0.3.0', 'kapumail')));
    assert.equal(fs.existsSync(path.join(tmp, 'temp', 'KapuMail-0.3.0-linux-x64.tar.gz')), false, 'a letöltött tar.gz törlődik');

    await upd.restartToUpdate();
    assert.equal(upd.applyStagedOnQuit(), true);
    assert.equal(swaps.length, 1);
    assert.equal(swaps[0].platform, 'linux');
    assert.equal(swaps[0].bundle, bundle);
    assert.equal(swaps[0].relaunch, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createUpdater (Linux tar.gz, írásvédett telepítés): a csomag a Letöltésekbe kerül, nem lesz futtatható', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kapumail-linux-ro-'));
  try {
    const payload = Buffer.from('tar.gz helyett elég egy bájtsor');
    const manifest = structuredClone(MANIFEST);
    manifest.linux.x64Tar.sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    const downloads = path.join(tmp, 'Letöltések');
    const upd = createUpdater({
      currentVersion: '0.2.8',
      isPackaged: true,
      platform: 'linux',
      arch: 'x64',
      appImage: '',
      tempDir: tmp,
      downloadsDir: downloads,
      replaceablePromise: Promise.resolve(null),
      fetchImpl: async url => (url.endsWith('latest.json')
        ? { ok: true, status: 200, text: async () => JSON.stringify(manifest) }
        : { ok: true, status: 200, url, headers: { get: () => '' }, async arrayBuffer() { return payload; } }),
    });
    const st = await upd.check();
    assert.equal(st.canInstall, false);
    const res = await upd.install();
    assert.deepEqual(res, { ok: true, version: '0.3.0', mode: 'installer' });
    const file = path.join(downloads, 'KapuMail-0.3.0-linux-x64.tar.gz');
    assert.ok(fs.existsSync(file));
    assert.equal(fs.statSync(file).mode & 0o111, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
