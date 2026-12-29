// A pipeline whose left side may never end: each command runs as a shell of its own beside the others, its output
// going down to the next one as it is written. A command whose reader has gone is ended by SIGPIPE at its next write.
// `cat`, `head` and the line-by-line filters pass their input on as it comes; every other utility reads it whole.

import { Buffer } from 'buffer'
import type { Stage } from './rewrite.js'

export interface Input {
  readInput: () => Promise<Uint8Array>
  /** `taken` is called once a command has the bytes; only input from outside the shell is told. */
  feedInput: (sink: { write: (data: Uint8Array, taken?: () => void) => void, end: () => void }) => void
}

export interface Io extends Input {
  write: (stream: 'stdout' | 'stderr', data: Uint8Array) => void
  signal: AbortSignal
  /** Takes what runs on when the shell ends, where the shell is one whose end is told by itself: another waits for it. */
  leave?: (left: Left) => void
}

/** What a shell leaves running. */
export interface Left {
  /** It holds the shell's own output. */
  readonly holds: boolean
  readonly done: Promise<unknown>
  /** `signal` as `SIGTERM`. */
  kill: (signal: string) => void
}

/** Runs one stage as a shell over `io`; `stdin` is what it reads where `io` is not asked. */
export type RunStage = (script: string, io: Io, stdin?: Uint8Array) => Promise<number>

class Channel implements Input {
  #chunks: Uint8Array[] = []
  #ended = false
  #sink: { write: (data: Uint8Array) => void, end: () => void } | undefined
  /** Set once the reader is gone. */
  closed = false

