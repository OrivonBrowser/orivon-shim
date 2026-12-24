// `shell.trashItem`: the site's private folder holds a trash of its own, laid out as a Linux desktop's
// (`~/.local/share/Trash/files`, a `.trashinfo` beside each entry), so what an app told the person they could restore is
// still there. Entries older than 30 days are removed at the first deletion of a page.

/** A file of the site's folder, as far as a copy into the trash writes and reads it back. */
export interface TrashFile {
  read: (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>
  write: (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesWritten: number }>
  stat: () => Promise<{ size: number }>
  sync: () => Promise<void>
  close: () => Promise<void>
}

export interface TrashFs {
  lstat: (path: string) => Promise<unknown>
  realpath: (path: string) => Promise<string>
  mkdir: (path: string, options: { recursive: boolean }) => Promise<unknown>
  readdir: (path: string) => Promise<string[]>
  readFile: (path: string, encoding: 'utf8') => Promise<string>
  writeFile: (path: string, data: string, options: { flag: 'wx' | 'w', flush?: boolean }) => Promise<void>
  open: (path: string, flags: 'r' | 'wx') => Promise<TrashFile>
  rename: (from: string, to: string) => Promise<void>
  rm: (path: string, options: { recursive: true, force?: boolean }) => Promise<void>
}

const KEEP_MS = 30 * 24 * 60 * 60 * 1000

const local = (date: Date): string => {
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

/** `path` with `.`, `..` and doubled slashes taken out. */
function plain (path: string): string {
  const kept: string[] = []
  for (const part of path.split('/')) {
    if (part === '..') kept.pop()
    else if (part !== '' && part !== '.') kept.push(part)
  }
  return `/${kept.join('/')}`
}

async function removeOld (fs: TrashFs, trash: string, now: number): Promise<void> {
  for (const info of await fs.readdir(`${trash}/info`)) {
    if (!info.endsWith('.trashinfo')) continue
    const deleted = Date.parse(/^DeletionDate=(.*)$/m.exec(await fs.readFile(`${trash}/info/${info}`, 'utf8'))?.[1] ?? '')
    if (!(now - deleted > KEEP_MS)) continue
    await fs.rm(`${trash}/files/${info.slice(0, -'.trashinfo'.length)}`, { recursive: true, force: true })
    await fs.rm(`${trash}/info/${info}`, { recursive: true, force: true })
  }
}

/** A name of the trash held for one deletion: its `.trashinfo` is there, so no other deletion takes it. */
export interface Reservation {
  readonly info: string
  readonly files: string
}

/** The text of a `.trashinfo`. `unfinished` marks a copy that is not whole yet, which nothing should restore. */
export function infoText (original: string, unfinished = false): string {
  return `[Trash Info]\nPath=${original.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${local(new Date())}\n${unfinished ? 'X-Unfinished=true\n' : ''}`
}

export async function release (fs: TrashFs, reserved: Reservation): Promise<void> {
  await fs.rm(reserved.info, { recursive: true, force: true })
}

/**
 * Takes the first free name of `name`, `name.2`, ... by writing its info file, so two deletions at once never share an
 * entry. `claim` then makes what the entry holds; where the name's place in `files` is already taken, the next one is tried.
 */
export async function reserve<T> (fs: TrashFs, trash: string, name: string, text: string,
  claim: (files: string) => Promise<T>): Promise<Reservation & { readonly claimed: T }> {
  for (let count = 1; ; count++) {
    const entry = count === 1 ? name : `${name}.${String(count)}`
    const reserved = { info: `${trash}/info/${entry}.trashinfo`, files: `${trash}/files/${entry}` }
    try {
      await fs.writeFile(reserved.info, text, { flag: 'wx' })
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') continue
      throw error
    }
    try {
      return { ...reserved, claimed: await claim(reserved.files) }
    } catch (error) {
      await release(fs, reserved)
      if ((error as { code?: string }).code !== 'EEXIST') throw error
    }
  }
}

export interface Trash {
  /** Makes the trash and clears its old entries; its path. */
  prepare: (fs: TrashFs) => Promise<string>
  /** Moves a file or folder of the site's own into the trash. */
  move: (fs: TrashFs, path: string) => Promise<void>
}

export function createTrash (home: () => string): Trash {
  let cleaned = false
  const folder = (): string => `${plain(home())}/.local/share/Trash`
  const prepare = async (fs: TrashFs): Promise<string> => {
    const trash = folder()
    await fs.mkdir(`${trash}/files`, { recursive: true })
    await fs.mkdir(`${trash}/info`, { recursive: true })
    if (!cleaned) {
      cleaned = true
      await removeOld(fs, trash, Date.now()).catch((error: unknown) => { console.warn('shell.trashItem: old entries of the trash could not be removed', error) })
    }
    return trash
  }
  return {
    prepare,
    async move (fs, path) {
      // Throws `fs`'s own error for a path that is not there, or not the site's, before anything is made.
      await fs.lstat(path)
      // A relative path is read as `fs` reads it, and a link is moved, not what it points at.
      const source = path.startsWith('/') ? plain(path) : plain(await fs.realpath(path))
      if (`${folder()}/`.startsWith(`${source === '/' ? '' : source}/`)) throw Object.assign(new Error(`EACCES: permission denied, ${path} holds the trash itself`), { code: 'EACCES' })
      const trash = await prepare(fs)
      const reserved = await reserve(fs, trash, source.slice(source.lastIndexOf('/') + 1), infoText(source), async () => {})
      try {
        await fs.rename(path, reserved.files)
      } catch (error) {
        await release(fs, reserved)
        throw error
      }
    }
  }
}
