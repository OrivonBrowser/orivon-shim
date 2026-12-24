// `createFakeDirectoryHandle` with the browser's `DirectoryHandle.watch`, behaving as Orivon's does: a change names a path
// inside the watched folder, 'entry' for a name that came, went or moved and 'content' for new bytes, and a watched folder
// that goes away says a last 'entry' for '.' and ends. Writes through the handle are heard, the app's own included.

import type { DirectoryHandle, FolderChange, FolderWatch, FolderWatchOptions } from '../../../contracts/handles.js'
import { createFakeDirectoryHandle, type FakeDirectoryHandle } from './fake-directory-handle.js'

interface Watch { readonly path: string, readonly recursive: boolean, readonly stream: ReadableStreamDefaultController<FolderChange>, open: boolean }

export interface WatchingDirectoryHandle extends FakeDirectoryHandle {
  /** Watches open now, by the path watched. */
  watched (): string[]
  /** Another program's change: told to the watches that cover `path`. */
  tell (kind: FolderChange['kind'], path: string): void
  /** The pick is taken back: every watch ends, with `code` or cleanly. */
  lose (code?: string): void
  /** What the next `watch` calls reject with, until cleared. */
  refuse (code: string | undefined, message?: string): void
}

export function createWatchingDirectoryHandle (): WatchingDirectoryHandle {
  const fake = createFakeDirectoryHandle()
  const watches: Watch[] = []
  let refusal: { code: string | undefined, message: string } | undefined

  const end = (watch: Watch, code?: string): void => {
    if (!watch.open) return
    watch.open = false
    if (code === undefined) watch.stream.close()
    else watch.stream.error(Object.assign(new Error(code), { code }))
  }

  const tell = (kind: FolderChange['kind'], path: string): void => {
    for (const watch of watches) {
      if (!watch.open) continue
      if (path === watch.path) {
        if (kind === 'entry' && !fake.has(path)) {
          watch.stream.enqueue({ kind, path: '.' })
          end(watch)
        }
        continue
      }
      const prefix = watch.path === '' ? '' : `${watch.path}/`
      if (!path.startsWith(prefix)) continue
      const rel = path.slice(prefix.length)
      if (watch.recursive || !rel.includes('/')) watch.stream.enqueue({ kind, path: rel })
    }
  }

  const inner = fake.handle
  const handle: DirectoryHandle = {
    ...inner,
    mkdir: async (path, opts) => { await inner.mkdir(path, opts); tell('entry', path) },
    rm: async (path, opts) => { await inner.rm(path, opts); tell('entry', path) },
    rename: async (from, to) => { await inner.rename(from, to); tell('entry', from); tell('entry', to) },
    writeFile: async (path, data) => {
      const made = !fake.has(path)
      await inner.writeFile(path, data)
      tell(made ? 'entry' : 'content', path)
    },
    watch: async (opts: FolderWatchOptions = {}): Promise<FolderWatch> => {
      fake.calls.push(`watch ${opts.path ?? ''}${opts.recursive === true ? ' recursive' : ''}`)
      if (refusal !== undefined) throw Object.assign(new Error(refusal.message), { code: refusal.code })
      const path = opts.path ?? ''
      if (path !== '' && !(await inner.stat(path)).isDirectory) throw Object.assign(new Error('there is no folder to watch there'), { code: 'notFound' })
      let watch: Watch | undefined
      const changes = new ReadableStream<FolderChange>({
        start: (stream) => { watch = { path, recursive: opts.recursive === true, stream, open: true }; watches.push(watch) },
        cancel: () => { if (watch !== undefined) watch.open = false }
      })
      return { id: 'fake-watch', closed: new Promise(() => {}), close: async () => { if (watch !== undefined) end(watch) }, changes }
    }
  }

  return {
    ...fake,
    handle,
    watched: () => watches.filter((watch) => watch.open).map((watch) => watch.path),
    tell,
    lose: (code) => { for (const watch of watches) end(watch, code) },
    refuse: (code, message = code) => { refusal = message === undefined ? undefined : { code, message } }
  }
}
