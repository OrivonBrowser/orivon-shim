// The Worker's side of picked-protocol.ts: an `orivon.fs` for a kernel whose paths under PICKED_KEY are the page's picks and
// whose others are the app's own files. A pick is a place of its own, so a rename across its edge is EXDEV.

import type { FileHandle, FileStat } from '../../contracts/handles.js'
import type { StoreFs } from '../fs/link-store.js'
import { PICKED_KEY, type PickedCall, type PickedReply } from './picked-protocol.js'

export interface PickedChannel {
  /** Gives a message from the page to the channel; true where it was one of these. */
  receive (message: { readonly type: string }): boolean
  fs (own: StoreFs): StoreFs
}

/** `key` is the list of picks or lies under it. */
export const isPickedPath = (key: string): boolean => key === PICKED_KEY || key.startsWith(`${PICKED_KEY}/`)

/** The id of the pick `key` is in, `''` for the list and `undefined` outside it. */
export const pickOf = (key: string): string | undefined =>
  isPickedPath(key) ? key.slice(PICKED_KEY.length + 1).split('/')[0] : undefined

const failure = (code: string, message: string): Error => Object.assign(new Error(message), { code, platformCode: code })

const gone = (): Error => failure('ENOENT', 'the page whose picks these were is gone')

export function createPickedChannel (post: (message: PickedCall) => void): PickedChannel {
  const waiting = new Map<number, { resolve: (value: unknown) => void, reject: (error: unknown) => void, handle: boolean }>()
  let next = 1
  let lost = false

  const ask = async (op: PickedCall['op'], args: readonly unknown[], handle?: number, transfer?: true): Promise<unknown> => {
    // An open file of a pick that is gone answers as one on a disk that was pulled out.
    if (lost) throw handle === undefined ? gone() : failure('EIO', 'the page whose pick this was is gone')
    const id = next++
    return await new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject, handle: handle !== undefined })
      post({ type: 'kernel-pick', id, op, args, ...(handle === undefined ? {} : { handle }) })
    })
  }

  const handleAt = (number: number): FileHandle => {
    let closing: () => void = () => {}
    const closed = new Promise<void>((resolve) => { closing = resolve })
    const handle = {
      id: `picked-${String(number)}`,
      closed,
      close: async () => { try { await ask('close', [], number) } finally { closing() } },
      read: async (opts: { position: number, length: number }) => await ask('read', [opts], number) as Uint8Array,
      // The bytes are the program's memory: a copy crosses.
      write: async ({ position, data }: { position: number, data: Uint8Array }) => await ask('write', [{ position, data: data.slice() }], number) as number,
      stat: async () => await ask('stat', [], number) as FileStat,
      truncate: async (length: number) => { await ask('truncate', [length], number) },
      sync: async () => { await ask('sync', [], number) },
      readable: (): never => { throw failure('ENOSYS', 'a picked file is not streamed to a program') },
      writable: (): never => { throw failure('ENOSYS', 'a picked file is not streamed to a program') }
    }
    return handle as unknown as FileHandle
  }

  return {
    receive (message) {
      if (message.type === 'kernel-picks-gone') {
        lost = true
        for (const { reject, handle } of waiting.values()) reject(handle ? failure('EIO', 'the page whose pick this was is gone') : gone())
        waiting.clear()
        return true
      }
      if (message.type !== 'kernel-pick-reply') return false
      const { id, value, error } = message as Extract<PickedReply, { type: 'kernel-pick-reply' }>
      const one = waiting.get(id)
      if (one === undefined) return true
      waiting.delete(id)
      if (error === undefined) one.resolve(value)
      else one.reject(Object.assign(new Error(error.message), error.code === undefined ? {} : { code: error.code }, error.platformCode === undefined ? {} : { platformCode: error.platformCode }))
      return true
    },
    fs (own) {
      const route = <T>(key: string, here: () => Promise<T>, op: PickedCall['op'], args: readonly unknown[]): Promise<T> =>
        isPickedPath(key) ? ask(op, args) as Promise<T> : here()
      const { rmdir } = own as { readonly rmdir?: (path: string) => Promise<void> }
      const routed: StoreFs = {
        stat: async (path) => await route(path, async () => await own.stat(path), 'stat', [path]),
        // A pick is listed by its names alone, which a caller that asks for kinds is ready for.
        readdir: (async (path: string, ...options: [{ kinds: true }]) => await route<unknown>(path, async () => await own.readdir(path, ...options), 'readdir', [path])) as StoreFs['readdir'],
        mkdir: async (path, options) => { await route(path, async () => { await own.mkdir(path, options) }, 'mkdir', [path, options]) },
        rm: async (path, options) => { await route(path, async () => { await own.rm(path, options) }, 'rm', [path, options]) },
        readFile: async (path) => await route(path, async () => await own.readFile(path), 'readFile', [path]),
        writeFile: async (path, data) => { await route(path, async () => { await own.writeFile(path, data) }, 'writeFile', isPickedPath(path) ? [path, data.slice()] : []) },
        open: async (path, flags) => isPickedPath(path) ? handleAt(await ask('open', [path, flags]) as number) : await own.open(path, flags),
        rename: async (from, to) => {
          if (!isPickedPath(from) && !isPickedPath(to)) { await own.rename(from, to); return }
          if (pickOf(from) !== pickOf(to)) throw failure('EXDEV', 'a picked folder is a place of its own')
          await ask('rename', [from, to])
        }
      }
      // A second name in a picked file's folder; the site's own files make theirs themselves (../fs/link-changes.ts).
      Object.assign(routed, { linkPicked: async (from: string, to: string) => { await ask('link', [from, to]) } })
      // The app's own files alone: whoever removes a picked folder does so in steps (../wasix/kernel/browser-members.ts).
      return typeof rmdir === 'function' ? Object.assign(routed, { rmdir: async (path: string) => { await rmdir.call(own, path) } }) : routed
    }
  }
}
