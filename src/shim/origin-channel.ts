// A `BroadcastChannel` that reaches every realm of an app. The browser runs a site's forked children in a session
// partition of their own, and a `BroadcastChannel` or a Web Lock ends at the partition, so between a page and its child
// a channel here goes over the message link the fork has.
//
// Inside a partition an end is a platform `BroadcastChannel` and its messages are what was posted, nothing added. Only a
// name that is open on the other side is carried there as well. Who carries it:
//
// - A page with forked children carries for its partition: its own ends, its threads', the site's other tabs'.
// - A forked child carries for its own ends and for the realms of the children's partition that chose it: its threads,
//   what it forks itself, the child host.
//
// Carriers and the realms they carry for talk over one more `BroadcastChannel` (`CONTROL`): a realm says which names it
// has open, a carrier says which are open across, and a message to or from the other partition travels there too.
//
// Every message takes one way to each end, so it arrives once and in the order sent, with no numbers to compare: a
// child has one parent, a realm of the children's partition has one carrier, every page forwards to its own children
// only, and what has crossed is never forwarded again (there are two partitions). README.md's Design notes say why a
// second way with duplicates dropped would lose messages.

import { fromEventLoop } from './uncaught.js'

const CONTROL = 'orivon.origin'
/** Held by a realm for as long as it lives, once it carries or is carried for: a realm that is ended says nothing. */
const REALM_LOCK = 'orivon.origin:'
/** How long a realm keeps what it posted before it has heard which names are open across. */
const EARLY_MS = 1000
const EARLY_MOST = 200
/** How long after a realm joins the answers to its first question have to arrive. */
const ANSWERS_MS = 100

export interface OriginMessage<T> {
  readonly data: T
  /** It came from the other partition: a Web Lock says nothing of who sent it. */
  readonly across: boolean
}

export interface OriginChannel<T = unknown> {
  onmessage: ((message: OriginMessage<T>) => void) | null
  /** The end in the other partition closed, or its realm ended. Never called for an end in this one. */
  onaway: (() => void) | null
  /** Whether the name is open in the other partition. */
  readonly across: boolean
  postMessage: (data: T) => void
  close: () => void
}

/**
 * `many`: any number of ends, known by a fixed name. `pair`: two ends, whose name one gave the other: once the other is
 * known to be in the other partition, nothing is posted in this one.
 */
export type OriginKind = 'many' | 'pair'

/** What the page and its forked child tell each other. */
export type LinkMessage =
  /** The first word of a child, with the names open on its side. */
  | { readonly t: 'up', readonly names: readonly string[] }
  /** `already`: it was open before this side could be told, so what was posted to it lately is still for it. */
  | { readonly t: 'open', readonly name: string, readonly already?: boolean }
  | { readonly t: 'shut', readonly name: string }
  | { readonly t: 'frame', readonly name: string, readonly data: unknown }

export interface OriginLink {
  receive: (message: LinkMessage) => void
  /** The process at the other end is over. */
  end: () => void
}

type Side = 'page' | 'child'

type ControlMessage = { readonly from: string } & (
  /** A realm has opened its first name. */
  | { readonly t: 'hello' }
  /** A carrier, with every name open across: at its start, and to each hello. `alive`: it holds its realm's lock. */
  | { readonly t: 'carrier', readonly side: Side, readonly names: readonly string[], readonly alive: boolean }
  /** It carries no more. */
  | { readonly t: 'idle' }
  | { readonly t: 'across', readonly name: string, readonly open: boolean, readonly already?: boolean }
  /** Every name a realm has open: to all the pages that carry, or to the one child it chose. */
  | { readonly t: 'names', readonly to?: string, readonly names: readonly string[], readonly alive: boolean }
  | { readonly t: 'open' | 'shut', readonly to?: string, readonly name: string }
  /** `crossed`: from the other partition, by way of `from`. Else for it. */
  | { readonly t: 'frame', readonly to?: string, readonly crossed?: true, readonly name: string, readonly data: unknown }
  | { readonly t: 'alive' }
)

interface Locks {
  request: (name: string, options: { readonly mode?: 'shared' }, callback: (lock: unknown) => unknown) => Promise<unknown>
}

