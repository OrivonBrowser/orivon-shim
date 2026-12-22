// Electron's `ClipboardItem`: one thing on the clipboard, in each type it has.

export type ClipboardValue = string | Blob | Promise<string | Blob> | { title?: string, url?: string }

/** The type a bookmark is kept under. */
export const BOOKMARK = 'electron application/bookmark'

export class ClipboardItem {
  readonly #items: Readonly<Record<string, ClipboardValue>>

  constructor (items: Record<string, ClipboardValue>) {
    if (typeof items !== 'object' || items === null || Object.keys(items).length === 0) {
      throw new TypeError("Failed to construct 'ClipboardItem': at least one MIME type is required.")
    }
    this.#items = { ...items }
  }

  get types (): string[] { return Object.keys(this.#items) }

  async getType (type: string): Promise<Blob | { title?: string, url?: string }> {
    if (!Object.hasOwn(this.#items, type)) throw new Error(`The type '${type}' was not found in the ClipboardItem`)
    const value = await this.#items[type]
    if (type === BOOKMARK) return value as { title?: string, url?: string }
    return value instanceof Blob ? value : new Blob([String(value)], { type })
  }

  /** An item read off an empty clipboard has no type, which the constructor would refuse. */
  static empty (): ClipboardItem {
    const item = new ClipboardItem({ 'text/plain': '' })
    Object.defineProperty(item, 'types', { value: [] })
    Object.defineProperty(item, 'getType', { value: async (type: string) => { throw new Error(`The type '${type}' was not found in the ClipboardItem`) } })
    return item
  }
}

Object.defineProperty(ClipboardItem, 'name', { value: 'ClipboardItem' })
