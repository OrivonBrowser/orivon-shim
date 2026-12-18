// A fake orivon.fs, or its synchronous twin, as an app that has made no symbolic link sees it. The shim keeps its links in
// one file at the app's root (fs/links.ts) and reads that file at a realm's first path call; a test that fakes only the
// calls it is about answers that read as a missing file through these, and every other call stays the fake's own.

import { LINK_TABLE } from '../../fs/links.js'

function absent (): Error {
  return Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', code: 'notFound', platformCode: 'ENOENT' })
}

type Reader = (path: string, ...rest: unknown[]) => unknown

/** `orivon.fs`: the asynchronous `readFile` and the page's `readFileSync`. A fake without one gets one that finds nothing. */
export function withNoLinks<T extends object> (fs: T): T {
  const own = fs as { readFile?: Reader, readFileSync?: Reader }
  return {
    ...fs,
    readFile: async (path: string, ...rest: unknown[]) => {
      if (path === LINK_TABLE || own.readFile === undefined) throw absent()
      return await own.readFile(path, ...rest)
    },
    ...(own.readFileSync === undefined
      ? {}
      : { readFileSync: (path: string, ...rest: unknown[]) => { if (path === LINK_TABLE) throw absent(); return own.readFileSync?.(path, ...rest) } })
  }
}

/** The synchronous twin: its `readFile` blocks. A twin without one gets one that finds nothing. */
export function withNoLinksSync<T extends object> (twin: T): T {
  const own = twin as { readFile?: Reader }
  return {
    ...twin,
    readFile: (path: string, ...rest: unknown[]) => {
      if (path === LINK_TABLE || own.readFile === undefined) throw absent()
      return own.readFile(path, ...rest)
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
