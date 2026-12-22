// Cuts the synchronous file calls a database costs. SQLite writes a journal
// record as three small writes and a commit as a run of adjacent pages; each
// call is a round trip to the page, so writes that continue where the last one
// ended are merged into one, and a file's size is asked for once. A database's
// connections share one of these (database-file.ts), and another realm writes
// the file only while this one does not hold its lock, after which `forget` is
// called. The
// VFS writes everything out when a transaction ends, so a commit is in the file
// before it returns; bytes stay pending until a write has succeeded.

import type { SqliteFile } from './files.js'

/** Pending bytes are written out once they reach this many, well under a broker reply's chunk. */
export const WRITE_BUFFER_LIMIT = 256 * 1024

export interface BufferedFile extends SqliteFile {
  /** Writes out what is pending, so a caller can tell a failed write from a failed read. The bytes stay pending when the write throws. */
  flush (): void
  /** Drops the pending bytes and the remembered size, for a file another writer may have changed. */
  forget (): void
  /** Writes out what is pending and waits for it, where the file's own writes do not wait. */
  commit (): void
}

export function bufferedFile (file: SqliteFile, limit = WRITE_BUFFER_LIMIT): BufferedFile {
  let size: number | undefined
  let start = 0
  let chunks: Uint8Array[] = []
  let length = 0

  const flush = (): void => {
    if (length === 0) return
    const merged = chunks.length === 1 ? chunks[0] as Uint8Array : new Uint8Array(length)
    if (chunks.length > 1) {
      let offset = 0
      for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length }
    }
    file.write(start, merged)
    chunks = []
    length = 0
  }

  return {
    get most () { return file.most },
    flush,
    forget () {
      chunks = []
      length = 0
      size = undefined
      file.forget?.()
    },
    commit () {
      flush()
      file.commit?.()
    },
    read (position, count) {
      flush()
      return file.read(position, count)
    },
    write (position, data) {
      if (file.most !== undefined && position + data.length > file.most) throw Object.assign(new Error(`ENOSPC: the file cannot grow past ${file.most} bytes`), { code: 'ENOSPC' })
      if (length > 0 && position !== start + length) flush()
      if (length === 0) start = position
      chunks.push(data)
      length += data.length
      if (size !== undefined) size = Math.max(size, position + data.length)
      if (length >= limit) flush()
    },
    size () {
      if (size === undefined) {
        flush()
        size = file.size()
      }
      return size
    },
    truncate (newLength) {
      flush()
      file.truncate(newLength)
      size = newLength
    },
    sync () {
      flush()
      file.sync()
    },
    close () {
      try {
        flush()
      } finally {
        file.close()
      }
    }
  }
}
