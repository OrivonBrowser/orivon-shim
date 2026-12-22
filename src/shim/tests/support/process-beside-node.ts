// One case of `process`, run in the page's own process (globals.ts, on a throwaway target) and in a fresh Node beside it,
// each with its stderr captured, so a test can hold the shim's answer equal to Node's. The body is a function body of
// `(process, log, ...modules)`: it may call `process.emitWarning` and the like, and `log` records a line of what it saw;
// a module a case asks for by name (`stream`) follows, the page's own on one side and Node's on the other. What a body
// throws is recorded as the error's name, code, message and the first line of its stack. What the program writes to
// stdout is recorded too: in Node, the file its stdout is; in the page, the console's lines, each ended with a newline.

import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { LINUX_DEFAULT_HIGH_WATER_MARK } from './linux-stream-defaults.js'

export interface CaseResult {
  /** What went through `process.stderr.write`. */
  readonly stderr: string
  /** What reached descriptor 1 (the page: the console's lines). */
  readonly stdout: string
  /** What reached descriptor 2 without `process.stderr.write` (the page: the console's error lines), as `process._rawDebug` writes. */
  readonly rawStderr: string
  readonly log: string[]
  readonly thrown: { name: string, code: unknown, message: string, header: string } | null
}

/** How long each side waits for what a case started (events, writes) before its result is read: 20 ms unless a case asks for more. */
const SETTLE_MS = 20
const settle = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

function thrownOf (error: unknown): CaseResult['thrown'] {
  const e = error as Error & { code?: unknown }
  return { name: e.name, code: e.code, message: e.message, header: String(e.stack).split('\n')[0] ?? '' }
}

const show = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)

/** A page's process, and the chunks its `stderr.write` was given (unless it is left alone, `capture` false). */
export function pageProcess (capture = true): { process: ShimProcess, target: GlobalsTarget, chunks: string[] } {
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  const process = target.process as ShimProcess
  const chunks: string[] = []
  if (capture) process.stderr.write = (chunk: unknown): boolean => { chunks.push(String(chunk)); return true }
  return { process, target, chunks }
}

/** `(node:1234)` is the pid of whichever process printed it. */
const unPid = (text: string): string => text.replace(/\(node:\d+\)/g, '(node:PID)')

export async function inPage (body: string, modules: Record<string, unknown> = {}, settleMs = SETTLE_MS): Promise<CaseResult> {
  const { process, chunks } = pageProcess()
  const log: string[] = []
  const lines: string[] = []
  const raw: string[] = []
  const spy = vi.spyOn(console, 'log').mockImplementation((text: unknown) => { lines.push(`${String(text)}\n`) })
  const rawSpy = vi.spyOn(console, 'error').mockImplementation((text: unknown) => { raw.push(`${String(text)}\n`) })
  let thrown: CaseResult['thrown'] = null
  try {
    new Function('process', 'log', ...Object.keys(modules), body)(process, (...args: unknown[]) => { log.push(args.map(show).join(' ')) }, ...Object.values(modules))
  } catch (error) {
    thrown = thrownOf(error)
  }
  await settle(settleMs)
  spy.mockRestore()
  rawSpy.mockRestore()
  return { stderr: unPid(chunks.join('')), stdout: lines.join(''), rawStderr: raw.join(''), log, thrown }
}

export function inNode (body: string, modules: readonly string[] = [], settleMs = SETTLE_MS): CaseResult {
  // The child is given Linux's default stream buffer, as the page has (Node on Windows keeps 16 KiB), before it makes a stream.
  const script = `
require('stream').setDefaultHighWaterMark(false, ${LINUX_DEFAULT_HIGH_WATER_MARK})
const out = { stderr: '', log: [], thrown: null }
const show = (value) => typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)
process.stderr.write = (chunk) => { out.stderr += String(chunk); return true }
const log = (...args) => { out.log.push(args.map(show).join(' ')) }
try {
  new Function('process', 'log', ...${JSON.stringify(modules)}, ${JSON.stringify(body)})(process, log, ...${JSON.stringify(modules)}.map((name) => require(name)))
} catch (e) {
  out.thrown = { name: e.name, code: e.code, message: e.message, header: String(e.stack).split('\\n')[0] }
}
setTimeout(() => { require('fs').writeSync(3, JSON.stringify(out)) }, Number(process.env.ORIVON_CASE_SETTLE_MS))
`
  const dir = mkdtempSync(join(tmpdir(), 'process-case-'))
  const file = join(dir, 'stdout.txt')
  const fd = openSync(file, 'w')
  const errors = openSync(join(dir, 'stderr.txt'), 'w')
  try {
    // Files, as the page has: Node makes a different stream over a pipe.
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', fd, errors, 'pipe'], env: { ...process.env, ORIVON_CASE_SETTLE_MS: String(settleMs) } })
    const reply = (run.output?.[3] ?? '') as string
    if (reply === '') throw new Error(`node failed: ${readFileSync(join(dir, 'stderr.txt'), 'utf8')}`)
    closeSync(fd)
    const out = JSON.parse(reply) as Omit<CaseResult, 'stdout' | 'rawStderr'>
    closeSync(errors)
    // Node on Windows writes `_rawDebug` through the C runtime's text mode, which ends each line with CRLF; Node on Linux with LF.
    const rawStderr = readFileSync(join(dir, 'stderr.txt'), 'utf8')
    return { ...out, stderr: unPid(out.stderr), stdout: readFileSync(file, 'utf8'), rawStderr: process.platform === 'win32' ? rawStderr.replace(/\r\n/g, '\n') : rawStderr }
  } finally {
    try { closeSync(errors) } catch { /* closed above */ }
    rmSync(dir, { recursive: true, force: true })
  }
}
