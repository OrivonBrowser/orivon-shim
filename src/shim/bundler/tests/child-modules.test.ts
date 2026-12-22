// A `fork` of a file the build can read is bundled for a child and found under the path the program computes.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { createContext, runInContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin, type ShimPluginOptions } from '../esbuild-plugin.js'

let root: string
function file (path: string, text: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orivon-child-modules-')))
  file('src/workers/literal.js', "process.send('literal')\n")
  file('src/workers/joined.ts', "process.send('joined' as string)\n")
  file('src/workers/resolved.js', "process.send('resolved')\n")
  file('src/workers/url.mjs', "process.send('url')\n")
  file('src/workers/late.js', "process.send('late')\n")
  file('src/workers/listens.js', "process.on('SIGTERM', () => {})\n")
  file('src/plain.js', "import { fork } from 'node:child_process'\nexport const start = () => fork('src/workers/listens.js')\n")
  file('node_modules/checker/index.js', [
    "var path = require('path')",
    "var { execFile, spawn } = require('child_process')",
    "var script = path.join(__dirname, 'check.js')",
    "exports.paths = [__dirname, __filename]",
    "exports.check = (config) => [spawn(process.execPath, [path.join(__dirname, 'spawned.js'), 'x']), execFile(config.execPath, [script])]"
  ].join('\n'))
  file('node_modules/checker/check.js', "process.stdout.write('checked')\n")
  file('node_modules/checker/spawned.js', "process.stdout.write('spawned')\n")
  file('src/uses-checker.js', "import checker from 'checker'\nexport default checker\n")
  file('src/main.js', [
    "import { fork } from 'node:child_process'",
    "import path from 'node:path'",
    "const viaConstant = path.join(__dirname, 'workers', 'joined.js')",
    "export const start = (name) => [fork('src/workers/literal.js'), fork(viaConstant), fork(require.resolve('./workers/resolved')), fork(new URL('./workers/url.mjs', import.meta.url)), fork(name)]"
  ].join('\n'))
})

afterAll(() => { rmSync(root, { recursive: true, force: true }) })

async function built (options: ShimPluginOptions = {}): Promise<{ main: string, names: string[] }> {
  const children: Array<{ name: string, path: string }> = []
  const result = await esbuild.build({
    entryPoints: ['src/main.js'], absWorkingDir: root, outdir: 'out', bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ ...options, children })]
  })
  return { main: result.outputFiles[0]?.text ?? '', names: children.map((child) => child.name).sort() }
}

describe('fork of a file the build can read', () => {
  it('bundles each and leaves where it is served under the path the program computes', async () => {
    const { main, names } = await built()
    expect(names).toEqual(['literal', 'joined', 'resolved', 'url'].map((name) => `orivon-child/src/workers/${name}.mjs`).sort())
    for (const name of ['literal.js', 'joined.js', 'url.mjs']) expect(main).toContain(`/orivon/app/src/workers/${name}`)
    expect(main).toContain('fork("/orivon/app/src/workers/resolved")')
    expect(main).toContain('./orivon-child/src/workers/joined.mjs')
  })

  it('bundles what the forks option names, for a path made as the program runs', async () => {
    expect((await built({ forks: ['src/workers/late.js'] })).names).toContain('orivon-child/src/workers/late.mjs')
  })

  it('builds no child where the build makes its own', async () => {
    expect((await built({ forks: false })).names).toEqual([])
  })
})

describe('a child bundle that imports nothing', () => {
  it('tells its parent which signals it listens for, in a child host whose runtime does not', async () => {
    const result = await esbuild.build({ entryPoints: ['src/plain.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const child = result.outputFiles.find((output) => output.path.endsWith('listens.mjs'))?.text ?? ''
    // What such a runtime gives a forked child: a process with a channel, and the mark of a fork.
    const sent: unknown[] = []
    const process = Object.assign(new EventEmitter(), { connected: true, send: (message: unknown) => { sent.push(message) } })
    const scope = createContext({ process })
    runInContext('globalThis[Symbol.for("orivon.worker.fork-liveness")] = {}', scope)
    runInContext(child.replaceAll('import.meta', '({ url: "https://app.test/child.mjs" })'), scope)
    expect(sent).toEqual([{ cmd: 'NODE_ORIVON_SIGNALS', signal: 'SIGTERM', listening: true }])
  })
})

describe('a script a program runs with node', () => {
  it('is bundled, and __dirname is the folder of the file that reads it', async () => {
    const children: Array<{ name: string, path: string }> = []
    const result = await esbuild.build({ entryPoints: ['src/uses-checker.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'iife', globalName: 'BUILT', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })] })
    expect(children.map((child) => child.name).sort()).toEqual(['check', 'spawned'].map((name) => `orivon-child/node_modules/checker/${name}.mjs`))
    const main = result.outputFiles[0]?.text ?? ''
    expect(main).toContain('"/orivon/app/node_modules/checker/index.js"')
    expect(main).toContain('"/orivon/app/node_modules/checker"')
  })
})

describe('the script of a pool package', () => {
  beforeAll(() => {
    file('node_modules/pool/package.json', '{ "name": "pool", "main": "index.js" }\n')
    file('node_modules/pool/index.js', [
      "const path_1 = require('path')",
      "const { Worker } = require('worker_threads')",
      "exports.start = (options) => new Worker((0, path_1.resolve)(__dirname, 'entry.js'), options)",
      "exports.url = () => require.resolve('./other')"
    ].join('\n'))
    file('node_modules/pool/entry.js', "exports.load = (name) => require(name)\n")
    file('node_modules/pool/other.js', "module.exports = 'other'\n")
    file('src/task.js', 'module.exports = (n) => n + 1\n')
    file('src/uses-pool.js', "const pool = require('pool')\npool.start({ workerData: require.resolve('./task.js') })\n")
  })

  it('is bundled beside the output, holding the scripts the program names', async () => {
    const children: Array<{ name: string, path: string }> = []
    const result = await esbuild.build({ entryPoints: ['src/uses-pool.js'], absWorkingDir: root, outdir: 'out', bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [orivonShimPlugin({ children })] })
    expect(children.map((child) => child.name).sort()).toEqual(['node_modules/pool/entry', 'node_modules/pool/other', 'src/task'].map((name) => `orivon-child/${name}.mjs`))
    const entry = result.outputFiles.find((output) => output.path.endsWith('entry.mjs'))?.text ?? ''
    expect(entry).toMatch(/held\d*\.set\("\/orivon\/app\/src\/task\.js"/)
    // The package's file stays CommonJS: an ES module would have no `exports`.
    expect(result.outputFiles.find((output) => output.path.endsWith('uses-pool.js'))?.text).toContain('exports.start =')
  })
})
