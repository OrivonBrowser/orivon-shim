// The pids child_process hands out, so `process.kill(pid)` reaches the child a pid names. A child's pid is the next number
// after its parent's own, and goes back when the child ends. The registry belongs to the realm that started the children:
// a forked child that starts children of its own sees those, and never the page's or a sibling's. globals.ts may not import
// this module, so it reads the registered slot `Symbol.for('orivon.process.pids')` on the realm's global object, which this
// module fills when it loads; with no child_process in the bundle the slot is unset and every other pid is `ESRCH`. A child
// is also listed with the realm's other pending resources (`process.getActiveResourcesInfo()`, `_getActiveHandles()`) as
// a `ProcessWrap`, through the slot `Symbol.for('orivon.process.resources')` that `process` registers when it installs.

/** What a registered child is asked: `ChildProcess.kill`. */
export interface PidTarget {
  kill (signal?: string | number): boolean
  killed?: boolean
  killGroup?: (signal?: string | number) => boolean
  /** Which of this realm's own output streams the child writes into: 'inherit', or `process.stdout` itself. */
  writesInto?: () => readonly ('stdout' | 'stderr')[]
  /** It needs more of this realm than that its calls are passed on: its start is not done, or what it writes goes to a file this realm has open. */
  readonly leansOnRealm?: boolean
  /** Ends it with all it started, as this realm is killed. */
  leave?: () => void
}

/** What `process` registers for a module that starts something the realm waits on (globals-types.ts's ProcessResources). */
interface ResourceRegistry {
  add: (kind: string, owner: object) => void
  remove: (owner: object) => void
}

const resources = (): ResourceRegistry | undefined => (globalThis as Record<symbol, ResourceRegistry | undefined>)[Symbol.for('orivon.process.resources')]

const children = new Map<number, PidTarget>()
/** Children that have ended and left programs of theirs running: nothing but the group is there to signal. */
const left = new Map<number, PidTarget>()
let nextPid: number | undefined

/** This realm's own number: its children's parent. */
export const ownPid = (): number => (globalThis as { process?: { pid?: number } }).process?.pid ?? 1

/** A number no child of this realm has. */
export function newPid (): number {
  nextPid ??= ownPid() + 1
  return nextPid++
}

/** The pid of a child that is starting. */
export function registerChild (child: PidTarget): number {
  const pid = newPid()
  children.set(pid, child)
  resources()?.add('ProcessWrap', child)
  return pid
}

/** A child that has ended no longer answers a signal. `leaves`: programs it started run on, until `releaseLeft`. */
export function releaseChild (pid: number | undefined, leaves = false): void {
  if (pid === undefined) return
  const child = children.get(pid)
  children.delete(pid)
  if (child !== undefined) {
    resources()?.remove(child)
    if (leaves) left.set(pid, child)
  }
  tellAbandoned()
}

/** The last program an ended child left running is over. */
export function releaseLeft (pid: number | undefined): void {
  if (pid !== undefined && left.delete(pid)) tellAbandoned()
}

/** Once nothing that is left leans on this realm, whose own code then stops for good. */
let silent: (() => void) | undefined

/** What a child needs of this realm may have changed. */
export function tellSilent (): void {
  if (silent === undefined || [...children.values(), ...left.values()].some((child) => child.leansOnRealm !== false)) return
  const stop = silent
  silent = undefined
  stop()
}

function tellAbandoned (): void {
  tellSilent()
  if (children.size === 0 && left.size === 0 && abandoned !== undefined) {
    const done = abandoned
    abandoned = undefined
    // After the last child's own end has been told.
    queueMicrotask(done)
  }
}

/**
 * Sends `signal` to the child `pid` names: `true` when it reached a running child (or, for `0`, when the child runs),
 * `false` when the child already ended or is being killed, `undefined` when no child of this realm has the pid. Any
 * signal other than `0` does what `ChildProcess.kill` does with it: ends the child, or sends it to a WASIX program.
 */
function signalChild (pid: number, signal: string | 0): boolean | undefined {
  const child = children.get(pid)
  if (signal !== 0 || child === undefined) return child?.kill(signal)
  // `process.kill(pid, 0)` only asks: `child.killed` is what `child.kill` set, as in Node.
  const killed = child.killed
  const alive = child.kill(0)
  if (killed !== undefined) child.killed = killed
  return alive
}

/** The children started `detached`: each leads a process group, which its negative pid names. */
const leaders = new WeakSet<PidTarget>()

export function leadsGroup (child: PidTarget): void { leaders.add(child) }

function signalGroup (pid: number, signal: string | 0): boolean | undefined {
  // On Linux what a child left can be found and signalled; a page knows it by the child's number alone, `detached` or not.
  const ended = left.get(pid)
  if (ended !== undefined) return ended.killGroup?.(signal)
  const child = children.get(pid)
  if (child === undefined || !leaders.has(child)) return undefined
  return child.killGroup === undefined ? child.kill(signal) : child.killGroup(signal)
}

/** What a child that outlives its parent loses: nobody is left to hear it, so its channel closes and its output is let go. */
interface Orphan {
  readonly connected?: boolean
  disconnect?: () => void
  removeAllListeners?: () => void
  on?: (event: 'error', listener: () => void) => void
  readonly stdout?: { resume: () => void } | null
  readonly stderr?: { resume: () => void } | null
}

let abandoned: (() => void) | undefined

/**
 * A forked child that ends with children of its own still running leaves them running, as Node's does: `done` runs once
 * the last has ended, and the realm stays for them until it does. The answer names this realm's output streams that none
 * of them writes into, which end with it as Node's pipes would; `false` where nothing is left running. `stop` ends what is
 * left of the child's own code, as soon as none of them needs this realm for more than to pass its calls on.
 */
function abandon (done: () => void, stop?: () => void): false | readonly ('stdout' | 'stderr')[] {
  if (children.size === 0 && left.size === 0) return false
  abandoned = done
  silent = stop
  const held = new Set([...children.values(), ...left.values()].flatMap((child) => child.writesInto?.() ?? []))
  for (const child of [...children.values(), ...left.values()] as Array<PidTarget & Orphan>) {
    child.removeAllListeners?.()
    child.on?.('error', () => {})
    child.stdout?.resume()
    child.stderr?.resume()
    if (child.connected === true) child.disconnect?.()
  }
  tellSilent()
  return (['stdout', 'stderr'] as const).filter((stream) => !held.has(stream))
}

/** This realm is killed, and every child of it goes too. */
function endAll (): void {
  for (const child of [...children.values(), ...left.values()] as Array<PidTarget & Orphan>) {
    child.removeAllListeners?.()
    child.on?.('error', () => {})
    child.leave?.()
  }
}

;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.process.pids')] = { signalChild, signalGroup, abandon, endAll }