  write (data: Uint8Array): void {
    if (this.#sink === undefined) this.#chunks.push(data)
    else this.#sink.write(data)
  }

  end (): void {
    this.#ended = true
    this.#sink?.end()
  }

  async readInput (): Promise<Uint8Array> {
    return await new Promise((done) => {
      const all: Uint8Array[] = []
      this.feedInput({ write: (data) => { all.push(data) }, end: () => { done(Buffer.concat(all)) } })
    })
  }

  feedInput (sink: { write: (data: Uint8Array) => void, end: () => void }): void {
    this.#sink = sink
    for (const chunk of this.#chunks.splice(0)) sink.write(chunk)
    if (this.#ended) sink.end()
  }
}

/** How many lines or bytes `head` passes, where its arguments are only that. */
function headLimit (args: readonly string[]): { count: number, bytes: boolean } | undefined {
  const text = args.join(' ')
  const found = /^(?:|-n ?(\d+)|-(\d+)|-c ?(\d+)|--lines=(\d+))$/.exec(text)
  if (found === null) return undefined
  return found[3] === undefined ? { count: Number(found[1] ?? found[2] ?? found[4] ?? 10), bytes: false } : { count: Number(found[3]), bytes: true }
}

/** Whether running the command over each group of whole lines answers what running it over all of them would. */
function lineByLine (words: readonly string[]): boolean {
  const [name = '', ...args] = words
  const flags = args.filter((arg) => arg.startsWith('-') && arg.length > 1)
  const operands = args.length - flags.length
  if (name === 'grep') return operands === 1 && flags.every((flag) => /^-[EFGPivwxoqah]+$|^--(color|colour)(=\w+)?$|^--line-buffered$/.test(flag))
  if (name === 'sed') return operands === 1 && flags.every((flag) => /^-[Eru]+$/.test(flag)) && /^s(.).*\1.*\1[gip0-9]*$/.test(args.at(-1) ?? '')
  if (name === 'tr') return operands <= 2 && flags.every((flag) => flag === '-d')
  if (name === 'cut') return flags.length === args.length && flags.every((flag) => /^-[dfcb]./.test(flag))
  return false
}

const later = async (): Promise<void> => { await new Promise((done) => setTimeout(done, 0)) }

async function filter (stage: Stage, from: Channel, io: Io, run: RunStage, close: () => void): Promise<number | undefined> {
  const [name, ...args] = stage.words ?? []
  const head = name === 'head' ? headLimit(args) : undefined
  const through = (name === 'cat' && args.every((arg) => arg === '-' || arg === '-u')) || head !== undefined
  if (!through && (stage.words === undefined || !lineByLine(stage.words))) return undefined
  const quiet = name === 'grep' && args.some((arg) => /^-[a-z]*q/i.test(arg))
  return await new Promise((done, fail) => {
    let left = head?.count ?? 0
    let kept: Uint8Array = new Uint8Array(0)
    let status = through ? 0 : 1
    let ran = false
    let finished = false
    let work = Promise.resolve()
    const finish = (code: number): void => {
      if (finished) return
      finished = true
      close()
      done(code)
    }
    const batch = async (data: Uint8Array): Promise<void> => {
      if (finished) return
      ran = true
      const code = await run(stage.script, io, data)
      if (code === 0) status = 0
      else if (code > 1) status = code
      if (code === 0 && quiet) finish(0)
    }
    const take = (data: Uint8Array): void => {
      if (finished) return
      if (head !== undefined) {
        let length = 0
        if (head.bytes) { length = Math.min(left, data.byteLength); left -= length } else {
          while (left > 0 && length < data.byteLength) {
            const end = data.indexOf(10, length)
            if (end === -1) { length = data.byteLength; break }
            length = end + 1
            left--
          }
        }
        if (length > 0) io.write('stdout', data.subarray(0, length))
        if (left === 0) finish(0)
      } else if (through) io.write('stdout', data)
      else {
        const all = Buffer.concat([kept, data])
        const whole = all.lastIndexOf(10) + 1
        kept = all.subarray(whole)
        if (whole > 0) work = work.then(async () => { await batch(all.subarray(0, whole)) })
      }
    }
    io.signal.addEventListener('abort', () => { finish(141) }, { once: true })
    if (head?.count === 0) { finish(0); return }
    from.feedInput({
      write: take,
      end: () => {
        if (!through && kept.byteLength > 0) { const last = kept; work = work.then(async () => { await batch(last) }) }
        // A filter given nothing still runs once: what it answers then is the tool's own status.
        work = work.then(async () => { if (!through && !ran) await batch(new Uint8Array(0)) })
        work.then(() => { finish(status) }, fail)
      }
    })
  })
}

/** `yes` writes until its reader goes. */
async function yes (args: readonly string[], io: Io): Promise<number> {
  const line = `${args.length === 0 ? 'y' : args.join(' ')}\n`
  const chunk = Buffer.from(line.repeat(Math.max(1, Math.floor(8192 / line.length))))
  while (!io.signal.aborted) {
    io.write('stdout', chunk)
    await later()
  }
  return 141
}

/** The status of each command, first to last. */
export async function pipeline (stages: readonly Stage[], io: Io, run: RunStage): Promise<number[]> {
  const channels = stages.slice(1).map(() => new Channel())
  return await Promise.all(stages.map(async (stage, index) => {
    const from = channels[index - 1]
    const to = channels[index]
    const controller = new AbortController()
    const forward = (): void => { controller.abort(io.signal.reason) }
    io.signal.addEventListener('abort', forward, { once: true })
    const own: Io = {
      signal: controller.signal,
      readInput: from === undefined ? io.readInput : async () => await from.readInput(),
      feedInput: from === undefined ? io.feedInput : (sink) => { from.feedInput(sink) },
      write: (stream, data) => {
        if (to === undefined || (stream === 'stderr' && !stage.errors)) io.write(stream, data)
        else if (to.closed) controller.abort('SIGPIPE')
        else to.write(data)
      }
    }
    const close = (): void => { if (from !== undefined) from.closed = true }
    try {
      if (stage.words?.[0] === 'yes') return await yes(stage.words.slice(1), own)
      const passed = from === undefined ? undefined : await filter(stage, from, own, run, close)
      const status = passed ?? await run(stage.script, own)
      return controller.signal.reason === 'SIGPIPE' ? 141 : status
    } finally {
      close()
      to?.end()
      io.signal.removeEventListener('abort', forward)
    }
  }))
}
