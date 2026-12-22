// `net.Server#listen(path)` and `net.connect(path)` inside the app: a Unix socket or a Windows pipe between the app's
// own parts. A path in the app's files gets an entry there (`../../fs/socket-entries.ts`); any other path, a pipe name
// and an abstract name are held in the registry alone. A program of the computer that listens on a path is not
// reachable: a connect to it finds no file, `ENOENT`, as where that program is not running.

import type { TcpServer, TcpSocket } from '../../../contracts/handles.js'
import { createSocketEntry, removeSocketEntry } from '../../fs/socket-entries.js'
import { getOrivon } from '../../orivon-global.js'
import { systemError } from '../../node-errors.js'
import { kHandleRef, ownLiveness, trackHandle } from '../handle-ref.js'
import { connectTo, register } from './bus.js'
import { followLinks, localPath, tooLong, type LocalPath } from './paths.js'

/** Node's error for a listen on a path: `port` is -1 there. */
function listenFailure (code: string, path: string): Error {
  const error = Object.assign(systemError(code, 'listen', { address: path }), { port: -1 })
  // Node words a failed listen with the system's text, this one included.
  if (code === 'EINVAL') error.message = `listen EINVAL: invalid argument ${path}`
  return error
}

const connectFailure = (code: string, path: string): Error => systemError(code, 'connect', { address: path })

/** The entries this realm is removing, so a listen right after a close finds the path free. */
const removing = new Map<string, Promise<void>>()

/**
 * The listens of this realm not yet bound. Node binds in the call, so a connect made after a listen waits for those
 * before it asks for a server.
 */
const binding = new Set<Promise<void>>()

function codeOf (error: unknown): string {
  const { platformCode, code } = error as { platformCode?: unknown, code?: unknown }
  return typeof platformCode === 'string' ? platformCode : String(code)
}

/** What a failed exclusive create of the entry reads as: a path that exists is taken, any other failure is Node's EACCES. */
function createFailure (error: unknown, path: string): Error {
  const code = codeOf(error)
  return listenFailure(code === 'EEXIST' || code === 'exists' ? 'EADDRINUSE' : 'EACCES', path)
}

/** Binds `path`: the listener a `net.Server` reads connections from, or a rejection with Node's error. */
export async function listenLocal (path: string): Promise<TcpServer> {
  const bound = bindLocal(path)
  const done = (): void => { binding.delete(settled) }
  const settled: Promise<void> = bound.then(done, done)
  binding.add(settled)
  return await bound
}

async function bindLocal (path: string): Promise<TcpServer> {
  if (tooLong(path)) throw listenFailure('EINVAL', path)
  // The path itself is the new entry, so only its folders are followed.
  const where = await followLinks(localPath(path), false)
  await removing.get(where.key)
  const registration = await register(where.key)
  if (registration === null) throw listenFailure('EADDRINUSE', path)
  if (where.inApp !== undefined) {
    try {
      await createSocketEntry(where.inApp)
    } catch (error) {
      await registration.close()
      throw createFailure(error, path)
    }
  }
  let closed: Promise<void> | undefined
  const reference = trackHandle(ownLiveness())
  const server: TcpServer & { [kHandleRef]: (held: boolean) => void } = {
    [kHandleRef]: reference.set,
    id: `local:${where.key}`,
    closed: new Promise<void>(() => {}),
    connections: registration.connections,
    localAddress: path,
    localPort: 0,
    close: async () => {
      closed ??= (async () => {
        const gone = removeEntry(where)
        removing.set(where.key, gone)
        await registration.close()
        await gone
        if (removing.get(where.key) === gone) removing.delete(where.key)
        reference.release()
      })()
      await closed
    }
  }
  return server
}

async function removeEntry (where: LocalPath): Promise<void> {
  if (where.inApp === undefined) return
  // The app may have removed the entry itself, as many programs do before they listen again.
  await removeSocketEntry(where.inApp).catch(() => {})
}

/** Whether `path` has something at it that is no socket server of this app's: a stale entry or an ordinary file. */
async function somethingAt (where: LocalPath): Promise<boolean> {
  if (where.inApp === undefined) return false
  try {
    await getOrivon().fs.stat(where.inApp)
    return true
  } catch {
    return false
  }
}

/** Connects to the server of `path`, or rejects as Node does: `ENOENT` where nothing is, `ECONNREFUSED` where no one listens. */
export async function connectLocal (path: string, signal: AbortSignal, pending = trackHandle(ownLiveness())): Promise<TcpSocket> {
  // `pending` holds the thread from the call until the connection, which holds it itself, is there or has failed.
  // Read before the first await: a listen made after this call is not waited for.
  const ahead = [...binding]
  try {
    if (ahead.length > 0) await Promise.all(ahead)
    return await dialLocal(path, signal)
  } finally {
    pending.release()
  }
}

async function dialLocal (path: string, signal: AbortSignal): Promise<TcpSocket> {
  if (tooLong(path)) throw connectFailure('EINVAL', path)
  const where = await followLinks(localPath(path), true)
  // A server closing this path takes its entry with it, as Node's does before close() returns.
  await removing.get(where.key)
  const socket = await connectTo(where.key, signal)
  if (socket !== null) return socket
  throw connectFailure(await somethingAt(where) ? 'ECONNREFUSED' : 'ENOENT', path)
}
