import { Window } from 'happy-dom'
import { describe, expect, it, vi } from 'vitest'
import { createDialog, type DialogDeps } from '../dialog.js'
import { readMessageBox, type DialogWindow } from '../message-box.js'
import { resolvePickedPath } from '../picked-paths.js'
import { readPickedSync, writePickedSync } from '../picked-sync.js'
import type { Orivon } from '../../contracts/capability-api.js'
import type { FileHandle } from '../../contracts/handles.js'
import facts from '../../../scripts/data/electron-facts.json' with { type: 'json' }

interface Recorded {
  answers: Record<string, { cancelId: number, checkboxChecked: boolean }>
  errors: Record<string, string>
}
const recorded = facts.facts['message-box'] as unknown as Recorded

/** The buttons of each set the case records an answer for (tests/facts/message-box.cjs). */
const ASKED: Record<string, Record<string, unknown>> = {
  none: {},
  two: { buttons: ['A', 'B'] },
  twoDefaultFirst: { buttons: ['A', 'B'], defaultId: 0 },
  labelledCancel: { buttons: ['Save', 'CANCEL', 'No'] },
  labelledNo: { buttons: ['Yes', 'no'] },
  accessKeyCancel: { buttons: ['Ok', '&Cancel'] },
  normalizedCancel: { buttons: ['Ok', '&Cancel'], normalizeAccessKeys: true },
  given: { buttons: ['A', 'B', 'C'], cancelId: 2 },
  checkbox: { checkboxLabel: 'c', checkboxChecked: true }
}

/** The options each recorded error was thrown for. */
const WRONG: Record<string, Record<string, unknown>> = {
  buttons: { buttons: 'OK' },
  title: { title: 1 },
  message: { message: 1 },
  detail: { detail: 1 },
  checkboxLabel: { checkboxLabel: 1 },
  checkedWithoutLabel: { checkboxChecked: true }
}

function page (extra: Partial<DialogWindow> = {}, userSelected: () => Promise<unknown> = async () => []) {
  const window = new Window({ url: 'http://site.test/' })
  const realm = Object.assign(window as unknown as DialogWindow, extra)
  const document = window.document as unknown as Document
  let shadow: ShadowRoot | undefined
  const attach = window.Element.prototype.attachShadow
  window.Element.prototype.attachShadow = function (this: never, init) {
    const root = attach.call(this, init)
    shadow = root as unknown as ShadowRoot
    return root
  }
  const deps: DialogDeps = { saveFilePicker: () => undefined, warn: () => {}, window: () => realm }
  const dialog = createDialog({ fs: { userSelected } } as unknown as Pick<Orivon, 'fs'>, deps)
  const boxes = (): Element[] => Array.from(shadow?.querySelectorAll('.box') ?? [])
  const buttons = (): HTMLButtonElement[] => Array.from(boxes()[0]?.querySelectorAll('button') ?? [])
  const shown = async (): Promise<HTMLButtonElement[]> => await vi.waitFor(() => {
    expect(boxes().length).toBeGreaterThan(0)
    return buttons()
  })
  return { dialog, document, window, boxes, shown }
}

