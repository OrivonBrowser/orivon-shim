// The facts behind the worker_threads and thread-related `process` rows of support.json that say what a thread does
// where Node's worker differs or agrees: each case reads the row's note, runs the shim, and where Node answers it runs
// Node 24.11.1's own `node:worker_threads` beside it, so a note is held to what the code does.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Worker as NodeWorker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { Worker } from '../child-process/thread.js'
import type { SupportTable } from '../support-table.js'
import { restrictThreadProcess } from '../worker/thread-process.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../support.json', import.meta.url)), 'utf8')) as SupportTable

/** The note of the row of `module` that lists `member`. */
function noteOf (module: string, member: string): string {
  const row = table.modules.find((each) => each.runtime === 'node' && each.name === module)?.rows.find((each) => each.members.includes(member))
  if (row === undefined) throw new Error(`no row of ${module} lists ${member}`)
  return row.note
}

/** What a Node worker posts or ends with for `code`, run as a string. */
async function nodeWorker (code: string | URL, options: Record<string, unknown> = {}): Promise<unknown> {
  const worker = new NodeWorker(code, options)
  return await new Promise((resolve) => {
    worker.once('message', resolve)
    worker.once('error', (error: Error) => { resolve(`error ${error.message}`) })
    worker.once('exit', (exit) => { setTimeout(() => { resolve(`exit ${String(exit)}`) }, 50) })
  })
}

describe('process.abort in a thread', () => {
  it('refuses with ERR_WORKER_UNSUPPORTED_OPERATION where a forked child ends, and the row says so', async () => {
    const node = await nodeWorker(`const { parentPort } = require('worker_threads'); try { process.abort() } catch (e) { parentPort.postMessage([e.name, e.code, e.message]) }`, { eval: true })
    expect(node).toEqual(['TypeError', 'ERR_WORKER_UNSUPPORTED_OPERATION', 'process.abort() is not supported in workers'])

    const proc: Record<string, unknown> = { abort: () => 'a fork would end', umask: () => 18, report: undefined }
    restrictThreadProcess(proc, 1)
    expect(() => (proc.abort as () => void)()).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_WORKER_UNSUPPORTED_OPERATION', message: 'process.abort() is not supported in workers' }))

    const note = noteOf('process', 'abort')
    expect(note).toMatch(/A forked child ends[^.]*SIGABRT/)
    expect(note).toMatch(/A thread refuses `abort\(\)` with `ERR_WORKER_UNSUPPORTED_OPERATION`/)
    expect(note).not.toMatch(/forked child or a thread ends/)
  })
})

describe('new Worker(new URL(data:))', () => {
  it('is refused by name where Node runs it as a module, and the row says so', async () => {
    const source = new URL('data:text/javascript,import { parentPort } from "node:worker_threads"; parentPort.postMessage("from data")')
    expect(await nodeWorker(source)).toBe('from data')
    expect(() => new Worker(source)).toThrow(expect.objectContaining({ name: 'OrivonShimError', api: 'worker_threads.Worker', reason: 'unimplemented' }))
    expect(noteOf('worker_threads', 'Worker')).toMatch(/A `data:` URL as the script is refused by name, where Node runs it as a module/)
  })
})
