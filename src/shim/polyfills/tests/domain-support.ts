// One scenario of `domain`, run in the page's own process and polyfills (a fresh copy of every module each time, over a
// throwaway page process that owns the timers) and in a fresh Node beside it, so a test can hold the shim's answer
// equal to Node 24.11.1's. The body is a function body of `(process, log, domain, EventEmitter, AsyncResource)`; `log`
// records a line of what it saw. What an uncaught error that nothing took does is Node's own end of the process and the
// page's report of it, so a scenario that ends that way is compared on `crashed` and on the message, not on a stack.

import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'

export interface DomainResult {
  readonly log: string[]
  /** Whether an error reached the end of the program with nothing to take it: Node ends, the page reports it. */
  readonly crashed: boolean
  /** The messages of the errors that did. */
  readonly crashes: string[]
}

const show = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)

/** The page's functions that a scenario's body calls by their global names. */
const NAMES = ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'process', 'queueMicrotask'] as const
type Saved = Record<(typeof NAMES)[number], unknown>

/** What a test sees of the page it runs in: the page's own `process` and the errors nothing there took. */
export interface Page {
  readonly process: Record<string, unknown> & { domain: unknown, listenerCount: (event: string) => number, hasUncaughtExceptionCaptureCallback: () => boolean, setUncaughtExceptionCaptureCallback: (fn: ((error: unknown) => void) | null) => void }
  readonly crashes: string[]
}

/**
 * Runs `run` over a fresh copy of every module and a throwaway page whose `process` and timers are the globals for as long
 * as it lasts, then puts the globals back. `settle` is how long the loop is given to run what `run` scheduled.
 */
export async function withPage<T> (run: (page: Page) => Promise<T>, settle = 0, natives: Record<string, unknown> = {}): Promise<T> {
  // Vitest puts back, a tick after each call to its runner, the `process.nextTick` it found: let that pass first.
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  vi.resetModules()
  const { installGlobals } = await import('../../globals.js')
  const { NODE_IDENTITY } = await import('../../node-identity.js')
  const crashes: string[] = []
  // What the page's own timers are built over: the engine's functions, or what a test puts in their place.
  const target: Record<string, unknown> = { ...natives }
  const real = { setTimeout: globalThis.setTimeout }
  installGlobals({
    node: NODE_IDENTITY,
    root: '/app',
    tmpdir: '/tmp',
    reportError: (error) => { crashes.push(error instanceof Error ? error.message : String(error)) }
  }, target as never)
  const g = globalThis as unknown as Saved
  const saved = Object.fromEntries(NAMES.map((name) => [name, g[name]])) as Saved
  for (const name of NAMES) if (name !== 'queueMicrotask') (g as Record<string, unknown>)[name] = target[name]
  try {
    const result = await run({ process: target.process as Page['process'], crashes })
    if (settle > 0) await new Promise<void>((resolve) => { real.setTimeout(resolve, settle) })
    return result
  } finally {
    for (const name of NAMES) (g as Record<string, unknown>)[name] = saved[name]
  }
}

/** Runs the body in the page's polyfills. */
export async function inShim (body: string, settle = 80): Promise<DomainResult> {
  const log: string[] = []
  const crashes = await withPage(async (page) => {
    const domain = (await import('../domain.js')).default
    const { EventEmitter } = await import('../events.js')
    const { AsyncResource } = await import('../async-hooks.js')
    try {
      new Function('process', 'log', 'domain', 'EventEmitter', 'AsyncResource', body)(
        page.process, (...args: unknown[]) => { log.push(args.map(show).join(' ')) }, domain, EventEmitter, AsyncResource
      )
    } catch (error) {
      log.push(`BODY THREW ${(error as Error).name} ${(error as { code?: unknown }).code} ${(error as Error).message}`)
    }
    return page.crashes
  }, settle)
  return { log, crashed: crashes.length > 0, crashes: [...crashes] }
}

/** Runs the body in a fresh Node, which ends when nothing is left to run. */
export function inNode (body: string): DomainResult {
  const script = `
const out = { log: [] }
const show = (value) => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
// A line at a time, to descriptor 3: a handler that throws ends Node without an 'exit' event.
const log = (...args) => { require('fs').writeSync(3, JSON.stringify(args.map(show).join(' ')) + '\\n') }
const domain = require('domain')
try {
  new Function('process', 'log', 'domain', 'EventEmitter', 'AsyncResource', ${JSON.stringify(body)})(process, log, domain, require('events'), require('async_hooks').AsyncResource)
} catch (e) {
  log('BODY THREW ' + e.name + ' ' + e.code + ' ' + e.message)
}
`
  const dir = mkdtempSync(join(tmpdir(), 'domain-case-'))
  const errors = openSync(join(dir, 'stderr.txt'), 'w')
  try {
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'ignore', errors, 'pipe'] })
    const reply = (run.output?.[3] ?? '') as string
    closeSync(errors)
    const stderr = readFileSync(join(dir, 'stderr.txt'), 'utf8')
    if (run.status === null) throw new Error(`node did not end: ${stderr}`)
    const lines = reply.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as string)
    const out = { log: lines }
    const crashed = run.status !== 0
    // The line `Error: message` Node prints for an error nothing took, or, for a value that is no Error, `Uncaught ...`; Windows ends its lines with CR LF.
    const crashes = crashed ? stderr.split(/\r?\n/).filter((line) => /^(\w*Error|Uncaught)\b/.test(line)).slice(0, 1).map((line) => line.replace(/^\w*Error(?: \[\w+\])?: /, '')) : []
    return { log: out.log, crashed, crashes }
  } finally {
    try { closeSync(errors) } catch { /* closed above */ }
    rmSync(dir, { recursive: true, force: true })
  }
}
