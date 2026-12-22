// `dialog`. The file dialogs answer Electron's shape (`filePaths`, `filePath`) with stand-in paths (picked-paths.ts):
// the person's pick is reached through the path the dialog returns, and no host path ever reaches the page. The open
// dialog is Orivon's own picker (`orivon.fs.userSelected`); the save dialog is the web's `showSaveFilePicker`, which
// the permission gate already allows for one file. What is picked is held for the synchronous calls (picked-sync.ts),
// and the message boxes are message-box.ts's. README.md's Design notes, "dialog", has what each option becomes.

import { refuse } from './errors.js'
import { REFUSED_MEMBERS } from './generated/refused-members.js'
import { notConsidered, refusingProxy } from './unimplemented.js'
import { holdEmptyFile, holdPickedDirectory, holdPickedFile, releasePicked, HOLD_LIMITS, type Ahead } from './picked-sync.js'
import { createMessageBoxes, readMessageBox, showBrowserBox, type DialogWindow, type MessageBoxReturnValue } from './message-box.js'
import type { LayerTheme } from './page-layer.js'
import { downloadedFileHandle, fileHandleFromWeb, type WebFileHandle } from './web-file-handle.js'
import type { Orivon } from '../contracts/capability-api.js'

export interface FileFilter {
  readonly name: string
  readonly extensions: readonly string[]
}

export interface OpenDialogOptions {
  readonly properties?: readonly string[]
  readonly filters?: readonly FileFilter[]
  readonly title?: string
  readonly defaultPath?: string
  readonly buttonLabel?: string
  readonly message?: string
}

export interface OpenDialogReturnValue {
  readonly canceled: boolean
  readonly filePaths: readonly string[]
}

export interface SaveDialogOptions {
  readonly title?: string
  readonly defaultPath?: string
  readonly buttonLabel?: string
  readonly filters?: readonly FileFilter[]
  readonly message?: string
  readonly nameFieldLabel?: string
  readonly showsTagField?: boolean
  readonly properties?: readonly string[]
}

export interface SaveDialogReturnValue {
  readonly canceled: boolean
  readonly filePath: string
}

export interface ElectronDialog {
  showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue>
  showOpenDialog(window: unknown, options: OpenDialogOptions): Promise<OpenDialogReturnValue>
  showSaveDialog(options: SaveDialogOptions): Promise<SaveDialogReturnValue>
  showSaveDialog(window: unknown, options: SaveDialogOptions): Promise<SaveDialogReturnValue>
  showOpenDialogSync(...args: readonly unknown[]): never
  showSaveDialogSync(...args: readonly unknown[]): string
  showMessageBox(...args: readonly unknown[]): Promise<MessageBoxReturnValue>
  showMessageBoxSync(...args: readonly unknown[]): number
  showErrorBox(title: string, content: string): void
  showCertificateTrustDialog(...args: readonly unknown[]): never
}

interface SaveFilePickerOptions {
  suggestedName?: string
  types?: Array<{ description: string, accept: Record<string, string[]> }>
}

export interface DialogDeps {
  /** The page's `showSaveFilePicker`, read when a save dialog is asked for; `undefined` where the page has none. */
  readonly saveFilePicker: () => ((options: SaveFilePickerOptions) => Promise<WebFileHandle>) | undefined
  /** Says once what an option did, in the console. */
  readonly warn: (message: string) => void
  /** The window the boxes of `parent` are drawn in and asked through; absent or `undefined` in a realm with no document. */
  readonly window?: (parent?: unknown) => DialogWindow | undefined
  readonly theme?: LayerTheme
  /** Whether the program names synchronous file calls, so a pick is read before the dialog answers. */
  readonly readsSync?: () => boolean
  /** Whether it names calls that only look (`statSync`, `readdirSync`), so names and stats are. */
  readonly looksSync?: () => boolean
}

/** The name a picked file carries in its stand-in path when its handle reports none. */
export const PICKED_FILE_NAME = 'picked-file'

const OPEN_MAPPED = new Set(['openFile', 'openDirectory', 'multiSelections'])
// Orivon's picker answers `denied` to a call with no click or key press just before it, and to a second call while the
// site's first picker is still open. It asks for no permission: the pick is the permission.
const REQUEST_REFUSED = 'it needs a click or key press a moment before the call, and a Web3site has one picker open at a time'

