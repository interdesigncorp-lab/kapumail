// electron-builder afterPack: a Windows-os Iratkapu.exe ikonjának és verzióadatainak cseréje.
// Azért kell, mert macOS-ről építve nincs rcedit (signAndEditExecutable: false), így az exe az Electron alapikonjával maradna.
// A resedit tiszta JavaScript, wine nélkül fut.
const fs = require('fs');
const path = require('path');
const ResEdit = require('resedit');
const PELibrary = require('pe-library');

exports.default = async function (ctx) {
  if (ctx.electronPlatformName !== 'win32') return;
  const exePath = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe');
  const icoPath = await ctx.packager.getIconPath(); // az assets/icon.png-ből készített .ico
  if (!icoPath) throw new Error('Nincs ikon a Windows-buildhez');
  const exe = PELibrary.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PELibrary.NtExecutableResource.from(exe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  if (!groups.length) throw new Error('Az exe-ben nincs ikoncsoport');
  for (const g of groups) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, ico.icons.map(i => i.data));
  // Enélkül a Feladatkezelő, a tűzfal és a fájl adatlapja „Electron / GitHub, Inc.” néven mutatná a programot.
  const info = ctx.packager.appInfo;
  const ver = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
  if (!ver) throw new Error('Az exe-ben nincs verzióadat');
  ver.setFileVersion(info.version);
  ver.setProductVersion(info.version);
  for (const lang of ver.getAllLanguagesForStringValues()) {
    ver.setStringValues(lang, {
      FileDescription: info.productName, ProductName: info.productName, CompanyName: info.companyName, LegalCopyright: info.copyright,
      InternalName: info.productFilename, OriginalFilename: info.productFilename + '.exe', FileVersion: info.version, ProductVersion: info.version,
    });
  }
  ver.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • Windows-ikon beírva  exe=' + path.basename(exePath) + ' csoportok=' + groups.length);
};
