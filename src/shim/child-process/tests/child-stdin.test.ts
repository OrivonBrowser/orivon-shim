// What a child reads on descriptor 0, beside Node: the same child source and the same parent steps run on Node's
// child_process and on the shim's, whose children run the real Worker runtime in real threads, so a synchronous read
// blocks as it does in a page's Worker.

import * as nodeCp from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { echoProgram } from '../../wasi/tests/support/programs.js'
import { PIPE_BYTES, PipeReader, PipeWriter, STDIN_PIPE } from '../../worker/stdin-pipe.js'
import { fork as shimFork } from '../fork.js'
import { Worker as ShimThread } from '../thread.js'
import { threadFolder } from './support/thread-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/thread-worker.js')).createThreadWorker, loadChildRuntime: () => undefined }))

/** One child per reading style. Each writes what it read to stdout. */
const CHILDREN: Record<string, string> = {
  sum: `import fs from 'fs'
const text = fs.readFileSync(0, 'utf8')
process.stdout.write(text.length + ' ' + text.split('\\n').reduce((sum, line) => sum + Number(line.split(' ')[0] || 0), 0))`,
  path: `import fs from 'fs'
process.stdout.write(fs.readFileSync('/dev/stdin', 'utf8'))`,
  lines: `import fs from 'fs'
const byte = Buffer.alloc(1)
let line = ''
while (fs.readSync(0, byte, 0, 1) === 1) {
  if (byte[0] === 10) { process.stdout.write('<' + line + '>'); line = '' } else line += byte.toString()
}
process.stdout.write('end:' + line)`,
  mixed: `import fs from 'fs'
process.stdin.once('data', (chunk) => {
  process.stdin.pause()
  const rest = fs.readFileSync(0)
  process.stdout.write(String(chunk.length + rest.length) + ' ' + String(chunk[0]) + ' ' + String(rest[rest.length - 1]))
})`,
  stream: `let all = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { all += chunk })
process.stdin.on('end', () => { process.stdout.write(all) })`,
  iterate: `let size = 0
for await (const chunk of process.stdin) size += chunk.length
process.stdout.write(String(size))`,
  callback: `import fs from 'fs'
const buffer = Buffer.alloc(64)
let all = ''
const next = () => fs.read(0, buffer, 0, 64, null, (error, count) => {
  if (error) throw error
  if (count === 0) return process.stdout.write(all)
  all += buffer.toString('utf8', 0, count)
  next()
})
next()`,
  late: `import fs from 'fs'
setTimeout(() => { process.stdout.write(String(fs.readFileSync(0).length)) }, 150)`,
  blocked: `import fs from 'fs'
process.stdout.write('waiting')
fs.readFileSync(0)`,
  three: `import fs from 'fs'
const buffer = Buffer.alloc(3)
fs.readSync(0, buffer, 0, 3)
process.stdout.write('kid ' + buffer)`,
  wasi: `import { WASI } from 'wasi'
const wasi = new WASI({ version: 'preview1' })
const { instance } = await WebAssembly.instantiate(new Uint8Array(${JSON.stringify([...echoProgram()])}), wasi.getImportObject())
process.exitCode = wasi.start(instance)`,
  thread: `import fs from 'fs'
import { parentPort } from 'worker_threads'
const sync = fs.readFileSync(0, 'utf8')
let own = ''
process.stdin.on('data', (chunk) => { own += chunk })
process.stdin.on('end', () => { parentPort.postMessage(sync + '|' + own) })`
}

let folder = ''
let disk: RealDiskFs

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'orivon-stdin-'))
  threadFolder.path = folder
  disk = await createRealDiskFs()
  for (const [name, source] of Object.entries(CHILDREN)) {
    await writeFile(join(folder, `${name}.node.mjs`), source)
    await esbuild.build({
      stdin: { contents: source, resolveDir: import.meta.dirname, sourcefile: `${name}.js` },
      bundle: true, format: 'esm', platform: 'browser', outfile: join(folder, `${name}.mjs`), plugins: [shimEsbuildPlugin()], logLevel: 'silent'
    })
  }
  vi.stubGlobal('location', { origin: 'https://app.test' })
  vi.stubGlobal('orivon', disk.orivon)
}, 120_000)

