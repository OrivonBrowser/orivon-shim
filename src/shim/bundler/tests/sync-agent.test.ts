// The plugin reads which names a program's own files use and holds only the entries that need the helper for
// synchronous calls past the page's cap, writing the helper's file beside the bundle.

import * as esbuild from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const dir = mkdtempSync(join(tmpdir(), 'orivon-sync-build-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

let apps = 0
async function build (files: Record<string, string>, format: 'esm' | 'iife', manifest?: readonly string[]): Promise<{ text: string, warnings: string[], emitted: boolean }> {
  const root = join(dir, String(++apps))
  for (const [name, source] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), source)
  }
  if (manifest !== undefined) {
    mkdirSync(join(root, 'out', '.well-known'), { recursive: true })
    writeFileSync(join(root, 'out', '.well-known', 'orivon.json'), JSON.stringify({ assets: manifest }))
  }
  const built = await esbuild.build({ entryPoints: [join(root, Object.keys(files)[0]!)], absWorkingDir: root, bundle: true, platform: 'browser', format, outfile: join(root, 'out', 'app.js'), write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
  const written = await esbuild.build({ entryPoints: [join(root, Object.keys(files)[0]!)], absWorkingDir: root, bundle: true, platform: 'browser', format, outfile: join(root, 'out', 'app.js'), logLevel: 'silent', plugins: [orivonShimPlugin()] })
  return { text: built.outputFiles[0]!.text, warnings: written.warnings.map((warning) => warning.text), emitted: existsSync(join(root, 'out', 'orivon-shim-sync-agent.js')) }
}

const HOLD = /shim\/fs\/sync-hold\.ts/

describe('a program that names no call that needs the helper', () => {
  it.each(['esm', 'iife'] as const)('gets no hold, no file and no warning (%s)', async (format) => {
    const built = await build({ 'app.js': "// execSync and readFileSync, in a comment\nimport { writeFileSync } from 'fs'\nglobalThis.out = typeof writeFileSync\n" }, format)
    expect(built.text).not.toMatch(HOLD)
    expect(built.emitted).toBe(false)
    expect(built.warnings).toEqual([])
  }, 60_000)
})

describe('a program that names a call that only asks what is there', () => {
  it.each([
    ['named', "import { statSync } from 'fs'\nglobalThis.out = typeof statSync\n"],
    ['a member of the default export', "import fs from 'fs'\nglobalThis.out = typeof fs.readdirSync\n"],
    ['a package handed the whole of fs', "import fs from 'fs'\nimport look from 'looker'\nglobalThis.out = look(fs)\n"]
  ])('is marked in an ES module, with no wait, no helper and no warning (%s)', async (_how, source) => {
    const built = await build({ 'app.js': source, 'node_modules/looker/index.js': 'module.exports = (io) => typeof io.existsSync\n' }, 'esm')
    expect(built.text).toContain('Symbol.for("orivon.shim.sync-looks")] = true')
    expect(built.text).not.toContain('begin("')
    expect(built.text).not.toMatch(HOLD)
    expect(built.emitted).toBe(false)
    expect(built.warnings).toEqual([])
  }, 60_000)

  it('runs a classic script at once, marked', async () => {
    const { text } = await build({ 'app.js': "require('fs').lstatSync\nglobalThis.out = globalThis[Symbol.for('orivon.shim.sync-looks')]\n" }, 'iife')
    const context = createContext({ TextDecoder, TextEncoder, Blob, File, URL, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance, crypto: globalThis.crypto, MessageChannel, AbortController, AbortSignal, EventTarget, Event, document: new EventTarget(), orivon: {}, process })
    runInContext('globalThis.window = globalThis; globalThis.self = globalThis; window.addEventListener = () => {}; window.removeEventListener = () => {}', context)
    runInContext(text, context)
    expect((context as { out?: unknown }).out).toBe(true)
  }, 60_000)
})

describe('a program that names one', () => {
  it.each([
    ['always', "import { execSync } from 'child_process'\nglobalThis.out = typeof execSync\n"],
    ['large', "const { readFileSync } = require('fs')\nglobalThis.out = typeof readFileSync\n"],
    ['large', "import { WASI } from 'node:wasi'\nglobalThis.out = typeof WASI\n"],
    ['always', "const Database = require('better-sqlite3')\nglobalThis.out = typeof Database\n"]
  ])('is held by a top-level await in an ES module (%s)', async (need, source) => {
    const built = await build({ 'app.js': source }, 'esm')
    expect(built.text).toContain(`begin("${need}", false)`)
    expect(built.text).toContain('await held')
    expect(built.text).toContain('Symbol.for("orivon.shim.sync-script")] = import.meta.url')
    expect(built.emitted).toBe(true)
    expect(built.warnings.join()).toContain('"orivon-shim-sync-agent.js"')
  }, 60_000)

  it('is found in a module the entry imports', async () => {
    const built = await build({ 'app.js': "import './deep.js'\n", 'deep.js': "import { spawnSync } from 'child_process'\nglobalThis.out = typeof spawnSync\n" }, 'iife')
    expect(built.text).toMatch(HOLD)
  }, 60_000)

  describe('in a build that writes nothing', () => {
    async function unwritten (source: string, manifest?: readonly string[]): Promise<{ root: string, warnings: esbuild.Message[] }> {
      const root = join(dir, String(++apps))
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'app.js'), source)
      if (manifest !== undefined) {
        mkdirSync(join(root, 'out', '.well-known'), { recursive: true })
        writeFileSync(join(root, 'out', '.well-known', 'orivon.json'), JSON.stringify({ assets: manifest }))
      }
      const built = await esbuild.build({ entryPoints: [join(root, 'app.js')], absWorkingDir: root, bundle: true, platform: 'browser', format: 'esm', outfile: join(root, 'out', 'app.js'), write: false, logLevel: 'silent', plugins: [orivonShimPlugin()] })
      return { root, warnings: built.warnings }
    }

    it.each([
      ['a large file read', "import { readFileSync } from 'fs'\nglobalThis.out = typeof readFileSync\n", ['orivon-shim-sync-agent.js']],
      ['a synchronous child', "import { execSync } from 'child_process'\nglobalThis.out = typeof execSync\n", ['orivon-shim-sync-agent.js', 'orivon-shim-sync-run.js']],
      ['a database', "import { DatabaseSync } from 'node:sqlite'\nglobalThis.out = typeof DatabaseSync\n", ['orivon-shim-sync-agent.js']]
    ])('names each helper the caller has to place, and where (%s)', async (_kind, source, names) => {
      const { root, warnings } = await unwritten(source)
      expect(warnings.map((warning) => warning.id)).toEqual(names.map(() => 'orivon-shim-sync-agent'))
      expect(warnings.map((warning) => warning.text)).toEqual(names.map((name) => `This program makes synchronous calls that need ${name}: this build wrote nothing, so place the file at ${join(root, 'out', name)} and add "${name}" to "assets" in the app's .well-known/orivon.json.`))
      expect(existsSync(join(root, 'out'))).toBe(false)
    }, 60_000)

    it('still names a helper the manifest lists, which is not there yet', async () => {
      const { root, warnings } = await unwritten("require('fs').readFileSync\n", ['orivon-shim-sync-agent.js'])
      expect(warnings.map((warning) => warning.text)).toEqual([`This program makes synchronous calls that need orivon-shim-sync-agent.js: this build wrote nothing, so place the file at ${join(root, 'out', 'orivon-shim-sync-agent.js')}.`])
      expect(existsSync(join(root, 'out', 'orivon-shim-sync-agent.js'))).toBe(false)
    }, 60_000)
  })

  it('says nothing where the manifest lists the helper', async () => {
    const built = await build({ 'app.js': "import { execSync } from 'child_process'\nglobalThis.out = typeof execSync\n" }, 'iife', ['app.js', 'orivon-shim-sync-agent.js', 'orivon-shim-sync-run.js'])
    expect(built.warnings).toEqual([])
    expect(built.emitted).toBe(true)
  }, 60_000)

  const run = async (source: string): Promise<{ now: unknown, later: unknown }> => {
    const { text } = await build({ 'app.js': source }, 'iife')
    const context = createContext({ TextDecoder, TextEncoder, Blob, File, URL, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, performance, crypto: globalThis.crypto, MessageChannel, AbortController, AbortSignal, EventTarget, Event, document: new EventTarget(), orivon: {}, process })
    runInContext('globalThis.window = globalThis; globalThis.self = globalThis; window.addEventListener = () => {}; window.removeEventListener = () => {}', context)
    runInContext(text, context)
    const now = (context as { out?: unknown }).out
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { now, later: (context as { out?: unknown }).out }
  }

  it('runs a classic script once the helper can be asked, and at once where the site holds no large file', async () => {
    expect(await run("require('child_process').execSync\nglobalThis.out = 1\n")).toEqual({ now: undefined, later: 1 })
    expect(await run("require('fs').readFileSync\nglobalThis.out = 1\n")).toEqual({ now: 1, later: 1 })
  }, 60_000)
})

