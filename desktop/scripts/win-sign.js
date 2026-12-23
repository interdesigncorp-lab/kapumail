'use strict';
// Windows Authenticode-aláírás macOS-ről: jsign (`brew install jsign`) Azure Artifact Signing profillal,
// az `az login` munkamenet tokenjével. A profil adatai a nyílt kiadásba nem kerülő scripts/release-signing.json-ban vannak. Hiányzó eszköz vagy bejelentkezés
// megállítja a kiadást, hogy ne menjen ki aláíratlan telepítő. A token csak környezeti változóban jut el a jsignhoz.
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const TOKEN_ENV = 'KAPUMAIL_WIN_SIGN_TOKEN';
const profile = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'release-signing.json'), 'utf8')).windows;

function signArgs(files, { keystore, alias } = profile()) {
  return [
    '--storetype', 'TRUSTEDSIGNING', '--keystore', keystore, '--storepass', `env:${TOKEN_ENV}`,
    '--alias', alias, '--alg', 'SHA-256',
    '--tsaurl', 'http://timestamp.acs.microsoft.com', '--tsmode', 'RFC3161',
    '--name', 'KapuMail', '--url', 'https://kapumail.hu', '--replace', ...files,
  ];
}

function signingToken() {
  return execFileSync('az', ['account', 'get-access-token', '--resource', 'https://codesigning.azure.net', '--query', 'accessToken', '-o', 'tsv'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function signFiles(files) {
  if (!files.length) return;
  execFileSync('jsign', signArgs(files), { env: { ...process.env, [TOKEN_ENV]: signingToken() }, stdio: ['ignore', 'inherit', 'inherit'] });
  files.forEach(assertSigned);
}

/** Van-e a PE-fájlban tanúsítványtábla (a Microsoft saját, már aláírt DLL-jeit nem írjuk felül). */
function hasSignature(file) {
  const b = fs.readFileSync(file);
  const opt = b.readUInt32LE(0x3c) + 24;
  const dirs = opt + (b.readUInt16LE(opt) === 0x20b ? 112 : 96);
  return b.readUInt32LE(dirs + 4 * 8 + 4) > 0;
}

function unsignedBinaries(dir) {
  return fs.readdirSync(dir, { recursive: true })
    .filter((f) => /\.(exe|dll)$/i.test(f))
    .map((f) => path.join(dir, f))
    .filter((f) => !hasSignature(f));
}

/** Az osslsigncode Macen a hiányzó Microsoft-gyökér miatt hibakóddal lép ki, ezért az aláírót a kimenetből nézzük. */
function assertSigned(file) {
  const { signer } = profile();
  const r = spawnSync('osslsigncode', ['verify', '-in', file], { encoding: 'utf8' });
  if (!`${r.stdout}${r.stderr}`.includes(signer)) throw new Error(`Nincs rajta a várt aláírás (${signer}): ${file}`);
}

module.exports = { TOKEN_ENV, signArgs, signingToken, signFiles, hasSignature, unsignedBinaries };
