// Files with no name: `memfd_create`'s, and `open` with O_TMPFILE, whose file `linkat` of /proc/self/fd/N can name later.
// In the site's files an unnamed file is one under a hidden name, removed when its last descriptor closes.

import { Oflags } from '../../../wasi/preview1/flags.js'
import { onReleased } from '../descriptors.js'
import type { Call, OpenFile } from '../types.js'
import { fail, isErrno } from './errno.js'
import { RegularFile } from './file.js'
import { MemoryFile, MemoryFs, SEAL_GROW, SEAL_SEAL, SEAL_SHRINK, SEAL_WRITE, type MemoryFileNode } from './memory.js'
import { ABANDONED_MS, makeHardLink, unlinkFile } from './names.js'
import { openPath } from './open.js'
import { Right } from './positioned.js'
import { renameUnlessThere } from './rename-new.js'
import { hiddenName } from './unnamed-left.js'
import { HIDDEN_PREFIX, join, type Vfs } from './vfs.js'
import { isPickedPath } from '../picked/place.js'

const RIGHTS = 0x1fffffffn

/** Where each file with no name is, so that `linkat` can name it. */
const hidden = new WeakMap<OpenFile, { readonly path: string }>()
const unlinkable = new WeakMap<MemoryFileNode, MemoryFs>()
const families = new WeakMap<Vfs, MemoryFs>()

let made = 0

function anonymousFs (vfs: Vfs): MemoryFs {
  let fs = families.get(vfs)
  if (fs === undefined) {
    fs = new MemoryFs()
    families.set(vfs, fs)
  }
  return fs
}

/** A `memfd_create` file: sealable only if asked for, and otherwise sealed against seals. */
export function memoryFileFd (vfs: Vfs, sealable: boolean): MemoryFile {
  const fs = anonymousFs(vfs)
  const name = `memfd-${++made}`
  const node = fs.create(name)
  node.seals = sealable ? 0 : SEAL_SEAL
  node.mode = 0o777
  const file = fs.open(node, 0, Right.FD_READ | Right.FD_WRITE | RIGHTS)
  fs.unlink(name)
  return file
}

/** A memfd that holds `bytes` and takes no more change: what the page's server sends. */
export function sealedMemoryFile (vfs: Vfs, bytes: Uint8Array): MemoryFile {
  const file = memoryFileFd(vfs, true)
  anonymousFs(vfs).resize(file.node, bytes.length)
  file.node.data.set(bytes)
  file.node.written = true
  file.node.seals = SEAL_SEAL | SEAL_SHRINK | SEAL_GROW | SEAL_WRITE
  return file
}

const swept = new WeakMap<Vfs, Set<string>>()

/** Removes the unnamed files in `folder` that nobody says are anybody's (unnamed-left.ts), the first time a family makes one there. */
async function sweep (vfs: Vfs, folder: string, key: string): Promise<void> {
  let folders = swept.get(vfs)
  if (folders === undefined) swept.set(vfs, folders = new Set())
  if (folders.has(key)) return
  folders.add(key)
  const before = BigInt(Date.now() - ABANDONED_MS) * 1_000_000n
  for (const name of key === '.' ? await vfs.rootNames.list() : await vfs.fs.readdir(key)) {
    if (!name.startsWith(HIDDEN_PREFIX)) continue
    const path = join(folder, name)
    try {
      if ((await vfs.stat('/', path, false, undefined)).mtimNs < before) await unlinkFile(vfs, undefined, '/', path)
    } catch (error) {
      // Another program closed it, or removed it, meanwhile.
      if (!isErrno(error, 'ENOENT')) throw error
    }
  }
}

/** `open(folder, O_TMPFILE | ...)`: `exclusive` (O_EXCL) makes a file no `linkat` can name. */
export async function openUnnamed (vfs: Vfs, call: Call, folder: string, rights: bigint, fdflags: number, exclusive: boolean): Promise<OpenFile> {
  const at = await vfs.stat('/', folder, true, call)
  if (at.filetype !== 3) fail('ENOTDIR')
  const found = await vfs.resolve('/', folder, true, call)
  if (found.place.kind === 'memory') {
    const memory = vfs.memory(found.place)
    const name = `${HIDDEN_PREFIX}${++made}`
    const key = found.place.key === '' ? name : `${found.place.key}/${name}`
    const node = memory.create(key)
    const file = memory.open(node, fdflags, rights)
    memory.unlink(key)
    if (!exclusive) unlinkable.set(node, memory)
    return file
  }
  // No file of ours is hidden in the person's folder, and a FAT disk makes no unnamed file either.
  if (found.place.kind === 'files' && isPickedPath(found.place.key)) fail('ENOTSUP')
  if (found.place.kind === 'files') {
    await sweep(vfs, found.path, found.place.key).catch((error: unknown) => { console.warn('orivon WASIX host: abandoned unnamed files were not removed', error) })
  }
  const path = join(found.path, found.place.kind === 'files' ? await hiddenName(call.kernel, vfs, found.place.key) : `${HIDDEN_PREFIX}${crypto.randomUUID()}`)
  const file = await openPath(vfs, call, { base: '/', path, follow: false, oflags: Oflags.CREAT | Oflags.EXCL, rights, fdflags })
  if (file instanceof RegularFile) file.node.unnamed = true
  if (!exclusive) hidden.set(file, { path })
  // The close waits for the removal: `rmdir` of the folder, called next, must find it empty.
  onReleased(file, async () => {
    if (!(file instanceof RegularFile) || file.node.unnamed !== true) return
    await unlinkFile(vfs, undefined, '/', path).catch((error: unknown) => {
      if (!isErrno(error, 'ENOENT')) console.error('orivon WASIX host: an unnamed file was not removed', error)
    })
  })
  return file
}

/** `linkat(.../proc/self/fd/N, to, AT_SYMLINK_FOLLOW)`: names a file that has none. */
export async function linkUnnamed (vfs: Vfs, call: Call, file: OpenFile, toBase: string, to: string, named: () => Promise<string> = async () => fail('EPERM')): Promise<void> {
  const target = await vfs.resolve(toBase, to, false, call)
  if (await exists(vfs, call, target.path)) fail('EEXIST')
  if (file instanceof MemoryFile) {
    const fs = unlinkable.get(file.node) ?? fail('ENOENT')
    if (target.place.kind !== 'memory' || vfs.memory(target.place) !== fs) fail('EXDEV')
    fs.adopt(file.node, target.place.key)
    unlinkable.delete(file.node)
    return
  }
  const from = hidden.get(file)
  // A file with a name is linked by it; one opened with O_EXCL and no name can have none.
  if (from === undefined) {
    if (!(file instanceof RegularFile)) fail('EPERM')
    if (file.node.unnamed === true) fail('ENOENT')
    return await makeHardLink(vfs, call, '/', await named(), false, '/', target.path)
  }
  await renameUnlessThere(vfs, call, '/', from.path, '/', target.path)
  if (file instanceof RegularFile) file.node.unnamed = false
  hidden.delete(file)
}

async function exists (vfs: Vfs, call: Call, path: string): Promise<boolean> {
  try {
    await vfs.stat('/', path, false, call, true)
    return true
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false
    throw error
  }
}
