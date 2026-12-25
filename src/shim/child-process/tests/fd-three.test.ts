// A WASIX child's fourth stdio entry `'pipe'`: `child.stdio[3]`, a Duplex on the program's descriptor 3. The child runs
// the shipped kernel script in a thread of its own (../../worker/tests/support/kernel-worker.ts).

import { once } from 'node:events'
import type { Duplex } from 'node:stream'
import esbuild from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { echoProgram } from '../../wasi/tests/support/programs.js'
import { fixture } from '../../wasix/tests/support/fixture.js'
import { buildGuest } from '../../wasix/tests/support/guest-bundle.mjs'
import { enableEngineFeatures, guestFile } from '../../wasix/tests/support/run-program.js'
import { type ChildProcess, spawn } from '../index.js'

const state = vi.hoisted(() => ({ guest: '', live: 0 }))

vi.mock('../../worker/launch.js', async () => {
  const { NodeKernelWorker } = await import('../../worker/tests/support/kernel-worker.js')
  return {
    loadChildRuntime: () => undefined,
    createChildWorker: () => {
      state.live++
      const worker = new NodeKernelWorker('https://app.test', state.guest)
      const terminate = worker.terminate.bind(worker)
      let gone = false
      worker.terminate = () => { if (!gone) { gone = true; state.live-- }; terminate() }
      return worker
    }
  }
})

const PROGRAMS: Record<string, Uint8Array> = { '/bin/worker.wasm': fixture('held-program'), '/bin/echo.wasm': echoProgram() }
let disk: RealDiskFs

beforeAll(async () => {
  enableEngineFeatures()
  state.guest = guestFile(await buildGuest(esbuild))
}, 60_000)

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: 'https://app.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = PROGRAMS[new URL(url).pathname]
    return bytes === undefined ? new Response(null, { status: 404 }) : new Response(bytes.slice())
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await disk.cleanup()
})

/** The stand-in program in `mode`: it reads its mode where `tool <file> <mode>` puts it. */
function start (mode: string): { child: ChildProcess, fd3: Duplex } {
  const child = spawn('/bin/worker', ['file', mode], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
  return { child, fd3: child.stdio[3] as unknown as Duplex }
}

function collect (stream: NodeJS.ReadableStream | null): Buffer[] {
  const chunks: Buffer[] = []
  stream?.on('data', (chunk: Buffer) => chunks.push(chunk))
  return chunks
}

function counted (length: number): Buffer {
  const bytes = Buffer.alloc(length)
  for (let index = 0; index < length; index++) bytes[index] = index & 0xff
  return bytes
}

/** The child's Worker closes itself, and the page ends it a second later (../../worker/end-later.ts). */
const noneLeft = async (): Promise<void> => { await vi.waitFor(() => { expect(state.live).toBe(0) }, 10_000) }

async function closed (child: ChildProcess): Promise<[number | null, string | null]> {
  return await once(child, 'close') as [number | null, string | null]
}

describe('a pipe at descriptor 3 of a WASIX child', () => {
  it('carries 10 MB each way to a slow reader, holding the writer back, and ends with the writer', async () => {
    const { child, fd3 } = start('echo')
    const done = closed(child)
    const sent = counted(10 * 1024 * 1024)
    let written = false
    fd3.end(sent, () => { written = true })
    await new Promise((resolve) => { setTimeout(resolve, 300) })
    expect(written).toBe(false)
    const back: Buffer[] = []
    for await (const chunk of fd3) back.push(chunk as Buffer)
    expect(Buffer.concat(back).equals(sent)).toBe(true)
    expect(written).toBe(true)
    expect(await done).toEqual([0, null])
    await noneLeft()
  }, 60_000)

  it('has given over what the child wrote last by the time it closes', async () => {
    const { child, fd3 } = start('last')
    const back = collect(fd3)
    const out = collect(child.stdout)
    expect(await closed(child)).toEqual([5, null])
    expect(Buffer.concat(back).equals(counted(300_000))).toBe(true)
    expect(Buffer.concat(out).equals(counted(300_000))).toBe(true)
  }, 60_000)

  it('closes the child when the page destroys it unread, and a destroyed stdout holds nothing back', async () => {
    const { child, fd3 } = start('flood')
    child.stdout?.destroy()
    child.stderr?.destroy()
    const through = once(fd3, 'data') as Promise<[Buffer]>
    expect((await through)[0].toString()).toBe('through')
    fd3.destroy()
    expect((await closed(child))[1]).toBe(null)
  }, 60_000)

  it.each(['SIGTERM', 'SIGINT', 'SIGKILL'] as const)('ends with the child killed by %s', async (signal) => {
    const { child, fd3 } = start('wait')
    const [said] = await once(fd3, 'data') as [Buffer]
    expect(said.toString()).toBe('waiting')
    const ended = once(fd3, 'end')
    fd3.resume()
    const done = closed(child)
    expect(child.kill(signal)).toBe(true)
    await ended
    expect(await done).toEqual([null, signal])
    await noneLeft()
  }, 60_000)

  it('fails what the page writes once the program has ended', async () => {
    const { child, fd3 } = start('last')
    const done = closed(child)
    child.stdout?.resume()
    fd3.resume()
    fd3.on('error', () => {})
    await done
    const failed = await new Promise<Error | null | undefined>((resolve) => { fd3.write('late', resolve) })
    expect(failed).toBeInstanceOf(Error)
  }, 60_000)

  it('is refused by name of the built-in shell and of a program that has no descriptor 3', async () => {
    const [error] = await once(spawn('echo x', [], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], shell: true }), 'error') as [Error]
    expect(error).toMatchObject({ api: 'child_process.spawn options.stdio', message: expect.stringContaining('stdin, stdout and stderr only') as string })
    const child = spawn('/bin/echo', [], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
    const done = new Promise((resolve) => { child.once('close', resolve) })
    const [refused] = await once(child, 'error') as [Error]
    expect(refused).toMatchObject({ api: 'child_process.spawn options.stdio' })
    expect(await done).toBe(-1)
  })
})
