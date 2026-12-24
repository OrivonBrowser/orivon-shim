// A picked path in a Worker (a forked child, a worker thread): the dialog ran in the page, which holds the pick's handle, so
// this realm's table knows nothing of the id. The handle here sends each call to the page (../worker/served-picks.ts), and
// what kind of pick it is is asked at the first call.

import type { DirectoryHandle, FileHandle } from '../../contracts/handles.js'
import { orivonIfAny } from '../orivon-global.js'
import { PICKS, type PickCalls } from '../worker/symbols.js'

/** How this realm reaches the picks of the page above it, or `undefined` in the page itself. */
export function pickCalls (): PickCalls | undefined {
  return (orivonIfAny() as { [PICKS]?: PickCalls } | undefined)?.[PICKS]
}

export type PickKind = { readonly kind: 'file', readonly name: string } | { readonly kind: 'directory' }

export async function kindElsewhere (calls: PickCalls, id: string): Promise<PickKind> {
  return await calls(id, 'kind', []) as PickKind
}

const forward = (calls: PickCalls, id: string) => (member: string) => async (...args: unknown[]): Promise<never> => await calls(id, member, args) as never

export function folderElsewhere (calls: PickCalls, id: string): DirectoryHandle {
  const call = forward(calls, id)
  return {
    id,
    closed: new Promise(() => {}),
    close: async () => {},
    stat: call('stat'),
    readdir: call('readdir'),
    mkdir: call('mkdir'),
    rm: call('rm'),
    rmdir: call('rmdir'),
    rename: call('rename'),
    readFile: call('readFile'),
    writeFile: call('writeFile'),
    open: call('open'),
    watch: call('watch')
  }
}

export function fileElsewhere (calls: PickCalls, id: string): FileHandle {
  const call = forward(calls, id)
  const noStreams = (): never => { throw new Error('a file picked in the page has no streams of its own in a Worker') }
  return {
    id,
    closed: new Promise(() => {}),
    close: async () => {},
    stat: call('stat'),
    read: call('read'),
    write: call('write'),
    truncate: call('truncate'),
    sync: call('sync'),
    readable: noStreams,
    writable: noStreams
  }
}
