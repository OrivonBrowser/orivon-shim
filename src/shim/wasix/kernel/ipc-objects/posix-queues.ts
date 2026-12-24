// POSIX message queues: the names, the messages in order of priority, and the one process each queue tells when a
// message reaches it empty.

import { LIMITS } from '../limits.js'
import { Changes } from '../changes.js'
import { E, refuse } from '../errno.js'
import type { Process } from '../types.js'
import { need, ownedBy, READ, WRITE, type Owned } from './permissions.js'

/** What Linux lets an ordinary user ask for (`/proc/sys/fs/mqueue`), and what a queue gets without asking. */
export const MAXMSG_MOST = 10
export const MSGSIZE_MOST = 8192
export const QUEUES_MOST = LIMITS.posixQueues
export const PRIORITY_MOST = 32768
const NAME_MOST = 255

export const NOTIFY_SIGNAL = 0
export const NOTIFY_THREAD = 2

export class Notification extends Changes {
  /** Set when a message came, and when it was taken back. */
  outcome: 'fired' | 'removed' | undefined

  constructor (readonly process: Process, readonly how: number, readonly signal: number, readonly value: number, readonly ticket: number) {
    super()
  }

  end (outcome: 'fired' | 'removed'): void {
    this.outcome ??= outcome
    this.changed()
  }
}

export interface Queued { readonly priority: number, readonly data: Uint8Array }

export class PosixQueue extends Changes {
  readonly messages: Queued[] = []
  bytes = 0
  /** Calls blocked in `mq_receive`: they take a message before the notification does. */
  receivers = 0
  notification: Notification | undefined
  readonly mtime = Date.now()

  constructor (readonly perm: Owned, readonly maxmsg: number, readonly msgsize: number) {
    super()
  }

  /** Behind every message of its priority or a higher one. */
  put (message: Queued): void {
    let at = this.messages.length
    while (at > 0 && (this.messages[at - 1] as Queued).priority < message.priority) at--
    this.messages.splice(at, 0, message)
    this.bytes += message.data.length
  }

  take (): Queued {
    const message = this.messages.shift() as Queued
    this.bytes -= message.data.length
    return message
  }

  /** Takes back what `process` asked to be told, if it is the one that asked. */
  forget (process: Process): void {
    if (this.notification?.process !== process) return
    const { notification } = this
    this.notification = undefined
    notification.end('removed')
  }
}

const encoder = new TextEncoder()
/** What Linux's `stat` says of a queue's file, whatever it holds. */
export const STATUS_SIZE = 80n

export function statusOf ({ bytes, notification }: PosixQueue): Uint8Array {
  const signal = notification?.how === NOTIFY_SIGNAL ? notification.signal : 0
  return encoder.encode(`QSIZE:${String(bytes).padEnd(10)} NOTIFY:${String(notification?.how ?? 0).padEnd(5)} SIGNO:${String(signal).padEnd(5)} NOTIFY_PID:${String(notification?.process.pid ?? 0).padEnd(6)}\n`)
}

export class PosixQueues {
  readonly #names = new Map<string, PosixQueue>()
  /** A thread notification that was made, for the thread that waits for it. */
  readonly tickets = new Map<number, Notification>()
  #ticket = 1

  names (): string[] {
    return [...this.#names.keys()]
  }

  /** What reading the queue's file in `/dev/mqueue` says. */
  status (name: string): Uint8Array | undefined {
    const queue = this.#names.get(name)
    return queue === undefined ? undefined : statusOf(queue)
  }

  remove (name: string): boolean {
    return this.#names.delete(name)
  }

  find (name: string): PosixQueue | undefined {
    return this.#names.get(name)
  }

  open (process: Process, name: string, create: boolean, exclusive: boolean, mode: number, attributes: { maxmsg: number, msgsize: number } | undefined, access: number): PosixQueue {
    this.#checkName(name)
    const found = this.#names.get(name)
    if (found !== undefined) {
      if (create && exclusive) refuse(E.EXIST)
      need(process, found.perm, access)
      return found
    }
    if (!create) refuse(E.NOENT)
    const maxmsg = attributes?.maxmsg ?? MAXMSG_MOST
    const msgsize = attributes?.msgsize ?? MSGSIZE_MOST
    if (maxmsg <= 0 || msgsize <= 0 || maxmsg > MAXMSG_MOST || msgsize > MSGSIZE_MOST) refuse(E.INVAL)
    if (this.#names.size >= QUEUES_MOST) refuse(E.NOSPC)
    const queue = new PosixQueue(ownedBy(process, mode & ~process.umask), maxmsg, msgsize)
    this.#names.set(name, queue)
    return queue
  }

  unlink (process: Process, name: string): void {
    this.#checkName(name)
    const found = this.#names.get(name)
    if (found === undefined) refuse(E.NOENT)
    const { euid } = process.credentials
    if (euid !== 0 && euid !== found?.perm.uid) need(process, (found as PosixQueue).perm, READ | WRITE)
    this.#names.delete(name)
  }

  notification (process: Process, how: number, signal: number, value: number): Notification {
    const made = new Notification(process, how, signal, value, this.#ticket++)
    if (how === NOTIFY_THREAD) this.tickets.set(made.ticket, made)
    return made
  }

  #checkName (name: string): void {
    if (name === '') refuse(E.NOENT)
    if (name.includes('/')) refuse(E.ACCES)
    if (name.length > NAME_MOST) refuse(E.NAMETOOLONG)
  }
}
