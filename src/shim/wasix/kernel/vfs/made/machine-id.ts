// `/etc/machine-id`: one for each site and person, kept among the shim's own files, which no program sees. It says
// nothing of the computer.

import { MACHINE_ID_FILE as KEY } from '../../../../fs/shim-folders.js'
import { pastHeldRecord } from '../../../../fs/while-held.js'
import type { Kernel } from '../../types.js'
import { isErrno } from '../errno.js'

const FORM = /^[0-9a-f]{32}$/

const made = new WeakMap<Kernel, Promise<string>>()

const fresh = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** The file, once nobody else has it, a second at most: another family of the site may be at it too. */
const opened = async ({ options: { fs } }: Kernel, flags: string): ReturnType<typeof fs.open> => await pastHeldRecord(async () => await fs.open(KEY, flags))

async function read (kernel: Kernel): Promise<string | undefined> {
  const handle = await opened(kernel, 'r')
  try {
    const text = new TextDecoder().decode(await handle.read({ position: 0, length: 32 }))
    return FORM.test(text) ? text : undefined
  } finally {
    await handle.close()
  }
}

async function keep (kernel: Kernel): Promise<string> {
  const id = fresh()
  try {
    const found = await read(kernel)
    if (found !== undefined) return found
  } catch (error) {
    // One that is there and cannot be read stays the site's: it is not written over.
    if (!isErrno(error, 'ENOENT')) return id
  }
  try {
    const handle = await opened(kernel, 'w')
    try { await handle.write({ position: 0, data: new TextEncoder().encode(id) }) } finally { await handle.close() }
  } catch {
    // A site that may write no file has the same id for as long as the program runs.
  }
  return id
}

export async function machineId (kernel: Kernel): Promise<string> {
  let id = made.get(kernel)
  if (id === undefined) made.set(kernel, id = keep(kernel))
  return await id
}
