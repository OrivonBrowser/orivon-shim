// `webContents.setAudioMuted`, `isAudioMuted` and `isCurrentlyAudible`, over the page's own sound.
//
// A muted page's media elements are silenced, present and later ones, and the page goes on reading the `muted` it
// set itself. Sound made with Web Audio is carried to the speakers through a gain of the shim's, for every
// connection made after the first mute; a context that reached the speakers before it is not muted. An offline context
// renders to memory and is left alone, as Electron's mute leaves it.

import type { RealmGlobal } from './seams.js'

interface MediaLike {
  muted: boolean
  readonly paused: boolean
  readonly ended?: boolean
  readonly volume?: number
  readonly isConnected?: boolean
  addEventListener?: (type: string, listener: () => void) => void
}

interface NodeLike { readonly context?: { readonly destination: unknown, createGain: () => GainLike, readonly startRendering?: unknown, readonly state?: string } }
interface GainLike { readonly gain: { value: number }, connect: (to: unknown) => unknown }

interface AudioRealm {
  HTMLMediaElement?: { prototype: { play: (this: unknown) => unknown } }
  AudioNode?: { prototype: { connect: (this: NodeLike, to: unknown, ...rest: unknown[]) => unknown, disconnect: (this: NodeLike, ...args: unknown[]) => unknown } }
}

/** The elements whose sound may be heard: the page's, and the ones it made and played outside its document. */
function media (page: RealmGlobal, played: ReadonlySet<MediaLike>): MediaLike[] {
  const found = Array.from((page.document?.querySelectorAll?.('audio, video') ?? []) as ArrayLike<MediaLike>)
  return [...new Set([...found, ...played])]
}

export interface PageAudio {
  setMuted (muted: boolean): void
  isMuted (): boolean
  isAudible (): boolean
  /** The page is another document, or another realm: the mute is made true of it again. */
  moved (): void
}

