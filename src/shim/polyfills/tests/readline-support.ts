// What the tests of the page's `readline.Interface` share: a scenario is run once on Node 24.11.1's `node:readline` and
// once on the page's module, each over its own pair of `PassThrough` streams, and the two transcripts (everything the
// interface wrote to its output, every event it emitted and every answer or error a step produced) must be equal.

import { PassThrough } from 'node:stream'
import nodeReadline from 'node:readline'
import shimReadline from '../readline.js'
import { seen } from './events-support.js'

export type Readline = typeof nodeReadline

export const implementations: ReadonlyArray<readonly [string, Readline]> = [
  ['node', nodeReadline],
  ['shim', shimReadline as unknown as Readline]
]

export interface RigOptions {
  /** Passed to `createInterface`; the input and output are the rig's own. */
  options?: Record<string, unknown>
  /** `output.columns`: left unset on an output that has none. */
  columns?: number
  /** The interface has no output at all. */
  noOutput?: boolean
  /** Whether the output is a TTY, as `output.isTTY` says it. */
  isTTY?: boolean
  /** Pass the four positional arguments of the old form instead of an options object. */
  positional?: { completer?: unknown, terminal?: boolean }
}

export interface Rig {
  /** Typed loosely: a scenario reaches the fields Node documents as read-only (`line`, `cursor`) and the underscore names. */
  rl: any
  input: PassThrough
  output: (PassThrough & { columns?: number, isTTY?: boolean }) | undefined
  log: unknown[]
  /** Records `name` events of the interface in the log, with their arguments. */
  listen: (...names: string[]) => void
  /** Writes a chunk to the input and lets the interface read it. */
  feed: (chunk: string | Buffer) => Promise<void>
}

/** Lets every stream callback already queued run. */
export async function settle (ms = 3): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** Sets `TERM` for the length of `run`: the interface reads it on each prompt, and a terminal run is not the same with `dumb`. */
export async function withTerm<T> (term: string | undefined, run: () => Promise<T> | T): Promise<T> {
  const before = process.env.TERM
  if (term === undefined) delete process.env.TERM
  else process.env.TERM = term
  try { return await run() } finally {
    if (before === undefined) delete process.env.TERM
    else process.env.TERM = before
  }
}

export function makeRig (impl: Readline, rigOptions: RigOptions = {}, log: unknown[] = []): Rig {
  const input = new PassThrough()
  let output: Rig['output']
  if (rigOptions.noOutput !== true) {
    output = new PassThrough() as NonNullable<Rig['output']>
    if (rigOptions.columns !== undefined) output.columns = rigOptions.columns
    if (rigOptions.isTTY !== undefined) output.isTTY = rigOptions.isTTY
    // Writes are recorded where they are made, so their order against the events is kept; the stream itself is never read.
    output.write = ((chunk: unknown, ...rest: unknown[]) => {
      log.push(['out', String(chunk)])
      const callback = rest.find((value) => typeof value === 'function') as (() => void) | undefined
      callback?.()
      return true
    }) as typeof output.write
  }
  // What a terminal's input offers, recorded: the interface asks for raw mode when it opens and gives it back when it closes.
  Object.assign(input, {
    setRawMode (mode: boolean) { log.push(['setRawMode', mode]); (input as unknown as { isRaw: boolean }).isRaw = mode; return input }
  })
  const rl = rigOptions.positional !== undefined
    ? impl.createInterface(input, output, rigOptions.positional.completer as never, rigOptions.positional.terminal)
    : impl.createInterface({ input, ...(output === undefined ? {} : { output }), ...rigOptions.options } as never)
  return {
    rl,
    input,
    output,
    log,
    listen (...names) {
      for (const name of names) rl.on(name, (...args: unknown[]) => { log.push(['event', name, ...args]) })
    },
    async feed (chunk) {
      input.write(chunk)
      await settle()
    }
  }
}

/** What a step threw or returned, in the form two implementations can be compared by. */
export function outcome (run: () => unknown): unknown {
  try {
    const value = run()
    return { returned: value instanceof Promise ? 'promise' : value === undefined ? 'undefined' : typeof value === 'object' ? 'object' : value }
  } catch (error) { return { threw: seen(error) } }
}

export interface Scenario {
  (rigFor: (rigOptions?: RigOptions) => Rig, log: (...entry: unknown[]) => void): Promise<void> | void
}

/** Runs `scenario` on both implementations, each with its own `TERM`, and returns the two transcripts. */
export async function runBoth (scenario: Scenario, term: string | undefined = 'xterm'): Promise<{ node: unknown[], shim: unknown[] }> {
  const transcripts: Record<string, unknown[]> = {}
  for (const [name, impl] of implementations) {
    const rigs: Rig[] = []
    const log: unknown[] = []
    await withTerm(term, async () => {
      await scenario((rigOptions) => { const rig = makeRig(impl, rigOptions, log); rigs.push(rig); return rig }, (...entry) => log.push(entry))
      await settle()
    })
    transcripts[name] = log
    for (const rig of rigs) { try { rig.rl.close() } catch { /* closed by the scenario */ } }
  }
  return { node: transcripts.node as unknown[], shim: transcripts.shim as unknown[] }
}
