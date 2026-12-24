// fs.watch and fs.watchFile in a picked folder over the browser's own watch (`DirectoryHandle.watch`), which hears what
// other programs write as well as the app. A change names a path to look at again: the event's kind comes from what the
// browser says of it and from a look. Where the browser has no watch, or the pick is a single file, watch-picked.ts looks
// from time to time instead. README.md's Design notes, "Picked paths".

import { join } from 'path/posix'
import type { DirectoryEntry, FolderChange, FolderWatch } from '../../contracts/handles.js'
import { retryLimited } from '../limit-retry.js'
import { fsError } from './errors.js'
import { stalePickError, type PickedTarget } from './picked.js'
import { pollPicked } from './watch-picked.js'
import type { WatchKind } from './notices.js'

/** Calls made to list a folder the browser said it lost track of. */
const MISSED_CALLS = 200

type Emit = (kind: WatchKind, filename: string) => void

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code

/**
 * Node's error for a watch that cannot go on, or `undefined` where looking from time to time still can: the browser's
 * `limit` is one of those, both for calling too often and for watching more folders than it keeps.
 */
function endedBy (error: unknown, text: string): Error | undefined {
  switch (codeOf(error)) {
    case 'notFound': return fsError('ENOENT', 'no such file or directory', 'watch', text)
    case 'revoked': case 'denied': return stalePickError('watch', text)
    default: return undefined
  }
}

interface Listener {
  change: (change: FolderChange) => void
  /** The watch is over: `error` undefined when the folder itself went away. */
  end: (error: Error | undefined) => void
  /** The browser cannot watch here. */
  unable: () => void
}

/** Opens one watch of `path` and passes on what it says until the returned function is called. */
function listen (target: PickedTarget, path: string, recursive: boolean, to: Listener): () => void {
  let stopped = false
  let watch: FolderWatch | undefined
  const close = (): void => { watch?.close().catch(() => {}) }

  const read = async (): Promise<void> => {
    try {
      // A call made once the watcher is closed is not asked again.
      watch = await retryLimited(async () => stopped ? undefined : await target.folder!.watch({ ...(path === '' ? {} : { path }), recursive }))
    } catch (error) {
      if (stopped) return
      const ended = endedBy(error, target.text)
      if (ended === undefined) to.unable()
      else to.end(ended)
      return
    }
    if (stopped || watch === undefined) { close(); return }
    const reader = watch.changes.getReader()
    let gone = false
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (stopped) return
        if (done) break
        if (value.path === '.' && value.kind === 'entry') gone = true
        to.change(value)
      }
    } catch (error) {
      if (stopped) return
      if (codeOf(error) === 'limit') to.unable()
      else to.end(endedBy(error, target.text) ?? stalePickError('watch', target.text))
      return
    }
    // A watch that ends with its folder still there ended because the pick did.
    to.end(gone ? undefined : stalePickError('watch', target.text))
  }
  void read()
  return () => {
    stopped = true
    close()
  }
}

/** Whether the pick is a folder the browser says it can watch. */
const watchable = (target: PickedTarget): boolean => typeof target.folder?.watch === 'function'

/** The names below `path`, told as `rename`: what the browser could not keep track of is all to be looked at again. */
async function tellMissed (target: PickedTarget, base: string, path: string, recursive: boolean, emit: Emit): Promise<void> {
  const queue = [path === '.' ? '' : path]
  if (queue[0] !== '') emit('rename', queue[0] as string)
  for (let calls = 0; calls < MISSED_CALLS && queue.length > 0; calls++) {
    const at = queue.shift() as string
    const whole = join(base, at)
    let entries: ReadonlyArray<string | DirectoryEntry>
    try {
      entries = await retryLimited(async () => await target.folder!.readdir(whole === '.' ? undefined : whole, { kinds: true }))
    } catch {
      continue
    }
    for (const entry of entries) {
      const name = join(at, typeof entry === 'string' ? entry : entry.name)
      emit('rename', name)
      if (recursive && typeof entry !== 'string' && entry.isDirectory) queue.push(name)
    }
  }
}

