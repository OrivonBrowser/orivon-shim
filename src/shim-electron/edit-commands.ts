// `webContents`' editing commands: what an app's own Edit menu and context menu call. Each is the document command of
// the same name, run where the focus is, which in a frame of the page is that frame's document.
//
// The browser answers `false` to the `paste` command, so a paste reads the clipboard's text and types it in, which
// needs a read the browser allows the site. Where it does not, the paste does nothing and says so once.

import type { RealmGlobal } from './seams.js'

export type EditCommand = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'pasteAndMatchStyle' | 'delete' | 'selectAll' | 'unselect'

interface CommandDocument {
  execCommand?: (command: string, showUI?: boolean, value?: string) => boolean
  readonly activeElement?: unknown
}

/** The document that holds the focus: the page's own, or that of the frame of the same origin the focus is in. */
function focused (document: CommandDocument): CommandDocument {
  try {
    const inner = (document.activeElement as { contentDocument?: CommandDocument | null } | null | undefined)?.contentDocument
    return inner === null || inner === undefined ? document : focused(inner)
  } catch {
    return document
  }
}

let warned = false

export function runEditCommand (page: RealmGlobal | undefined, command: EditCommand): void {
  if (page?.document === undefined) return
  const document = focused(page.document as unknown as CommandDocument)
  const name = command === 'pasteAndMatchStyle' ? 'paste' : command
  const done = document.execCommand?.(name) === true
  if (done || name !== 'paste') return
  const clipboard = page.navigator?.clipboard
  const refused = (): void => {
    if (warned) return
    warned = true
    console.warn(`webContents.${command}: the browser does not let this site read the clipboard, so nothing was pasted.`)
  }
  if (typeof clipboard?.readText !== 'function') { refused(); return }
  clipboard.readText().then((text) => { if (text !== '') document.execCommand?.('insertText', false, text) }, refused)
}