const press = (target: Element, key: string, altKey = false): void => {
  const Event = (target.ownerDocument.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent
  target.dispatchEvent(new Event('keydown', { key, altKey, bubbles: true, composed: true, cancelable: true }))
}

describe('the options of a message box', () => {
  it.each(Object.keys(ASKED))('%s: an aborted box answers what Electron answers, and nothing is drawn', async (name) => {
    const { dialog, boxes } = page()
    // Electron names the number `cancelId` in this one answer; here it is `response`, as in every other.
    const { cancelId, checkboxChecked } = recorded.answers[name] as Recorded['answers'][string]
    await expect(dialog.showMessageBox({ message: 'm', ...ASKED[name], signal: AbortSignal.abort() })).resolves.toEqual({ response: cancelId, checkboxChecked })
    expect(boxes()).toEqual([])
  })

  it.each(Object.keys(WRONG))('a wrong %s is refused with Electron\'s own words', (name) => {
    expect(() => readMessageBox({ message: 'm', ...WRONG[name] })).toThrow((recorded.errors[name] ?? '').replace(/^\w+: /, ''))
  })

  it('marks an access key only when the labels are to be normalised', () => {
    expect(readMessageBox({ buttons: ['Vie&w', 'A && B'], normalizeAccessKeys: true }).buttons)
      .toEqual([{ label: 'View', key: 'w' }, { label: 'A & B', key: undefined }])
    expect(readMessageBox({ buttons: ['Vie&w'] }).buttons).toEqual([{ label: 'Vie&w', key: undefined }])
  })
})

describe('dialog.showMessageBox', () => {
  it('draws the text as text, focuses the default button and answers the one pressed, with the checkbox', async () => {
    const { dialog, shown, boxes } = page()
    const answer = dialog.showMessageBox({ type: 'question', title: 'T', message: '<b>m</b>', detail: 'd', buttons: ['A', 'B'], defaultId: 1, checkboxLabel: 'again' })
    const [first, second] = await shown()
    const box = boxes()[0] as Element
    expect(box.querySelector('.message')?.textContent).toBe('<b>m</b>')
    expect(box.querySelector('b')).toBeNull()
    expect([first?.hasAttribute('autofocus'), second?.hasAttribute('autofocus')]).toEqual([false, true])
    ;(box.querySelector('input') as HTMLInputElement).checked = true
    second?.click()
    await expect(answer).resolves.toEqual({ response: 1, checkboxChecked: true })
    expect(boxes()).toEqual([])
  })

  it('shows one button named OK for none, and Escape answers the cancel button', async () => {
    const { dialog, shown } = page()
    const one = dialog.showMessageBox({ message: 'm' })
    expect((await shown()).map((button) => button.textContent)).toEqual(['OK'])
    ;(await shown())[0]?.click()
    await expect(one).resolves.toEqual({ response: 0, checkboxChecked: false })
    const two = dialog.showMessageBox({ message: 'm', buttons: ['Save', 'Cancel'] })
    press((await shown())[0] as Element, 'Escape')
    await expect(two).resolves.toMatchObject({ response: 1 })
  })

  it('answers an access key with Alt, and a signal that aborts closes the box as a cancel', async () => {
    const { dialog, shown } = page()
    const keyed = dialog.showMessageBox({ message: 'm', buttons: ['&Yes', 'N&o'], normalizeAccessKeys: true })
    press((await shown())[0] as Element, 'o', true)
    await expect(keyed).resolves.toMatchObject({ response: 1 })
    const controller = new AbortController()
    const aborted = dialog.showMessageBox({ message: 'm', buttons: ['A', 'B'], cancelId: 1, signal: controller.signal })
    await shown()
    controller.abort()
    await expect(aborted).resolves.toMatchObject({ response: 1 })
  })

  it('shows the boxes of one parent one at a time, and another parent\'s at once', async () => {
    const { dialog, shown, boxes } = page()
    const first = dialog.showMessageBox({ message: 'first' })
    const second = dialog.showMessageBox({ message: 'second' })
    await shown()
    expect(boxes().map((box) => box.querySelector('.message')?.textContent)).toEqual(['first'])
    const other = dialog.showMessageBox({ id: 2 }, { message: 'other' })
    await vi.waitFor(() => { expect(boxes()).toHaveLength(2) })
    ;(boxes()[1]?.querySelector('button') as HTMLButtonElement).click()
    await other
    ;(await shown())[0]?.click()
    await first
    await vi.waitFor(() => { expect(boxes()[0]?.querySelector('.message')?.textContent).toBe('second') })
    ;(await shown())[0]?.click()
    await second
  })
})

describe('the boxes that stop the page', () => {
  it('one button is an alert', () => {
    const alert = vi.fn()
    const { dialog } = page({ alert, confirm: () => false, prompt: () => null })
    expect(dialog.showMessageBoxSync({ title: 'T', message: 'm', detail: 'd' })).toBe(0)
    expect(alert).toHaveBeenCalledWith('T\n\nm\n\nd')
  })

  it('two buttons are a confirm that names them, and its refusal is always the cancel button', () => {
    let ok = true
    const confirm = vi.fn(() => ok)
    const { dialog } = page({ alert: () => {}, confirm, prompt: () => null })
    const options = { message: 'm', buttons: ['Cancel', 'Delete'] }
    expect(dialog.showMessageBoxSync(options)).toBe(1)
    expect(confirm).toHaveBeenLastCalledWith('m\n\nOK: Delete. Cancel: Cancel.')
    ok = false
    expect(dialog.showMessageBoxSync(options)).toBe(0)
    expect(dialog.showMessageBoxSync({ message: 'm', buttons: ['A', 'B'], cancelId: 1 })).toBe(1)
  })

  it('three or more are a prompt asked until it is answered, and a dismissed one is a cancel', () => {
    const answers: Array<string | null> = ['nine', ' 2 ', null]
    const prompt = vi.fn(() => answers.shift() ?? null)
    const { dialog } = page({ alert: () => {}, confirm: () => false, prompt })
    const options = { message: 'm', buttons: ['Save', 'Don\'t Save', 'Cancel'], defaultId: 0 }
    expect(dialog.showMessageBoxSync(options)).toBe(1)
    expect(prompt).toHaveBeenLastCalledWith('m\n\n1. Save\n2. Don\'t Save\n3. Cancel', '1')
    expect(dialog.showMessageBoxSync(options)).toBe(2)
  })
})

describe('dialog.showErrorBox', () => {
  it('draws a box without stopping the code once the page is there', async () => {
    const alert = vi.fn()
    const { dialog, shown, boxes } = page({ alert, confirm: () => false, prompt: () => null })
    expect(dialog.showErrorBox('Broke', 'why')).toBeUndefined()
    await shown()
    expect(boxes()[0]?.textContent).toContain('why')
    expect(alert).not.toHaveBeenCalled()
  })

  it('is an alert while the page is still loading', () => {
    const alert = vi.fn()
    const { dialog, document } = page({ alert, confirm: () => false, prompt: () => null })
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' })
    dialog.showErrorBox('Broke', 'why')
    expect(alert).toHaveBeenCalledWith('Broke\n\nwhy')
  })
})

describe('dialog.showSaveDialogSync', () => {
  it('asks for a name, and hands what is written to the path to a download once for each content', async () => {
    const prompt = vi.fn(() => 'notes.txt')
    const { dialog, window } = page({ prompt })
    const saved: Array<{ name: string, text: string }> = []
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { blobs.push(blob as Blob); return 'blob:x' })
    window.HTMLAnchorElement.prototype.click = function (this: { download: string }) { saved.push({ name: this.download, text: '' }) } as never
    const path = dialog.showSaveDialogSync({ title: 'Export', defaultPath: '/home/x/out.txt' })
    expect(prompt).toHaveBeenCalledWith('Export', 'out.txt')
    expect(path.endsWith('/notes.txt')).toBe(true)
    writePickedSync(path, new TextEncoder().encode('one'))
    expect(new TextDecoder().decode(readPickedSync(path))).toBe('one')
    const handle = (resolvePickedPath(path) as { entry: { handle: FileHandle } }).entry.handle
    await handle.sync()
    await handle.sync()
    expect(saved.map((entry) => entry.name)).toEqual(['notes.txt'])
    expect(await blobs[0]?.text()).toBe('one')
  })

  it('answers an empty path for a box that is dismissed', () => {
    expect(page({ prompt: () => null }).dialog.showSaveDialogSync()).toBe('')
  })
})

