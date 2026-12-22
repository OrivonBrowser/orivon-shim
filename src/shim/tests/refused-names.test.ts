// Generates and freshness-checks the names each refusing proxy answers with a stand-in: what Node (or Electron) has on
// an object and the shim's does not. Every other name reads `undefined`, as on the real object, so a name missing from
// the lists is a name a program loses in silence. Regenerate with
// ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts
// Electron's names are scripts/data/electron-members.json, from the electron.d.ts of the pinned version.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { renderMembers } from '../../../scripts/electron-members.mjs'
import { rowTarget } from '../../shim-electron/tests/support/row-target.js'
import { SHIM_MODULE_MAP } from '../module-map.js'
import { NODE_BUILTIN_EXPORTS } from '../node-builtin-exports.js'
import { loadElectron, loadSurface } from './support/support-surface.js'

// test:changed reads src/shim/ scripts/data/

const require = createRequire(import.meta.url)
const root = new URL('../../../', import.meta.url)
const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, root)), 'utf8')
const electronData = read('scripts/data/electron-members.json')
const ELECTRON = JSON.parse(electronData) as { objects: Record<string, string[]> }
const TABLE = JSON.parse(read('src/shim/support.json')) as {
  modules: Array<{ runtime: string, name: string, rows: Array<{ level: string, members: string[], absent?: boolean, kind?: 'static' | 'instance' }> }>
}

const NODE_PATH = 'src/shim/refused-names.generated.ts'
const ELECTRON_PATH = 'src/shim-electron/generated/refused-members.ts'
const REMOTE_MAIN = '@electron/remote/main'
/** `@electron/remote/main`'s own functions, which no electron.d.ts declares. */
const REMOTE_MAIN_NAMES = ['enable', 'initialize', 'isInitialized']

/** The modules whose default export is a refusing proxy, by the name the proxy is given, and the specifier to load. */
const NODE_PROXIED: Readonly<Record<string, string>> = Object.fromEntries([
  '_http_common', '_http_server', 'assert', 'async_hooks', 'buffer', 'child_process', 'crypto', 'dgram', 'diagnostics_channel', 'dns',
  'dns/promises', 'fs', 'fs/promises', 'http', 'http2', 'https', 'inspector', 'inspector/promises', 'net', 'os', 'path', 'perf_hooks',
  'querystring', 'sqlite', 'string_decoder', 'timers', 'timers/promises', 'tls', 'trace_events', 'tty', 'url', 'util', 'util.types', 'v8',
  'vm', 'wasi', 'worker_threads', 'zlib'
].map((name) => [name, name === 'util.types' ? 'util/types' : name]))

/** The names a row of the table says a module refuses, which covers a name Node no longer has or does not have yet. */
function refusedRows (runtime: string, module: string): string[] {
  const rows = TABLE.modules.find((each) => each.runtime === runtime && each.name.replace(/^node:/, '') === module)?.rows ?? []
  return rows.filter((row) => (row.level === 'unsupported' || row.level === 'security') && row.absent !== true).flatMap((row) => row.members)
}

function nodeNames (specifier: string): string[] {
  const known = NODE_BUILTIN_EXPORTS.modules[specifier]
  return known === undefined ? [] : [...known.functions, ...known.data]
}

async function nodeLists (): Promise<Record<string, string[]>> {
  const lists: Record<string, string[]> = {}
  for (const [name, specifier] of Object.entries(NODE_PROXIED)) {
    const { def } = await loadSurface(specifier)
    lists[name] = [...new Set([...nodeNames(specifier), ...refusedRows('node', specifier)])].filter((member) => !(member in def)).sort()
  }
  return lists
}

/** The objects of `electron` that are refusing proxies, as the composed module holds them. */
async function electronObjects (): Promise<Record<string, object>> {
  const electron = await loadElectron() as Record<string, any>
  const { createRemoteMain } = await import('../../shim-electron/remote.js')
  const session = electron.session.defaultSession
  const own: Record<string, object> = { 'session.instance': session, 'session.cookies': session.cookies, 'session.webRequest': session.webRequest, [REMOTE_MAIN]: createRemoteMain() }
  for (const object of Object.keys(ELECTRON.objects)) if (!(object in own) && object !== 'app') own[object] = electron[object] ?? {}
  return own
}

/** Every name Electron has on the object, and the older ones the rows name. */
function electronNames (object: string): string[] {
  if (object === REMOTE_MAIN) return [...REMOTE_MAIN_NAMES, ...TABLE.modules.find((each) => each.name === REMOTE_MAIN)!.rows.flatMap((row) => row.members)]
  const [owner = '', part] = object.split('.')
  const rows = TABLE.modules.find((each) => each.name === `electron.${owner}`)?.rows ?? []
  const named = rows.filter((row) => (part === undefined ? row.kind !== 'instance' : row.kind === 'instance')).flatMap((row) => row.members)
  const nested = part === 'cookies' || part === 'webRequest'
  const fromRows = nested
    ? rows.flatMap((row) => row.members).filter((member) => member.startsWith(`${part}.`)).map((member) => member.slice(part.length + 1))
    : named.filter((member) => !member.includes('.'))
  return [...(ELECTRON.objects[object] ?? []), ...fromRows]
}

/**
 * The objects as their own files build them, before the rows are laid over them. A list is what a file does not build,
 * and not what `withRows` then adds: it asks the object whether a name refuses, and leaves a refusal that gives a
 * reason of its own, so a name it has not yet filled has to stay listed.
 */