afterAll(async () => {
  vi.unstubAllGlobals()
  await disk.cleanup()
  await rm(folder, { recursive: true, force: true })
})

type Fork = (name: string) => nodeCp.ChildProcess
const onNode: Fork = (name) => nodeCp.fork(join(folder, `${name}.node.mjs`), [], { silent: true })
const onShim: Fork = (name) => shimFork(`/${name}.mjs`, [], { silent: true }) as unknown as nodeCp.ChildProcess

async function outcome (child: nodeCp.ChildProcess): Promise<{ out: string, err: string, code: number | null, signal: string | null }> {
  let out = ''
  let err = ''
  child.stdout?.on('data', (chunk) => { out += String(chunk) })
  child.stderr?.on('data', (chunk) => { err += String(chunk) })
  return await new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code, signal) => { resolve({ out, err: err.replace(/.*(Warning|trace-warnings).*\n/g, ''), code, signal }) })
  })
}

/** Runs the steps on both, and answers what Node did once the shim did the same. */
async function both (name: string, feed: (child: nodeCp.ChildProcess) => void | Promise<void>): Promise<string> {
  const run = async (start: Fork): ReturnType<typeof outcome> => {
    const child = start(name)
    const done = outcome(child)
    await feed(child)
    return await done
  }
  const expected = await run(onNode)
  expect(await run(onShim)).toEqual(expected)
  expect(expected.err).toBe('')
  return expected.out
}

const tick = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

/** 20 pieces of about 52 KB, each line starting with its number. */
const PIECES = Array.from({ length: 20 }, (_, piece) => Array.from({ length: 512 }, (_, line) => `${String(piece * 512 + line)} ${'x'.repeat(94)}\n`).join(''))

describe('a child reading its piped stdin', () => {
  it('sums 1 MB written in 20 pieces with readFileSync(0)', async () => {
    const out = await both('sum', async (child) => {
      for (const piece of PIECES) { child.stdin?.write(piece); await tick(2) }
      child.stdin?.end()
    })
    expect(out.split(' ')[1]).toBe(String((10240 * 10239) / 2))
  }, 60_000)

  // Windows has no /dev/stdin.
  it.skipIf(process.platform === 'win32')('reads /dev/stdin, as Node does from a shell\'s pipe', async () => {
    const expected = nodeCp.execSync(`printf 'by name' | "${process.execPath}" "${join(folder, 'path.node.mjs')}"`).toString()
    const child = onShim('path')
    const done = outcome(child)
    child.stdin?.end('by name')
    expect(await done).toEqual({ out: expected, err: '', code: 0, signal: null })
  })

  it('reads lines one byte at a time with readSync, across writes', async () => {
    const out = await both('lines', async (child) => {
      child.stdin?.write('one\ntw')
      await tick(50)
      child.stdin?.write('o\n')
      await tick(50)
      child.stdin?.end('three')
    })
    expect(out).toBe('<one><two>end:three')
  })

  it('reads the end at once when the parent ends without writing', async () => {
    expect(await both('sum', (child) => { child.stdin?.end() })).toBe('0 0')
  })

  it('shares one position between process.stdin and a synchronous read: no byte twice, none lost', async () => {
    const bytes = Buffer.alloc(300_000, 7)
    bytes[0] = 1
    bytes[bytes.length - 1] = 9
    const child = onShim('mixed')
    const done = outcome(child)
    child.stdin?.end(bytes)
    // Node answers EAGAIN here: reading process.stdin made its pipe non-blocking. The shim waits and reads the rest.
    expect(await done).toEqual({ out: '300000 1 9', err: '', code: 0, signal: null })
  })

  it('reads with the stream, with for await and with fs.read', async () => {
    const feed = async (child: nodeCp.ChildProcess): Promise<void> => {
      child.stdin?.write('héllo ')
      await tick(50)
      child.stdin?.end('wörld')
    }
    expect(await both('stream', feed)).toBe('héllo wörld')
    expect(await both('iterate', feed)).toBe('13')
    expect(await both('callback', feed)).toBe('héllo wörld')
  })

  it('makes a parent that is ahead of its child answer false from write, then drain', async () => {
    const out = await both('late', async (child) => {
      const chunk = Buffer.alloc(1 << 20)
      expect(child.stdin?.write(chunk)).toBe(false)
      let drained = false
      child.stdin?.once('drain', () => { drained = true })
      await tick(20)
      expect(drained).toBe(false)
      await new Promise<void>((resolve) => { child.stdin?.once('drain', () => { resolve() }) })
      child.stdin?.end()
    })
    expect(out).toBe(String(1 << 20))
  })

  it('kills a child that is blocked in a read', async () => {
    for (const start of [onNode, onShim]) {
      const child = start('blocked')
      const done = outcome(child)
      await new Promise((resolve) => { child.stdout?.once('data', resolve) })
      await tick(30)
      child.kill()
      expect(await done).toMatchObject({ out: 'waiting', code: null, signal: 'SIGTERM' })
    }
  })

  it('feeds a node:wasi program that reads stdin synchronously', async () => {
    const out = await both('wasi', async (child) => {
      child.stdin?.write('into the ')
      await tick(100)
      child.stdin?.end('module')
    })
    expect(out).toBe('into the module')
  })
})

