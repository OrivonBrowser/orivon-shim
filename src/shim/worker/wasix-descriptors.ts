// What a WASIX child has past stderr: the pipes `stdio` asked for and Node's IPC channel. Each is one end of a socket
// pair inside the program's family (../wasix/kernel/ipc.ts), as Node on Linux makes them, so read, poll, fork, exec and
// dup need nothing more. This side holds the other end and carries it to the parent: a pipe as the messages of
// `../child-process/extra-pipe.ts`, the channel as Node's JSON lines.

import { PipeEnd } from '../child-process/extra-pipe.js'
import { createProgramIpc, type ProgramIpc } from '../wasix/kernel/ipc.js'
import type { Kernel, Process } from '../wasix/kernel/types.js'
import type { ParentChannel } from './parent.js'
import type { ToWorker } from './protocol.js'

/** The most taken from either side at once. */
const READ_SIZE = 64 * 1024

/** Reads until the program's last descriptor of the other end closes. */
async function receive (end: ProgramIpc, take: (data: Uint8Array) => void | Promise<void>): Promise<void> {
  for (;;) {
    const data = await end.read(READ_SIZE)
    if (data.length === 0) return
    await take(data)
  }
}

interface Pipe {
  readonly page: PipeEnd
  /** The program's side, once it runs. */
  program?: ProgramIpc
  /** The parent reads no more. */
  closed: boolean
}

export class ChildDescriptors {
  readonly #parent: ParentChannel
  readonly #pipes = new Map<number, Pipe>()
  readonly #ipc: number | undefined
  /** What the parent sent on the channel, written in its order once the channel is there. */
  #writing: Promise<unknown>
  #ready: (end: ProgramIpc) => void = () => {}
  readonly #channel: Promise<ProgramIpc>
  #disconnected = false
  readonly #reading: Array<Promise<void>> = []

  constructor (parent: ParentChannel, pipes: readonly number[], ipc: number | undefined) {
    this.#parent = parent
    this.#ipc = ipc
    this.#channel = new Promise((resolve) => { this.#ready = resolve })
    this.#writing = this.#channel
    for (const fd of pipes) {
      const page = new PipeEnd({
        // What is sent is a copy the pipe made, so it can be transferred.
        data: (data) => { parent.post(data === undefined ? { type: 'pipe', fd } : { type: 'pipe', fd, data }, data === undefined ? [] : [data.buffer as ArrayBuffer]) },
        ack: (bytes) => { parent.post({ type: 'pipe-ack', fd, bytes }) },
        closed: () => { parent.post({ type: 'pipe-closed', fd }) }
      })
      this.#pipes.set(fd, { page, closed: false })
    }
  }

  /** True for a message that was for one of these descriptors. */
  receive (message: ToWorker): boolean {
    if (message.type === 'pipe') this.#pipes.get(message.fd)?.page.receive(message.data)
    else if (message.type === 'pipe-ack') this.#pipes.get(message.fd)?.page.acked(message.bytes)
    else if (message.type === 'pipe-closed') this.#shut(message.fd)
    else if (message.type === 'ipc' || message.type === 'ipc-shim') this.#say(message.message)
    else if (message.type === 'disconnect') this.#hangUp()
    else return false
    return true
  }

  /** The parent closed its end: the program's next write fails, as it does on Linux. */
  #shut (fd: number): void {
    const pipe = this.#pipes.get(fd)
    if (pipe === undefined) return
    pipe.closed = true
    pipe.page.broken()
    pipe.program?.cancel()
  }

  #say (message: unknown): void {
    if (this.#ipc === undefined) return
    const line = new TextEncoder().encode(`${JSON.stringify(message)}\n`)
    this.#writing = this.#writing.then(async () => { await (await this.#channel).write(line) }).catch(() => {})
  }

  #hangUp (): void {
    this.#writing = this.#writing.then(async () => {
      this.#disconnected = true
      const channel = await this.#channel
      channel.end()
      channel.cancel()
    }).catch(() => {})
  }

  /** Puts the program's ends at their numbers; called before it has run a call. */
  attach (kernel: Kernel, process: Process): void {
    const open = (fd: number): ProgramIpc => {
      const { file, page } = createProgramIpc(kernel, process)
      // A folder the program starts with keeps its number for paths; the descriptor itself is now the pipe.
      void process.fds.set(fd, file)
      return page
    }
    for (const [fd, pipe] of this.#pipes) this.#carry(open(fd), pipe)
    if (this.#ipc !== undefined) {
      const end = open(this.#ipc)
      this.#ready(end)
      this.#listen(end)
    }
  }

  #carry (program: ProgramIpc, pipe: Pipe): void {
    const { page } = pipe
    pipe.program = program
    if (pipe.closed) program.cancel()
    this.#reading.push((async () => {
      for (;;) {
        const data = await program.read(READ_SIZE)
        if (data.length === 0) { page.end(); return }
        try { await page.write(data) } catch { program.cancel(); return }
      }
    })())
    void (async () => {
      for (;;) {
        const data = await page.read(READ_SIZE, false)
        if (data.length === 0) { program.end(); return }
        // A program that reads no more: its parent's next write fails.
        try { await program.write(data) } catch { page.refuse(); return }
      }
    })()
  }

  #listen (end: ProgramIpc): void {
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

  /** Once the family is over: all it wrote is with the parent when this resolves, which nothing then waits to read. */
  async drained (): Promise<void> {
    for (const { page } of this.#pipes.values()) page.unpaced()
    await Promise.all(this.#reading)
  }
}
