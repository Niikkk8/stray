// Electron Fuses flipped at package time (see afterPack.cjs). Fuses are bits in the Electron
// binary itself, so they cannot be undone by anything that only edits app files.
// https://www.electronjs.org/docs/latest/tutorial/fuses
//
// Names are the FuseV1Options keys of @electron/fuses.
const FUSES = {
  // `ELECTRON_RUN_AS_NODE=1 Stray.exe script.js` would otherwise turn the app into a Node runtime.
  RunAsNode: false,
  // No --inspect / --inspect-brk on the command line.
  EnableNodeCliInspectArguments: false,
  // NODE_OPTIONS in the environment is ignored.
  EnableNodeOptionsEnvironmentVariable: false,
  // The app code is loaded only from app.asar, never from a loose app folder or a path argument.
  OnlyLoadAppFromAsar: true,
  // Cookies are stored encrypted on disk (the app sets none; this is defence in depth).
  EnableCookieEncryption: true,
  // file:// pages get no extra privileges. The app loads only app:// pages anyway.
  GrantFileProtocolExtraPrivileges: false
}

/** The object @electron/fuses wants: { version, [FuseV1Options.X]: value }. */
function makeFuseConfig(FuseVersion, FuseV1Options, extra = {}) {
  const config = { version: FuseVersion.V1, ...extra }
  for (const [name, value] of Object.entries(FUSES)) {
    if (!(name in FuseV1Options)) throw new Error(`unknown fuse ${name}`)
    config[FuseV1Options[name]] = value
  }
  return config
}

module.exports = { FUSES, makeFuseConfig }
