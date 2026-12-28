// What a mute keeps hold of: sound that is over and outside the page is let go.

import { describe, expect, it } from 'vitest'
import { createPageAudio } from '../page-audio.js'
import type { RealmGlobal } from '../seams.js'

function page () {
  class Media extends EventTarget {
    #muted = false
    paused = true
    isConnected = false
    get muted (): boolean { return this.#muted }
    set muted (value: boolean) { this.#muted = value }
    async play (): Promise<void> { this.paused = false }
    end (): void { this.paused = true; this.dispatchEvent(new Event('pause')) }
  }
  const gain = () => ({ gain: { value: 1 }, connect: () => {} })
  class Node {
    constructor (readonly context: { destination: object, state: string, createGain: typeof gain }) {}
    connect (to: unknown): unknown { return to }
    disconnect (): void {}
  }
  const audio = createPageAudio(() => ({ HTMLMediaElement: Media, AudioNode: Node }) as unknown as RealmGlobal)
  return { audio, Media, Node, gain }
}

/** Whether the shim holds the element's `muted`, which it does while it silences it. */
const held = (element: object): boolean => Object.hasOwn(element, 'muted')

describe('a muted page\'s sound', () => {
  it('lets go of a sound outside the page once it stops, and silences it again when it is played again', async () => {
    const { audio, Media } = page()
    audio.setMuted(true)
    const sound = new Media()
    await sound.play()
    expect([held(sound), sound.muted]).toEqual([true, false])
    sound.end()
    expect([held(sound), sound.muted]).toEqual([false, false])
    audio.setMuted(false)
    audio.setMuted(true)
    expect(held(sound)).toBe(false)
    await sound.play()
    expect(held(sound)).toBe(true)
  })

  it('keeps a sound of the page, and one played again before its pause is told', async () => {
    const { audio, Media } = page()
    audio.setMuted(true)
    const shown = new Media()
    shown.isConnected = true
    await shown.play()
    shown.end()
    const again = new Media()
    await again.play()
    again.dispatchEvent(new Event('pause'))
    expect([held(shown), held(again)]).toEqual([true, true])
  })

  it('lets go of the gain of a closed audio context', () => {
    const { audio, Node, gain } = page()
    audio.setMuted(true)
    const made: Array<ReturnType<typeof gain>> = []
    const context = () => ({ destination: {}, state: 'running', createGain: () => { const one = gain(); made.push(one); return one } })
    const first = context()
    const one = new Node(first)
    one.connect(first.destination)
    first.state = 'closed'
    const second = context()
    new Node(second).connect(second.destination)
    audio.setMuted(false)
    expect(made.map((each) => each.gain.value)).toEqual([0, 1])
  })
})
