// What `webContents` and `BrowserWindow` do to the page they are over, in a document: styles past the page's policy,
// the editing commands, its sound, full screen.

import { Window as DomWindow } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import { runEditCommand } from '../edit-commands.js'
import { createFullScreen } from '../full-screen.js'
import { addStyle } from '../insert-css.js'
import { createPageAudio } from '../page-audio.js'
import { createReplaceableSeat } from '../page-seat.js'
import type { RealmGlobal } from '../seams.js'
import type { PageSeat } from '../window-load.js'

const tick = async (): Promise<void> => { await new Promise<void>((resolve) => { setImmediate(resolve) }) }

describe('insertCSS', () => {
  it('adds a constructed sheet, which a page\'s policy does not drop, and takes it off again', () => {
    const view = new DomWindow() as unknown as RealmGlobal
    const document = view.document as unknown as { adoptedStyleSheets: unknown[] }
    const remove = addStyle(view, 'p { color: red }')
    expect([document.adoptedStyleSheets.length, view.document?.querySelector('style')]).toEqual([1, null])
    remove?.()
    expect(document.adoptedStyleSheets).toHaveLength(0)
  })

  it('takes a style element for CSS that imports another sheet', () => {
    const view = new DomWindow() as unknown as RealmGlobal
    const remove = addStyle(view, '@import url("a.css");')
    expect(view.document?.querySelector('style')?.textContent).toBe('@import url("a.css");')
    remove?.()
    expect(view.document?.querySelector('style')).toBeNull()
  })
})

describe('the editing commands', () => {
  const realm = (execCommand: (command: string, ui?: boolean, value?: string) => boolean, readText?: () => Promise<string>, activeElement: unknown = null): RealmGlobal =>
    ({ document: { execCommand, activeElement }, navigator: { clipboard: readText === undefined ? undefined : { readText } } }) as unknown as RealmGlobal

  it('runs the document command of the same name, in the focused frame', () => {
    const outer = vi.fn(() => true)
    const inner = vi.fn(() => true)
    runEditCommand(realm(outer), 'selectAll')
    runEditCommand(realm(outer, undefined, { contentDocument: { execCommand: inner, activeElement: null } }), 'undo')
    expect([outer.mock.calls, inner.mock.calls]).toEqual([[['selectAll']], [['undo']]])
  })

  it('pastes the clipboard\'s text where the browser refuses the command, and says so once where it may not read', async () => {
    const typed: unknown[][] = []
    const refuses = (command: string, ui?: boolean, value?: string): boolean => { typed.push([command, value]); return command !== 'paste' }
    runEditCommand(realm(refuses, async () => 'hello'), 'pasteAndMatchStyle')
    await tick()
    expect(typed).toEqual([['paste', undefined], ['insertText', 'hello']])
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (let times = 0; times < 2; times++) runEditCommand(realm(refuses, async () => { throw new Error('denied') }), 'paste')
    await tick()
    expect(warned).toHaveBeenCalledTimes(1)
    warned.mockRestore()
  })
})

describe('the page\'s sound', () => {
  it('silences the media of the page and later ones while muted, the page still reading what it set', async () => {
    const view = new DomWindow()
    const document = view.document
    const first = document.createElement('video') as unknown as HTMLVideoElement
    document.body.appendChild(first as never)
    const audio = createPageAudio(() => view as unknown as RealmGlobal)
    const native = (element: HTMLMediaElement): boolean => {
      let at: object | null = Object.getPrototypeOf(element) as object
      while (at !== null && Object.getOwnPropertyDescriptor(at, 'muted') === undefined) at = Object.getPrototypeOf(at) as object | null
      return Object.getOwnPropertyDescriptor(at, 'muted')?.get?.call(element) as boolean
    }
    audio.setMuted(true)
    expect([audio.isMuted(), native(first), first.muted]).toEqual([true, true, false])
    const later = document.createElement('audio') as unknown as HTMLAudioElement
    await later.play().catch(() => {})
    expect([native(later), later.muted]).toEqual([true, false])
    first.muted = true
    audio.setMuted(false)
    expect([native(first), native(later), audio.isAudible()]).toEqual([true, false, true])
  })

  it('carries Web Audio through a gain the mute turns down', () => {
    class Node { readonly to: unknown[] = []; constructor (readonly context?: object) {} connect (to: unknown): unknown { this.to.push(to); return to } disconnect (): void {} }
    class Gain extends Node { readonly gain = { value: 1 } }
    const context = { destination: {}, createGain: () => new Gain() }
    const view = { AudioNode: Node, document: new DomWindow().document } as unknown as RealmGlobal
    const audio = createPageAudio(() => view)
    audio.setMuted(true)
    const source = new Node(context)
    expect(source.connect(context.destination)).toBe(context.destination)
    const gain = source.to[0] as Gain
    expect([gain instanceof Gain, gain.gain.value, gain.to]).toEqual([true, 0, [context.destination]])
    audio.setMuted(false)
    expect(gain.gain.value).toBe(1)
  })
})

describe('full screen', () => {
  it('asks at once, and at the next click where the browser refuses without one', async () => {
    let gesture = false
    const listeners = new Set<() => void>()
    const document = {
      fullscreenElement: null as unknown,
      documentElement: { requestFullscreen: async () => { if (!gesture) throw new TypeError('no gesture'); document.fullscreenElement = {} } },
      exitFullscreen: async () => { document.fullscreenElement = null },
      addEventListener: (_type: string, listener: () => void) => { listeners.add(listener) },
      removeEventListener: (_type: string, listener: () => void) => { listeners.delete(listener) }
    }
    const screen = createFullScreen(() => ({ document }) as unknown as RealmGlobal)
    screen.set(true)
    await tick()
    expect([document.fullscreenElement, listeners.size]).toEqual([null, 1])
    gesture = true
    for (const listener of [...listeners]) listener()
    await tick()
    expect([document.fullscreenElement, listeners.size]).toEqual([{}, 0])
    screen.set(false)
    await tick()
    expect(document.fullscreenElement).toBeNull()
  })
})

describe('the seat of the first window', () => {
  it('answers as the seat it was last given and says when the page moved', () => {
    const seatOf = (name: string, foreign: boolean): PageSeat => ({ foreign, realm: () => ({ name }) as unknown as RealmGlobal, host: () => undefined, whenHost: async () => { throw new Error(name) }, window: () => undefined, accept: () => {} })
    const seat = createReplaceableSeat(seatOf('tab', false))
    const moved = vi.fn()
    seat.onMove?.(moved)
    seat.replace(seatOf('frame', true))
    expect([seat.foreign, seat.realm()?.name, moved.mock.calls.length]).toEqual([true, 'frame', 1])
  })
})
