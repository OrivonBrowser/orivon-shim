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
  /** `navigator.locks` of the page, which every tab of the site shares. */
  readonly locks?: () => { request: (name: string, run: () => Promise<unknown>) => Promise<unknown> } | undefined
}

/** The file inside the session folder, as Electron's own is `Network/Cookies`. */
const FILE = 'Network/Cookies.json'

/** `file`: another of the session's files, kept the same way. */
export function createCookieStorage (deps: CookieStorageDeps, file = FILE): CookieStorage {
  const path = (): string => `${deps.folder().replace(/\/+$/, '')}/${file}`
  const locked = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const locks = deps.locks?.()
    return locks === undefined ? await run() : await locks.request(name, run) as T
  }
  return {
    async held<T> (run: () => Promise<T>): Promise<T> {
      return await locked(`orivon-electron-file:${path()}`, run)
    },
    async load () {
      const fs = deps.fs()
      return fs === undefined ? undefined : await fs.readFile(path(), 'utf8')
    },
    async save (text) {
      const fs = deps.fs()
      if (fs === undefined) throw new Error('this page has no file system to write to')
      const target = path()
      await fs.mkdir(target.slice(0, target.lastIndexOf('/')), { recursive: true })
      // Written whole beside it and moved over it, so a write cut short leaves the cookies of the one before. One tab
      // at a time: the file beside it has one name. Its lock is not `held`'s, inside which this is called.
      await locked(`orivon-electron-write:${target}`, async () => {
        await fs.writeFile(`${target}.tmp`, text)
        await fs.rename(`${target}.tmp`, target)
      })
    }
  }
}