/**
 * `fs.watch` of a picked path: `emit` hears each change with the name Node gives it, and `fail` the error that ends the
 * watch. `file` is the name of the watched path itself. Returns what stops it.
 */
export function watchPicked (target: PickedTarget, recursive: boolean, file: string, emit: Emit, fail: (error: Error) => void): () => void {
  const poll = (): (() => void) => pollPicked(target, recursive, file, emit, fail)
  if (!watchable(target)) return poll()
  let stopped = false
  let stop: (() => void) | undefined

  const start = (path: string, deep: boolean, change: (change: FolderChange) => void): void => {
    stop = listen(target, path, deep, {
      change,
      end: (error) => { if (error !== undefined) fail(error) },
      unable: () => { stop = poll() }
    })
  }

  const tell = (kind: WatchKind, name: string): void => { if (!stopped) emit(kind, name) }
  /** Changes are told in the order heard, a look included. */
  let told: Promise<void> = Promise.resolve()
  /** New bytes are a `change` of what is there; a path gone by the time of the look is a `rename`. */
  const after = (kind: FolderChange['kind'], rel: string, name: string): void => {
    told = told.then(async () => {
      if (stopped) return
      if (kind === 'entry') { tell('rename', name); return }
      const gone = await retryLimited(async () => await target.ops.entryStat(rel)).then(() => false, (error: unknown) => codeOf(error) === 'notFound')
      tell(gone ? 'rename' : 'change', name)
    }).catch(() => {})
  }

  const folder = (): void => {
    start(target.rel, recursive, ({ kind, path }) => {
      if (kind === 'missed') told = told.then(async () => { await tellMissed(target, target.rel, path, recursive, tell) }).catch(() => {})
      else after(kind, join(target.rel, path), path === '.' ? file : path)
    })
  }

  /** A file has no watch of its own: its folder is watched, and only its name heard. */
  const single = (): void => {
    const parent = target.rel.split('/')
    const name = parent.pop() as string
    start(parent.join('/'), false, ({ kind, path }) => {
      if (kind === 'missed') after('content', target.rel, file)
      else if (path === name) after(kind, target.rel, file)
      else if (path === '.' && kind === 'entry') after(kind, target.rel, file)
    })
  }

  if (target.rel === '') folder()
  else {
    retryLimited(async () => await target.ops.entryStat(target.rel)).then(
      (stat) => {
        if (stopped) return
        if (stat.isDirectory) folder()
        else single()
      },
      (error: unknown) => {
        if (stopped) return
        if (codeOf(error) === 'limit') stop = poll()
        else fail(endedBy(error, target.text) ?? fsError('ENOENT', 'no such file or directory', 'watch', target.text))
      }
    )
  }
  return () => {
    stopped = true
    stop?.()
  }
}

/**
 * What `fs.watchFile` needs of a picked file: `look` is called when the path may have changed, `lost` when the browser
 * stops saying. Calls `heard` once the watch is open. Returns what stops it, or `undefined` where only polling can tell
 * (no watch, a single picked file, or a folder, whose date changes with what the watch of its parent does not say).
 */
export async function hearPickedFile (target: PickedTarget, to: { heard: () => void, look: () => void, lost: () => void }): Promise<(() => void) | undefined> {
  if (!watchable(target) || target.rel === '') return undefined
  const found = await retryLimited(async () => await target.ops.entryStat(target.rel)).catch(() => undefined)
  if (found?.isDirectory === true) return undefined
  const parent = target.rel.split('/')
  const name = parent.pop() as string
  const path = parent.join('/')
  const folder = target.folder!
  let watch: FolderWatch
  try {
    watch = await retryLimited(async () => await folder.watch(path === '' ? {} : { path }))
  } catch {
    return undefined
  }
  let stopped = false
  const reader = watch.changes.getReader()
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done || stopped) break
        if (value.path === name || value.path === '.') to.look()
      }
    } catch {}
    if (!stopped) to.lost()
  })()
  to.heard()
  return () => {
    stopped = true
    watch.close().catch(() => {})
  }
}