describe('dialog.showOpenDialog with filters', () => {
  it('says which file is not asked for and opens the picker again', async () => {
    const file = (name: string): unknown => ({ id: name, name, closed: new Promise(() => {}) })
    const picks = [[file('a.txt')], [file('b.mp4')]]
    const userSelected = vi.fn(async () => picks.shift() ?? [])
    const { dialog, shown, boxes } = page({}, userSelected)
    const result = dialog.showOpenDialog({ filters: [{ name: 'Video', extensions: ['mp4'] }] })
    const [again] = await shown()
    expect(boxes()[0]?.textContent).toContain('a.txt')
    again?.click()
    expect((await result).filePaths[0]?.endsWith('/b.mp4')).toBe(true)
    expect(userSelected).toHaveBeenCalledTimes(2)
  })
})

describe('a message box the page takes away or that waits', () => {
  const tick = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 10)) }
  const host = (document: Document): Element => document.documentElement.lastElementChild as Element

  it('is put back once with its checkbox, then answers the cancel button, and the next one shows', async () => {
    const { dialog, document, shown, boxes } = page()
    const answer = dialog.showMessageBox({ message: 'm', buttons: ['A', 'B'], cancelId: 1, checkboxLabel: 'again' })
    const next = dialog.showMessageBox({ message: 'next' })
    await shown()
    const box = boxes()[0] as Element
    ;(box.querySelector('input') as HTMLInputElement).click()
    host(document).remove()
    await vi.waitFor(() => { expect(boxes()[0]).not.toBe(box) })
    expect(host(document).isConnected).toBe(true)
    expect((boxes()[0]?.querySelector('input') as HTMLInputElement).checked).toBe(true)
    host(document).remove()
    await expect(answer).resolves.toEqual({ response: 1, checkboxChecked: true })
    await vi.waitFor(() => { expect(boxes()[0]?.querySelector('.message')?.textContent).toBe('next') })
    ;(await shown())[0]?.click()
    await next
  })

  it('answers an abort at once while it waits, and the one in front stays alone', async () => {
    const { dialog, shown, boxes } = page()
    const front = dialog.showMessageBox({ message: 'front' })
    const controller = new AbortController()
    let answered: unknown
    void dialog.showMessageBox({ message: 'waiting', buttons: ['A', 'B'], cancelId: 1, signal: controller.signal }).then((value) => { answered = value })
    const after = dialog.showMessageBox({ message: 'after' })
    await shown()
    controller.abort()
    await tick()
    expect(answered).toEqual({ response: 1, checkboxChecked: false })
    expect(boxes()).toHaveLength(1)
    ;(await shown())[0]?.click()
    await front
    await vi.waitFor(() => { expect(boxes()[0]?.querySelector('.message')?.textContent).toBe('after') })
    ;(await shown())[0]?.click()
    await after
  })
})
