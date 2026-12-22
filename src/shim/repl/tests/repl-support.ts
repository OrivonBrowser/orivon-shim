// A scripted session of `repl`, run once on Node 24.11.1's `node:repl` and once on the page's module over a throwaway page
// (a fresh copy of every module, the page's own `process` and timers), each over its own `PassThrough` pair, so a test can
// hold the two transcripts equal. A session is a function body of `({ repl, input, output, send, wait, log, tmp })`: it
// types into `input`, and `log` records a line of what it saw. The transcript is what the REPL wrote to `output` and what
// the session logged.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import nodeRepl from 'node:repl'
import { withPage } from '../../polyfills/tests/domain-support.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'

export interface Transcript {
  readonly out: string
  readonly log: string[]
}

type Session = (ctx: Context) => Promise<void> | void

export interface Context {
  readonly repl: typeof nodeRepl
  readonly input: PassThrough
  readonly output: PassThrough & { isTTY?: boolean, columns?: number }
  /** Types `text` and lets the REPL answer. */
  send: (text: string, ms?: number) => Promise<void>
  wait: (ms: number) => Promise<void>
  log: (...args: unknown[]) => void
  /** The name a file of the session goes by: a path in a real folder for Node, a name under the root of the page's disk for the shim. */
  file: (name: string) => string
  /** What a file of the session holds now, or undefined. */
  read: (name: string) => Promise<string | undefined>
  /** Puts text in a file of the session. */
  write: (name: string, text: string) => Promise<void>
}

const show = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)

interface Files {
  file: Context['file']
  read: Context['read']
  write: Context['write']
}

async function run (repl: typeof nodeRepl, session: Session, realTimers: { setTimeout: typeof setTimeout }, files: Files): Promise<Transcript> {
  const input = new PassThrough()
  const output = new PassThrough() as Context['output']
  let out = ''
  output.on('data', (chunk: Buffer | string) => { out += String(chunk) })
  // A REPL that closes may write once more to a stream it ended: Node's does, and the error is not what a session tests.
  output.on('error', () => {})
  input.on('error', () => {})
  const log: string[] = []
  const wait = async (ms: number): Promise<void> => { await new Promise<void>((resolve) => { realTimers.setTimeout(resolve, ms) }) }
  const send = async (text: string, ms = 12): Promise<void> => { input.write(text); await wait(ms) }
  try {
    await session({ repl, input, output, send, wait, log: (...args) => { log.push(args.map(show).join(' ')) }, ...files })
  } catch (error) {
    log.push(`SESSION THREW ${(error as Error).name} ${(error as Error).message}`)
  }
  return { out, log }
}

/** Node's own `repl` on the session. */
export async function inNode (session: Session): Promise<Transcript> {
  const tmp = mkdtempSync(join(tmpdir(), 'repl-case-'))
  try {
    return await run(nodeRepl, session, { setTimeout }, {
      file: (name) => join(tmp, name),
      read: async (name) => { try { return readFileSync(join(tmp, name), 'utf8') } catch { return undefined } },
      write: async (name, text) => { writeFileSync(join(tmp, name), text) }
    })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** The page's `repl` on the session. */
export async function inShim (session: Session): Promise<Transcript> {
  const real = { setTimeout }
  const disk = await createRealDiskFs()
  const g = globalThis as unknown as Record<string, unknown>
  const before = new Set(Object.getOwnPropertyNames(globalThis))
  // The page's synchronous channel over the same folder: `.save`, `.load` and the history file read and write through it.
  g.orivon = { ...disk.orivon, [Symbol.for('orivon.synchronous')]: { fs: disk.syncFs } }
  try {
    return await withPage(async () => {
      const shim = (await import('../repl.js')).default as unknown as typeof nodeRepl
      return await run(shim, session, real, {
        file: (name) => name,
        read: async (name) => { try { return await disk.readRealFile(name) } catch { return undefined } },
        write: async (name, text) => { await disk.orivon.fs.writeFile(name, new TextEncoder().encode(text)) }
      })
    })
  } finally {
    // What the REPL put on the global object, which it may where the page cannot make a context of its own.
    for (const name of Object.getOwnPropertyNames(globalThis)) if (!before.has(name)) Reflect.deleteProperty(globalThis, name)
    delete g.orivon
    await disk.cleanup?.()
  }
}

/** What a transcript says once the frames of a stack, which name the evaluated code differently, are left out. */
export function withoutFrames (transcript: Transcript): Transcript {
  // Node prints the line of a syntax error and a caret under it before the message; a page's engine does not say where.
  const strip = (text: string): string => text.split('\n').filter((line) => !/^\s+at\s/.test(line)).join('\n')
    // The session's temporary folder in Node's own answers, written with the host's separator (a backslash on Windows).
    .replace(/\S*[\\/]repl-case-[A-Za-z0-9]+[\\/]/g, '')
    .replace(/((?:^|\n)(?:> |\| |s> |l> )+)[^\n]*\n *\^+\n\n?(?=Uncaught SyntaxError)/g, '$1')
  return { out: strip(transcript.out), log: transcript.log.map(strip) }
}
