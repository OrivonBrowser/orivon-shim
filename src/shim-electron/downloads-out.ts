// Hands a finished file to the browser, which saves it where the person's downloads go and lists it with them.

/** The links made here, which what hears a page's download links leaves alone. */
const HANDED = new WeakSet<object>()

export function isHandOff (link: object): boolean { return HANDED.has(link) }

/** How long the address of the file is kept: the browser reads it after the click returns. */
const KEPT_MS = 60_000

export function handToBrowser (document: Document, name: string, data: Blob): void {
  const urls = document.defaultView?.URL ?? URL
  const address = urls.createObjectURL(data)
  const link = document.createElement('a')
  link.href = address
  link.download = name
  link.rel = 'noopener'
  HANDED.add(link)
  link.click()
  setTimeout(() => { urls.revokeObjectURL(address) }, KEPT_MS)
}