async function builtObjects (): Promise<Record<string, object>> {
  vi.doMock('../../shim-electron/inert.js', () => ({
    withRows: (modules: ReadonlyArray<(parts: unknown) => object>) => (parts: unknown) => Object.assign({}, ...modules.map((module) => module(parts)))
  }))
  try {
    return await electronObjects()
  } finally {
    vi.doUnmock('../../shim-electron/inert.js')
  }
}

async function electronLists (): Promise<Record<string, string[]>> {
  const built = await builtObjects()
  const lists: Record<string, string[]> = {}
  for (const [object, value] of Object.entries(await electronObjects())) {
    // An export no file builds has no object of its own before the rows: what they make is all it holds.
    const own = built[object]
    const held = own === undefined || Object.keys(own).length === 0 ? value : own
    lists[object] = [...new Set(electronNames(object))].filter((member) => !(member in held)).sort()
  }
  return lists
}

function render (constant: string, about: readonly string[], lists: Readonly<Record<string, readonly string[]>>): string {
  const entries = Object.keys(lists).sort().filter((name) => lists[name]!.length > 0)
    .map((name) => `  ${/^[A-Za-z_$][\w$]*$/.test(name) ? name : `'${name}'`}: [${lists[name]!.map((member) => `'${member}'`).join(', ')}]`)
  return [...about, '// Do not edit: rewrite with ORIVON_WRITE_SHIM_REFUSALS=1 npx vitest run src/shim/tests/refused-names.test.ts', '',
    `export const ${constant}: Readonly<Record<string, readonly string[]>> = {`, entries.join(',\n'), '}', ''].join('\n')
}

function held (path: string, fresh: string): void {
  if (process.env.ORIVON_WRITE_SHIM_REFUSALS === '1') writeFileSync(fileURLToPath(new URL(path, root)), fresh)
  expect(read(path)).toBe(fresh)
}

afterAll(() => { vi.unstubAllGlobals() })

describe('the names a refusing proxy answers', () => {
  it('Node: the generated list is current', async () => {
    held(NODE_PATH, render('REFUSED_NAMES', [
      '// The names of each Node module that this shim does not build, which its default export answers with a stand-in',
      '// that throws by name. Every other name the module lacks reads `undefined`, as on Node\'s.'
    ], await nodeLists()))
  }, 120_000)

  it('Electron: the generated list is current', async () => {
    held(ELECTRON_PATH, render('REFUSED_MEMBERS', [
      '// The members of each object of Electron that this package does not build, which the object answers with a stand-in',
      '// that throws by name. Every other member it lacks reads `undefined`, as on Electron\'s.'
    ], await electronLists()))
  }, 120_000)

  const loadable = Object.keys(NODE_BUILTIN_EXPORTS.modules).filter((specifier) => SHIM_MODULE_MAP.some((entry) => entry.specifier === specifier && entry.implementation !== undefined))

  // `process` is the page's own, not a module behind a proxy. Node itself has the channel's members only in a process
  // started with one, and `execve` is a row marked absent.
  const UNHELD: Readonly<Record<string, readonly string[]>> = {
    process: ['_disconnect', '_handleQueue', '_pendingMessage', '_send', 'channel', 'connected', 'disconnect', 'execve', 'send']
  }

  it.each(loadable)('%s: every export of Node is on the module or refused by name', async (specifier) => {
    // `console`'s default export is the page's own console, so its names are read off the namespace.
    const { def, ns, judgedBy } = await loadSurface(specifier)
    const module = judgedBy === 'namespace' ? ns! : def
    const lost = nodeNames(specifier).filter((name) => !(name in module) && typeof module[name] !== 'function' && !(UNHELD[specifier] ?? []).includes(name))
    expect(lost).toEqual([])
  }, 60_000)

  it('every member of Electron is on its object or refused by name', async () => {
    const lost: string[] = []
    for (const [object, value] of Object.entries(await electronObjects())) {
      for (const member of electronNames(object)) {
        if (!(member in value) && typeof (value as Record<string, unknown>)[member] !== 'function') lost.push(`${object}.${member}`)
      }
    }
    expect(lost).toEqual([])
  }, 120_000)

  it('a name neither has is undefined, is not `in`, and is not a key', async () => {
    const lost: string[] = []
    const modules: Array<[string, object]> = Object.entries(await electronObjects())
    for (const specifier of Object.values(NODE_PROXIED)) modules.push([specifier, (await loadSurface(specifier)).def])
    for (const [name, module] of modules) {
      for (const made of ['_stat', 'getFips2', 'notAName']) {
        const value = (module as Record<string, unknown>)[made]
        if (value !== undefined || made in module || Object.keys(module).includes(made)) lost.push(`${name}.${made}`)
      }
    }
    expect(lost).toEqual([])
  }, 120_000)

  it('matches the pinned electron.d.ts where ORIVON_ELECTRON_DTS names one', () => {
    const dts = process.env.ORIVON_ELECTRON_DTS
    if (dts !== undefined) expect(electronData).toBe(renderMembers(readFileSync(dts, 'utf8')))
    expect(require('../../shim-electron/generated/electron-exports.json').electronVersion).toBe((JSON.parse(electronData) as { electronVersion: string }).electronVersion)
  })
})
