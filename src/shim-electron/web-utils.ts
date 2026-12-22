// `webUtils.getPathForFile`: the path a `File` of a drop, a paste or an `<input type=file>` has in Electron. A page is
// never told where a file is, so the path is a stand-in of the picked table (`picked-paths.ts`), over the file's own
// bytes: what the asynchronous `fs` calls read, it answers, and what would write to it is refused, since the person
// gave the page the file and not the right to change it. The same `File` always answers the same path. A `Blob` that
// is no `File` answers `''`, as Electron does for one with no file behind it; a `File` made by script cannot be told
// from a dropped one and answers a path like any other.

import type { FileHandle, FileStat } from '../contracts/handles.js'
import { refuse } from './errors.js'
import { registerPickedFile } from './picked-paths.js'

export interface WebUtils {
  getPathForFile (file: unknown): string
}

/** `handle` over `file`, which is read where asked and never changed. */
function fileHandleOf (file: File, id: string): FileHandle {
  const denied = (): Promise<never> => Promise.reject(Object.assign(new Error(`'${file.name}' was given to the page to read, not to change`), { code: 'denied' }))
  const noStream = (member: string): never => { throw refuse(`FileHandle.${member}`, 'unimplemented', 'a dropped file has no stream form here; read it by position') }
  return {
    id,
    name: file.name,
    closed: new Promise<void>(() => {}),
    close: async () => {},
    read: async ({ position, length }) => new Uint8Array(await file.slice(position, position + length).arrayBuffer()),
    write: denied,
    readable: () => noStream('readable'),
    writable: () => noStream('writable'),
    stat: async (): Promise<FileStat> => ({ size: file.size, isFile: true, isDirectory: false, mtimeMs: file.lastModified }),
    truncate: denied,
    sync: async () => {}
  }
}

/** Whether `value` is a `Blob` or a `File`, of whichever realm made it. */
const isBlob = (value: unknown): value is Blob => {
  const of = value as Partial<Blob> | null | undefined
  return typeof of?.slice === 'function' && typeof of.size === 'number' && typeof of.arrayBuffer === 'function'
}
const isFile = (value: unknown): value is File => isBlob(value) && typeof (value as Partial<File>).name === 'string' && typeof (value as Partial<File>).lastModified === 'number'

export function createWebUtils (): WebUtils {
  const paths = new WeakMap<object, string>()
  let made = 0
  return {
    getPathForFile (file: unknown): string {
      if (!isFile(file)) {
        if (isBlob(file)) return ''
        throw new TypeError('getPathForFile expected to receive a File object but one was not provided')
      }
      const given = file
      let path = paths.get(given)
      if (path === undefined) {
        path = registerPickedFile(fileHandleOf(given, `dropped-${String(++made)}`), given.name)
        paths.set(given, path)
      }
      return path
    }
  }
}
