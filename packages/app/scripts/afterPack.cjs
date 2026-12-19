// electron-builder afterPack hook (set in package.json, build.afterPack): flips the fuses in
// the packaged Electron binary, before the installer is made.
const path = require('node:path')
const { makeFuseConfig } = require('./fuses.cjs')

/** Path of the app's executable inside the unpacked output folder. */
function executablePath(context) {
  const name = context.packager.appInfo.productFilename
  switch (context.electronPlatformName) {
    case 'win32':
      return path.join(context.appOutDir, `${name}.exe`)
    case 'darwin':
      return path.join(context.appOutDir, `${name}.app`, 'Contents', 'MacOS', name)
    default:
      return path.join(context.appOutDir, context.packager.executableName)
  }
}

exports.default = async function afterPack(context) {
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses')
  const extra = context.electronPlatformName === 'darwin' ? { resetAdHocDarwinSignature: true } : {}
  await flipFuses(executablePath(context), makeFuseConfig(FuseVersion, FuseV1Options, extra))
}
exports.executablePath = executablePath