export function createPageAudio (realm: () => RealmGlobal | undefined): PageAudio {
  let muted = false
  let installed: RealmGlobal | undefined
  const played = new Set<MediaLike>()
  /** The `muted` each silenced element answers to the page, and how to hand the element its own back. */
  const silenced = new Map<MediaLike, () => void>()
  const gains = new Map<object, GainLike>()
  /** The outputs of each node that go to the speakers through a gain. */
  const routed = new WeakMap<object, Set<number>>()
  /** The prototypes already wrapped, so a realm seen twice is not wrapped over its own wrapper. */
  const wrapped = new WeakSet<object>()

  const silence = (element: MediaLike): void => {
    if (!muted || silenced.has(element)) return
    const owner = Object.getPrototypeOf(element) as object | null
    let at: object | null = owner
    let real: PropertyDescriptor | undefined
    for (; at !== null && real === undefined; at = Object.getPrototypeOf(at) as object | null) real = Object.getOwnPropertyDescriptor(at, 'muted')
    let wanted = element.muted
    const write = (value: boolean): void => { if (real?.set === undefined) return; real.set.call(element, value) }
    if (real?.set !== undefined) {
      write(true)
      Object.defineProperty(element, 'muted', { configurable: true, enumerable: true, get: () => wanted, set: (value: unknown) => { wanted = Boolean(value) } })
      silenced.set(element, () => { delete (element as { muted?: unknown }).muted; write(wanted) })
    } else {
      element.muted = true
      silenced.set(element, () => { element.muted = wanted })
    }
  }

  /** The elements whose stopping is listened for. */
  const followed = new WeakSet<MediaLike>()

  /** Lets go of an element that has stopped outside the page: nothing holds it but the app, and `play` brings it back. */
  const release = (element: MediaLike): void => {
    // A pause is told later, and the element may play again by then.
    if (element.isConnected !== false || (!element.paused && element.ended !== true)) return
    played.delete(element)
    silenced.get(element)?.()
    silenced.delete(element)
  }

  const keep = (element: MediaLike): void => {
    played.add(element)
    silence(element)
    if (followed.has(element)) return
    followed.add(element)
    for (const type of ['pause', 'ended']) element.addEventListener?.(type, () => { release(element) })
  }

  const gainOf = (context: NonNullable<NodeLike['context']>, connect: (this: NodeLike, to: unknown) => unknown): GainLike => {
    let gain = gains.get(context)
    if (gain === undefined) {
      // A closed context makes no more sound.
      for (const held of gains.keys()) if ((held as { state?: string }).state === 'closed') gains.delete(held)
      gain = context.createGain()
      gain.gain.value = muted ? 0 : 1
      gains.set(context, gain)
      // The browser's own: the wrapper would read this as a connection to the speakers and connect the gain to itself.
      connect.call(gain as unknown as NodeLike, context.destination)
    }
    return gain
  }

  const install = (page: RealmGlobal): void => {
    if (installed === page) return
    installed = page
    const view = page as unknown as AudioRealm
    const element = view.HTMLMediaElement?.prototype
    if (element !== undefined && !wrapped.has(element)) {
      wrapped.add(element)
      const play = element.play
      element.play = function (this: unknown): unknown {
        keep(this as MediaLike)
        return play.call(this)
      }
    }
    page.document?.addEventListener?.('play', (event) => {
      keep(event.target as unknown as MediaLike)
    }, true)
    const node = view.AudioNode?.prototype
    if (node === undefined || wrapped.has(node)) return
    wrapped.add(node)
    const { connect, disconnect } = node
    /** The context whose speakers `to` is, unless it is an offline one. */
    const speakers = (from: NodeLike, to: unknown): NonNullable<NodeLike['context']> | undefined => {
      const context = from.context
      return context !== undefined && to === context.destination && typeof context.startRendering !== 'function' ? context : undefined
    }
    /** Takes off a connection the browser may not hold. */
    const drop = (from: NodeLike, ...args: unknown[]): void => {
      try { disconnect.call(from, ...args) } catch { /* not connected */ }
    }
    node.connect = function (this: NodeLike, to: unknown, ...rest: unknown[]): unknown {
      const context = speakers(this, to)
      if (context === undefined) return connect.call(this, to, ...rest)
      const gain = gainOf(context, connect)
      connect.call(this, gain, ...rest)
      const output = Number(rest[0] ?? 0)
      // A connection made before the first mute is replaced, or the speakers would hear the node twice.
      drop(this, to, output)
      const outputs = routed.get(this) ?? new Set<number>()
      routed.set(this, outputs.add(output))
      return to
    }
    node.disconnect = function (this: NodeLike, ...args: unknown[]): unknown {
      const [to, output, ...rest] = args
      const context = args.length === 0 ? undefined : speakers(this, to)
      const outputs = routed.get(this)
      const gain = context === undefined ? undefined : gains.get(context)
      if (outputs !== undefined && gain !== undefined && (output === undefined ? outputs.size > 0 : outputs.has(Number(output)))) {
        disconnect.call(this, gain, ...output === undefined ? [] : [output, ...rest])
        if (output === undefined) outputs.clear()
        else outputs.delete(Number(output))
        drop(this, ...args)
        return undefined
      }
      const answer = disconnect.call(this, ...args)
      if (args.length === 0) outputs?.clear()
      else if (typeof to === 'number') outputs?.delete(to)
      return answer
    }
  }

  const apply = (): void => {
    const page = realm()
    if (page === undefined) return
    if (muted) {
      install(page)
      for (const element of media(page, played)) silence(element)
    } else {
      for (const restore of silenced.values()) restore()
      silenced.clear()
    }
    for (const gain of gains.values()) gain.gain.value = muted ? 0 : 1
  }

  return {
    setMuted: (value) => { muted = value; apply() },
    isMuted: () => muted,
    isAudible: () => {
      const page = realm()
      return !muted && page !== undefined && media(page, played).some((element) => !element.paused && element.ended !== true && !element.muted && element.volume !== 0)
    },
    moved: () => {
      played.clear()
      silenced.clear()
      gains.clear()
      installed = undefined
      if (muted) apply()
    }
  }
}
