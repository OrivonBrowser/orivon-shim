// Each way a program names the script of a child or a thread that the README lists, through the whole plugin: the passes
// before the one that finds children have rewritten the file by the time it reads it.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

let root: string
function file (path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-child-forms-')))
  file('src/child.js', "process.send('child')\n")
  file('src/other.js', "process.send('other')\n")
})
afterAll(() => { rmSync(root, { recursive: true, force: true }) })

let entries = 0
async function built (lines: string[], format: 'esm' | 'iife' = 'esm'): Promise<{ main: string, names: string[] }> {
  const entry = `src/entry${++entries}.js`
  file(entry, lines.join('\n') + '\n')
  const children: Array<{ name: string, path: string }> = []
  const result = await esbuild.build({ entryPoints: [entry], absWorkingDir: root, outdir: 'out', bundle: true, platform: 'node', format, write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })] })
  return { main: result.outputFiles.find((output) => output.path.endsWith(`entry${entries}.js`))?.text ?? '', names: children.map((child) => child.name).sort() }
}

const CHILD = 'orivon-child/src/child.mjs'
const HEAD = ["import { fork } from 'node:child_process'", "import path, { join } from 'node:path'", "import { fileURLToPath } from 'node:url'"]

describe.each(['esm', 'iife'] as const)('a script named beside the module, built as %s', (format) => {
  it.each([
    ['join of import.meta.dirname', "fork(join(import.meta.dirname, 'child.js'))"],
    ['import.meta.dirname and a string', "fork(import.meta.dirname + '/child.js')"],
    ['a template of import.meta.dirname', 'fork(`${import.meta.dirname}/child.js`)'],
    ['the folder of import.meta.url', "fork(path.join(path.dirname(fileURLToPath(import.meta.url)), 'child.js'))"],
    ['a constant of one', "const child = join(import.meta.dirname, 'child.js')\nfork(child)"]
  ])('is bundled: %s', async (_name, call) => {
    expect((await built([...HEAD, call], format)).names).toEqual([CHILD])
  })
})

describe('a path written as a template string', () => {
  it('is read, in code', async () => {
    expect((await built(["import { Worker } from 'node:worker_threads'", 'export const start = () => new Worker(`${__dirname}/child.js`)'])).names).toEqual([CHILD])
  })

  it.each([
    ['in a comment', 'export const worker = 1 // `${__dirname}/child.js`'],
    ['with nothing after the folder', 'export const worker = () => `${__dirname}`']
  ])('does not stop the build: %s', async (_name, line) => {
    expect((await built([line])).names).toEqual([])
  })

  it('is taken from a file that only mentions a worker, as an asset path is', async () => {
    expect((await built(['export const worker = () => `${__dirname}/icon.png`'])).names).toEqual([])
  })
})

describe('a fork of a name', () => {
  it('takes the value the name has where it is used', async () => {
    const { main, names } = await built([
      "import { fork } from 'node:child_process'",
      'export const a = () => { const file = new URL("./child.js", import.meta.url); return fork(file) }',
      'export const b = () => { const file = new URL("./other.js", import.meta.url); return fork(file) }'
    ])
    expect(names).toEqual([CHILD, 'orivon-child/src/other.mjs'])
    expect(main).toContain('fork("/orivon/app/src/child.js")')
    expect(main).toContain('fork("/orivon/app/src/other.js")')
  })

  it.each([
    ['is assigned again', ["let script = require.resolve('./child')", "if (process.env.DEV) script = require.resolve('./other')", 'fork(script)'], 'fork(script)'],
    ['is a parameter', ["const script = require.resolve('./child')", 'export const run = (script) => fork(script)'], 'fork(script)']
  ])('is left as written where the name %s', async (_name, lines, call) => {
    const { main, names } = await built(["import { fork } from 'node:child_process'", ...lines])
    expect(main).toContain(call)
    expect(names).toContain(CHILD)
  })

  it('bundles each script a name that is assigned again may hold', async () => {
    const { names } = await built(["import { fork } from 'node:child_process'", "let script = './src/child.js'", "if (process.env.DEV) script = './src/other.js'", 'fork(script)'])
    expect(names).toEqual([CHILD, 'orivon-child/src/other.mjs'])
  })
})

describe('the address of a script in a file that runs no Node thread', () => {
  it.each([
    ['a web Worker', "export const w = () => new Worker(new URL('./child.js', import.meta.url), { type: 'module' })"],
    ['a service worker', "export const w = () => navigator.serviceWorker.register(new URL('./child.js', import.meta.url))"],
    ['a constant for a web Worker', "const url = new URL('./child.js', import.meta.url)\nexport const w = () => new Worker(url)"]
  ])('stays as written: %s', async (_name, text) => {
    const { main } = await built([text])
    expect(main).toContain('new URL("./child.js", import.meta.url)')
    expect(main).not.toContain('file:///orivon/app/src/child.js')
  })

  it('stays as written for a web Worker in a file that runs programs too', async () => {
    const { main } = await built([...HEAD, "export const w = () => new Worker(new URL('./child.js', import.meta.url), { type: 'module' })", 'export const run = (script) => fork(script)'])
    expect(main).toContain('new URL("./child.js", import.meta.url)')
  })

  it('is the served file where fileURLToPath reads it, or where the file runs Node threads', async () => {
    expect((await built(["import { fileURLToPath } from 'node:url'", "export const worker = fileURLToPath(new URL('./child.js', import.meta.url))"])).main).toContain('file:///orivon/app/src/child.js')
    expect((await built(["import Piscina from 'node:worker_threads'", "export const pool = [Piscina, new URL('./child.js', import.meta.url)]"])).main).toContain('file:///orivon/app/src/child.js')
  })
})
