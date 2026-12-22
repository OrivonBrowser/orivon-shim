// `shell.trashItem`: the site's private folder holds a trash of its own, laid out as a Linux desktop's
// (`~/.local/share/Trash/files`, a `.trashinfo` beside each entry), so what an app told the person they could restore is
// still there. Entries older than 30 days are removed at the first deletion of a page.

export interface TrashFs {
  lstat: (path: string) => Promise<unknown>
  realpath: (path: string) => Promise<string>
  mkdir: (path: string, options: { recursive: true }) => Promise<unknown>
  readdir: (path: string) => Promise<string[]>
  readFile: (path: string, encoding: 'utf8') => Promise<string>
  writeFile: (path: string, data: string, options: { flag: 'wx' }) => Promise<void>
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

export function createTrash (home: () => string): (fs: TrashFs, path: string) => Promise<void> {
  let cleaned = false
  return async (fs, path) => {
    // Throws `fs`'s own error for a path that is not there, or not the site's, before anything is made.
    await fs.lstat(path)
    // A relative path is read as `fs` reads it, and a link is moved, not what it points at.
    const source = path.startsWith('/') ? plain(path) : plain(await fs.realpath(path))
    const trash = `${plain(home())}/.local/share/Trash`
    if (`${trash}/`.startsWith(`${source === '/' ? '' : source}/`)) throw Object.assign(new Error(`EACCES: permission denied, ${path} holds the trash itself`), { code: 'EACCES' })
    await fs.mkdir(`${trash}/files`, { recursive: true })
    await fs.mkdir(`${trash}/info`, { recursive: true })
    if (!cleaned) {
      cleaned = true
      await removeOld(fs, trash, Date.now()).catch((error: unknown) => { console.warn('shell.trashItem: old entries of the trash could not be removed', error) })
    }
    const name = source.slice(source.lastIndexOf('/') + 1)
    const info = `[Trash Info]\nPath=${source.split('/').map(encodeURIComponent).join('/')}\nDeletionDate=${local(new Date())}\n`
    for (let count = 1; ; count++) {
      const entry = count === 1 ? name : `${name}.${String(count)}`
      try {
        // The info file takes the name, so two deletions at once never share an entry.
        await fs.writeFile(`${trash}/info/${entry}.trashinfo`, info, { flag: 'wx' })
      } catch (error) {
        if ((error as { code?: string }).code === 'EEXIST') continue
        throw error
      }
      try {
        await fs.rename(path, `${trash}/files/${entry}`)
      } catch (error) {
        await fs.rm(`${trash}/info/${entry}.trashinfo`, { recursive: true, force: true })
        throw error
      }
      return
    }
  }
}