const WAITS = "import { Worker } from 'node:worker_threads'\nglobalThis.out = [typeof Worker, Atomics.wait]\n"

describe('a program that waits and starts threads', () => {
  it.each(['esm', 'iife'] as const)('is held until the spare thread is up, with no file and no warning (%s)', async (format) => {
    const built = await build({ 'app.js': WAITS }, format)
    expect(built.text).toContain('orivon.shim.spare-ready')
    expect(built.text).toMatch(HOLD)
    expect(built.emitted).toBe(false)
    expect(built.warnings).toEqual([])
  }, 60_000)

  it('is found across the files of the program', async () => {
    const built = await build({ 'app.js': "import './sleep.js'\nimport 'worker_threads'\n", 'sleep.js': "export const sleep = (a) => Atomics.wait(a, 0, 0, 1)\n" }, 'iife')
    expect(built.text).toContain('orivon.shim.spare-ready')
  }, 60_000)

  it.each([
    ['only waits', "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1)\n"],
    ['only starts threads', "import { Worker } from 'worker_threads'\nglobalThis.out = typeof Worker\n"],
    ['waits without blocking', "import 'worker_threads'\nAtomics.waitAsync(new Int32Array(new SharedArrayBuffer(4)), 0, 0)\n"]
  ])('is not held where it %s', async (_name, source) => {
    expect((await build({ 'app.js': source }, 'iife')).text).not.toContain('orivon.shim.spare-ready')
  }, 60_000)
})

describe('an ES module entry whose text says `as default`', () => {
  it('builds, with no default export asked of it', async () => {
    const { text } = await build({ 'app.js': "import { readFileSync } from 'fs'\nexport const label = 'Set as default'\nexport const read = () => readFileSync('/x')\n" }, 'esm')
    expect(text).toContain('Set as default')
  }, 60_000)
})
