// `fs.glob`, `fs.globSync` and `fs.promises.glob`: Node's own walk (lib/internal/fs/glob.js), matched by minimatch with the
// options Node gives it, over this shim's `lstat` and `readdir` (core.ts, core-sync.ts), so the answers are Node's for the
// tree these calls can see. README.md's Design notes, "`fs.glob` is Node's walk over `lstat` and `readdir`", has what
// differs.
//
// The walk is written once, as a generator that asks for a `stat`, a `readdir`, or says a result is found; one driver
// answers each ask from the synchronous calls and one from the asynchronous ones, so the two cannot drift. Node writes the
// walk twice and the copies already differ in small ways: the asynchronous walk hands each result over when it is found, the
// synchronous one maps them to entries at the end, and the asynchronous one makes a synchronous `lstat` in two places. Here
// the asynchronous walk never blocks, and a result found is the same entry either way.
//
// Copyright Node.js contributors. All rights reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.

import { basename, dirname, isAbsolute, join, resolve } from 'path/posix'
import { GLOBSTAR, Minimatch, type MinimatchOptions, type ParseReturnFiltered } from 'minimatch'
import { invalidArgType, invalidOption } from '../arg-errors.js'
import { fromEventLoop } from '../uncaught.js'
import { VIRTUAL_ROOT } from '../virtual-root.js'
import { doReaddir, doStat } from './core.js'
import { doLstatSync, doReaddirSync } from './core-sync.js'
import { resolvePickedPath } from '../../shim-electron/picked-paths.js'
import { pathText } from './errors.js'
import { direntOf as direntFrom, type NodeDirent, type NodeStats } from './stats.js'

export interface GlobOptions {
  /** Where a relative pattern starts, and what the results are relative to: a path, or a `file:` URL. The app's root when missing. */
  readonly cwd?: string | URL | undefined
  /** Patterns of what to leave out, or a function told each name (each entry with `withFileTypes`). */
  readonly exclude?: ((value: string | NodeDirent) => boolean) | readonly string[] | undefined
  /** Results as entries, not as paths. */
  readonly withFileTypes?: boolean | undefined
}

type Entry = NodeDirent

/** What the walk asks of its driver: an entry for a path (`null` for none), the entries of a folder, or says a result is found. */
type Ask =
  | { readonly ask: 'stat', readonly path: string }
  | { readonly ask: 'readdir', readonly path: string }
  | { readonly ask: 'found', readonly path: string, readonly entry: Entry | null }

/** The walk, as the generator the drivers run: each `yield` is answered with what it asked for, `unknown` here and cast where it is used. */
type Walk = Generator<Ask, void, unknown>

/** What a matcher is given beyond Node's own options: the guest's paths are POSIX, and its names are matched case-sensitively. */
function matcherOptions (): MinimatchOptions {
  return { nocase: false, windowsPathsNoEscape: true, nonegate: true, nocomment: true, optimizationLevel: 2, platform: 'linux', nocaseMagicOnly: true }
}

function createMatcher (pattern: string): Minimatch {
  return new Minimatch(pattern, matcherOptions())
}

/** `path.resolve(root, path)` against the app's root, never the page's: a relative `root` or `path` starts where every fs path does. */
function resolveIn (root: unknown, path: string): string {
  if (typeof root !== 'string') throw invalidArgType('paths[0]', 'of type string', root)
  return resolve(VIRTUAL_ROOT, root, path)
}

/** The entry Node's `DirentFromStats` makes of an `lstat`. */
function direntOf (path: string, stat: NodeStats): Entry {
  return direntFrom(
    basename(path), dirname(path), { size: stat.size, isFile: stat.isFile(), isDirectory: stat.isDirectory(), mtimeMs: stat.mtimeMs }, stat.isSymbolicLink()
  )
}

class Cache {
  readonly #seenPatterns = new Map<string, Set<string>>()
  readonly #stats = new Map<string, Entry | null>()
  readonly #listings = new Map<string, readonly Entry[]>()

