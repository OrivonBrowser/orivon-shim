// Looks at the files a program is about to look at. One that goes through a folder (`git status`, `ls -l`, `find`, `make`) asks
// for each file and waits for the answer, a turn of the browser for each. Once it has asked for a few in the order the folder
// lists them, or in the order of their names, the next are asked for before it does, several at a time. What comes is kept as what
// the program saw itself is (seen.ts): for as long, and only until something from outside reaches it.

import { parentKey } from './seen.js'

/** Looks one after the other before the next are asked for. */
const ENOUGH = 3
/** How far a look may be from the last one and still go on: a name between may be one the program does not ask for. More would find an order where there is none. */
const STEP = 2
/** The most that are asked for ahead of the program, how many at a time, and the time it takes the program to come there at the pace it goes. */
const MOST = 64
const AT_ONCE = 4
const REACH_MS = 200
/** Folders and places in one that are followed at once; a folder with more names than this is not. */
const FOLDERS = 8
const RUNS = 12
const MOST_NAMES = 20_000
/** A listing in which a name is missing is asked for again once it is this old. */
const OLD_MS = 1000

type Order = 'listed' | 'sorted'

interface Names {
  readonly listed: readonly string[]
  readonly sorted: readonly string[]
  readonly at: Readonly<Record<Order, ReadonlyMap<string, number>>>
}

/** Where a program goes through a folder: several threads may each go through a part. */
interface Run {
  name: string
  order: Order | undefined
  length: number
  /** How far was asked for, in `order`. */
  asked: number
  last: number
  /** Time between two looks, about. */
  pace: number
}

interface Folder {
  /** How many of its files were asked for that nothing was known of. */
  looks: number
  /** When its names were asked for. */
  learnt: number
  names: Names | undefined | 'asked' | 'none'
  readonly runs: Run[]
}

export interface Ahead {
  /** The names in a folder, in the order the store lists them; undefined where that cannot be said. */
  readonly names: (folder: string) => Promise<readonly string[] | undefined>
  /** Whether what is at a path is known, or on its way. */
  readonly known: (path: string) => boolean
  readonly look: (path: string) => Promise<unknown>
}

const placesOf = (names: readonly string[]): ReadonlyMap<string, number> => new Map(names.map((name, at) => [name, at]))

export class StatAhead {
  readonly #of: Ahead
  readonly #folders = new Map<string, Folder>()
  #waiting: string[] = []
  #underway = 0

  constructor (of: Ahead) { this.#of = of }

  /** A program looks at `path`. */
  looks (path: string): void {
    const key = parentKey(path)
    const name = key === '.' ? path : path.slice(key.length + 1)
    let folder = this.#folders.get(key)
    // The one looked at last is the last to be forgotten.
    if (folder === undefined) folder = { looks: 0, learnt: 0, names: undefined, runs: [] }
    else this.#folders.delete(key)
    this.#folders.set(key, folder)
    if (this.#folders.size > FOLDERS) this.#folders.delete(this.#folders.keys().next().value as string)
    if (!this.#of.known(path)) folder.looks++
    if (typeof folder.names === 'object' && !folder.names.at.listed.has(name) && performance.now() - folder.learnt > OLD_MS) folder.names = undefined
    if (folder.names === undefined && folder.looks >= ENOUGH) this.#learn(key, folder)
    const run = this.#runOf(folder, name)
    if (run.order !== undefined && run.length >= ENOUGH && typeof folder.names === 'object') this.#goOn(key, folder.names[run.order], folder.names.at[run.order].get(name) as number, run)
  }

  #learn (key: string, folder: Folder): void {
    folder.names = 'asked'
    folder.learnt = performance.now()
    this.#of.names(key).then((listed) => {
      folder.names = listed === undefined || listed.length > MOST_NAMES ? 'none' : (() => {
        const sorted = [...listed].sort((one, other) => one < other ? -1 : 1)
        return { listed, sorted, at: { listed: placesOf(listed), sorted: placesOf(sorted) } }
      })()
    }, () => { folder.names = 'none' })
  }

  #runOf (folder: Folder, name: string): Run {
    const now = performance.now()
    const { names, runs } = folder
    const next = (run: Run, order: Order): boolean => {
      if (typeof names !== 'object') return false
      const [from, to] = [names.at[order].get(run.name), names.at[order].get(name)]
      return from !== undefined && to !== undefined && to > from && to - from <= STEP
    }
    for (const run of runs) {
      if (run.name === name) return run
      const order = run.order === undefined ? (['listed', 'sorted'] as const).find((each) => next(run, each)) : next(run, run.order) ? run.order : undefined
      if (order === undefined) continue
      run.pace = run.length === 1 ? now - run.last : (run.pace * 3 + now - run.last) / 4
      Object.assign(run, { name, order, length: run.length + 1, last: now })
      return run
    }
    const run: Run = { name, order: undefined, length: 1, asked: -1, last: now, pace: REACH_MS }
    runs.push(run)
    if (runs.length > RUNS) runs.splice(runs.reduce((oldest, { last }, at) => last < (runs[oldest] as Run).last ? at : oldest, 0), 1)
    return run
  }

  #goOn (key: string, names: readonly string[], at: number, run: Run): void {
    const reach = at + Math.max(2, Math.min(MOST, Math.floor(REACH_MS / Math.max(run.pace, 1))))
    for (let next = Math.max(run.asked, at) + 1; next <= reach && next < names.length; next++) {
      run.asked = next
      this.#waiting.push(key === '.' ? names[next] as string : `${key}/${names[next] as string}`)
    }
    // What the program has passed meanwhile is of no use to it.
    if (this.#waiting.length > 2 * MOST) this.#waiting = this.#waiting.slice(-MOST)
    this.#send()
  }

  #send (): void {
    while (this.#underway < AT_ONCE) {
      const path = this.#waiting.shift()
      if (path === undefined) return
      if (this.#of.known(path)) continue
      this.#underway++
      const done = (): void => { this.#underway--; this.#send() }
      this.#of.look(path).then(done, done)
    }
  }
}
