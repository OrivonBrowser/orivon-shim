// Bundled by tests/exports.test.ts: named imports of names no part of the runtime implements, beside one that it
// does, and the default import of a subpath.
import { net, WebContentsView, app } from 'electron'
import renderer from 'electron/renderer'

globalThis.electronImports = { net, WebContentsView, app, renderer, ready: app.whenReady().then(() => app.isReady()) }
