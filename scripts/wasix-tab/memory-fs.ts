// An `orivon.fs` in memory for a page that runs one program: the files it is started with, and what it writes.
import { isRootPath } from '../../src/shim/fs/root.js'

interface File { data: Uint8Array, size: number, mtimeMs: number }
const files = new Map<string, File>()
const folders = new Set<string>([''])

const key = (path: string): string => path.split('/').filter((part) => part !== '' && part !== '.').join('/')
const parent = (name: string): string => name.slice(0, Math.max(0, name.lastIndexOf('/')))
function fail (code: string, errno: string): never {
  throw Object.assign(new Error(errno), { name: 'OrivonError', code, platformCode: errno })
}
function checked (path: string): string {
  if (isRootPath(path)) fail('denied', 'EPERM')
  return key(path)
}
const found = (name: string): File => files.get(name) ?? fail('notFound', 'ENOENT')
const statOf = (name: string): { size: number, isFile: boolean, isDirectory: boolean, mtimeMs: number } => {
  if (folders.has(name)) return { size: 4096, isFile: false, isDirectory: true, mtimeMs: 0 }
  if (!files.has(name)) inFolder(name)
  const file = found(name)
  return { size: file.size, isFile: true, isDirectory: false, mtimeMs: file.mtimeMs }
}
function resize (file: File, size: number): void {
  if (size > file.data.length) {
    const grown = new Uint8Array(Math.max(size, file.data.length * 2))
    grown.set(file.data.subarray(0, file.size))
    file.data = grown
  } else if (size < file.size) file.data.fill(0, size, file.size)
  file.size = size
  file.mtimeMs = Date.now()
}
/** Nothing is on the disk any more. */
export function clear (): void {
  files.clear()
  folders.clear()
  folders.add('')
}
/** Refuses a name that lies in what is no folder, as a disk does. */
function inFolder (name: string): void {
  if (folders.has(parent(name))) return
  for (let above = parent(name); above !== ''; above = parent(above)) if (files.has(above)) fail('internal', 'ENOTDIR')
  fail('notFound', 'ENOENT')
}
export function put (path: string, data: Uint8Array): void {
  const name = key(path)
  for (let folder = parent(name); folder !== ''; folder = parent(folder)) folders.add(folder)
  files.set(name, { data: data.slice(), size: data.length, mtimeMs: Date.now() })
}

function handle (name: string, file: File, appends: boolean): object {
  return {
    id: name,
    closed: new Promise(() => {}),
    close: async () => {},
    read: async ({ position, length }: { position: number, length: number }) => file.data.slice(Math.min(position, file.size), Math.min(position + length, file.size)),
    write: async ({ position, data }: { position: number, data: Uint8Array }) => {
      const at = appends ? file.size : position
      if (at + data.length > file.size) resize(file, at + data.length)
      file.data.set(data, at)
      return data.length
    },
    stat: async () => ({ size: file.size, isFile: true, isDirectory: false, mtimeMs: file.mtimeMs }),
    truncate: async (length: number) => { resize(file, length) },
    sync: async () => {}
  }
}

/** A folder opened to be read, as the browser's disk opens one: it says what it is, and a read of it fails. */
const folderHandle = (name: string): object => ({
  id: name,
  closed: new Promise(() => {}),
  close: async () => {},
  read: async () => fail('internal', 'EISDIR'),
  stat: async () => statOf(name)
})

export const memoryFs = {
  readFile: async (path: string) => { const file = found(checked(path)); return file.data.slice(0, file.size) },
  writeFile: async (path: string, data: Uint8Array) => { put(checked(path), data) },
  open: async (path: string, flags: string) => {
    const name = checked(path)
    if (folders.has(name)) {
      if (flags.includes('x')) fail('exists', 'EEXIST')
      if (flags !== 'r') fail('internal', 'EISDIR')
      return folderHandle(name)
    }
    inFolder(name)
    if (flags.startsWith('r') && !files.has(name)) fail('notFound', 'ENOENT')
    if (flags.includes('x') && files.has(name)) fail('exists', 'EEXIST')
    if (flags.startsWith('w') || !files.has(name)) put(name, new Uint8Array(0))
    return handle(name, found(name), flags.startsWith('a'))
  },
  mkdir: async (path: string, options?: { recursive?: boolean }) => {
    const name = checked(path)
    if (folders.has(name) || files.has(name)) { if (options?.recursive === true) return; fail('exists', 'EEXIST') }
    if (options?.recursive !== true) inFolder(name)
    for (let folder = name; folder !== ''; folder = parent(folder)) folders.add(folder)
  },
  readdir: async (path: string) => {
    const name = key(path)
    if (!folders.has(name)) fail(files.has(name) ? 'internal' : 'notFound', files.has(name) ? 'ENOTDIR' : 'ENOENT')
    return [...folders, ...files.keys()].filter((entry) => entry !== '' && parent(entry) === name).map((entry) => entry.slice(name === '' ? 0 : name.length + 1))
  },
  stat: async (path: string) => statOf(key(path)),
  rm: async (path: string, options?: { recursive?: boolean }) => {
    const name = checked(path)
    if (files.delete(name)) return
    if (!folders.has(name)) { inFolder(name); fail('notFound', 'ENOENT') }
    const inside = (entry: string): boolean => entry.startsWith(`${name}/`)
    if (options?.recursive !== true) fail('internal', 'EISDIR')
    for (const entry of [...files.keys()].filter(inside)) files.delete(entry)
    for (const entry of [...folders].filter(inside)) folders.delete(entry)
    folders.delete(name)
  },
  rename: async (from: string, to: string) => {
    const [a, b] = [checked(from), checked(to)]
    const file = files.get(a)
    inFolder(a)
    if (file === undefined && !folders.has(a)) fail('notFound', 'ENOENT')
    inFolder(b)
    if (a === b) return
    if (file !== undefined) {
      if (folders.has(b)) fail('internal', 'EISDIR')
      files.delete(a)
      files.set(b, file)
      return
    }
    if (files.has(b)) fail('internal', 'ENOTDIR')
    if (b.startsWith(`${a}/`)) fail('internal', 'EINVAL')
    if ([...folders, ...files.keys()].some((entry) => entry.startsWith(`${b}/`))) fail('internal', 'ENOTEMPTY')
    for (const set of [...files.keys()].filter((entry) => entry.startsWith(`${a}/`))) { files.set(b + set.slice(a.length), found(set)); files.delete(set) }
    for (const folder of [...folders].filter((entry) => entry === a || entry.startsWith(`${a}/`))) { folders.delete(folder); folders.add(b + folder.slice(a.length)) }
  }
}
