// A file the app writes straight into `app.getPath('downloads')` is in the site's own folder, where the person does
// not find it: once it has been quiet for a moment it is handed to the browser as a download, once per content. A
// write is heard through `fs.watch`, so a stream that pauses longer than the quiet time hands over what it has, and
// the whole file again when it ends.

import { handToBrowser, takeHandedOff } from './downloads-out.js'

export interface WatchedFs {
  mkdirSync?: (path: string, options: { recursive: boolean }) => unknown
  watch: (path: string, options: { persistent: boolean }, listener: (kind: string, name: unknown) => void) => unknown
  promises: {
    stat: (path: string) => Promise<{ isFile: () => boolean }>
    readFile: (path: string) => Promise<Uint8Array>
  }
}

const UNFINISHED = /\.(part|tmp|crdownload|partial|download)$/i
export const QUIET_MS = 500

/** Watches `folder`; a realm whose `fs` cannot watch it hands nothing over, and says why once. */
export function watchDownloads (folder: string, fs: WatchedFs, document: Document, warn: (message: string, error: unknown) => void): void {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** The digest of what was last handed over under each name. */
  const handed = new Map<string, string>()

  const finish = async (name: string): Promise<void> => {
    const path = `${folder}/${name}`
    let bytes: Uint8Array
    try {
      if (!(await fs.promises.stat(path)).isFile()) return
      bytes = await fs.promises.readFile(path)
    } catch {
      // Gone again, as a file that was renamed or removed is.
      handed.delete(name)
      return
    }
    const copy = new Uint8Array(bytes)
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', copy)), (byte) => byte.toString(16)).join(',')
    const already = takeHandedOff(document, name, copy.byteLength)
    if (handed.get(name) === digest) return
    handed.set(name, digest)
    if (!already) handToBrowser(document, name, new Blob([copy]), false)
  }

  try {
    fs.mkdirSync?.(folder, { recursive: true })
    fs.watch(folder, { persistent: false }, (_kind, changed) => {
      const name = String(changed)
      if (UNFINISHED.test(name)) return
      clearTimeout(waiting.get(name))
      waiting.set(name, setTimeout(() => {
        waiting.delete(name)
        finish(name).catch((error: unknown) => { warn(`could not hand ${name} to the browser`, error) })
      }, QUIET_MS))
    })
  } catch (error) {
    warn(`files written to ${folder} stay in the app's own folder`, error)
  }
}
