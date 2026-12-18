// A fake orivon.fs, or its synchronous twin, as an app that has made no symbolic link sees it. The shim keeps its links as
// entry files in a folder at the app's root (fs/link-store.ts) and lists that folder at a realm's first path call; a test
// that fakes only the calls it is about answers that listing as a missing folder through these, and every other call stays
// the fake's own.

import { LINK_DIR } from '../../fs/link-store.js'

function absent (): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
}

type Lister = (path: string, ...rest: unknown[]) => unknown

/** `orivon.fs`: its asynchronous `readdir`. A fake without one gets one that finds nothing. */
export function withNoLinks<T extends object> (fs: T): T {
  const own = fs as { readdir?: Lister }
  return {
    ...fs,
    readdir: async (path: string, ...rest: unknown[]) => {
      if (path === LINK_DIR || own.readdir === undefined) throw absent()
      return await own.readdir(path, ...rest)
    }
  }
}

/** The synchronous twin: its `readdir` blocks. A twin without one gets one that finds nothing. */
export function withNoLinksSync<T extends object> (twin: T): T {
  const own = twin as { readdir?: Lister }
  return {
    ...twin,
    readdir: (path: string, ...rest: unknown[]) => {
      if (path === LINK_DIR || own.readdir === undefined) throw absent()
      return own.readdir(path, ...rest)
    }
  }
}

const SYNCHRONOUS = Symbol.for('orivon.synchronous')

/** A whole fake `orivon`: its `fs` and the `fs` of its synchronous twin, each as an app with no link sees them. */
export function withNoLinksOrivon<T extends object> (orivon: T): T {
  const own = orivon as { fs?: object, [SYNCHRONOUS]?: { fs: object } }
  return {
    ...orivon,
    ...(own.fs === undefined ? {} : { fs: withNoLinks(own.fs) }),
    ...(own[SYNCHRONOUS] === undefined ? {} : { [SYNCHRONOUS]: { ...own[SYNCHRONOUS], fs: withNoLinksSync(own[SYNCHRONOUS].fs) } })
  }
}