describe('descriptor 0 that is inherited', () => {
  const scope = globalThis as unknown as Record<symbol, unknown>

  it('is the parent\'s pipe for a forked child, at the position the parent left, and leaves the rest', async () => {
    const writer = new PipeWriter()
    writer.write(new TextEncoder().encode('XYabcdef'))
    writer.end()
    const parent = new PipeReader(writer.buffer)
    expect(new TextDecoder().decode(parent.readSync(2))).toBe('XY')
    scope[STDIN_PIPE] = { buffer: writer.buffer, stream: true }
    try {
      const child = shimFork('/three.mjs', [], { stdio: ['inherit', 'pipe', 'pipe', 'ipc'] }) as unknown as nodeCp.ChildProcess
      expect((await outcome(child)).out).toBe('kid abc')
      expect(new TextDecoder().decode(parent.readSync(100))).toBe('def')
    } finally {
      delete scope[STDIN_PIPE]
    }
  })

  it('is the process\'s for a thread\'s fs calls, and worker.stdin is its process.stdin, as in Node', async () => {
    const program = join(folder, 'thread-parent.mjs')
    await writeFile(program, `import { Worker } from 'node:worker_threads'
const w = new Worker(new URL('./thread.node.mjs', import.meta.url), { stdin: true })
w.stdin.end('from worker.stdin')
w.on('message', (m) => process.stdout.write(m))`)
    const expected = nodeCp.execFileSync(process.execPath, [program], { input: 'from fd 0' }).toString()

    const writer = new PipeWriter()
    writer.write(new TextEncoder().encode('from fd 0'))
    writer.end()
    scope[STDIN_PIPE] = { buffer: writer.buffer, stream: true }
    try {
      const thread = new ShimThread('/thread.mjs', { stdin: true })
      thread.stdin?.end('from worker.stdin')
      const said = await new Promise((resolve, reject) => { thread.on('message', resolve); thread.on('error', reject) })
      expect(said).toBe(expected)
      await thread.terminate()
    } finally {
      delete scope[STDIN_PIPE]
    }
  })
})

describe('the pipe', () => {
  it('holds a pipe\'s worth and no more, and hands every byte over in order', async () => {
    const writer = new PipeWriter()
    const reader = new PipeReader(writer.buffer)
    const bytes = new Uint8Array(PIPE_BYTES * 3 + 5).map((_, at) => at % 251)
    let written = false
    writer.write(bytes, () => { written = true })
    writer.end()
    await tick(5)
    expect(written).toBe(false)
    const got: number[] = []
    for (;;) {
      const chunk = await reader.read(1000)
      if (chunk.length === 0) break
      got.push(...chunk)
    }
    expect(written).toBe(true)
    expect(got).toEqual([...bytes])
  })

  it('calls back what still waits when its reader is gone', () => {
    const writer = new PipeWriter()
    let calls = 0
    writer.write(new Uint8Array(PIPE_BYTES + 1), () => { calls++ })
    writer.end(() => { calls++ })
    writer.close()
    writer.write(new Uint8Array(1), () => { calls++ })
    expect(calls).toBe(3)
  })
})
