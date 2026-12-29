// The unnamed files (anonymous.ts) of a family that was ended with its tab, which had no turn to remove them. Each family
// that makes one holds a lock of its own while it lives and first writes, under the lock's name, which folders it makes them
// in. The next family to start removes the files of whoever holds no lock any more: no age is asked.

import { UNNAMED_FOLDER } from '../../../fs/shim-folders.js'
import { lockName } from '../lock-holds.js'
import type { Kernel } from '../types.js'
import { isErrno } from './errno.js'
import { ask, openHandleAt } from './host.js'
import { HIDDEN_PREFIX, type Vfs } from './vfs.js'

/** Settles when the last program of the family is over. */
const over = async (kernel: Kernel): Promise<unknown> => await ((kernel as Kernel & { readonly ended?: Promise<unknown> }).ended ?? new Promise(() => {}))

async function write (vfs: Vfs, key: string, text: string): Promise<void> {
  const handle = await openHandleAt(vfs.fs, key, 'w')
  try {
    await ask(async () => { await handle.write({ position: 0, data: new TextEncoder().encode(text) }) })
  } finally {
    await handle.close()
  }
}

async function read (vfs: Vfs, key: string): Promise<string> {
  const handle = await openHandleAt(vfs.fs, key, 'r')
  try {
    const { size } = await ask(async () => await handle.stat())
    return new TextDecoder().decode(await ask(async () => await handle.read({ position: 0, length: size })))
  } finally {
    await handle.close()
  }
}

const lockOf = (family: string): string => lockName(`${UNNAMED_FOLDER}/${family}`)
const locksOf = (kernel: Kernel): Pick<LockManager, 'request'> | undefined => kernel.options.locks ?? (globalThis.navigator as { locks?: LockManager } | undefined)?.locks ?? undefined

class Family {
  readonly id = crypto.randomUUID()
  readonly #folders = new Set<string>()
  #ready: Promise<boolean> | undefined
  #written: Promise<void> = Promise.resolve()

  /** Settles once the family holds its lock; false where the browser has none. */
  #held (kernel: Kernel): Promise<boolean> {
    return this.#ready ??= new Promise<boolean>((resolve) => {
      const locks = locksOf(kernel)
      if (locks === undefined) { resolve(false); return }
      locks.request(lockOf(this.id), {}, async () => { resolve(true); await over(kernel) }).catch(() => { resolve(false) })
    })
  }

  /** Before the first unnamed file in `folder` is made. */
  async makesIn (kernel: Kernel, vfs: Vfs, folder: string): Promise<void> {
    if (this.#folders.has(folder)) { await this.#written; return }
    this.#folders.add(folder)
    this.#written = this.#written.catch(() => {}).then(async () => {
      if (!await this.#held(kernel)) return
      await ask(async () => { await vfs.fs.mkdir(UNNAMED_FOLDER, { recursive: true }) })
      await write(vfs, `${UNNAMED_FOLDER}/${this.id}`, JSON.stringify([...this.#folders]))
    })
    await this.#written
  }
}

const families = new WeakMap<Kernel, Family>()

/** The name the next unnamed file of the family in `folder` is hidden under. */
export async function hiddenName (kernel: Kernel, vfs: Vfs, folder: string): Promise<string> {
  let family = families.get(kernel)
  if (family === undefined) families.set(kernel, family = new Family())
  // A file that is not swept is better than none.
  await family.makesIn(kernel, vfs, folder).catch((error: unknown) => { console.warn('orivon WASIX host: where unnamed files are was not kept', error) })
  return `${HIDDEN_PREFIX}${family.id}-${crypto.randomUUID()}`
}

async function removeOf (vfs: Vfs, family: string): Promise<void> {
  const mark = `${UNNAMED_FOLDER}/${family}`
  const folders = JSON.parse(await read(vfs, mark) || '[]') as string[]
  for (const folder of folders) {
    const names = folder === '.' ? await vfs.rootNames.list() : await ask(async () => await vfs.fs.readdir(folder)).catch((error: unknown) => { if (isErrno(error, 'ENOENT') || isErrno(error, 'ENOTDIR')) return []; throw error })
    for (const name of names) {
      if (!name.startsWith(`${HIDDEN_PREFIX}${family}-`)) continue
      const key = folder === '.' ? name : `${folder}/${name}`
      await ask(async () => { await vfs.fs.rm(key) }).catch((error: unknown) => { if (!isErrno(error, 'ENOENT')) throw error })
      await vfs.rootNames.gone(key)
    }
  }
  await ask(async () => { await vfs.fs.rm(mark) })
}

/** Removes what families that are over left. One call where none did. */
export async function removeLeft (kernel: Kernel, vfs: Vfs): Promise<void> {
  const locks = locksOf(kernel)
  if (locks === undefined) return
  let marks: readonly string[]
  try {
    marks = await ask(async () => await vfs.fs.readdir(UNNAMED_FOLDER))
  } catch {
    return
  }
  for (const family of marks) {
    await locks.request(lockOf(family), { ifAvailable: true }, async (lock) => {
      if (lock !== null) await removeOf(vfs, family)
    }).catch((error: unknown) => { if (!isErrno(error, 'ENOENT')) console.warn('orivon WASIX host: abandoned unnamed files were not removed', error) })
  }
}
