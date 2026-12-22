// How tests/support-table.test.ts reads a module as a build would see it, and the judgement it passes on one row
// of support.json. Under tests/support/, not tests/, so vitest.config.ts's `include` never picks it up as a test.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { vi } from 'vitest'
import { dlopen } from '../../addon/index.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget } from '../../globals.js'
import { SHIM_MODULE_MAP } from '../../module-map.js'
import type { SupportLevel } from '../../support-table.js'
import { rowTarget } from '../../../shim-electron/tests/support/row-target.js'

const require = createRequire(import.meta.url)

/** What a build is handed for a module: the default export, and the namespace a bundler's named import reads. */
export interface Surface {
  readonly def: Record<string, unknown>
  /** Undefined for a module that is an unwrapped package, which has no namespace of its own. */
  readonly ns: Record<string, unknown> | undefined
  /** `console` is judged by its namespace: its default export is the host's own console. */
  readonly judgedBy: 'default' | 'namespace'
}

const FORK_RUNTIME = readFileSync(new URL('../../worker/runtime-fork.ts', import.meta.url), 'utf8')

/** The surface of one module of module-map.ts, by its specifier (`sqlite`, not `node:sqlite`). */
export async function loadSurface (specifier: string): Promise<Surface> {
  const entry = SHIM_MODULE_MAP.find((candidate) => candidate.specifier === specifier)
  if (entry === undefined || entry.implementation === undefined) throw new Error(`module-map.ts has no row for ${specifier}`)
  if (entry.kind === 'package') {
    return { def: require(entry.implementation) as Record<string, unknown>, ns: undefined, judgedBy: 'default' }
  }
  const ns = await import(/* @vite-ignore */ `../../${entry.implementation.slice(2)}`) as Record<string, unknown>
  if (specifier === 'process') {
    // The module is the page's own process; the page's is the one an app sees.
    const target: GlobalsTarget = {}
    installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
    return { def: { ...(target.process as object), dlopen } as Record<string, unknown>, ns, judgedBy: 'default' }
  }
  return { def: (ns.default ?? ns) as Record<string, unknown>, ns, judgedBy: specifier === 'console' ? 'namespace' : 'default' }
}

