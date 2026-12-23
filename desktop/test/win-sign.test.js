'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { signArgs, unsignedBinaries, TOKEN_ENV } = require('../scripts/win-sign.js');
const PKG = require('../package.json');

/** Minimális PE32+ fejléc, a tanúsítványtábla megadott méretével. */
function pe(certSize) {
  const b = Buffer.alloc(512);
  b.writeUInt32LE(0x40, 0x3c);
  const opt = 0x40 + 24;
  b.writeUInt16LE(0x20b, opt);
  b.writeUInt32LE(certSize, opt + 112 + 4 * 8 + 4);
  return b;
}

test('Windows-aláírás: csak az aláíratlan exe és dll kerül sorra, almappából is', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-sign-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'php'));
  fs.writeFileSync(path.join(dir, 'KapuMail.exe'), pe(0));
  fs.writeFileSync(path.join(dir, 'php', 'php8.dll'), pe(0));
  fs.writeFileSync(path.join(dir, 'php', 'vcruntime140.dll'), pe(20560));
  fs.writeFileSync(path.join(dir, 'php', 'php.ini'), 'x');
  assert.deepEqual(unsignedBinaries(dir).map((f) => path.relative(dir, f)).sort(), ['KapuMail.exe', path.join('php', 'php8.dll')]);
});

test('Windows-aláírás: a token nem kerül a parancssorba, csak a környezeti változó neve', () => {
  const args = signArgs(['a.exe'], { keystore: 'k', alias: 'a/p' });
  assert.equal(args[args.indexOf('--storepass') + 1], `env:${TOKEN_ENV}`);
  assert.equal(args[args.indexOf('--tsmode') + 1], 'RFC3161');
  assert.equal(args.at(-1), 'a.exe');
});

test('Windows: az értesítések alkalmazásazonosítója egyezik a telepítő appId-jával', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.ok(main.includes(`app.setAppUserModelId('${PKG.build.appId}')`));
});
