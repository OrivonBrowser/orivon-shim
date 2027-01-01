// dist/ as a bundler other than esbuild gets it: every Node module compiled, at the path the alias table names, with
// the exports of its source; `require()` answered with the module itself; the Electron module, its server stub and its
// classic scripts; the types. Built once, into a folder of its own.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { runInNewContext, Script } from 'node:vm'
import { Window as DomWindow } from 'happy-dom'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { aliasesFor, buildDist, outputInOutDir, type DistResult } from '../build-dist.js'
import { transform } from 'esbuild'
import { shimTsconfigRaw } from '../../src/shim/bundler/index.js'
import { compiledAhead } from '../../src/shim/bundler/precompiled.js'
import { BROTLI_ENGINE_DEFLATED_BASE64 } from '../../src/shim/brotli/engine.generated.js'
import { ZSTD_ENGINE_DEFLATED_BASE64 } from '../../src/shim/zstd/engine-wasm.generated.js'
import { fakeEnv, manualTasks } from '../../src/shim-electron/tests/support/seam-fakes.js'
import { pageOrivon } from '../../src/shim-electron/tests/support/real-page.js'
import { installFakeOrivon } from './support/fake-orivon.js'
import { ownRunTimeImports } from './support/run-time-imports.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const TABLE = JSON.parse(readFileSync(join(ROOT, 'src/shim/bundler/alias-table.generated.json'), 'utf8')) as { entries: { specifier: string, kind: 'local' | 'package', implementation: string, prefixOnly?: boolean }[] }
const NODE_EXPORTS = JSON.parse(readFileSync(join(ROOT, 'src/shim/node-builtin-exports.generated.json'), 'utf8')) as { modules: Record<string, { functions: string[], data: string[] }> }
const nodeRows = TABLE.entries.filter((row) => !row.implementation.startsWith('../shim-electron/'))
const SUPPORT = JSON.parse(readFileSync(join(ROOT, 'src/shim/support.json'), 'utf8')) as { missing: { node: string[] } }

let scratch: string
let out: string
let result: DistResult

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-dist-'))
  out = join(scratch, 'dist')
  result = await buildDist(out)
}, 120_000)

afterAll(() => {
  vi.unstubAllGlobals()
  rmSync(scratch, { recursive: true, force: true })
})

/** Imports a file by its path, as the test environment loads any module. */
async function load (file: string): Promise<Record<string, unknown>> {
  return await import(pathToFileURL(file).href) as Record<string, unknown>
}

/** Every file under `dir`, relative, with `/`. */
function filesUnder (dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).split('\\').join('/')).sort()
}

