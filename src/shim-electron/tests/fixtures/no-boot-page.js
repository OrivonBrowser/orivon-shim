// Bundled by tests/index.test.ts with the package's plugin alone: a page that imports `electron` by name and by
// default, and has no boot. Main's side and the page's are this one script.
import electron, { app, dialog, ipcMain, ipcRenderer } from 'electron'

ipcMain.handle('ping', (event, name) => `pong ${name} from webContents ${event.sender.id}`)

globalThis.noBootPage = {
  electron,
  named: { app, dialog, ipcMain, ipcRenderer },
  answer: ipcRenderer.invoke('ping', 'page'),
  version: app.whenReady().then(() => app.getVersion())
}
