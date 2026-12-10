// `Tray`: a tab has no tray. Constructing one shows no icon and keeps nothing it is given. It is an emitter, so a
// listener for `click` is kept, and no event of it ever fires. Its members (`setContextMenu`, `setToolTip`, `destroy`
// and the rest) are rows of `support-rows.ts`: each does nothing.

import { EventEmitter } from './emitter.js'

export class Tray extends EventEmitter {
  // The arguments are Electron's: an image or the path of one, and an id for the icon.
  // eslint-disable-next-line @typescript-eslint/no-useless-constructor
  constructor (_image?: unknown, _guid?: string) { super() }
}