function optionsOf (args: readonly unknown[]): Record<string, unknown> {
  const options = args.length >= 2 ? args[1] : args[0]
  return typeof options === 'object' && options !== null ? options as Record<string, unknown> : {}
}

function isNamed (error: unknown, ...names: readonly string[]): boolean {
  return typeof error === 'object' && error !== null && names.includes((error as { name?: string }).name ?? '')
}

/** The extensions a pick may have, lower case; `undefined` where the filters allow any. */
function allowedExtensions (filters: unknown): readonly string[] | undefined {
  if (!Array.isArray(filters)) return undefined
  const all = (filters as Array<{ extensions?: unknown }>).flatMap((filter) => Array.isArray(filter.extensions) ? filter.extensions as unknown[] : [])
    .filter((extension): extension is string => typeof extension === 'string' && extension !== '')
    .map((extension) => extension.toLowerCase())
  return all.length === 0 || all.includes('*') ? undefined : [...new Set(all)]
}

const fits = (name: string | undefined, extensions: readonly string[] | undefined): boolean =>
  extensions === undefined || name === undefined || extensions.some((extension) => name.toLowerCase().endsWith(`.${extension}`))

/** The parent window a call names first, `null` for none: boxes of one parent take turns. */
const parentOf = (args: readonly unknown[]): unknown => args.length >= 2 ? args[0] ?? null : null

const NO_THEME: LayerTheme = { shouldUseDarkColors: false, on: () => {}, removeListener: () => {} }

function lastSegment (path: string): string {
  return path.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? ''
}

/** A web `accept` map from Electron's filters: a filter with no usable extension (`*`, or none) adds nothing. */
function pickerTypes (filters: unknown): SaveFilePickerOptions['types'] {
  if (!Array.isArray(filters)) return undefined
  const types: NonNullable<SaveFilePickerOptions['types']> = []
  for (const filter of filters as Array<{ name?: unknown, extensions?: unknown }>) {
    const extensions = (Array.isArray(filter.extensions) ? filter.extensions as unknown[] : [])
      .filter((extension): extension is string => typeof extension === 'string' && /^[A-Za-z0-9]{1,16}$/.test(extension))
      .map((extension) => `.${extension}`)
    if (extensions.length > 0) types.push({ description: typeof filter.name === 'string' ? filter.name : '', accept: { 'application/octet-stream': extensions } })
  }
  return types.length > 0 ? types : undefined
}