/** What a realm's channels are made of: the platform's, or a test's. */
export interface OriginWorld {
  readonly BroadcastChannel: new (name: string) => BroadcastChannel
  readonly locks?: Locks | undefined
}

/** One end this realm holds. */
interface End {
  readonly kind: OriginKind
  receive: (data: unknown) => void
  away: () => void
}

interface Link { readonly names: Set<string>, readonly send: (message: LinkMessage) => void }

function randomId (): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** What a realm knows of the names of its app and does for them. One a realm, whatever copies of this module it runs. */
export class OriginHub {
  readonly #id = randomId()
  readonly #world: () => OriginWorld
  readonly #ends = new Map<string, Set<End>>()
  /** The other partition, as this realm reaches it itself: a page's children, or a child's one parent. */
  readonly #links = new Set<Link>()
  #side: Side | undefined
  /** Whether other realms may choose this one: a program's Worker ends with its program, and starts no realm. */
  #carries = false
  /** The names each realm this one carries for has open. */
  readonly #carried = new Map<string, Set<string>>()
  /** The names open across by each other carrier of this partition. */
  readonly #carriers = new Map<string, Set<string>>()
  /** In the children's partition, the one carrier this realm goes by. */
  #chosen: string | undefined
  /** The child this realm belongs to, whose end is its own: the carrier to choose. */
  starter: string | undefined
  #control: BroadcastChannel | undefined
  #joinedAt = 0
  #early: Array<{ readonly name: string, readonly data: unknown }> = []
  #alive = false
  #locking = false
  readonly #watched = new Set<string>()

  constructor (world: () => OriginWorld = () => ({ BroadcastChannel: globalThis.BroadcastChannel, locks: (globalThis as { navigator?: { locks?: Locks } }).navigator?.locks })) {
    this.#world = world
  }