describe('the Node modules', () => {
  it('writes an ES entry, a CommonJS twin and types for every Node row of the alias table, and no other entry but the SQLite ready module, setProgram, better-sqlite3 and the parts of the hold', () => {
    const files = filesUnder(out)
    for (const row of nodeRows) {
      expect(files).toContain(`node/${row.specifier}.js`)
      expect(files).toContain(`types/${row.specifier}.d.ts`)
      expect(files).toContain(`cjs/${row.specifier}.cjs`)
    }
    const entries = files.filter((file) => file.startsWith('node/') && file.endsWith('.js') && file !== 'node/sqlite/ready.js' && file !== 'node/programs.js' && file !== 'node/better-sqlite3.js' && !file.startsWith('node/hold/'))
    expect(files.filter((file) => file.startsWith('node/hold/'))).toEqual(['child', 'spare', 'sqlite', 'start', 'sync'].map((part) => `node/hold/${part}.js`))
    expect(files).toEqual(expect.arrayContaining(['cjs/better-sqlite3.cjs', 'types/better-sqlite3.d.ts', 'orivon-shim-sync-run.js']))
    expect(entries).toHaveLength(nodeRows.length)
    expect(files).not.toContain('node/electron.js')
    expect(files).toEqual(expect.arrayContaining(['node/programs.js', 'types/programs.d.ts']))
  })

  it('gives setProgram to a page of any bundler, and nothing else beside it', async () => {
    expect(Object.keys(await load(join(out, 'node/programs.js')))).toEqual(['setProgram'])
  })

  it('gives each entry the exports its source has', async () => {
    installFakeOrivon()
    for (const row of nodeRows) {
      const built = Object.keys(await load(join(out, 'node', `${row.specifier}.js`))).sort()
      if (row.kind === 'local') {
        const source = Object.keys(await load(join(ROOT, 'src/shim', row.implementation.replace(/\.js$/, '.ts')))).sort()
        expect(built, row.specifier).toEqual(source)
      } else {
        // A package row is CommonJS: the entry reads each of Node's names for the module off it.
        const node = NODE_EXPORTS.modules[row.specifier]!
        expect(built, row.specifier).toEqual(['default', ...node.functions, ...node.data].sort())
      }
    }
  }, 60_000)

  it('keeps the name of a class a module builds from inside itself: util.MIMEParams is MIMEParams', async () => {
    const { MIMEParams, MIMEType } = await load(join(out, 'node', 'util.js')) as { MIMEParams: { name: string }, MIMEType: new (text: string) => { params: object } }
    expect(MIMEParams.name).toBe('MIMEParams')
    expect(new MIMEType('a/b;c=d').params.constructor.name).toBe('MIMEParams')
  })

  it('shares a module two entries import: one file holds it, and both entries load it from there', () => {
    // The shared runtime and the script of a utility process's Worker are no entries of that build: classic scripts, each holds every module it gives out itself.
    const whole = ['electron/runtime.js', 'electron/utility-process.js']
    const holding = filesUnder(out).filter((file) => file.endsWith('.js') && !whole.includes(file) && readFileSync(join(out, file), 'utf8').includes('// src/shim/orivon-global.ts'))
    expect(holding).toHaveLength(1)
    expect(holding[0]).toMatch(/^chunks\//)
    const chunk = holding[0]!.slice('chunks/'.length)
    for (const entry of ['node/fs.js', 'node/http.js']) expect(readFileSync(join(out, entry), 'utf8')).toContain(`/chunks/${chunk}`)
  })

  it('answers require() with the module itself, the one instance the ES entry holds', () => {
    const require = createRequire(join(out, 'cjs', 'x.cjs'))
    const events = require(join(out, 'cjs', 'events.cjs')) as { (): void, EventEmitter: unknown }
    expect(typeof events).toBe('function')
    expect(events.EventEmitter).toBe(events)
    expect((require(join(out, 'cjs', 'path.cjs')) as { join: (...parts: string[]) => string }).join('a', 'b')).toBe('a/b')
    expect(require(join(out, 'cjs', 'path', 'posix.cjs'))).toBe(require(join(out, 'cjs', 'path.cjs')))
    expect(require(join(out, 'cjs', 'events.cjs'))).toBe((require(join(out, 'node', 'events.js')) as { default: unknown }).default)
  })

  it('keeps the MIT notice in every file that holds code of the package\'s own sources', () => {
    for (const file of filesUnder(out).filter((name) => name.endsWith('.js'))) {
      const code = readFileSync(join(out, file), 'utf8')
      // esbuild names each module it bundles in a comment above its code; a `require()` wrapper the plugin writes is not one of the package's files.
      if (/^\/\/ src\/shim(?:-electron)?\/\S+\.ts$/m.test(code)) expect(code, file).toContain('orivon-shim, MIT License.')
    }
  })

  it('keeps the licence of each WebAssembly engine of zlib in every file that holds its module', () => {
    // The first characters of a module's base64 text are in no other file: a file that has them holds the module.
    const engines = [
      { name: 'Brotli', module: BROTLI_ENGINE_DEFLATED_BASE64.slice(0, 64), notice: 'Brotli Authors' },
      { name: 'Zstandard', module: ZSTD_ENGINE_DEFLATED_BASE64.slice(0, 64), notice: 'Meta Platforms' }
    ]
    for (const engine of engines) {
      const holders = filesUnder(out).filter((file) => /\.c?js$/.test(file) && readFileSync(join(out, file), 'utf8').includes(engine.module))
      expect(holders.length, `a file holds the ${engine.name} module`).toBeGreaterThan(0)
      for (const file of holders) expect(readFileSync(join(out, file), 'utf8'), `${file} holds the ${engine.name} module`).toContain(engine.notice)
    }
  })

  it('puts sqlite3.wasm beside the file that holds the engine, and leaves no worker script for a bundler to look for', () => {
    const engine = filesUnder(out).filter((file) => file.endsWith('.js') && readFileSync(join(out, file), 'utf8').includes('new URL("sqlite3.wasm", import.meta.url)'))
    expect(engine).toHaveLength(1)
    expect(existsSync(join(out, dirname(engine[0]!), 'sqlite3.wasm'))).toBe(true)
    expect(readFileSync(join(out, engine[0]!), 'utf8')).not.toMatch(/new URL\("sqlite3-(worker1|opfs-async-proxy)[^"]*", import\.meta\.url\)/)
  })

  it('writes node/sqlite/ready.js, which a site imports first: it awaits the start of the engine node/sqlite.js uses', async () => {
    const holding = (file: string): string[] => [...readFileSync(join(out, file), 'utf8').matchAll(/from ["']([^"']+)["']/g)].map(([, from]) => posix.join(posix.dirname(file), from!))
    const engine = filesUnder(out).filter((file) => file.endsWith('.js') && readFileSync(join(out, file), 'utf8').includes('// src/shim/sqlite/engine.ts'))
    expect(engine).toHaveLength(1)
    expect(holding('node/sqlite/ready.js')).toContain(engine[0])
    expect(holding('node/sqlite.js')).toContain(engine[0])
    // Nothing a database needs before it, and no CommonJS twin: a require() cannot wait for the engine.
    expect(existsSync(join(out, 'cjs', 'sqlite', 'ready.cjs'))).toBe(false)
    expect(readFileSync(join(out, 'types', 'sqlite', 'ready.d.ts'), 'utf8')).toBe('export {}\n')
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    expect(manifest.exports['./node/sqlite/ready']).toEqual({ types: './dist/types/sqlite/ready.d.ts', default: './dist/node/sqlite/ready.js' })

    // Imported first, it leaves the engine loaded, so a database opens at once. The engine fetches sqlite3.wasm beside itself.
    installFakeOrivon()
    vi.stubGlobal('fetch', async (url: URL | string) => new Response(readFileSync(fileURLToPath(String(url))), { headers: { 'content-type': 'application/wasm' } }))
    await load(join(out, 'node', 'sqlite', 'ready.js'))
    vi.unstubAllGlobals()
    const { DatabaseSync } = await load(join(out, 'node', 'sqlite.js')) as { DatabaseSync: new (name: string) => { prepare: (sql: string) => { get: () => unknown } } }
    expect(new DatabaseSync(':memory:').prepare('select 1 + 1 as two').get()).toEqual({ two: 2 })
  }, 60_000)

  it('marks the ES files as ES modules for Node and every bundler, and the types as CommonJS declarations', () => {
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toEqual({ type: 'module', private: true })
    expect(JSON.parse(readFileSync(join(out, 'types', 'package.json'), 'utf8'))).toEqual({ type: 'commonjs', private: true })
  })
})

describe('the files compiled ahead for the plugin', () => {
  it('holds each file of src/ as the plugin would compile it, taken for its own source', async () => {
    const sources = join(ROOT, 'src')
    const read = compiledAhead(sources, out)
    const file = join(sources, 'shim', 'polyfills', 'path.ts')
    const source = readFileSync(file, 'utf8')
    const { code } = await transform(source, { loader: 'ts', tsconfigRaw: shimTsconfigRaw, sourcefile: file })
    expect(read(file, source)).toBe(code)
    expect(filesUnder(join(out, 'plugin')).filter((name) => name.split('/').includes('tests'))).toEqual([])
  })
})

describe('where an output file of the build sits', () => {
  // esbuild's metafile names an output relative to the checkout, or by its absolute path where no relative one exists (an
  // output folder on another drive than the checkout, as a temporary folder is on Windows). Each is read on the path
  // module of the machine it belongs to, so Windows paths are tried here too.
  const CHUNK = 'chunks/sqlite-X.js'
  it.each([
    ['posix, in the checkout', posix, '/home/a/shim', '/home/a/shim/dist', 'dist/chunks/sqlite-X.js'],
    ['posix, out of the checkout', posix, '/home/a/shim', '/var/folders/T/dist', '../../../var/folders/T/dist/chunks/sqlite-X.js'],
    ['Windows, in the checkout', win32, 'D:\\a\\shim', 'D:\\a\\shim\\dist', 'dist/chunks/sqlite-X.js'],
    ['Windows, on the same drive as the checkout', win32, 'D:\\a\\shim', 'D:\\tmp\\dist', '../../tmp/dist/chunks/sqlite-X.js'],
    ['Windows, on another drive, written with \\', win32, 'D:\\a\\shim', 'C:\\Users\\RUNNER~1\\Temp\\dist', 'C:\\Users\\RUNNER~1\\Temp\\dist\\chunks\\sqlite-X.js'],
    ['Windows, on another drive, written with /', win32, 'D:\\a\\shim', 'C:\\Users\\RUNNER~1\\Temp\\dist', 'C:/Users/RUNNER~1/Temp/dist/chunks/sqlite-X.js']
  ] as const)('is the path under the out dir, with /, for %s', (_name, host, root, outDir, output) => {
    expect(outputInOutDir(root, outDir, output, host)).toBe(CHUNK)
  })
})

describe('the types', () => {
  it('typecheck a project that imports every entry by default and by name, under bundler and NodeNext resolution', () => {
    const project = join(scratch, 'types')
    const shim = join(project, 'node_modules', 'orivon-shim')
    mkdirSync(shim, { recursive: true })
    writeFileSync(join(shim, 'package.json'), readFileSync(join(ROOT, 'package.json')))
    cpSync(out, join(shim, 'dist'), { recursive: true })
    mkdirSync(join(project, 'node_modules', '@types'), { recursive: true })
    symlinkSync(join(ROOT, 'node_modules', '@types', 'node'), join(project, 'node_modules', '@types', 'node'), 'junction')
    writeFileSync(join(project, 'package.json'), '{ "type": "module" }\n')
    const lines = nodeRows.flatMap((row, at) => [
      `import d${String(at)} from 'orivon-shim/node/${row.specifier}'`,
      `import * as n${String(at)} from 'orivon-shim/node/${row.specifier}'`,
      `export const x${String(at)} = [d${String(at)}, n${String(at)}]`
    ])
    lines.push(
      "import { EventEmitter, once } from 'orivon-shim/node/events'",
      "import { join } from 'orivon-shim/node/path'",
      "import { readFileSync } from 'orivon-shim/node/fs'",
      "import { Readable } from 'orivon-shim/node/stream'",
      "import * as ready from 'orivon-shim/node/sqlite/ready'",
      'const emitter: EventEmitter = new EventEmitter()',
      'const readable: Readable = Readable.from([])',
      "export const named = [emitter, readable, once, join('a'), readFileSync, ready]"
    )
    writeFileSync(join(project, 'index.ts'), `${lines.join('\n')}\n`)
    const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
    for (const [module, resolution] of [['ESNext', 'bundler'], ['NodeNext', 'NodeNext']] as const) {
      const run = (): string => execFileSync(process.execPath, [
        tsc, '--ignoreConfig', '--noEmit', '--strict', '--target', 'ES2023', '--module', module, '--moduleResolution', resolution,
        '--types', 'node', '--esModuleInterop', 'index.ts'
      ], { cwd: project, encoding: 'utf8', stdio: 'pipe' })
      expect(run, resolution).not.toThrow()
    }
  }, 120_000)
})

describe('aliases.json', () => {
  it('maps each Node row bare and node:-prefixed, a prefix-only row by its node: form alone, and electron to the Electron module', () => {
    const aliases = JSON.parse(readFileSync(join(out, 'aliases.json'), 'utf8')) as ReturnType<typeof aliasesFor>
    expect(aliases.schema).toBe(1)
    expect(aliases.modules.fs).toBe('orivon-shim/node/fs')
    expect(aliases.modules['node:fs']).toBe('orivon-shim/node/fs')
    expect(aliases.modules['fs/promises']).toBe('orivon-shim/node/fs/promises')
    expect(aliases.modules['node:fs/promises']).toBe('orivon-shim/node/fs/promises')
    expect(aliases.modules['node:sqlite']).toBe('orivon-shim/node/sqlite')
    expect(aliases.modules.sqlite).toBeUndefined()
    expect(aliases.modules.electron).toBe('orivon-shim/electron')
    expect(aliases.modules['node:electron']).toBeUndefined()
    for (const row of nodeRows) expect(existsSync(join(out, 'node', `${row.specifier}.js`)), row.specifier).toBe(true)
  })

  it('lists every builtin of the list it is given that has no module here, as Node names it, and none that has one', () => {
    const { modules, unmapped } = aliasesFor(TABLE.entries, ['fs', 'no-such-builtin-a', 'node:no-such-builtin-b', 'node:sqlite', 'no-such-builtin-c/sub', 'path/posix'])
    expect(unmapped).toEqual(['no-such-builtin-a', 'no-such-builtin-c/sub', 'node:no-such-builtin-b'])
    expect(Object.keys(modules)).toContain('path/posix')
  })

  it('lists support.json\'s missing.node as unmapped, so a pack on Node 22 writes the file a pack on Node 24 does', () => {
    const written = JSON.parse(readFileSync(join(out, 'aliases.json'), 'utf8')) as ReturnType<typeof aliasesFor>
    expect(written).toEqual(aliasesFor(TABLE.entries, SUPPORT.missing.node))
    expect(written.unmapped).toEqual([...SUPPORT.missing.node].sort())
    // Node 22's builtinModules names none of the `node:` ones, Node 24's names each: the file is the same either way.
    expect(written.unmapped).toEqual(expect.arrayContaining(SUPPORT.missing.node.filter((name) => name.startsWith('node:'))))
  })

  it('points an alias of electron (a row whose module is in src/shim-electron/) at the Electron module, and the main side of @electron/remote at its own', () => {
    const { modules } = aliasesFor([{ specifier: '@electron/remote', kind: 'local', implementation: '../shim-electron/index.js' }], [])
    expect(modules).toEqual({ '@electron/remote': 'orivon-shim/electron', '@electron/remote/main': 'orivon-shim/electron/remote-main' })
    expect(aliasesFor([{ specifier: 'electron', kind: 'local', implementation: '../shim-electron/index.js' }], []).modules).toEqual({ electron: 'orivon-shim/electron' })
  })
})

describe('the Electron files', () => {
  it('builds the Electron module with the exports of its source, sharing the code it has in common with the Node modules', async () => {
    installFakeOrivon()
    const built = Object.keys(await load(join(out, 'electron', 'index.js'))).sort()
    expect(built).toEqual(Object.keys(await load(join(ROOT, 'src/shim-electron/index.ts'))).sort())
    expect(result.exports['electron/index']).toEqual(built)
  }, 60_000)

  it('stubs electron for a server render: it loads, and each member, read off it or off another, throws a named error when called', () => {
    vi.stubGlobal('orivon', undefined)
    const require = createRequire(join(out, 'ssr', 'x.cjs'))
    const electron = require(join(out, 'ssr', 'electron.cjs')) as Record<string, unknown> & { app: { whenReady: () => unknown }, BrowserWindow: new () => unknown, somethingNew: () => unknown }
    for (const name of result.exports['electron/index']!.filter((name) => name !== 'default')) expect(typeof electron[name], name).toBe('function')
    expect(() => electron.app.whenReady()).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'electron.app.whenReady', reason: 'unimplemented' }))
    expect(() => new electron.BrowserWindow()).toThrow(expect.objectContaining({ name: 'ElectronShimError', api: 'electron.BrowserWindow' }))
    expect(() => electron.somethingNew()).toThrow(expect.objectContaining({ api: 'electron.somethingNew' }))
    expect(electron.__esModule).toBeUndefined()
    expect(electron.then).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('writes electron/remote-main.js, the main side of @electron/remote, whose initialize and enable do nothing, and the package exports it', async () => {
    const main = await load(join(out, 'electron', 'remote-main.js')) as { initialize: () => unknown, enable: (contents: unknown) => unknown, default: Record<string, unknown> }
    expect([main.initialize(), main.enable({})]).toEqual([undefined, undefined])
    expect([main.default.initialize, main.default.enable]).toEqual([main.initialize, main.enable])
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    expect(manifest.exports['./electron/remote-main']).toBe('./dist/electron/remote-main.js')
    const aliases = JSON.parse(readFileSync(join(out, 'aliases.json'), 'utf8')) as ReturnType<typeof aliasesFor>
    expect(aliases.modules['@electron/remote/main']).toBe('orivon-shim/electron/remote-main')
  })

  it('writes the boot as a classic script that defines its global', () => {
    const code = readFileSync(join(out, 'electron', 'boot.js'), 'utf8')
    expect(code).not.toMatch(/^\s*(import|export)\b/m)
    const realm: Record<string, unknown> = {}
    runInNewContext(code, realm)
    expect(typeof realm.__orivonElectronBoot).toBe('function')
    expect(code).toContain('orivon-shim, MIT License.')
    // The name of the attribute that keeps a held link's `rel`, as text: a build tool reads it to know that this boot
    // puts held links back, and holds them only then.
    expect(code).toContain('data-orivon-rel')
  })

  it('writes the two scripts of a worklet made from text as classic scripts, the rewriter of modules in the worklet\'s alone', () => {
    const [page, run] = ['page.js', 'run.js'].map((name) => readFileSync(join(out, 'worklet', name), 'utf8')) as [string, string]
    for (const code of [page, run]) {
      expect(() => new Script(code)).not.toThrow()
      expect(code).toContain('orivon-shim, MIT License.')
    }
    // A page loads the one before its own code; the other is fetched when a worklet is first made from text.
    expect(page.length).toBeLessThan(8192)
    expect(page).not.toContain('acorn')
    // Loaded in a page, which has no audio worklet scope, the second does nothing.
    const realm: Record<string, unknown> = {}
    runInNewContext(run, realm)
    expect(Object.keys(realm)).toEqual([])
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    expect([manifest.exports['./worklet/page'], manifest.exports['./worklet/run']]).toEqual(['./dist/worklet/page.js', './dist/worklet/run.js'])
  })

  it('writes the identity script as a classic script with no import, which a tag runs with the versions of its attributes', async () => {
    const code = readFileSync(join(out, 'electron', 'identity.js'), 'utf8')
    // A script compiles only where the file has no import and no export.
    expect(() => new Script(code)).not.toThrow()
    expect(code).toContain('orivon-shim, MIT License.')
    const agent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.7680.31 Safari/537.36'
    const window = new DomWindow({
      url: 'http://site.test/index.html',
      settings: {
        enableJavaScriptEvaluation: true,
        suppressCodeGenerationFromStringsWarning: true,
        navigator: { userAgent: agent },
        fetch: { virtualServers: [{ url: 'http://site.test/orivon-electron/', directory: join(out, 'electron') }] }
      }
    })
    const process = { versions: { node: '24.11.1' } as Record<string, string>, type: undefined as string | undefined }
    Object.assign(window, { process })
    window.document.write('<!doctype html><html><head><script src="/orivon-electron/identity.js" data-orivon-electron="44.9.3" data-orivon-chrome="146.0.1.2"></script></head><body></body></html>')
    await window.happyDOM.waitUntilComplete()
    expect(process).toEqual({ versions: { node: '24.11.1', electron: '44.9.3', chrome: '146.0.1.2' }, type: 'renderer' })
    expect(window.navigator.userAgent).toBe(agent.replace(' Safari/', ' Electron/44.9.3 Safari/'))
    expect(typeof (window as unknown as Record<string, unknown>).__orivonElectronIdentity).toBe('function')
    await window.happyDOM.close()

    // The boot sets the identity from its config, and defines no function of the identity script's.
    const realm: Record<string, unknown> = {}
    runInNewContext(readFileSync(join(out, 'electron', 'boot.js'), 'utf8'), realm)
    expect(realm.__orivonElectronIdentity).toBeUndefined()
  })

  it('writes the shared runtime as one classic script, which holds the built-ins itself', () => {
    const code = readFileSync(join(out, 'electron', 'runtime.js'), 'utf8')
    // A script compiles only where the file has no import and no export.
    expect(() => new Script(code)).not.toThrow()
    // Minified, so no comment names a module: what the script holds is read from its strings.
    expect(code).toContain('__orivonElectron')
    expect(code).toContain('ElectronShimError')
    expect(code).toContain('orivon.net.connectSecure')
    expect(code).toContain('orivon-shim, MIT License.')
  })

  // The SDK copies these two scripts into every build of an Electron app, so their size is the app's. The shared runtime
  // is minified whole. The Worker's script is minified but for its whitespace, because esbuild writes the comments
  // inside an `import()` (the three marks a site's bundler reads, tested below) only while it leaves whitespace alone.
  // Names are kept in both: `fs.readFile.name`, `socket.constructor.name` and the names of errors are what a program sees.
  // The budgets are the measured sizes (23.53 MB and 25.24 MB) and about a tenth more, and a size never decides whether a Node
  // feature is built. Both scripts hold every built-in, each twice (once as the module, once inside the Worker runtime the
  // script embeds): the `crypto` modules (keys, signatures, key derivation, primes, ECDH, certificates) among them, `tls`
  // with the list of root certificates `tls.rootCertificates` answers, about 209 KB of base64 no minifier shortens, and
  // `zlib` with the two WebAssembly engines of its Brotli and Zstd members, about 407 KB and 164 KB of base64, and
  // `http2` with the WebAssembly engine of nghttp2, about 90 KB of base64.
  describe('the two scripts the SDK copies into a build', () => {
    const read = (file: string): string => readFileSync(join(out, 'electron', file), 'utf8')

    // Both scripts hold every built-in, `tls` among them, and with it the list of root certificates `tls.rootCertificates`
    // answers: about 209 KB of base64 no minifier shortens, held twice in each script (once as the `tls` module, once inside
    // the Worker runtime the script embeds). They also hold `amaro`, the TypeScript engine `module.stripTypeScriptTypes`
    // requires on its first call: 3.5 MB of source, most of it its WebAssembly module in base64, held twice the same way.
    // The TLS engine and the key engine of `crypto` (both OpenSSL as WebAssembly) are held twice as well.
    // Each budget is the measured size, those two included, with about a tenth of headroom.
    it('writes the shared runtime minified: well under its size as written, a few hundred lines, no module header', () => {
      const code = read('runtime.js')
      expect(code.length).toBeLessThan(28_800_000)
      expect(code.split('\n').length).toBeLessThan(3200)
      expect(code).not.toMatch(/^\/\/ src\/shim/m)
    })

    it('writes the script of a program\'s kernel as a file, unpacked from the one the runtime holds', () => {
      const { packed } = JSON.parse(readFileSync(join(ROOT, 'src/shim/worker/runtime-wasix.generated.json'), 'utf8')) as { packed: string }
      expect(read('program-kernel.js')).toBe(inflateRawSync(Buffer.from(packed, 'base64')).toString())
      const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
      expect(manifest.exports['./electron/program-kernel']).toBe('./dist/electron/program-kernel.js')
    })

    it('writes the script of a utility process\'s Worker with its names and syntax minified, and its marks kept', () => {
      const code = read('utility-process.js')
      expect(code.length).toBeLessThan(30_700_000)
      expect(code).toContain('// src/shim/child-process/utility-worker.ts')
      // `const`, `let` and the names of a module's own variables are short: the longest identifier a module declares at its top level is not written out.
      expect(code).not.toContain('function launchUtilityProcess')
    })

    it.each(['runtime.js', 'utility-process.js'])('keeps the names of functions and classes in %s, as `name` answers them', (file) => {
      const code = read(file)
      expect(code).toMatch(/"TLSSocket"/)
      expect(code).toMatch(/"readFile"/)
      expect(code).toContain('orivon-shim, MIT License.')
    })

    it.each(['runtime.js', 'utility-process.js'])('%s still runs: it compiles as a script with no import and no export', (file) => {
      expect(() => new Script(read(file))).not.toThrow()
      expect(read(file)).not.toMatch(/^(import|export)\s/m)
    })

    it.each(['runtime.js'])('%s, run as a boot leaves it, composes the runtime and answers a built-in with the names Node\'s modules have', () => {
      const tasks = manualTasks()
      const realm: Record<string, unknown> = {}
      Object.assign(realm, {
        console, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, TextEncoder, TextDecoder, URL, URLSearchParams, AbortController, AbortSignal,
        Event, EventTarget, structuredClone, performance, crypto: globalThis.crypto, atob, btoa, Blob, ReadableStream, WritableStream, TransformStream, Headers, Request, Response,
        fetch: async () => new Response('page'), navigator: { userAgent: 'FakeBrowser/1.0' }, process: { env: {}, version: 'v24.11.1', versions: { node: '24.11.1' }, release: { name: 'node' }, execPath: '/node', title: 'node', platform: 'linux', arch: 'x64', pid: 1, argv: [], cwd: () => '/', nextTick: (run: () => void) => { queueMicrotask(run) }, emitWarning: () => {} }, Symbol, Promise, Proxy, Reflect, Map, Set, WeakMap, Error
      })
      realm.self = realm
      realm.window = realm
      realm.globalThis = realm
      Object.assign(realm, { global: realm, Buffer, setImmediate, clearImmediate })
      const config = {
        schema: 1, runtime: 'orivon-electron/runtime.js', main: { url: 'orivon-electron/main.js', format: 'iife' }, preload: { url: 'orivon-electron/preload.js', format: 'iife' },
        pages: [{ path: 'index.html', hidden: false, require: false }], processes: {}, dev: false, files: null, identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
        appPath: '/orivon/app/.orivon/install/app', mainDirname: '/orivon/app/.orivon/install/app'
      }
      const env = fakeEnv(tasks, [], { orivon: pageOrivon(), config: config as never, global: realm as never })
      realm.__orivonElectron = { env, runtime: null }
      runInNewContext(read('runtime.js'), realm)
      const runtime = (realm.__orivonElectron as { runtime: { require: (name: string) => Record<string, any> } | null }).runtime
      expect(runtime).not.toBeNull()
      const tls = runtime!.require('tls')
      const fs = runtime!.require('fs')
      const util = runtime!.require('util')
      expect([tls.TLSSocket.name, tls.connect.name, fs.readFile.name, runtime!.require('events').name]).toEqual(['TLSSocket', 'connect', 'readFile', 'EventEmitter'])
      expect(util.types.isPromise(Promise.resolve(1))).toBe(true)
      expect(typeof runtime!.require('electron').session.defaultSession.cookies.set).toBe('function')
    })

    it('leaves the boot and the identity script as written: they are small, and a developer reads them', () => {
      expect(read('boot.js').split('\n').length).toBeGreaterThan(300)
      expect(read('identity.js')).toContain('// src/shim-electron/')
    })

    it('does not change the paths the package exports them at, which the SDK reads', () => {
      const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
      expect([manifest.exports['./electron/runtime'], manifest.exports['./electron/utility-process']]).toEqual(['./dist/electron/runtime.js', './dist/electron/utility-process.js'])
    })
  })

  it('writes the script the Worker of a utility process starts from as one classic script, which the package exports', () => {
    const code = readFileSync(join(out, 'electron', 'utility-process.js'), 'utf8')
    expect(() => new Script(code)).not.toThrow()
    // The Node layer a child runs on, and the half of a utility process that runs in its Worker.
    expect(code).toContain('// src/shim/worker/early-globals.ts')
    expect(code).toContain('// src/shim/child-process/utility-runtime.ts')
    expect(code).toContain('orivon-shim, MIT License.')
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { exports: Record<string, unknown> }
    expect(manifest.exports['./electron/utility-process']).toBe('./dist/electron/utility-process.js')
  })

  // The Electron module and the boot load an ES bundle by its address, and the Worker of a utility process loads a module
  // by its URL: each address is known only when the call runs. A site's bundler leaves the call to the browser only
  // where it reads the marks, so esbuild must write them out. (The Worker runtime of a child process, runtime.generated.json,
  // is minified, which drops every comment; it sits in dist/ as a string, which no bundler reads.)
  it.each([
    ['electron/index.js', 'src/shim-electron/page-hold.ts'],
    ['electron/boot.js', 'src/shim-electron/page-hold.ts'],
    ['electron/utility-process.js', 'src/shim/child-process/utility-worker.ts']
  ])('writes %s with the three marks in the import() of %s', (file, module) => {
    const calls = ownRunTimeImports(readFileSync(join(out, file), 'utf8'))
    expect(calls.map((call) => call.module), file).toContain(module)
    expect(calls.filter((call) => call.missing.length > 0), file).toEqual([])
  })
})
