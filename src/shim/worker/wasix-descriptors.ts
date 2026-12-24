// What a WASIX child has past stderr: the pipes `stdio` asked for and Node's IPC channel. Each is one end of a socket
// pair inside the program's family, as Node on Linux makes them, so read, poll, fork, exec and dup need nothing more.
// This side holds the other end and carries it to the parent: a pipe as the messages of `../child-process/extra-pipe.ts`,
// the channel as Node's JSON lines.

import { PipeEnd } from '../child-process/extra-pipe.js'
import { budgetOf } from '../wasix/kernel/budget.js'
import { waitFor, type Waiter } from '../wasix/kernel/call.js'
import { createSocketPair, type UnixSocket } from '../wasix/kernel/sockets/unix.js'
import type { Call, Kernel, Process } from '../wasix/kernel/types.js'
import type { ParentChannel } from './parent.js'
import type { ToWorker } from './protocol.js'

const READ_SIZE = 64 * 1024

interface End { readonly socket: UnixSocket, readonly call: Call }

/** What the socket layer asks of whoever calls it, for a caller that is no thread of the program: it only waits. */
function hostCall (kernel: Kernel, process: Process): Call {
  const waiter: Waiter = { ended: false, channel: { hasFlag: () => false }, waits: new Set() }
  const call = { kernel, process, thread: waiter, wait: async <T>(...args: Parameters<Call['wait']>) => await waitFor<T>(waiter, ...args as [Parameters<Call['wait']>[0], () => T | undefined, Parameters<Call['wait']>[2]]) }
  return call as unknown as Call
}

async function send ({ socket, call }: End, data: Uint8Array): Promise<void> {
  for (let at = 0; at < data.length;) at += await socket.send(call, data.subarray(at), { noSignal: true })
}

/** Reads until the program's last descriptor of the other end closes. */
async function receive ({ socket, call }: End, take: (data: Uint8Array) => void | Promise<void>): Promise<void> {
  for (;;) {
    let data: Uint8Array
    try {
      const got = await socket.recv(call, READ_SIZE, {})
      data = got.data
      // The parent has no descriptor to put a sent file at, so it is let go.
      got.attached?.drop()
    } catch {
      return
    }
    if (data.length === 0) return
    await take(data)
  }
}

export class ChildDescriptors {
  readonly #parent: ParentChannel
  readonly #pipes = new Map<number, PipeEnd>()
  readonly #ipc: number | undefined
  /** What the parent sent on the channel, written in its order once the channel is there. */
  #writing: Promise<unknown>
  #ready: (end: End) => void = () => {}
  readonly #channel: Promise<End>
  #disconnected = false
  readonly #reading: Array<Promise<void>> = []
  /** Resolves once the program is over: nothing then waits for the parent to read. */
  #over: () => void = () => {}
  readonly #ended = new Promise<void>((resolve) => { this.#over = resolve })

  constructor (parent: ParentChannel, pipes: readonly number[], ipc: number | undefined) {
    this.#parent = parent
    this.#ipc = ipc
    this.#channel = new Promise((resolve) => { this.#ready = resolve })
    this.#writing = this.#channel
    for (const fd of pipes) {
      this.#pipes.set(fd, new PipeEnd({
        data: (data) => { parent.post(data === undefined ? { type: 'pipe', fd } : { type: 'pipe', fd, data }, data === undefined ? [] : [data.buffer as ArrayBuffer]) },
        ack: (bytes) => { parent.post({ type: 'pipe-ack', fd, bytes }) }
      }))
    }
  }

  /** True for a message that was for one of these descriptors. */
  receive (message: ToWorker): boolean {
    if (message.type === 'pipe') this.#pipes.get(message.fd)?.receive(message.data)
    else if (message.type === 'pipe-ack') this.#pipes.get(message.fd)?.acked(message.bytes)
    else if (message.type === 'ipc') this.#say(message.message)
    else if (message.type === 'disconnect') this.#hangUp()
    else return false
    return true
  }

  #say (message: unknown): void {
    if (this.#ipc === undefined) return
    const line = new TextEncoder().encode(`${JSON.stringify(message)}\n`)
    this.#writing = this.#writing.then(async () => { await send(await this.#channel, line) }).catch(() => {})
  }

  #hangUp (): void {
    this.#writing = this.#writing.then(async () => {
      this.#disconnected = true
      ;(await this.#channel).socket.shutdown(true, true)
    }).catch(() => {})
  }

  /** Puts the program's ends at their numbers; called before it has run a call. */
  attach (kernel: Kernel, process: Process): void {
    const open = (fd: number): End => {
      const [theirs, ours] = createSocketPair('stream', budgetOf(kernel), { pid: process.pid, uid: process.credentials.uid, gid: process.credentials.gid })
      // A folder the program starts with keeps its number for paths; the descriptor itself is now the pipe.
      void process.fds.set(fd, theirs)
      return { socket: ours, call: hostCall(kernel, process) }
    }
    for (const [fd, pipe] of this.#pipes) this.#carry(open(fd), pipe)
    if (this.#ipc !== undefined) {
      const end = open(this.#ipc)
      this.#ready(end)
      this.#listen(end)
    }
  }

  #carry (end: End, pipe: PipeEnd): void {
    this.#reading.push(receive(end, async (data) => {
      // Posted at once; the wait is for the parent to make room, which an ended program no longer needs.
      await Promise.race([pipe.write(data).catch(() => {}), this.#ended])
    }).then(() => { pipe.end() }))
    void (async () => {
      let broken = false
      for (;;) {
        const data = await pipe.read()
        if (data.length === 0) break
        // A program that closed its end drops what still comes, so that the parent's writes go on finishing.
        if (!broken) await send(end, data).catch(() => { broken = true })
      }
      if (!broken) end.socket.shutdown(false, true)
    })().catch(() => {})
  }

  #listen (end: End): void {
    const decoder = new TextDecoder()
    let pending = ''
    this.#reading.push(receive(end, (data) => {
      const lines = (pending + decoder.decode(data, { stream: true })).split('\n')
      pending = lines.pop() as string
      for (const line of lines) {
        if (line === '') continue
        let message: unknown
        try {
          message = JSON.parse(line)
        } catch {
          console.error(`orivon WASIX host: the program wrote a line that is no JSON to its IPC channel: ${line.slice(0, 200)}`)
          continue
        }
        this.#parent.post({ type: 'ipc', message })
      }
    }).then(() => { if (!this.#disconnected) this.#parent.post({ type: 'disconnect' }) }))
  }

  /** Once the family is over: all it wrote is with the parent when this resolves. */
  async drained (): Promise<void> {
    this.#over()
    await Promise.all(this.#reading)
  }
}