export function createDialog (orivon: Pick<Orivon, 'fs'>, deps: DialogDeps = dialogDeps()): ElectronDialog {
  const warned = new Set<string>()
  const notApplied = (api: string, names: readonly string[], why: string): void => {
    const message = `${api}: ${names.join(', ')} ${why}`
    if (names.length > 0 && !warned.has(message)) { warned.add(message); deps.warn(message) }
  }
  const present = (options: Record<string, unknown>, names: readonly string[]): string[] => names.filter((name) => options[name] !== undefined)
  // The call that wrote has already returned, so a failure is the process's uncaught exception, as Node's late failures are.
  const reportWrite = (message: string, error: unknown): void => {
    deps.warn(`${message}: ${String(error)}`)
    raise(error)
  }
  const windowNow = (parent?: unknown): DialogWindow | undefined => deps.window?.(parent)
  const ahead = (): Ahead => (deps.readsSync?.() ?? true) ? true : deps.looksSync?.() === true ? 'names' : false
  /** What was read for a window's pick is let go of with the window. */
  const releasedWith = (args: readonly unknown[], paths: readonly string[]): void => {
    const parent = parentOf(args) as { once?: (event: string, listener: () => void) => void } | null
    parent?.once?.('closed', () => { for (const path of paths) releasePicked(path) })
  }
  const boxes = createMessageBoxes(windowNow, deps.theme ?? NO_THEME)
  const windowFor = (api: string): DialogWindow => {
    const window = windowNow()
    if (window === undefined) throw refuse(api, 'unimplemented', `${api} is drawn in a page, and this realm has none.`)
    return window
  }

  async function showOpenDialog (...args: readonly unknown[]): Promise<OpenDialogReturnValue> {
    const options = optionsOf(args)
    const properties = Array.isArray(options['properties']) ? (options['properties'] as unknown[]).filter((p): p is string => typeof p === 'string') : []
    const directory = properties.includes('openDirectory')
    notApplied('dialog.showOpenDialog', present(options, ['defaultPath', 'title', 'buttonLabel', 'message']),
      'are not applied: Orivon shows its own picker, worded to name the app that asks')
    notApplied('dialog.showOpenDialog', properties.filter((property) => !OPEN_MAPPED.has(property)), "are not applied: the picker is Orivon's own")
    if (directory) notApplied('dialog.showOpenDialog', properties.includes('multiSelections') ? ['multiSelections'] : [], 'does not apply to a folder: one folder is picked')
    try {
      if (directory) {
        const handle = await orivon.fs.userSelected({ directory: true })
        if (handle === null) return { canceled: true, filePaths: [] }
        const path = await holdPickedDirectory(handle, reportWrite, HOLD_LIMITS, ahead())
        releasedWith(args, [path])
        return { canceled: false, filePaths: [path] }
      }
      const extensions = allowedExtensions(options['filters'])
      for (;;) {
        const handles = await orivon.fs.userSelected({ multiple: properties.includes('multiSelections') })
        if (handles.length === 0) return { canceled: true, filePaths: [] }
        const other = handles.find((handle) => !fits(handle.name, extensions))
        if (other !== undefined && windowNow() !== undefined) {
          // The click on the button is what lets the picker open again.
          const { response } = await boxes(parentOf(args), readMessageBox({
            type: 'warning',
            message: `${other.name ?? ''} is not one of the files asked for.`,
            detail: `Choose a file ending in ${(extensions ?? []).map((extension) => `.${extension}`).join(', ')}.`,
            buttons: ['Choose again', 'Cancel']
          }))
          if (response !== 0) return { canceled: true, filePaths: [] }
          continue
        }
        const filePaths: string[] = []
        for (const handle of handles) filePaths.push(await holdPickedFile(handle, handle.name ?? PICKED_FILE_NAME, reportWrite, HOLD_LIMITS, ahead()))
        releasedWith(args, filePaths)
        return { canceled: false, filePaths }
      }
    } catch (error) {
      if ((error as { code?: string }).code === 'denied') {
        throw refuse('dialog.showOpenDialog', 'invalid-usage', `Orivon refused to show the picker: ${REQUEST_REFUSED}.`)
      }
      throw error
    }
  }

  async function showSaveDialog (...args: readonly unknown[]): Promise<SaveDialogReturnValue> {
    const options = optionsOf(args)
    notApplied('dialog.showSaveDialog', present(options, ['title', 'buttonLabel', 'message', 'nameFieldLabel', 'showsTagField', 'properties']),
      "are not applied: the browser's own save dialog is shown")
    const picker = deps.saveFilePicker()
    if (picker === undefined) {
      throw refuse('dialog.showSaveDialog', 'unimplemented',
        'this page has no showSaveFilePicker, which dialog.showSaveDialog is built on; it exists in a secure context only.')
    }
    const suggested = typeof options['defaultPath'] === 'string' ? lastSegment(options['defaultPath']) : ''
    const request: SaveFilePickerOptions = {}
    if (suggested !== '') request.suggestedName = suggested
    const types = pickerTypes(options['filters'])
    if (types !== undefined) request.types = types
    let web: WebFileHandle
    try {
      web = await picker(request)
    } catch (error) {
      if (isNamed(error, 'AbortError')) return { canceled: true, filePath: '' }
      if (isNamed(error, 'SecurityError', 'NotAllowedError')) {
        throw refuse('dialog.showSaveDialog', 'invalid-usage', 'the browser refused to show the save dialog: it needs a click or key press a moment before the call.')
      }
      throw error
    }
    const filePath = await holdPickedFile(fileHandleFromWeb(web), web.name, reportWrite, HOLD_LIMITS, ahead())
    releasedWith(args, [filePath])
    return { canceled: false, filePath }
  }

  function showOpenDialogSync (): never {
    throw refuse('dialog.showOpenDialogSync', 'desktop-shell',
      'dialog.showOpenDialogSync would block the page until the person picks, which a page cannot do. Use showOpenDialog, which returns a promise.')
  }

  /** The name is asked with the browser's own box; what is written to the path answered is saved to Downloads. */
  function showSaveDialogSync (...args: readonly unknown[]): string {
    const options = optionsOf(args)
    const window = windowFor('dialog.showSaveDialogSync')
    if (window.prompt === undefined) throw refuse('dialog.showSaveDialogSync', 'unimplemented', 'this realm has no prompt.')
    notApplied('dialog.showSaveDialogSync', present(options, ['buttonLabel', 'filters', 'nameFieldLabel', 'showsTagField', 'properties']),
      "are not applied: the name is asked with the browser's own box, and the file is saved to Downloads")
    const question = [options['title'], options['message']].filter((part) => typeof part === 'string' && part !== '').join('\n\n')
    const suggested = typeof options['defaultPath'] === 'string' ? lastSegment(options['defaultPath']) : ''
    const answer = window.prompt.call(window, question === '' ? 'Save as' : question, suggested)
    const name = answer === null ? '' : lastSegment(answer)
    if (name === '') return ''
    return holdEmptyFile(downloadedFileHandle(name, (as, bytes) => { download(window, as, bytes) }), name, reportWrite)
  }

  async function showMessageBox (...args: readonly unknown[]): Promise<MessageBoxReturnValue> {
    windowFor('dialog.showMessageBox')
    return await boxes(parentOf(args), readMessageBox(optionsOf(args)))
  }

  function showMessageBoxSync (...args: readonly unknown[]): number {
    return showBrowserBox(windowFor('dialog.showMessageBoxSync'), readMessageBox(optionsOf(args)))
  }

  /** Before the page is there to draw on, the browser's own box; after, a box of the page's, which does not stop it. */
  function showErrorBox (title: string, content: string): void {
    const box = readMessageBox({ type: 'error', title: String(title), message: String(content) })
    const window = windowNow()
    const document = window?.document
    if (window === undefined || document === undefined) { console.error(`${box.title}\n${box.message}`); return }
    if (document.readyState === 'loading' || document.body === null) { showBrowserBox(window, box); return }
    void boxes(null, box)
  }

  /** There is none on Linux: Electron has the name, and calling it throws this (tests/facts/message-box.cjs). */
  function showCertificateTrustDialog (): never {
    throw new TypeError('dialog.showCertificateTrustDialog is not a function')
  }

  const known = {
    showOpenDialog,
    showSaveDialog,
    showOpenDialogSync,
    showSaveDialogSync,
    showMessageBox,
    showMessageBoxSync,
    showErrorBox,
    showCertificateTrustDialog
  } as ElectronDialog
  return refusingProxy(known, (prop) => notConsidered(`dialog.${prop}`), REFUSED_MEMBERS.dialog ?? [])
}

