// A page that waits in `Atomics.wait` for the threads it starts, beside Node: one program runs on Node, and built by the
// plugin in a process that stands for a page's main thread (./support/page-process.mjs). There the threads start as a
// browser's do, run the generated Worker runtime, and reach their files through the page that is waiting.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import esbuild from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { shimEsbuildPlugin } from '../../tests/support/shim-esbuild-plugin.js'
import { PREAMBLE } from './support/thread-worker.js'

const PAGE_PROCESS = fileURLToPath(new URL('./support/page-process.mjs', import.meta.url))

/** Each thread takes one step in a folder of its own, then wakes the page. */
const THREAD = `import * as fs from 'node:fs'
import { workerData } from 'node:worker_threads'
const { step, folder, flag } = workerData
const [seed, text] = [folder + '/seed', folder + '/text']
const steps = {
  nothing () {},
  writeFileSync () { fs.writeFileSync(text, 'written') },
  readFileSync () { fs.writeFileSync(text, 'read ' + fs.readFileSync(seed, 'utf8')) },
  appendFileSync () { fs.appendFileSync(text, 'one'); fs.appendFileSync(text, ' two') },
  mkdirSync () { fs.mkdirSync(folder + '/box/inner', { recursive: true }); fs.writeFileSync(text, String(fs.statSync(folder + '/box/inner').isDirectory())) },
  async promises () { await fs.promises.writeFile(text, 'promised ' + await fs.promises.readFile(seed, 'utf8')) }
}
await steps[step]()
Atomics.store(flag, 0, 1)
Atomics.notify(flag, 0)
`

/** The page: its first lines already wait, each time for a thread made in the same turn, and at the end for three at once. */
const PAGE = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
const threads = []
const start = (step, folder) => {
  mkdirSync(folder)
  writeFileSync(folder + '/seed', 'seed')
  const flag = new Int32Array(new SharedArrayBuffer(4))
  threads.push(new Worker('./thread.mjs', { workerData: { step, folder, flag } }))
  return { flag, folder }
}
const text = ({ folder }) => { try { return readFileSync(folder + '/text', 'utf8') } catch (error) { return error.code } }
const answers = {}
for (const step of ['nothing', 'writeFileSync', 'readFileSync', 'appendFileSync', 'mkdirSync', 'promises']) {
  const started = start(step, step)
  answers[step] = [Atomics.wait(started.flag, 0, 0, 15000), text(started)]
}
const together = ['a', 'b', 'c'].map((folder) => start('writeFileSync', folder))
answers.together = together.map((started) => { Atomics.wait(started.flag, 0, 0, 15000); return [Atomics.load(started.flag, 0), text(started)] })
globalThis.report(JSON.stringify(answers))
`

let folder = ''

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'orivon-page-threads-'))
  await Promise.all(['node', 'page'].map(async (name) => { await mkdir(join(folder, name)) }))
  await writeFile(join(folder, 'node/thread.mjs'), THREAD)
  await writeFile(join(folder, 'node/page.mjs'), `globalThis.report = (answers) => { process.stdout.write(answers, () => { process.exit(0) }) }\nawait import('./program.mjs')\n`)
  await writeFile(join(folder, 'node/program.mjs'), PAGE)
  await writeFile(join(folder, 'page/preamble.js'), PREAMBLE)
  for (const [contents, format, name] of [[PAGE, 'iife', 'page.js'], [THREAD, 'esm', 'thread.mjs']] as const) {
    // An entry in a file of its own: the plugin puts the wait for the threads' maker before the entries it is named.
    const entry = join(folder, name)
    await writeFile(entry, contents)
    await esbuild.build({
      entryPoints: [entry], absWorkingDir: import.meta.dirname, bundle: true, format, platform: 'browser', outfile: join(folder, 'page', name), plugins: [shimEsbuildPlugin()], logLevel: 'silent'
    })
  }
}, 120_000)

afterAll(async () => { await rm(folder, { recursive: true, force: true }) })

const run = async (cwd: string, ...args: string[]): Promise<unknown> => {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { cwd, timeout: 170_000 })
  try { return JSON.parse(stdout) } catch { throw new Error(`no answer: ${stdout}\n${stderr}`) }
}

it('a page is woken by each thread it waits for, whatever files that reads and writes first, however many it started in one turn', async () => {
  const node = await run(join(folder, 'node'), 'page.mjs')
  expect(node).toEqual({
    nothing: ['ok', 'ENOENT'],
    writeFileSync: ['ok', 'written'],
    readFileSync: ['ok', 'read seed'],
    appendFileSync: ['ok', 'one two'],
    mkdirSync: ['ok', 'true'],
    promises: ['ok', 'promised seed'],
    together: [[1, 'written'], [1, 'written'], [1, 'written']]
  })
  expect(await run(join(folder, 'page'), PAGE_PROCESS, join(folder, 'page'))).toEqual(node)
}, 180_000)
