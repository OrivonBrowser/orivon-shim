// What one family of programs may hold of the `resources` the app's manifest declares. The member of `orivon.app` read
// here is newer than the contracts copy, and provisional.

import { TAB_THREADS } from '../cpu-time.js'
import { mostWorkers, tabWithRoom } from '../tab-share.js'
import { type Resources, UNDECLARED } from './limits.js'

interface Source {
  readonly app?: {
    readonly grants?: () => Promise<ReadonlyArray<{ readonly capability: string, readonly patterns: readonly string[] }>>
    /** The safe values, present where the browser knows the declaration; a function in a Worker, whose orivon asks the page. */
    readonly undeclaredResources?: unknown
  }
}

const MOST_SHARED = 1 << 30
const ANSWER_MS = 3000

/**
 * What one family of programs may hold, read once by the page before it starts one: the `resources` grant's patterns
 * (`programs:2000`, `threads:2000`, `sharedMemoryBytes:1073741824`), never less than the browser's safe values. A
 * browser that does not know the declaration has its own fixed limits, and keeps the whole arena for shared memory. Each
 * answer is for one start: it has a row of its own in the page's count, which `letGo` gives back (../tab-share.ts). Fails with ENOMEM
 * where the page has no room for another program, and at once where the start is not `wanted` any more.
 */
export async function familyResources (orivon: unknown, wanted?: () => boolean): Promise<Resources> {
  const granted = await grantedResources(orivon)
  const tab = await tabWithRoom(wanted)
  return tab === undefined ? granted : { ...granted, tab }
}

async function grantedResources (orivon: unknown): Promise<Resources> {
  // A host that never answers must not keep a program from starting.
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<Resources>((resolve) => { timer = setTimeout(() => { resolve(UNDECLARED) }, ANSWER_MS) })
  try {
    return await Promise.race([read(orivon as Source), late])
  } finally {
    clearTimeout(timer)
  }
}

async function safeValues (source: Source): Promise<Omit<Resources, 'declarable'> | undefined> {
  try {
    const member = source.app?.undeclaredResources
    const value = typeof member === 'function' ? await (member as () => Promise<unknown>)() : member
    const { programs, threads, sharedMemoryBytes } = value as Record<string, unknown>
    if (![programs, threads, sharedMemoryBytes].every((each) => Number.isSafeInteger(each) && (each as number) > 0)) return undefined
    return { programs: programs as number, threads: threads as number, sharedMemoryBytes: sharedMemoryBytes as number }
  } catch {
    return undefined
  }
}

async function read (source: Source): Promise<Resources> {
  const safe = await safeValues(source)
  if (safe === undefined) return UNDECLARED
  let grants: ReadonlyArray<{ readonly capability: string, readonly patterns: readonly string[] }> = []
  try { grants = await source.app?.grants?.() ?? [] } catch {}
  const asked = new Map<string, number>()
  for (const { capability, patterns } of grants) {
    if (capability !== 'resources') continue
    for (const pattern of patterns) {
      const [name, value] = pattern.split(':')
      const number = Number(value)
      if (name !== undefined && Number.isSafeInteger(number) && number > 0) asked.set(name, number)
    }
  }
  return {
    programs: Math.max(safe.programs, asked.get('programs') ?? 0),
    threads: Math.max(safe.threads, asked.get('threads') ?? 0),
    sharedMemoryBytes: Math.min(MOST_SHARED, Math.max(safe.sharedMemoryBytes, asked.get('sharedMemoryBytes') ?? 0)),
    declarable: true
  }
}

/**
 * The most threads one family gets here, whatever it declares, so that the tab is not the one to fail. A thread's Worker uses
 * some 3.4 MB, more as its program works, and a third of a small computer's memory is left free, at 6 MB a thread. It maps five
 * times that, of which the sandbox allows a page so much (../tab-share.ts): the count of the page may stop a family sooner.
 */
export function threadCeiling (deviceMemory: number | undefined = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory): number {
  if (deviceMemory === undefined) return TAB_THREADS
  return Math.min(TAB_THREADS, mostWorkers(deviceMemory), Math.max(64, Math.floor(deviceMemory * 1024 * 2 / 3 / 6)))
}

const told = new Set<string>()

/** Said once where `threadCeiling` is what stops a family: declaring more would not help. */
export function tellCeiling (most: number): void {
  if (told.has('ceiling')) return
  told.add('ceiling')
  console.warn(`orivon WASIX host: this family of programs may hold threads up to ${most} on this computer: a tab with more of them can crash`)
}

/** The one line a program's developer reads when a family holds all it may. */
export function tellResource (name: 'programs' | 'threads' | 'sharedMemoryBytes', most: number, declarable: boolean): void {
  if (told.has(name)) return
  told.add(name)
  console.warn(`orivon WASIX host: this family of programs may hold ${name} up to ${most}${declarable
    ? `; declare "capabilities": { "resources": { "${name}": <more> } } in the app's manifest`
    : ', which is all this browser allows'}`)
}
