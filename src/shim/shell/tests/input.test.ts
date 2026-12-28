// What a parent writes to a shell command waits for the command to take it, as with a pipe.

import { Buffer } from 'buffer'
import { describe, expect, it } from 'vitest'
import type { FromWorker } from '../../worker/protocol.js'
import { shellWorker, type ProgramStarter } from '../run.js'

const starts: ProgramStarter = () => { throw new Error('no program is started here') }

function shell (script: string): { heard: FromWorker[], write: (bytes: number) => void, end: () => void, exited: Promise<void> } {
  const worker = shellWorker({ script, shell: 'sh', spelled: '/bin/sh', argv0: '/bin/sh', line: 1, cwd: '/orivon/app', env: {} }, starts)
  const heard: FromWorker[] = []
  const exited = new Promise<void>((resolve) => {
    worker.onmessage = ({ data }) => { heard.push(data); if (data.type === 'exit') resolve() }
  })
  return { heard, exited, write: (bytes) => { worker.postMessage({ type: 'stdin', data: new Uint8Array(Buffer.alloc(bytes, 'a')) }) }, end: () => { worker.postMessage({ type: 'stdin-end' }) } }
}

const taken = (heard: readonly FromWorker[]): number => heard.reduce((sum, message) => sum + (message.type === 'stdin-ack' ? message.bytes : 0), 0)

describe('input piped into a shell command', () => {
  it('is not said to be taken by a command that reads none of it', async () => {
    const run = shell('true')
    run.write(100_000)
    await run.exited
    expect(taken(run.heard)).toBe(0)
  })

  it('is taken as it comes by a command that reads it whole', async () => {
    const run = shell('wc -c')
    run.write(70_000)
    run.write(30_000)
    run.end()
    await run.exited
    expect(taken(run.heard)).toBe(100_000)
    expect(run.heard.some((message) => message.type === 'output' && Buffer.from(message.data).toString().trim() === '100000')).toBe(true)
  })
})
