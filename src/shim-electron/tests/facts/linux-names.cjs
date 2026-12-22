// Names Electron has on macOS or Windows only, and what Linux answers where it has them.
module.exports = async ({ autoUpdater, clipboard, dialog, nativeImage, safeStorage, screen, shell }, { wait }) => {
  const events = []
  for (const name of ['error', 'checking-for-update', 'update-available', 'update-not-available']) autoUpdater.on(name, () => events.push(name))
  autoUpdater.setFeedURL({ url: 'http://127.0.0.1:1/' })
  autoUpdater.checkForUpdates()
  await wait(500)
  return {
    types: {
      'clipboard.readHTML': typeof clipboard.readHTML,
      'clipboard.availableFormats': typeof clipboard.availableFormats,
      'shell.readShortcutLink': typeof shell.readShortcutLink,
      'screen.dipToScreenRect': typeof screen.dipToScreenRect,
      'screen.dipToScreenPoint': typeof screen.dipToScreenPoint,
      'nativeImage.createThumbnailFromPath': typeof nativeImage.createThumbnailFromPath,
      'dialog.showCertificateTrustDialog': typeof dialog.showCertificateTrustDialog
    },
    readTextIsAPromise: clipboard.readText() instanceof Promise,
    dipToScreenPoint: screen.dipToScreenPoint({ x: 3, y: 4 }),
    namedImageIsEmpty: nativeImage.createFromNamedImage('x').isEmpty(),
    storageBackend: safeStorage.getSelectedStorageBackend(),
    autoUpdater: { feedURL: autoUpdater.getFeedURL() ?? null, events }
  }
}