/** Throws `error` where nothing can catch it: the process's uncaught exception, in a later tick. */
function raise (error: unknown): void {
  const rethrow = (): never => { throw error }
  const realm = (globalThis as { process?: { nextTick?: (callback: () => void) => void } }).process
  if (typeof realm?.nextTick === 'function') realm.nextTick(rethrow)
  else setTimeout(rethrow, 0)
}

/** Hands `bytes` to the browser as a download named `name`. */
function download (window: DialogWindow, name: string, bytes: Uint8Array): void {
  const document = window.document as Document
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.documentElement.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => { URL.revokeObjectURL(url) }, 60_000)
}

/** What a page's `dialog` reads off the realm, the boxes' window and theme aside. */
export function dialogDeps (): DialogDeps {
  return {
    saveFilePicker: () => {
      const picker = (globalThis as { showSaveFilePicker?: (options: SaveFilePickerOptions) => Promise<WebFileHandle> }).showSaveFilePicker
      return picker === undefined ? undefined : picker.bind(globalThis)
    },
    warn: (message) => { console.warn(message) },
    // Set by the wait the plugin puts before an entry that names such a call (shim/fs/sync-hold.ts).
    readsSync: () => (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-names')] === true,
    // Set by shim/fs/sync-looks.ts, which the plugin puts before an entry that names a call that only looks.
    looksSync: () => (globalThis as Record<symbol, unknown>)[Symbol.for('orivon.shim.sync-looks')] === true
  }
}
