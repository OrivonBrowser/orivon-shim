// Where the cookies with an expiry are kept between visits: one file in the app's own session folder, written through
// the `fs` of the Node layer the runtime carries. The app's private files are the only place an Orivon app can keep
// anything of its own, so a page that was not given them keeps its cookies until it closes and says so once.

import type { CookieStorage } from './session-cookies.js'

/** The members of `fs.promises` the store calls. */
export interface CookieFs {
  readFile: (path: string, encoding: 'utf8') => Promise<string>
  writeFile: (path: string, text: string) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
}

export interface CookieStorageDeps {
  /** `fs.promises` of the runtime's Node layer, read at each use; `undefined` in a page with no runtime. */
  readonly fs: () => CookieFs | undefined
  /** `app.getPath('sessionData')`, read at each use: the folder the app's private files hold the session in. */
  readonly folder: () => string
}

/** The file inside the session folder, as Electron's own is `Network/Cookies`. */
const FILE = 'Network/Cookies.json'

export function createCookieStorage (deps: CookieStorageDeps): CookieStorage {
  const path = (): string => `${deps.folder().replace(/\/+$/, '')}/${FILE}`
  return {
    async load () {
      const fs = deps.fs()
      return fs === undefined ? undefined : await fs.readFile(path(), 'utf8')
    },
    async save (text) {
      const fs = deps.fs()
      if (fs === undefined) throw new Error('this page has no file system to write to')
      const file = path()
      await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true })
      // Written whole beside it and moved over it, so a write cut short leaves the cookies of the one before.
      await fs.writeFile(`${file}.tmp`, text)
      await fs.rename(`${file}.tmp`, file)
    }
  }
}
