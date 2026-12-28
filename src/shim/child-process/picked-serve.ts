// The page's side of ../worker/picked-protocol.ts: a WASIX program's calls on what the person picked, made through the pick's
// own handle. A path that no live pick answers is ENOENT, and an open file of a pick that was given back is EIO, as on a
// disk that was pulled out.

import type { FileHandle } from '../../contracts/handles.js'
import { PICKED_ROOT, pickedIds, resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { pickedOpen, pickedReadFile, pickedRename, pickedStat, pickedReaddir, pickedMkdir, pickedRm, pickedWriteFile, pickedLink, pickedTarget } from '../fs/picked.js'
import { holdBeside, letGoBeside } from '../fs/picked-beside.js'
import type { Abandonable } from '../fs/picked-file.js'
import { rootDirectoryHandle } from '../fs/root.js'
import { PICKED_KEY, type PickedCall, type PickedError, type PickedReply } from '../worker/picked-protocol.js'

const failure = (code: string, message: string): Error => Object.assign(new Error(message), { code })

/** The target of `key`, which the kernel wrote; `undefined` for the list of picks itself. */
function targetOf (key: unknown, syscall: string): ReturnType<typeof pickedTarget> {
  if (typeof key !== 'string' || (key !== PICKED_KEY && !key.startsWith(`${PICKED_KEY}/`))) throw failure('ENOENT', 'not a picked path')
  const path = `/${key}`
  return resolvePickedPath(path)?.status === 'list' ? undefined : pickedTarget(path, syscall)
}

/** A name directly in the list of picks. */
const isInList = (key: string): boolean => key.startsWith(`${PICKED_KEY}/`) && !key.slice(PICKED_KEY.length + 1).includes('/')

const folder = (): { size: number, isFile: boolean, isDirectory: boolean, mtimeMs: number } => ({ size: 0, isFile: false, isDirectory: true, mtimeMs: 0 })

/** What a broker's refusal of a withdrawn pick means to a program: nothing is there, or the disk has gone. */
function errorOf (error: unknown, onHandle: boolean): PickedError {
  const { message, code, platformCode, orivonCode } = error as { message?: string, code?: string, platformCode?: string, orivonCode?: string }
  const withdrawn = [code, orivonCode].some((each) => each === 'revoked' || each === 'closed')
  const named = withdrawn ? (onHandle ? 'EIO' : 'ENOENT') : undefined
  return {
    message: message ?? 'the call on a picked file failed',
    ...(named !== undefined ? { code: named, platformCode: named } : { ...(code === undefined ? {} : { code }), ...(platformCode === undefined ? {} : { platformCode }) })
  }
}

export interface PickedServer {
  /** Serves one of the child's messages; true where it was one of these. */
  receive (message: { readonly type: string }): boolean
  /** Gives back every file the child had open. */
  dispose (): void
}

export function createPickedServer (post: (reply: PickedReply) => void): PickedServer {
  const open = new Map<number, { readonly handle: FileHandle, readonly path: string, readonly append: boolean }>()
  let next = 1
  let done = false
  /** This program's claim on the folders of picked files it uses (../fs/picked-beside.ts). */
  const holder = {}
  const held = (key: unknown, syscall: string): ReturnType<typeof targetOf> => {
    const target = targetOf(key, syscall)
    if (target !== undefined && target.folder === undefined) holdBeside(target.id, holder)
    return target
  }

  const onHandle = async (call: PickedCall): Promise<unknown> => {
    const held = open.get(call.handle as number)
    if (held === undefined) throw failure('EBADF', 'no such open file')
    // Forgotten since: the file is gone from the program's reach, whatever the handle would still do.
    if (call.op !== 'close' && resolvePickedPath(held.path)?.status === 'stale') throw failure('EIO', 'the pick behind this file was given back')
    const { handle } = held
    const [first] = call.args
    switch (call.op) {
      case 'read': return await handle.read(first as { position: number, length: number })
      case 'write': {
        const write = first as { position: number, data: Uint8Array }
        // A picked file's one handle knows no append mode, and the end may have moved: the person's editor writes too.
        return await handle.write(held.append ? { position: (await handle.stat()).size, data: write.data } : write)
      }
      case 'stat': return await handle.stat()
      case 'truncate': await handle.truncate(first as number); return undefined
      case 'sync': await handle.sync(); return undefined
      case 'close': open.delete(call.handle as number); await handle.close(); return undefined
      default: throw failure('EINVAL', `not a call on an open file: ${call.op}`)
    }
  }

  const onPath = async (call: PickedCall): Promise<unknown> => {
    const [first, second] = call.args
    if (call.op === 'rename') {
      const [from, to] = [held(first, 'rename'), held(second, 'rename')]
      if (from === undefined || to === undefined) throw failure('EBUSY', 'the list of picks cannot be moved')
      await pickedRename(from, to, first as string)
      return undefined
    }
    if (call.op === 'link') {
      const [from, to] = [held(first, 'link'), held(second, 'link')]
      if (from === undefined || to === undefined) throw failure('EPERM', 'the list of picks holds no links')
      await pickedLink(from, to)
      return undefined
    }
    // Nothing is made in the list itself, which is not the person's folder.
    if (call.op === 'mkdir' && typeof first === 'string' && isInList(first) && resolvePickedPath(`/${first}`)?.status === 'stale') throw failure('EACCES', 'only what the person picks is listed here')
    const target = held(first, call.op === 'readdir' ? 'scandir' : call.op)
    if (target === undefined) {
      if (call.op === 'stat') return folder()
      if (call.op === 'readdir') return pickedIds()
      // Opened to be listed, as the C library opens a folder.
      if (call.op === 'open' && second === 'r') { const number = next++; open.set(number, { handle: rootDirectoryHandle(), path: PICKED_ROOT, append: false }); return number }
      throw failure('EACCES', 'only what the person picks is listed here')
    }
    switch (call.op) {
      case 'stat': return await pickedStat(target)
      case 'readdir': return [...await pickedReaddir(target)]
      case 'mkdir': await pickedMkdir(target, second as { recursive?: boolean } | undefined); return undefined
      case 'rm': await pickedRm(target, second as { recursive?: boolean } | undefined); return undefined
      case 'readFile': return await pickedReadFile(target)
      case 'writeFile': await pickedWriteFile(target, second as Uint8Array); return undefined
      case 'open': {
        const handle = await pickedOpen(target, second as string)
        if (done) { await handle.close(); throw failure('ENOENT', 'the program has ended') }
        const number = next++
        open.set(number, { handle, path: target.path, append: String(second).startsWith('a') })
        return number
      }
      default: throw failure('EINVAL', `not a call on a path: ${call.op}`)
    }
  }

  return {
    receive (message) {
      if (message.type !== 'kernel-pick') return false
      const call = message as PickedCall
      const handled = call.handle !== undefined
      void (handled ? onHandle(call) : onPath(call)).then(
        (value) => { if (!done) post({ type: 'kernel-pick-reply', id: call.id, ...(value === undefined ? {} : { value }) }) },
        (error: unknown) => { if (!done) post({ type: 'kernel-pick-reply', id: call.id, error: errorOf(error, handled) }) })
      return true
    },
    dispose () {
      done = true
      // What the program never closed is not saved: a file it was half through writing stays beside the person's.
      for (const { handle } of open.values()) void ((handle as Abandonable).abandon?.() ?? handle.close()).catch(() => {})
      open.clear()
      letGoBeside(holder)
    }
  }
}