  /** The entry cached for `path`: `null` when it is known to be missing, `undefined` when it was never asked. */
  stat (path: string): Entry | null | undefined { return this.#stats.get(path) }
  setStat (path: string, entry: Entry | null): void { this.#stats.set(path, entry) }
  listing (path: string): readonly Entry[] | undefined { return this.#listings.get(path) }
  setListing (path: string, entries: readonly Entry[]): void { this.#listings.set(path, entries) }

  /** Records that `pattern` reached `path`; true when it had already (all of its positions). */
  add (path: string, pattern: Pattern): boolean {
    let seen = this.#seenPatterns.get(path)
    if (seen === undefined) {
      seen = new Set()
      this.#seenPatterns.set(path, seen)
    }
    const originalSize = seen.size
    pattern.indexes.forEach((index) => seen.add(pattern.cacheKey(index)))
    return seen.size !== originalSize + pattern.indexes.size
  }

  seen (path: string, pattern: Pattern, index: number): boolean | undefined {
    return this.#seenPatterns.get(path)?.has(pattern.cacheKey(index))
  }
}

/** One parsed pattern and the positions of it a path may be at. */
class Pattern {
  readonly #pattern: readonly ParseReturnFiltered[]
  readonly #globStrings: readonly string[]
  readonly indexes: Set<number>
  readonly symlinks: Set<number>
  readonly last: number

  constructor (pattern: readonly ParseReturnFiltered[], globStrings: readonly string[], indexes: Set<number>, symlinks: Set<number>) {
    this.#pattern = pattern
    this.#globStrings = globStrings
    this.indexes = indexes
    this.symlinks = symlinks
    this.last = pattern.length - 1
  }

  isLast (isDirectory: boolean): boolean {
    return this.indexes.has(this.last) || (this.at(-1) === '' && isDirectory && this.indexes.has(this.last - 1) && this.at(-2) === GLOBSTAR)
  }

  isFirst (): boolean { return this.indexes.has(0) }

  get hasSeenSymlinks (): boolean { return [...this.indexes].some((index) => !this.symlinks.has(index)) }

  at (index: number): ParseReturnFiltered | undefined { return this.#pattern.at(index) }

  child (indexes: Set<number>, symlinks: Set<number> = new Set()): Pattern {
    return new Pattern(this.#pattern, this.#globStrings, indexes, symlinks)
  }

  test (index: number, path: string): boolean {
    if (index > this.#pattern.length) return false
    const pattern = this.#pattern[index]
    if (pattern === GLOBSTAR) return true
    if (typeof pattern === 'string') return pattern === path
    if (typeof pattern?.test === 'function') return pattern.test(path)
    return false
  }

  cacheKey (index: number): string {
    let key = ''
    for (let i = index; i < this.#globStrings.length; i++) {
      key += this.#globStrings[i]
      if (i !== this.#globStrings.length - 1) key += '/'
    }
    return key
  }
}

/** The paths found, in the order they were found, minus what `exclude` patterns name. */
class Results {
  readonly #found = new Set<string>()
  #root: unknown = '.'
  #isExcluded: (value: string) => boolean = () => false

  setup (root: unknown, isExcluded: (value: string) => boolean): void {
    this.#root = root
    this.#isExcluded = isExcluded
  }

  has (value: string): boolean { return this.#found.has(value) }

  /** False when `value` is excluded. */
  add (value: string): boolean {
    if (this.#isExcluded(resolveIn(this.#root, value))) return false
    this.#found.add(value)
    return true
  }

  values (): IterableIterator<string> { return this.#found.values() }
}

interface QueueItem { readonly path: string, readonly patterns: readonly Pattern[] }

function validateStringArrayOrFunction (value: unknown): asserts value is ((value: string | NodeDirent) => boolean) | readonly string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      if (typeof item !== 'string') throw invalidOption(`exclude[${index}]`, 'of type string', item)
    })
    return
  }
  if (typeof value !== 'function') throw invalidOption('exclude', 'of type function or string[]', value)
}

/**
 * What Node's `Glob` class does for one `glob` call. `paths()` walks with the synchronous calls and returns what was found;
 * `iterate()` walks with the asynchronous ones and hands each result over when it is found.
 */
class Glob {
  readonly #root: unknown
  readonly #exclude: ((value: string | NodeDirent) => boolean) | undefined
  readonly #cache = new Cache()
  readonly #results = new Results()
  readonly #queue: QueueItem[] = []
  readonly #subpatterns = new Map<string, Pattern[]>()
  readonly #patterns: readonly Pattern[]
  readonly #withFileTypes: boolean
  #isExcluded: (value: string) => boolean = () => false
  /** Whether the driver hands the entry of each result over (the asynchronous one, with `withFileTypes`), so the walk looks the entry up where it has none. */
  #wantsEntries = false

  constructor (pattern: unknown, options: unknown = {}) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
    const { exclude, cwd, withFileTypes } = options as GlobOptions
    this.#root = cwd instanceof URL ? pathText(cwd) : cwd ?? '.'
    this.#withFileTypes = Boolean(withFileTypes)
    if (exclude !== undefined && exclude !== null) {
      validateStringArrayOrFunction(exclude)
      if (Array.isArray(exclude)) {
        const matchers = (exclude as readonly string[]).map((text) => resolveIn(this.#root, text)).map(createMatcher)
        this.#isExcluded = (value) => matchers.some((matcher) => matcher.match(value))
        this.#results.setup(this.#root, this.#isExcluded)
      } else {
        this.#exclude = exclude as (value: string | NodeDirent) => boolean
      }
    }
    let patterns: readonly string[]
    if (typeof pattern === 'object') {
      if (!Array.isArray(pattern)) throw invalidArgType('patterns', 'an instance of Array', pattern)
      pattern.forEach((item, index) => {
        if (typeof item !== 'string') throw invalidArgType(`patterns[${index}]`, 'of type string', item)
      })
      patterns = pattern as readonly string[]
    } else {
      if (typeof pattern !== 'string') throw invalidArgType('patterns', 'of type string', pattern)
      patterns = [pattern]
    }
    this.#patterns = patterns.map(createMatcher).flatMap((matcher) =>
      matcher.set.map((parts, index) => new Pattern(parts, matcher.globParts[index] ?? [], new Set([0]), new Set())))
  }

  /** Node's `globSync`: every result, found with the synchronous calls. */
  paths (): Array<string | Entry | null> {
    this.#wantsEntries = false
    const steps = this.#walk()
    let answer: unknown
    for (;;) {
      const step = steps.next(answer)
      if (step.done === true) break
      answer = this.#answerSync(step.value)
    }
    if (!this.#withFileTypes) return [...this.#results.values()]
    return [...this.#results.values()].map((path) => this.#statSync(isAbsolute(path) ? path : join(this.#root as string, path)))
  }

  /** Node's `glob`: each result as it is found, over the asynchronous calls. */
  async * iterate (): AsyncGenerator<string | Entry | null> {
    this.#wantsEntries = this.#withFileTypes
    const steps = this.#walk()
    let answer: unknown
    for (;;) {
      const step = steps.next(answer)
      if (step.done === true) return
      const ask = step.value
      if (ask.ask === 'found') {
        answer = undefined
        yield this.#withFileTypes ? ask.entry : ask.path
      } else {
        answer = await this.#answerAsync(ask)
      }
    }
  }

  #answerSync (ask: Ask): unknown {
    if (ask.ask === 'stat') return this.#statSync(ask.path)
    if (ask.ask === 'readdir') {
      try {
        return doReaddirSync(ask.path, { withFileTypes: true })
      } catch (error) {
        return unlistable(ask.path, error)
      }
    }
    return undefined
  }

  async #answerAsync (ask: Ask): Promise<unknown> {
    if (ask.ask === 'stat') {
      try {
        return direntOf(ask.path, await doStat(ask.path, 'lstat'))
      } catch {
        return null
      }
    }
    if (ask.ask === 'readdir') {
      try {
        return await doReaddir(ask.path, { withFileTypes: true })
      } catch (error) {
        return unlistable(ask.path, error)
      }
    }
    return undefined
  }

  /** `lstatSync(path, { throwIfNoEntry: false })` as an entry: a missing path is `null`, any other failure is thrown. */
  #statSync (path: string): Entry | null {
    const cached = this.#cache.stat(path)
    if (cached !== undefined) return cached
    let entry: Entry | null
    try {
      entry = direntOf(path, doLstatSync(path))
    } catch (error) {
      // The walk asks about the folder a picked one is named in, which lists nothing: the asynchronous walk passes over it too.
      if ((error as { code?: string }).code !== 'ENOENT' && resolvePickedPath(path)?.status !== 'list') throw error
      entry = null
    }
    this.#cache.setStat(path, entry)
    return entry
  }

  * #stat (path: string): Generator<Ask, Entry | null, unknown> {
    const cached = this.#cache.stat(path)
    if (cached !== undefined) return cached
    const entry = (yield { ask: 'stat', path }) as Entry | null
    this.#cache.setStat(path, entry)
    return entry
  }

  * #readdir (path: string): Generator<Ask, readonly Entry[], unknown> {
    const cached = this.#cache.listing(path)
    if (cached !== undefined) return cached
    const entries = (yield { ask: 'readdir', path }) as readonly Entry[]
    this.#cache.setListing(path, entries)
    return entries
  }

  /** A result found: once, and not when an `exclude` pattern names it. */
  * #found (path: string, entry: Entry | null): Walk {
    if (this.#results.has(path)) return
    if (!this.#results.add(path)) return
    yield { ask: 'found', path, entry }
  }

  /** The entry of a result whose entry the walk does not hold, when the driver wants it. */
  * #entryOf (path: string): Generator<Ask, Entry | null, unknown> {
    return this.#wantsEntries ? yield * this.#stat(path) : null
  }

  * #walk (): Walk {
    this.#queue.push({ path: '.', patterns: this.#patterns })
    while (this.#queue.length > 0) {
      const item = this.#queue.pop() as QueueItem
      for (const pattern of item.patterns) yield * this.#visit(item.path, pattern)
      this.#subpatterns.forEach((patterns, path) => { this.#queue.push({ path, patterns }) })
      this.#subpatterns.clear()
    }
  }

  * #queueSubpattern (path: string, pattern: Pattern): Walk {
    if (this.#isExcluded(path)) return
    const fullpath = resolveIn(this.#root, path)
    // A folder is excluded by a pattern ending in a slash.
    if (this.#isExcluded(`${fullpath}/`) && (yield * this.#stat(fullpath))?.isDirectory() === true) return
    if (this.#exclude !== undefined) {
      if (this.#withFileTypes) {
        const stat = yield * this.#stat(path)
        if (stat !== null && this.#exclude(stat)) return
      } else if (this.#exclude(path)) {
        return
      }
    }
    const queued = this.#subpatterns.get(path)
    if (queued === undefined) this.#subpatterns.set(path, [pattern])
    else queued.push(pattern)
  }

  * #visit (path: string, pattern: Pattern): Walk {
    if (this.#cache.add(path, pattern)) return
    const fullpath = resolveIn(this.#root, path)
    const stat = yield * this.#stat(fullpath)
    const last = pattern.last
    const isDirectory = stat?.isDirectory() === true || (stat?.isSymbolicLink() === true && pattern.hasSeenSymlinks)
    const isLast = pattern.isLast(isDirectory)
    const isFirst = pattern.isFirst()

    if (this.#isExcluded(fullpath)) return
    // The guest's paths are POSIX, so no pattern starts at a drive letter.
    if (isFirst && pattern.at(0) === '') {
      // Absolute path, go to root
      yield * this.#queueSubpattern('/', pattern.child(new Set([1])))
      return
    }
    if (isFirst && pattern.at(0) === '..') {
      // Start with .., go to parent
      yield * this.#queueSubpattern('../', pattern.child(new Set([1])))
      return
    }
    if (isFirst && pattern.at(0) === '.') {
      // Start with ., proceed
      yield * this.#queueSubpattern('.', pattern.child(new Set([1])))
      return
    }

    const lastPart = pattern.at(-1)
    if (isLast && typeof lastPart === 'string') {
      // Add result if it exists
      const found = yield * this.#stat(join(fullpath, lastPart))
      if (found !== null && (lastPart !== '' || isDirectory)) yield * this.#found(join(path, lastPart), found)
      if (pattern.indexes.size === 1 && pattern.indexes.has(last)) return
    } else if (isLast && lastPart === GLOBSTAR && (path !== '.' || pattern.at(0) === '.' || (last === 0 && stat !== null))) {
      // If pattern ends with **, add to results
      // if path is ".", add it only if pattern starts with "." or pattern is exactly "**"
      yield * this.#found(path, stat)
    }

    if (!isDirectory) return

    let children: readonly Entry[]
    const firstPattern = pattern.indexes.size === 1 && pattern.at(pattern.indexes.values().next().value as number)
    if (typeof firstPattern === 'string') {
      const only = yield * this.#stat(join(fullpath, firstPattern))
      if (only === null) return
      // The entry is named as the pattern names it, so a `..` is an entry called `..`.
      ;(only as { name: string }).name = firstPattern
      children = [only]
    } else {
      children = yield * this.#readdir(fullpath)
    }

    for (const entry of children) {
      const entryPath = join(path, entry.name)
      this.#cache.setStat(join(fullpath, entry.name), entry)

      const subPatterns = new Set<number>()
      const nSymlinks = new Set<number>()
      for (const index of pattern.indexes) {
        // For each child, check potential patterns
        if (this.#cache.seen(entryPath, pattern, index) === true || this.#cache.seen(entryPath, pattern, index + 1) === true) return
        const current = pattern.at(index)
        const nextIndex = index + 1
        const next = pattern.at(nextIndex)
        const fromSymlink = pattern.symlinks.has(index)

        if (current === GLOBSTAR) {
          if (entry.name[0] === '.' || (this.#exclude !== undefined && this.#exclude(this.#withFileTypes ? entry : entry.name))) continue
          if (!fromSymlink && entry.isDirectory()) {
            // If directory, add ** to its potential patterns
            subPatterns.add(index)
          } else if (!fromSymlink && index === last) {
            // If ** is last, add to results
            yield * this.#found(entryPath, entry)
          }

          // Any pattern after ** is also a potential pattern
          // so we can already test it here
          const nextMatches = pattern.test(nextIndex, entry.name)
          if (nextMatches && nextIndex === last && !isLast) {
            // If next pattern is the last one, add to results
            yield * this.#found(entryPath, entry)
          } else if (nextMatches && entry.isDirectory()) {
            // Pattern matched, meaning two patterns forward
            // are also potential patterns
            // e.g **/b/c when entry is a/b - add c to potential patterns
            subPatterns.add(index + 2)
          }
          if ((nextMatches || pattern.at(0) === '.') && (entry.isDirectory() || entry.isSymbolicLink()) && !fromSymlink) {
            // If pattern after ** matches, or pattern starts with "."
            // and entry is a directory or symlink, add to potential patterns
            subPatterns.add(nextIndex)
          }

          if (entry.isSymbolicLink()) nSymlinks.add(index)

          if (next === '..' && entry.isDirectory()) {
            // In case pattern is "**/..",
            // both parent and current directory should be added to the queue
            // if this is the last pattern, add to results instead
            const parent = join(path, '..')
            if (nextIndex < last) {
              if (!this.#subpatterns.has(path) && this.#cache.seen(path, pattern, nextIndex + 1) !== true) {
                this.#subpatterns.set(path, [pattern.child(new Set([nextIndex + 1]))])
              }
              if (!this.#subpatterns.has(parent) && this.#cache.seen(parent, pattern, nextIndex + 1) !== true) {
                this.#subpatterns.set(parent, [pattern.child(new Set([nextIndex + 1]))])
              }
            } else {
              if (this.#cache.seen(path, pattern, nextIndex) !== true) {
                this.#cache.add(path, pattern.child(new Set([nextIndex])))
                const here = yield * this.#entryOf(fullpath)
                yield * this.#found(path, here)
              }
              if (this.#cache.seen(path, pattern, nextIndex) !== true || this.#cache.seen(parent, pattern, nextIndex) !== true) {
                this.#cache.add(parent, pattern.child(new Set([nextIndex])))
                const above = yield * this.#entryOf(join(this.#root as string, parent))
                yield * this.#found(parent, above)
              }
            }
          }
        }
        if (typeof current === 'string') {
          if (pattern.test(index, entry.name) && index !== last) {
            // If current pattern matches entry name
            // the next pattern is a potential pattern
            subPatterns.add(nextIndex)
          } else if (current === '.' && pattern.test(nextIndex, entry.name)) {
            // If current pattern is ".", proceed to test next pattern
            if (nextIndex === last) yield * this.#found(entryPath, entry)
            else subPatterns.add(nextIndex + 1)
          }
        }
        if (typeof current === 'object' && pattern.test(index, entry.name)) {
          // If current pattern is a regex that matches entry name (e.g *.js)
          // add next pattern to potential patterns, or to results if it's the last pattern
          if (index === last) yield * this.#found(entryPath, entry)
          else if (entry.isDirectory()) subPatterns.add(nextIndex)
        }
      }
      if (subPatterns.size > 0) {
        // If there are potential patterns, add to queue
        yield * this.#queueSubpattern(entryPath, pattern.child(subPatterns, nSymlinks))
      }
    }
  }
}

/**
 * What a folder the walk could not list gives: nothing, as Node's walk reads a folder it may not open. The app's root is the
 * one folder this shim cannot list at all (orivon.fs refuses it), and an empty answer there would read as a folder with no
 * match, so that failure is thrown, as `readdir` throws it.
 */
function unlistable (path: string, error: unknown): readonly Entry[] {
  if (resolve(VIRTUAL_ROOT, path) === VIRTUAL_ROOT) throw error
  return []
}

export function globSync (pattern: string | readonly string[], options: GlobOptions & { withFileTypes: true }): NodeDirent[]
export function globSync (pattern: string | readonly string[], options?: GlobOptions): string[]
export function globSync (pattern: string | readonly string[], options?: GlobOptions): Array<string | NodeDirent> {
  return new Glob(pattern, options).paths() as Array<string | NodeDirent>
}

type GlobCallback<T> = (error: Error | null, matches?: T[]) => void

export function glob (pattern: string | readonly string[], callback: GlobCallback<string>): void
export function glob (pattern: string | readonly string[], options: GlobOptions & { withFileTypes: true }, callback: GlobCallback<NodeDirent>): void
export function glob (pattern: string | readonly string[], options: GlobOptions, callback: GlobCallback<string>): void
export function glob (pattern: string | readonly string[], options?: unknown, callback?: unknown): void {
  if (typeof options === 'function') {
    callback = options
    options = undefined
  }
  if (typeof callback !== 'function') throw invalidArgType('cb', 'of type function', callback)
  const done = callback as GlobCallback<string | NodeDirent>
  const walk = new Glob(pattern, options)
  void (async () => {
    const matches: Array<string | NodeDirent> = []
    for await (const match of walk.iterate()) matches.push(match as string | NodeDirent)
    return matches
  })().then(
    (matches) => { fromEventLoop(() => { done(null, matches) }) },
    (error) => { fromEventLoop(() => { done(error as Error) }) }
  )
}

/** `fs.promises.glob`: the matches as an async iterator; a bad argument is the first `next()`'s rejection, not a throw of the call. */
export async function * globIterate (pattern: string | readonly string[], options?: GlobOptions): AsyncGenerator<string | NodeDirent> {
  yield * new Glob(pattern, options).iterate() as AsyncGenerator<string | NodeDirent>
}