/** Source text with comments taken out, for a test that reads the first statement of a body. */
function code (fn: (...args: never[]) => unknown): string {
  return Function.prototype.toString.call(fn).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** The text of a function after the brace that opens its body: the first brace outside the parameter list. */
function bodyOf (source: string): string {
  let depth = 0
  for (let at = 0; at < source.length; at++) {
    const char = source[at]
    if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth--
    else if (char === '{' && depth === 0) return source.slice(at + 1)
  }
  return ''
}

/**
 * A function whose first statement is the throw of a refusal: what `refusingProxy` and `refusingExport` build,
 * and the shape of a hand-written one. A function that refuses one argument among others starts with a test.
 */
export function bodyIsRefusal (value: unknown): boolean {
  if (typeof value !== 'function') return false
  return /^\s*throw\s+(?:classify\(|refuse\w*\(|new\s+\w*Error\()/.test(bodyOf(code(value as (...args: never[]) => unknown)))
}

/** Calls `value` as a build's user would with no arguments; what it threw, or `undefined` when it returned. */
function callOnce (value: (...args: never[]) => unknown): unknown {
  try {
    if (/^class\b/.test(code(value))) Reflect.construct(value, [])
    else Reflect.apply(value, undefined, [])
  } catch (error) {
    return error
  }
  return undefined
}

/**
 * A refusal by its name and its `api`, not by class: a module imported again after `vi.resetModules()` carries a
 * class of its own, and what a build sees is the error's shape.
 */
function isRefusal (thrown: unknown): thrown is Error & { api: string } {
  return thrown instanceof Error && (thrown.name === 'OrivonShimError' || thrown.name === 'OrivonFsUnsupportedError') && typeof (thrown as { api?: unknown }).api === 'string'
}

/** Why `value` is not the named refusal of `<module>.<member>`; undefined when it is. */
export function notARefusal (value: unknown, member: string): string | undefined {
  if (typeof value !== 'function') return `reads ${value === undefined ? 'undefined' : typeof value}, not a function that refuses`
  const thrown = callOnce(value as (...args: never[]) => unknown)
  if (thrown === undefined) return 'a call returns instead of throwing'
  if (!isRefusal(thrown)) return `a call throws ${String(thrown)}, not a named refusal`
  if (!thrown.api.endsWith(`.${member}`)) return `a call refuses as ${thrown.api}`
  return undefined
}

/** Whether a forked child's runtime sets the member on its process: it reads `undefined` on the page. */
const setInForkedChild = (member: string): boolean => FORK_RUNTIME.includes(`proc.${member} =`)

/** Members that Node itself holds as `undefined` (measured): they are keys of the module that read undefined, and the table files them present. */
const UNDEFINED_IN_NODE: ReadonlySet<string> = new Set(['cluster._maxListeners'])

/** What is wrong with one member of a Node row, against the surface of its module. */
export function memberProblems (surface: Surface, module: string, member: string, level: SupportLevel, absent: boolean): string[] {
  const where = `${module}.${member}`
  const target = surface.judgedBy === 'namespace' ? surface.ns ?? {} : surface.def
  const value = target[member]
  if (level === 'unsupported') {
    const problems: string[] = []
    if (absent) {
      if (value !== undefined) problems.push(`${where} is marked absent but reads ${typeof value}`)
    } else {
      const why = notARefusal(value, member)
      if (why !== undefined) problems.push(`${where} is marked unsupported but ${why}`)
    }
    // A named import reads the namespace: a gap there is a refusal or missing, never a working member.
    const named = surface.judgedBy === 'default' ? surface.ns?.[member] : undefined
    const nsWhy = named === undefined ? undefined : notARefusal(named, member)
    if (nsWhy !== undefined) problems.push(`${where} as a named import is neither missing nor a refusal: ${nsWhy}`)
    return problems
  }
  if (absent) return [`${where} is marked absent on a ${level} row`]
  const exists = member in target && (value !== undefined || module === 'process' || UNDEFINED_IN_NODE.has(where))
  if (!exists && !(module === 'process' && setInForkedChild(member))) return [`${where} is marked ${level} but reads undefined`]
  if (bodyIsRefusal(value)) return [`${where} is marked ${level} but it is a refusal`]
  return []
}

/** A page `orivon` that answers every path with a function that does nothing, enough for the Electron module to load. */
export function fakeOrivon (): unknown {
  const handler: ProxyHandler<() => void> = { get: () => new Proxy(() => {}, handler), apply: () => undefined }
  return new Proxy(() => {}, handler)
}

/** The Electron module as a tab's script reads it. Call `vi.unstubAllGlobals()` and `vi.resetModules()` after. */
export async function loadElectron (): Promise<Record<string, unknown>> {
  vi.resetModules()
  vi.stubGlobal('orivon', fakeOrivon())
  return await import('../../../shim-electron/index.js') as unknown as Record<string, unknown>
}

/** The shape one Electron row is judged against. */
export interface ElectronRowRef {
  readonly module: string
  readonly member: string
  readonly kind: 'static' | 'instance' | undefined
  readonly behaviour: 'works' | 'partial' | 'different' | 'inert' | 'rejects' | 'throws' | undefined
  readonly level: SupportLevel
}

/** Whether calling `value` with no arguments fails, by throwing or by rejecting, with an error that names `member`. */
async function failsNaming (value: (...args: never[]) => unknown, member: string): Promise<boolean> {
  try {
    await Reflect.apply(value, undefined, [])
  } catch (error) {
    return error instanceof Error && error.message.includes(member)
  }
  return false
}

/**
 * What is wrong with one Electron member, against the module; empty when the row is true of it. A static member is
 * read off the export, an instance member off a live object of the export's kind (a window, a `webContents`, the
 * default session, a menu), and a member of a member (`cookies.set`) down its path. A row that says an export
 * which is an object throws speaks of every function of it, so a function of a name no export has is read off it.
 */
export async function electronProblems (electron: Record<string, unknown>, row: ElectronRowRef): Promise<string[]> {
  const where = `${row.module}.${row.member}`
  const owner = row.module === 'electron' ? '' : row.module.slice('electron.'.length)
  const exportName = owner === '' ? row.member : owner
  // An inert export Electron's main reads as `undefined` (`parentPort`) is there when the module names it.
  const namedUndefined = owner === '' && row.behaviour === 'inert' && exportName in electron
  if ((electron[exportName] === undefined || electron[exportName] === null) && !namedUndefined) return [`${where}: the module has no export ${exportName}`]
  let found: ReturnType<typeof rowTarget>
  try {
    found = rowTarget(electron, { owner, member: row.member, kind: row.kind })
  } catch (error) {
    // A property read in a page whose app is not ready throws the error that names it, as `getName` does (`app.name`).
    if ((error as { reason?: unknown } | null)?.reason === 'not-ready') return []
    throw error
  }
  const target = found.value
  const whole = owner === '' && row.behaviour === 'throws' && typeof target === 'object' && target !== null
  const value = whole ? (target as Record<string, unknown>).anyFunctionOfIt : target
  if (row.behaviour === 'throws' || row.behaviour === 'rejects') {
    if (typeof value !== 'function') return [`${where}: marked ${row.behaviour} but reads ${typeof value}`]
    return await failsNaming(value as (...args: never[]) => unknown, row.member) ? [] : [`${where}: marked ${row.behaviour} but a call does not fail naming the member`]
  }
  // A property an inert row says reads `undefined` (a dock on Linux) is there when its object has it.
  const present = row.behaviour === 'inert' && found.holder !== undefined && found.name in found.holder
  if (value === undefined && !present) return [`${where}: marked ${row.behaviour ?? row.level} but reads undefined`]
  // Electron's own call throws a `TypeError` on Linux, which `dialog.test.ts` holds against the recorded fact.
  if (where === 'electron.dialog.showCertificateTrustDialog') return []
  // Likewise on Linux: `getNativeHandle` throws `Not implemented` (`native-image.test.ts`), and the store is macOS's alone.
  if (where === 'electron.nativeImage.getNativeHandle' || where === 'electron.inAppPurchase.purchaseProduct') return []
  return bodyIsRefusal(value) ? [`${where}: marked ${row.behaviour ?? row.level} but it is a refusal`] : []
}
