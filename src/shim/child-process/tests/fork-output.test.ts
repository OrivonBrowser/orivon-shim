// What a forked child's `process.stdout.write` sends for text in an encoding and for views that are not bytes, and the
// `'exit'` event of a child that ends on an uncaught error. The expectations are Node 24's.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL } from '../../worker/symbols.js'
import { fork } from '../fork.js'
import { forkModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://fork-output.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async () => new Response('', { headers: { 'content-type': 'text/javascript' } }))
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  await disk.cleanup()
})

interface Proc {
  stdout: { write: (chunk: unknown, encoding?: string) => void }
  exitCode?: number
  on: (event: string, listener: (code: number) => void) => void
}

async function run (program: (proc: Proc) => void): Promise<{ out: Buffer, err: string, code: number | null }> {
  forkModules.set(`${ORIGIN}/out.js`, (scope) => { program((scope as unknown as { process: Proc }).process) })
  const child = fork('/out.js', [], { silent: true })
  const out: Buffer[] = []
  let err = ''
  child.stdout?.on('data', (chunk: Buffer) => { out.push(chunk) })
  child.stderr?.on('data', (chunk) => { err += String(chunk) })
  const code = await new Promise<number | null>((resolve) => child.once('close', (status: number | null) => { resolve(status) }))
  return { out: Buffer.concat(out), err, code }
}

describe('process.stdout.write of a forked child', () => {
  it.each([
    ['6869', 'hex', [0x68, 0x69]],
    ['aGk=', 'base64', [0x68, 0x69]],
    ['\u00e9', 'latin1', [0xe9]],
    ['\u00ff\u0080', 'binary', [0xff, 0x80]],
    ['\u00e9', undefined, [0xc3, 0xa9]]
  ])('writes %j as %s', async (text, encoding, bytes) => {
    expect([...(await run((proc) => { proc.stdout.write(text, encoding) })).out]).toEqual(bytes)
  })

  it('writes the bytes of any view', async () => {
    const words = new Uint16Array([0x6261, 0x6463])
    const { out } = await run((proc) => { proc.stdout.write(words); proc.stdout.write(new DataView(words.buffer, 2)) })
    expect(out.toString()).toBe('abcdcd')
  })

  it('refuses an encoding Node does not know', async () => {
    let code: unknown
    await run((proc) => { try { proc.stdout.write('a', 'nope') } catch (error) { code = (error as { code?: unknown }).code } })
    expect(code).toBe('ERR_UNKNOWN_ENCODING')
  })
})

describe('a forked child that ends on an uncaught error', () => {
  const boom = (): never => { throw new Error('boom') }

  it('emits \'exit\' with 1 after the error is written', async () => {
    const ran = await run((proc) => { proc.on('exit', (code) => { proc.stdout.write(`exit ran ${String(code)} ${String(proc.exitCode)}`) }); boom() })
    expect([ran.out.toString(), ran.code]).toEqual(['exit ran 1 1', 1])
    expect(ran.err).toContain('boom')
  })

  it('ends with the code the listener leaves', async () => {
    expect((await run((proc) => { proc.on('exit', () => { proc.exitCode = 3 }); boom() })).code).toBe(3)
  })

  it('still ends where the listener throws', async () => {
    const ran = await run((proc) => { proc.on('exit', () => { throw new Error('in exit') }); boom() })
    expect(ran.code).toBe(1)
    expect(ran.err).toContain('in exit')
  })
})
