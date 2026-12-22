// A program that calls `process.loadEnvFile` and imports neither `fs` nor `util` reads the file as Node does: the plugin
// adds both modules to a bundle whose own code names it.

import * as esbuild from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { parseEnv } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const GLOBALS = fileURLToPath(new URL('../../globals.ts', import.meta.url))

const dir = mkdtempSync(join(tmpdir(), 'orivon-load-env-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const CONTENT = 'PLAIN=one\n# a comment\nQUOTED="two words"\n'

async function build (name: string, source: string): Promise<{ text: string, inputs: string[] }> {
  writeFileSync(join(dir, name), source)
  const built = await esbuild.build({ entryPoints: [join(dir, name)], bundle: true, platform: 'browser', format: 'iife', write: false, metafile: true, plugins: [orivonShimPlugin()], logLevel: 'silent' })
  return { text: built.outputFiles[0]!.text, inputs: Object.keys(built.metafile.inputs) }
}

describe('process.loadEnvFile in a bundle', () => {
  it('reads the file with neither fs nor util imported by the program', async () => {
    const { text } = await build('app.js', "process.loadEnvFile('.env')\nglobalThis.out = { ...process.env }\n")
    const globals = await build('globals.js', `import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR } from ${JSON.stringify(GLOBALS)}\ninstallGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, globalThis)\n`)
    const read = (): Uint8Array => new TextEncoder().encode(CONTENT)
    const context = createContext({ TextDecoder, TextEncoder, URL, console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, crypto: globalThis.crypto, performance, MessageChannel, AbortController, AbortSignal, EventTarget, Event, orivon: { fs: { readFileSync: read } } })
    runInContext('globalThis.window = globalThis; globalThis.self = globalThis', context)
    runInContext(globals.text, context)
    runInContext(text, context)
    expect((context as { out?: Record<string, string> }).out).toMatchObject({ ...parseEnv(CONTENT) })
  })

  it('adds neither to a bundle whose program does not name it', async () => {
    const { inputs } = await build('plain.js', "globalThis.out = process.env\n")
    expect(inputs.filter((input) => input.endsWith('shim/fs/fs.ts'))).toEqual([])
  })
})
