// Hands a finished file to the browser, which saves it where the person's downloads go and lists it with them.

/** The links made here, which what hears a page's download links leaves alone. */
const HANDED = new WeakSet<object>()

export function isHandOff (link: object): boolean { return HANDED.has(link) }

/** How long the address of the file is kept: the browser reads it after the click returns. */
const KEPT_MS = 60_000

/** What a caller handed over itself, by document, name and size, so that the watch of the folder leaves it alone. */
const SENT = new WeakMap<Document, Set<string>>()

export function takeHandedOff (document: Document, name: string, size: number): boolean {
  return SENT.get(document)?.delete(`${size}/${name}`) === true
}

export function handToBrowser (document: Document, name: string, data: Blob, remember = true): void {
  if (remember) {
    const sent = SENT.get(document) ?? new Set<string>()
    SENT.set(document, sent.add(`${data.size}/${name}`))
  }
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