  /** The name the realms this child starts choose their carrier by. */
  get carrier (): string | undefined {
    if (this.#side !== 'child') return this.starter
    return this.#links.size > 0 && this.#carries ? this.#id : this.starter
  }

  channel<T> (name: string, kind: OriginKind): OriginChannel<T> {
    const near = new (this.#world().BroadcastChannel)(name)
    // Node's channel keeps its process alive; a page's has no such method.
    ;(near as { unref?: () => void }).unref?.()
    let open = true
    const hub = this
    const end: End = {
      kind,
      receive: (data) => { if (open) fromEventLoop(() => { made.onmessage?.({ data: data as T, across: true }) }) },
      away: () => { if (open) fromEventLoop(() => { made.onaway?.() }) }
    }
    const made: OriginChannel<T> = {
      onmessage: null,
      onaway: null,
      get across () { return hub.#across(name) },
      postMessage: (data) => {
        const crossed = open && hub.#send(name, data, kind)
        if (!crossed || kind === 'many') near.postMessage(data)
      },
      close: () => {
        if (!open) return
        open = false
        near.close()
        hub.#shut(name, end)
      }
    }
    near.onmessage = (event: MessageEvent) => { made.onmessage?.({ data: event.data as T, across: false }) }
    this.#open(name, end)
    return made
  }

  /** Whether `name` is open in the other partition, asked once every carrier has had time to answer. */
  async askAcross (name: string): Promise<boolean> {
    this.#join()
    const left = this.#joinedAt + ANSWERS_MS - Date.now()
    if (!this.#across(name) && left > 0) await new Promise((resolve) => { setTimeout(resolve, left) })
    return this.#across(name)
  }

  /** The names open on this side, which the start of a child carries. */
  get near (): string[] {
    const names = new Set(this.#ends.keys())
    for (const theirs of this.#carried.values()) for (const name of theirs) names.add(name)
    return [...names]
  }

  /**
   * The message link of a forked child: `side` says which end this realm is, and `names` are those open at the other. A
   * child whose realm starts no other says it does not carry.
   */
  link (side: Side, names: readonly string[], send: (message: LinkMessage) => void, carries = true): OriginLink {
    const link: Link = { names: new Set(names), send }
    const first = this.#links.size === 0
    this.#side = side
    this.#links.add(link)
    this.#carries = carries
    this.#join(false)
    // A page has listened to its partition since it opened a name; a child hears what is open there from now on.
    if (side === 'child') this.#joinedAt = Date.now()
    if (first && carries) this.#sayCarrier()
    if (carries) this.#live()
    let open = true
    return {
      receive: (message) => {
        if (!open) return
        if (message.t === 'up') for (const name of message.names) this.#farOpened(link, name, false)
        else if (message.t === 'open') this.#farOpened(link, message.name, message.already === true)
        else if (message.t === 'shut') this.#farShut(link, [message.name])
        else {
          this.#deliver(message.name, message.data)
          if (this.#isCarried(message.name)) this.#say({ from: this.#id, t: 'frame', crossed: true, name: message.name, data: message.data })
        }
      },
      end: () => {
        if (!open) return
        open = false
        this.#farShut(link, [...link.names])
        this.#links.delete(link)
        if (this.#links.size > 0) return
        this.#carried.clear()
        if (carries) this.#say({ from: this.#id, t: 'idle' })
        if (side === 'page') return
        // A child whose page has gone is one more realm of its partition, which another child may carry for.
        this.#joinedAt = Date.now()
        this.#say({ from: this.#id, t: 'hello' })
      }
    }
  }

  #open (name: string, end: End): void {
    const known = this.#ends.get(name)
    if (known !== undefined) { known.add(end); return }
    this.#join()
    this.#nearChange([name], () => { this.#ends.set(name, new Set([end])) })
    this.#tell('open', name)
  }

  #shut (name: string, end: End): void {
    const known = this.#ends.get(name)
    if (known?.delete(end) !== true || known.size > 0) return
    this.#nearChange([name], () => { this.#ends.delete(name) })
    this.#tell('shut', name)
  }

  /** Tells whoever carries for this realm of one name of its own. */
  #tell (t: 'open' | 'shut', name: string): void {
    if (this.#side === 'child') {
      if (this.#chosen !== undefined) this.#say({ from: this.#id, t, to: this.#chosen, name })
    } else if (this.#carriers.size > 0) this.#say({ from: this.#id, t, name })
  }

  #isCarried (name: string): boolean {
    for (const names of this.#carried.values()) if (names.has(name)) return true
    return false
  }

  /** Whether another carrier of this partition has `name` open across, for this realm to go by. */
  #byCarrier (name: string): boolean {
    if (this.#side === 'child') return this.#chosen !== undefined && this.#carriers.get(this.#chosen)?.has(name) === true
    for (const names of this.#carriers.values()) if (names.has(name)) return true
    return false
  }

  #across (name: string): boolean {
    for (const link of this.#links) if (link.names.has(name)) return true
    return this.#byCarrier(name)
  }

  /** Sends `data` to the ends in the other partition; false when none is known. */
  #send (name: string, data: unknown, kind: OriginKind): boolean {
    let sent = false
    for (const link of this.#links) {
      if (!link.names.has(name)) continue
      link.send({ t: 'frame', name, data })
      sent = true
    }
    if (this.#byCarrier(name)) {
      this.#say({ from: this.#id, t: 'frame', ...(this.#side === 'child' ? { to: this.#chosen as string } : {}), name, data })
      sent = true
    }
    // The other end of a pair was open before its name was given away, and said so on the way the name came.
    if (!sent && kind === 'many' && Date.now() - this.#joinedAt < EARLY_MS) {
      this.#early.push({ name, data })
      if (this.#early.length > EARLY_MOST) this.#early.shift()
    } else if (this.#early.length > 0 && Date.now() - this.#joinedAt >= EARLY_MS) this.#early = []
    return sent
  }

  /** Sends what was posted to `names` before this realm heard that they were already open. */
  #late (names: Iterable<string>): void {
    const wanted = new Set(names)
    const late = Date.now() - this.#joinedAt < EARLY_MS ? this.#early.filter(({ name }) => wanted.has(name)) : []
    this.#early = this.#early.filter(({ name }) => !wanted.has(name))
    for (const { name, data } of late) this.#send(name, data, 'pair')
  }

  #deliver (name: string, data: unknown): void {
    for (const end of [...this.#ends.get(name) ?? []]) end.receive(data)
  }

  /** `names` closed on one way to the other partition: a pair's other end went with it, whatever else has the name open. */
  #gone (names: Iterable<string>): void {
    for (const name of names) for (const end of [...this.#ends.get(name) ?? []]) if (end.kind === 'pair' || !this.#across(name)) end.away()
  }

  #farOpened (link: Link, name: string, already: boolean): void {
    if (link.names.has(name)) return
    const known = [...this.#links].some(({ names }) => names.has(name))
    link.names.add(name)
    if (!known && this.#carries) this.#say({ from: this.#id, t: 'across', name, open: true, ...(already ? { already } : {}) })
    if (already) this.#late([name])
  }

  #farShut (link: Link, names: readonly string[]): void {
    const shut = names.filter((name) => link.names.delete(name))
    for (const name of shut) if (this.#carries && ![...this.#links].some((other) => other.names.has(name))) this.#say({ from: this.#id, t: 'across', name, open: false })
    this.#gone(shut)
  }

  /** Listens to the partition's other realms from now on, and says so unless this realm is about to say more. */
  #join (hello = true): void {
    if (this.#control !== undefined) return
    const control = new (this.#world().BroadcastChannel)(CONTROL)
    ;(control as { unref?: () => void }).unref?.()
    control.onmessage = (event: MessageEvent<ControlMessage>) => { this.#hear(event.data) }
    this.#control = control
    this.#joinedAt = Date.now()
    if (hello) this.#say({ from: this.#id, t: 'hello' })
  }

  #say (message: ControlMessage): void { this.#control?.postMessage(message) }

  #sayCarrier (): void {
    const names = new Set([...this.#links].flatMap((link) => [...link.names]))
    this.#say({ from: this.#id, t: 'carrier', side: this.#side as Side, names: [...names], alive: this.#alive })
  }

  /** Tells `to`, or every page that carries, all this realm has open. */
  #sayNames (to: string | undefined, names: readonly string[] = [...this.#ends.keys()]): void {
    this.#say({ from: this.#id, t: 'names', ...(to === undefined ? {} : { to }), names, alive: this.#alive })
  }

  #hear (message: ControlMessage): void {
    const { from } = message
    const carrying = this.#links.size > 0 && this.#carries
    if (message.t === 'hello') { if (carrying) this.#sayCarrier() } else if (message.t === 'alive') {
      if (this.#carried.has(from) || this.#carriers.has(from)) this.#watch(from)
    } else if (message.t === 'carrier') {
      // A child with a page of its own needs no other.
      if (message.side === 'child' && this.#links.size > 0) return
      this.#side ??= message.side
      const isNew = !this.#carriers.has(from)
      this.#carriers.set(from, new Set(message.names))
      this.#live()
      if (message.alive) this.#watch(from)
      if (message.side === 'page') {
        if (isNew) this.#sayNames(undefined)
        this.#late(message.names)
      } else if (from === this.starter || (this.#chosen === undefined && this.starter === undefined)) this.#choose(from)
      else if (this.#chosen === undefined) {
        // Its own child has its page still, or it would have answered with the others.
        const settled = setTimeout(() => { if (this.#chosen === undefined) this.#choose(this.#carriers.keys().next().value) }, ANSWERS_MS)
        ;(settled as { unref?: () => void }).unref?.()
      }
    } else if (message.t === 'idle') this.#lose(from)
    else if (message.t === 'across') {
      const names = this.#carriers.get(from)
      if (names === undefined) return
      if (message.open) names.add(message.name)
      else names.delete(message.name)
      if (this.#side === 'child' && this.#chosen !== from) return
      if (message.open && message.already === true) this.#late([message.name])
      if (!message.open) this.#gone([message.name])
    } else if (message.t === 'frame') this.#frame(message)
    else if (carrying && (message.to === undefined || message.to === this.#id)) this.#heardNames(message)
  }

  #frame (message: ControlMessage & { readonly t: 'frame' }): void {
    if (message.crossed === true) {
      if (this.#side === 'page' || (this.#links.size === 0 && this.#chosen === message.from)) this.#deliver(message.name, message.data)
    } else if (this.#carries && (message.to === undefined || message.to === this.#id)) {
      for (const link of this.#links) if (link.names.has(message.name)) link.send({ t: 'frame', name: message.name, data: message.data })
    }
  }

  /** What a realm this one carries for says of its names. */
  #heardNames (message: ControlMessage & { readonly t: 'names' | 'open' | 'shut' }): void {
    const { from } = message
    const names = this.#carried.get(from) ?? new Set()
    if (message.t === 'names') {
      this.#nearChange([...names, ...message.names], () => { this.#carried.set(from, new Set(message.names)) }, true)
      if (message.alive) this.#watch(from)
      return
    }
    this.#nearChange([message.name], () => {
      if (message.t === 'open') names.add(message.name)
      else names.delete(message.name)
      this.#carried.set(from, names)
    })
  }

  /** Makes `change`, which concerns `touched`, and tells the other partition which of them it opened and closed here. */
  #nearChange (touched: Iterable<string>, change: () => void, already = false): void {
    const isNear = (name: string): boolean => this.#ends.has(name) || this.#isCarried(name)
    const before = this.#links.size === 0 ? [] : [...new Set(touched)].map((name) => [name, isNear(name)] as const)
    change()
    for (const [name, was] of before) {
      if (isNear(name) === was) continue
      for (const link of this.#links) link.send(was ? { t: 'shut', name } : { t: 'open', name, ...(already ? { already } : {}) })
    }
  }

  /** In the children's partition: goes by `carrier` from now on, or by none until one says it is there. */
  #choose (carrier: string | undefined): void {
    const old = this.#chosen
    if (old === carrier) return
    const had = old === undefined ? [] : [...this.#carriers.get(old) ?? []]
    this.#chosen = carrier
    if (carrier !== undefined) {
      this.#sayNames(carrier)
      this.#late(this.#carriers.get(carrier) ?? [])
    }
    if (old !== undefined && this.#carriers.has(old)) this.#sayNames(old, [])
    this.#gone(had)
  }

  /** `realm` carries no more, or is over. */
  #lose (realm: string): void {
    const names = this.#carriers.get(realm)
    if (names === undefined) return
    this.#carriers.delete(realm)
    if (this.#side === 'child') {
      if (this.#chosen !== realm) return
      this.#chosen = undefined
      this.#choose(this.#carriers.keys().next().value)
    }
    this.#gone(names)
  }

  /** Holds this realm's lock, so that who depends on it hears of its end whichever way it comes. */
  #live (): void {
    const { locks } = this.#world()
    if (this.#locking || locks === undefined || locks === null) return
    this.#locking = true
    locks.request(REALM_LOCK + this.#id, {}, async () => {
      this.#alive = true
      this.#say({ from: this.#id, t: 'alive' })
      await new Promise(() => {})
    }).catch(() => {})
  }

  #watch (realm: string): void {
    if (this.#watched.has(realm)) return
    this.#watched.add(realm)
    this.#world().locks?.request(REALM_LOCK + realm, { mode: 'shared' }, () => {
      this.#watched.delete(realm)
      this.#lose(realm)
      this.#nearChange(this.#carried.get(realm) ?? [], () => { this.#carried.delete(realm) })
    }).catch(() => {})
  }
}

const KEY = Symbol.for('orivon.shim.origin-hub')

/**
 * This realm's hub: the copy of this module that asks first makes it, for every other copy the realm runs. A forked
 * child's runtime and its program may hold two versions, so what `OriginHub` has in public stays as it is.
 */
export function originHub (): OriginHub {
  return ((globalThis as unknown as Record<symbol, OriginHub | undefined>)[KEY] ??= new OriginHub())
}

/** An end of `name`, heard by every other end of it in the app. Where the realm has no `BroadcastChannel` this throws as `new BroadcastChannel` does. */
export function originChannel<T> (name: string, kind: OriginKind = 'many'): OriginChannel<T> {
  return originHub().channel<T>(name, kind)
}
