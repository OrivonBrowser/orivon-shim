// `webContents.setAudioMuted`, `isAudioMuted` and `isCurrentlyAudible`, over the page's own sound.
//
// A muted page's media elements are silenced, present and later ones, and the page goes on reading the `muted` it
// set itself. Sound made with Web Audio is carried to the speakers through a gain of the shim's, for every
// connection made after the first mute; a context that reached the speakers before it is not muted.

import type { RealmGlobal } from './seams.js'

interface MediaLike {
  muted: boolean
  readonly paused: boolean
  readonly ended?: boolean
  readonly volume?: number
}

interface NodeLike { readonly context?: { readonly destination: unknown, createGain: () => GainLike } }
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

  const gainOf = (context: NonNullable<NodeLike['context']>): GainLike => {
    let gain = gains.get(context)
    if (gain === undefined) {
      gain = context.createGain()
      gain.gain.value = muted ? 0 : 1
      gains.set(context, gain)
      gain.connect(context.destination)
    }
    return gain
  }

  const install = (page: RealmGlobal): void => {
    if (installed === page) return
    installed = page
    const view = page as unknown as AudioRealm
    const element = view.HTMLMediaElement?.prototype
    if (element !== undefined) {
      const play = element.play
      element.play = function (this: unknown): unknown {
        played.add(this as MediaLike)
        silence(this as MediaLike)
        return play.call(this)
      }
    }
    page.document?.addEventListener?.('play', (event) => {
      const target = event.target as unknown as MediaLike
      played.add(target)
      silence(target)
    }, true)
    const node = view.AudioNode?.prototype
    if (node === undefined) return
    const { connect, disconnect } = node
    /** The gain standing in for the speakers, for a connection to them; anything else as it is. */
    const through = (from: NodeLike, to: unknown): unknown => {
      const context = from.context
      return context !== undefined && to === context.destination ? gainOf(context) : to
    }
    node.connect = function (this: NodeLike, to: unknown, ...rest: unknown[]): unknown {
      const target = through(this, to)
      const answer = connect.call(this, target, ...rest)
      return target === to ? answer : to
    }
    node.disconnect = function (this: NodeLike, ...args: unknown[]): unknown {
      return args.length === 0 ? disconnect.call(this) : disconnect.call(this, through(this, args[0]), ...args.slice(1))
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
