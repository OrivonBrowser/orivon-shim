// The realms of an app as the browser divides them: a partition has `BroadcastChannel`s and Web Locks of its own, and a
// page reaches a child in another one over their message link alone. Messages between two ends keep their order and take
// different times, so what a real run does rarely, a test does every time.

import { OriginHub, type LinkMessage, type OriginWorld } from '../../origin-channel.js'

let seed = 1
/** Up to `most` ms, the same for every run of a test file. */
const jitter = (most: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed / 2147483648) * most }

/** Hands each value to `deliver` later, in the order given. */
export function inOrder<T> (deliver: (value: T) => void, most = 6): (value: T) => void {
  let last = 0
  return (value) => {
    const copy = structuredClone(value)
    last = Math.max(last + 0.01, performance.now() + jitter(most))
    const at = last
    const wait = (): void => { if (performance.now() >= at) deliver(copy); else setTimeout(wait, at - performance.now()) }
    // Each waits for its own moment, and two moments are never the same, so the order holds.
    queue(at, wait)
  }
}

const due: Array<{ readonly at: number, readonly run: () => void }> = []
let timer = false
function queue (at: number, run: () => void): void {
  due.push({ at, run })
  due.sort((a, b) => a.at - b.at)
  if (timer) return
  timer = true
  const tick = (): void => {
    while (due.length > 0 && due[0]!.at <= performance.now()) due.shift()!.run()
    if (due.length === 0) timer = false
    else setTimeout(tick, 1)
  }
  setTimeout(tick, 1)
}

/** Resolves once every message posted so far, and what it brought about, has been heard. */
export async function settled (): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet = due.length === 0 ? quiet + 1 : 0) await new Promise((resolve) => { setTimeout(resolve, 2) })
}

interface Held { readonly realm: object, release: () => void }

export class Partition {
  readonly #channels = new Map<string, Set<{ receive: (from: object, data: unknown) => void }>>()
  readonly #held = new Map<string, Held>()
  readonly #waiting = new Map<string, Array<() => void>>()
  /** Every message posted in the partition, by channel name. */
  readonly posted: Array<{ readonly name: string, readonly data: unknown }> = []
  opened = 0

  /** The channels and locks of one realm, which `end` takes away without a word, as a Worker that is terminated. */
  realm (): { world: OriginWorld, end: () => void } {
    const partition = this
    const realm = {}
    let live = true
    const mine = new Set<{ close: () => void }>()
    class Channel {
      onmessage: ((event: { data: unknown }) => void) | null = null
      readonly #ways = new Map<object, (data: unknown) => void>()
      readonly #end = { receive: (from: object, data: unknown) => { this.#way(from)(data) } }
      readonly #name: string
      constructor (name: string) {
        this.#name = name
        partition.opened++
        const all = partition.#channels.get(name) ?? new Set()
        partition.#channels.set(name, all.add(this.#end))
        mine.add(this)
      }

      #way (from: object): (data: unknown) => void {
        const way = this.#ways.get(from) ?? inOrder((data) => { if (live) this.onmessage?.({ data }) })
        this.#ways.set(from, way)
        return way
      }

      postMessage (data: unknown): void {
        if (!live) return
        partition.posted.push({ name: this.#name, data })
        for (const end of partition.#channels.get(this.#name) ?? []) if (end !== this.#end) end.receive(this.#end, data)
      }

      close (): void { partition.#channels.get(this.#name)?.delete(this.#end) }
    }
    const locks = {
      request: async (name: string, _options: unknown, callback: (lock: unknown) => unknown) => {
        while (partition.#held.has(name)) await new Promise<void>((resolve) => { partition.#waiting.set(name, [...partition.#waiting.get(name) ?? [], resolve]) })
        if (!live) return
        const release = (): void => {
          partition.#held.delete(name)
          for (const next of partition.#waiting.get(name)?.splice(0) ?? []) next()
        }
        partition.#held.set(name, { realm, release })
        try { await callback({ name }) } finally { release() }
      }
    }
    return {
      world: { BroadcastChannel: Channel as unknown as OriginWorld['BroadcastChannel'], locks },
      end: () => {
        for (const channel of mine) channel.close()
        live = false
        for (const { realm: holder, release } of [...partition.#held.values()]) if (holder === realm) release()
      }
    }
  }
}

export interface TestRealm { readonly hub: OriginHub, readonly end: () => void }

export function realmIn (partition: Partition, starter?: OriginHub): TestRealm {
  const { world, end } = partition.realm()
  const hub = new OriginHub(() => world)
  hub.starter = starter?.carrier
  return { hub, end }
}

/** The link of a child the page forked. `frames` counts what crossed; `end` is the child's end as the page hears of it, `orphan` the page's as the child does. */
export function forked (page: OriginHub, child: OriginHub): { frames: { down: number, up: number }, send: (run: () => void) => void, end: () => void, orphan: () => void } {
  const frames = { down: 0, up: 0 }
  const down = inOrder<LinkMessage | { readonly run: number }>((message) => { if ('run' in message) runs[message.run]!(); else childLink.receive(message) })
  const up = inOrder<LinkMessage>((message) => { pageLink.receive(message) })
  const runs: Array<() => void> = []
  const pageLink = page.link('page', [], (message) => { if (message.t === 'frame') frames.down++; down(message) })
  const near = child.near
  const childLink = child.link('child', page.near, (message) => { if (message.t === 'frame') frames.up++; up(message) })
  up({ t: 'up', names: near })
  return {
    frames,
    // A message of the app's own, on the same way.
    send: (run) => { down({ run: runs.push(run) - 1 }) },
    end: () => { pageLink.end() },
    orphan: () => { childLink.end() }
  }
}
