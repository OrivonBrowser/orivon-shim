// One scenario run on Node's own `fs` and on the shim's, each over a real folder holding the same files, so a test holds
// the two outcomes equal. The scenario gets the `fs/promises` and `fs` of its side, a way to name a file there, and a way to
// read one back off the disk.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { nodeScratch } from './beside-node.js'
import { loadShim, unloadShim } from './shim-on-disk.js'

type NodeFs = typeof import('node:fs')
/**
 * `fs/promises` as the scenarios use it. `open` answers `any`: the scenarios read members that Node's published types leave
 * out of `FileHandle` (its event emitter, `getAsyncId`, the fields of a stream made over it), and what they hold is compared
 * with Node's own answer, not with a type.
 */
type NodePromises = Omit<typeof import('node:fs/promises'), 'open'> & { open: (path: string, flags?: string, mode?: number) => Promise<any> }

export interface Side {
  readonly name: 'node' | 'shim'
  readonly fs: NodeFs
  readonly promises: NodePromises
  /** The path the side's own calls take for the file `name` of the folder. */
  readonly path: (name: string) => string
  /** What the file `name` holds on the disk now, as text. */
  readonly read: (name: string) => Promise<string>
}

export type Files = Readonly<Record<string, string | Uint8Array>>

/** `scenario` on Node's side, then on the shim's: what each answered, for a test to compare. */
export async function onBothSides<T> (files: Files, scenario: (side: Side) => Promise<T>): Promise<{ node: T, shim: T }> {
  const scratch = nodeScratch()
  try {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(scratch.dir, name)), { recursive: true })
      writeFileSync(join(scratch.dir, name), content)
    }
    const node = await scenario({
      name: 'node',
      fs: await import('node:fs'),
      promises: await import('node:fs/promises'),
      path: (name) => join(scratch.dir, name),
      read: async (name) => readFileSync(join(scratch.dir, name), 'utf8')
    })
    const loaded = await loadShim()
    for (const [name, content] of Object.entries(files)) {
      const folder = dirname(name)
      if (folder !== '.') await loaded.disk.orivon.fs.mkdir(folder, { recursive: true })
      await loaded.disk.orivon.fs.writeFile(name, typeof content === 'string' ? new TextEncoder().encode(content) : content)
    }
    const shim = await scenario({
      name: 'shim',
      fs: loaded.fs as unknown as NodeFs,
      promises: loaded.fs.promises as unknown as NodePromises,
      path: (name) => name,
      read: async (name) => await loaded.disk.readRealFile(name)
    })
    return { node, shim }
  } finally {
    scratch.cleanup()
    await unloadShim()
  }
}

/** A call's answer, or the name, code, syscall and message of what it threw. */
export async function settle (run: () => unknown): Promise<unknown> {
  try {
    return { value: await run() }
  } catch (error) {
    const { name, code, syscall, message } = error as { name?: unknown, code?: unknown, syscall?: unknown, message?: unknown }
    return { threw: { name, code, syscall, message } }
  }
}

/** The bytes a view covers as text, a byte that is not text shown as a dot. */
export function textOf (view: ArrayBufferView): string {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('latin1').replaceAll('\0', '.')
}

export const filled = (length: number, byte: number): Buffer => Buffer.alloc(length, byte)

export const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }
