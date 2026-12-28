// `webContents.print(options, callback)` in a page: the browser's own dialog, with what CSS can say of the options
// (paper, orientation, margins, scale, colour, backgrounds, header and footer) put in as a print style for the one
// job. The dialog is the person's, so the printer, the copies, the page ranges and `silent` are chosen there.

import { addStyle } from './insert-css.js'
import type { RealmGlobal } from './seams.js'

export type PrintCallback = (success: boolean, failureReason: string) => void

export interface PrintOptions {
  readonly landscape?: boolean
  readonly color?: boolean
  readonly printBackground?: boolean
  readonly scaleFactor?: number
  readonly pageSize?: string | { readonly width: number, readonly height: number }
  readonly margins?: { readonly marginType?: string, readonly top?: number, readonly bottom?: number, readonly left?: number, readonly right?: number }
  readonly pageRanges?: ReadonlyArray<{ readonly from: number, readonly to: number }>
  readonly header?: string
  readonly footer?: string
}

const PAPERS: Readonly<Record<string, string>> = {
  A0: '841mm 1189mm', A1: '594mm 841mm', A2: '420mm 594mm', A3: '297mm 420mm', A4: '210mm 297mm', A5: '148mm 210mm', A6: '105mm 148mm',
  Legal: '8.5in 14in', Letter: '8.5in 11in', Tabloid: '11in 17in'
}

/** The arguments as Electron takes them, with what it throws for a wrong one. */
export function readPrintArguments (options: unknown, callback: unknown): { options: PrintOptions, callback: PrintCallback | undefined } {
  if (options !== undefined && (typeof options !== 'object' || options === null)) throw new TypeError('webContents.print(): Invalid print settings specified.')
  if (callback !== undefined && typeof callback !== 'function') throw new TypeError('webContents.print(): Invalid optional callback provided.')
  const given = (options ?? {}) as PrintOptions
  const { pageSize } = given
  if (typeof pageSize === 'string' && !Object.hasOwn(PAPERS, pageSize)) throw new Error(`Unsupported pageSize: ${pageSize}`)
  if (typeof pageSize === 'object' && !(pageSize.width >= 352 && pageSize.height >= 352)) throw new RangeError('height and width properties must be minimum 352 microns.')
  return { options: given, callback: callback as PrintCallback | undefined }
}

/** A string as a CSS string literal: every control character is escaped, since CSS ends a line at more than one of them. */
const quoted = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&').replace(/[\u0000-\u001f\u007f]/g, (control) => `\\${control.charCodeAt(0).toString(16)} `)}"`

const length = (pixels: number | undefined): string => `${String(typeof pixels === 'number' && pixels >= 0 ? pixels : 0)}px`

/** The style for the job; `''` when the options change nothing a style can say. */
export function printStyle (options: PrintOptions): string {
  const page: string[] = []
  const rules: string[] = []
  const { pageSize, landscape, margins } = options
  const paper = typeof pageSize === 'string'
    ? PAPERS[pageSize]
    : pageSize === undefined ? undefined : `${String(pageSize.width / 1000)}mm ${String(pageSize.height / 1000)}mm`
  if (paper !== undefined) {
    const [width = '', height = ''] = paper.split(' ')
    page.push(`size: ${landscape === true ? `${height} ${width}` : `${width} ${height}`};`)
  } else if (landscape === true) page.push('size: landscape;')
  if (margins?.marginType === 'none') page.push('margin: 0;')
  else if (margins?.marginType === 'printableArea') page.push('margin: 6mm;')
  else if (margins?.marginType === 'custom') page.push(`margin: ${[margins.top, margins.right, margins.bottom, margins.left].map(length).join(' ')};`)
  if (typeof options.header === 'string' && options.header !== '') page.push(`@top-center { content: ${quoted(options.header)}; }`)
  if (typeof options.footer === 'string' && options.footer !== '') page.push(`@bottom-center { content: ${quoted(options.footer)}; }`)
  const root: string[] = []
  if (typeof options.scaleFactor === 'number' && options.scaleFactor > 0 && options.scaleFactor !== 100) root.push(`zoom: ${String(options.scaleFactor / 100)} !important;`)
  if (options.color === false) root.push('filter: grayscale(1) !important;')
  if (options.printBackground === true) rules.push('*, *::before, *::after { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }')
  if (root.length > 0) rules.push(`:root { ${root.join(' ')} }`)
  const style = [page.length === 0 ? '' : `@page { ${page.join(' ')} }`, rules.length === 0 ? '' : `@media print { ${rules.join(' ')} }`].filter((part) => part !== '')
  return style.join('\n')
}

interface PrintingPage {
  readonly print?: (() => void) | undefined
  readonly addEventListener?: (type: string, listener: () => void, options?: { once: boolean }) => void
  readonly removeEventListener?: (type: string, listener: () => void) => void
}

/** Opens the dialog for the page, and answers `callback` as the dialog closes. */
export function printPage (page: PrintingPage | undefined, options: PrintOptions, callback: PrintCallback | undefined): void {
  if (options.pageRanges?.some(({ from, to }) => from > to) === true) { callback?.(false, 'Invalid printer settings'); return }
  if (page?.print === undefined) { callback?.(false, 'the page has nothing to print'); return }
  const style = printStyle(options)
  const remove = style === '' ? undefined : addStyle(page as unknown as RealmGlobal, style)
  let began = false
  let ended = false
  let returned = false
  const finish = (): void => {
    page.removeEventListener?.('beforeprint', begin)
    page.removeEventListener?.('afterprint', end)
    remove?.()
    callback?.(true, '')
  }
  const begin = (): void => { began = true }
  const end = (): void => {
    ended = true
    if (returned) finish()
  }
  page.addEventListener?.('beforeprint', begin, { once: true })
  page.addEventListener?.('afterprint', end, { once: true })
  try {
    page.print()
  } catch (error) {
    remove?.()
    callback?.(false, error instanceof Error ? error.message : String(error))
    return
  }
  returned = true
  // A dialog that leaves the page running answers `afterprint` later; a print the page may not make begins nothing.
  if (ended || !began) finish()
}
