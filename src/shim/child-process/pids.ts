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
  killGroup?: (signal?: string | number) => boolean
}

/** What `process` registers for a module that starts something the realm waits on (globals-types.ts's ProcessResources). */
interface ResourceRegistry {
  add: (kind: string, owner: object) => void
  remove: (owner: object) => void
}

const resources = (): ResourceRegistry | undefined => (globalThis as Record<symbol, ResourceRegistry | undefined>)[Symbol.for('orivon.process.resources')]

const children = new Map<number, PidTarget>()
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

/** A child that has ended no longer answers a signal. */
export function releaseChild (pid: number | undefined): void {
  if (pid === undefined) return
  const child = children.get(pid)
  children.delete(pid)
  if (child !== undefined) resources()?.remove(child)
  if (children.size === 0 && abandoned !== undefined) {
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
  return children.get(pid)?.kill(signal)
}

/** The children started `detached`: each leads a process group, which its negative pid names. */
const leaders = new WeakSet<PidTarget>()

export function leadsGroup (child: PidTarget): void { leaders.add(child) }

function signalGroup (pid: number, signal: string | 0): boolean | undefined {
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
 * A forked child that ends with children of its own still running leaves them running, as Node's does: true then, and
 * `done` runs once the last has ended. The realm stays for them until it does.
 */
function abandon (done: () => void): boolean {
  if (children.size === 0) return false
  abandoned = done
  for (const child of children.values() as Iterable<PidTarget & Orphan>) {
    child.removeAllListeners?.()
    child.on?.('error', () => {})
    child.stdout?.resume()
    child.stderr?.resume()
    if (child.connected === true) child.disconnect?.()
  }
  return true
}

;(globalThis as Record<symbol, unknown>)[Symbol.for('orivon.process.pids')] = { signalChild, signalGroup, abandon }
