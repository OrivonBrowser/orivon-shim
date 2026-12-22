// A PDF of pages that are each a picture with its text over it: the text is invisible, and is what a reader selects,
// searches and copies. The font of that text has glyphs that draw nothing (Type 3), so a PDF needs no font file and
// names every character in Unicode.

export interface PdfPicture {
  /** A PNG with no alpha, or a JPEG. */
  readonly data: Uint8Array
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A word on its line. Lengths are points; `y` is its baseline, from the bottom of the page. */
export interface PdfWord {
  readonly text: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly size: number
}

export interface PdfLink {
  readonly box: readonly [number, number, number, number]
  /** An address, or a place in this file. */
  readonly to: string | PdfPlace
}

export interface PdfPlace { readonly page: number, readonly y: number }

export interface PdfPage {
  readonly width: number
  readonly height: number
  readonly pictures: readonly PdfPicture[]
  readonly words: readonly PdfWord[]
  readonly links: readonly PdfLink[]
}

export interface PdfHeading extends PdfPlace { readonly title: string, readonly level: number }

export interface PdfDocument {
  readonly title: string
  readonly creator: string
  readonly date: Date
  readonly pages: readonly PdfPage[]
  readonly outline: readonly PdfHeading[]
}

const encoder = new TextEncoder()
const number = (value: number): string => String(Math.round(value * 1000) / 1000)

/** A text as a PDF string: UTF-16 with its mark, in hexadecimal. */
export const pdfText = (text: string): string => `<FEFF${hex16(text)}>`
const hex16 = (text: string): string => Array.from({ length: text.length }, (_, at) => text.charCodeAt(at).toString(16).toUpperCase().padStart(4, '0')).join('')

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/
/** The characters in the order they stand on the page. */
const visual = (text: string): string[] => RIGHT_TO_LEFT.test(text) ? Array.from(text).reverse() : Array.from(text)

const pdfDate = (date: Date): string => `(D:${date.toISOString().replace(/[-:T]/g, '').slice(0, 14)}+00'00')`

/** The width of every character of the font, in thousandths. */
const ADVANCE = 500
/** A font of one byte a character holds this many. */
const PER_FONT = 255

async function deflate (data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function joined (parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

/** A picture's dictionary and data as the file has them: a PDF reads the compressed lines of a PNG, and a JPEG, as they are. */
export function pictureObject (data: Uint8Array): { head: string, data: Uint8Array } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data[0] === 0x89) {
    const colors = ({ 0: 1, 2: 3 } as Record<number, number>)[data[25] ?? -1]
    if (colors === undefined || data[24] !== 8 || data[28] !== 0) throw new Error('A picture of a PDF page must be a PNG of 8 bits, with no alpha.')
    const lines: Uint8Array[] = []
    for (let at = 8; at < data.length;) {
      const length = view.getUint32(at)
      if (String.fromCharCode(...data.subarray(at + 4, at + 8)) === 'IDAT') lines.push(data.subarray(at + 8, at + 8 + length))
      at += length + 12
    }
    const width = view.getUint32(16)
    return {
      head: `/Width ${String(width)} /Height ${String(view.getUint32(20))} /ColorSpace /Device${colors === 3 ? 'RGB' : 'Gray'} /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${String(colors)} /Columns ${String(width)} >>`,
      data: joined(lines)
    }
  }
  for (let at = 2; at < data.length;) {
    const marker = data[at + 1] ?? 0
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { head: `/Width ${String(view.getUint16(at + 7))} /Height ${String(view.getUint16(at + 5))} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, data }
    }
    at += 2 + view.getUint16(at + 2)
  }
  throw new Error('A picture of a PDF page must be a PNG or a JPEG.')
}

export async function writePdf (document: PdfDocument): Promise<Uint8Array> {
  const objects: Array<Uint8Array | undefined> = []
  const reserve = (): number => objects.push(undefined)
  const put = (id: number, body: string): number => { objects[id - 1] = encoder.encode(body); return id }
  const add = (body: string): number => put(reserve(), body)
  const stream = (head: string, data: Uint8Array): number => {
    const id = reserve()
    objects[id - 1] = joined([encoder.encode(`<< ${head} /Length ${String(data.length)} >>\nstream\n`), data, encoder.encode('\nendstream')])
    return id
  }
  const packed = async (text: string, head = ''): Promise<number> => stream(`${head} /Filter /FlateDecode`, await deflate(encoder.encode(text)))

  const catalog = reserve()
  const tree = reserve()
  const pageIds = document.pages.map(reserve)

  // Each character of the document has a number, in the order it is met.
  const codes = new Map<string, number>()
  const codeOf = (character: string): number => {
    let code = codes.get(character)
    if (code === undefined) codes.set(character, code = codes.size)
    return code
  }
  const shown = ({ text, x, y, width, size }: PdfWord): string => {
    const characters = visual(text)
    const stretch = width / (characters.length * size * ADVANCE / 1000) * 100
    let out = `${number(stretch)} Tz 1 0 0 1 ${number(x)} ${number(y)} Tm `
    let font = -1
    let run = ''
    const flush = (): void => { if (run !== '') out += `<${run}> Tj `; run = '' }
    for (const character of characters) {
      const code = codeOf(character)
      const wanted = Math.floor(code / PER_FONT)
      if (wanted !== font) { flush(); font = wanted; out += `/F${String(font)} ${number(size)} Tf ` }
      run += (code % PER_FONT + 1).toString(16).padStart(2, '0')
    }
    flush()
    return out
  }

  const place = ({ page, y }: PdfPlace): string => `[${String(pageIds[page] ?? pageIds[0])} 0 R /XYZ null ${number(y)} null]`
  const drawn: Array<{ readonly content: number, readonly pictures: readonly number[] }> = []
  for (const page of document.pages) {
    const pictures = page.pictures.map(({ data }) => { const { head, data: body } = pictureObject(data); return stream(`/Type /XObject /Subtype /Image ${head}`, body) })
    const painted = page.pictures.map(({ x, y, width, height }, at) => `q ${number(width)} 0 0 ${number(height)} ${number(x)} ${number(y)} cm /I${String(at)} Do Q\n`).join('')
    const words = page.words.filter(({ text, width, size }) => text !== '' && width > 0 && size > 0)
    drawn.push({ pictures, content: await packed(`${painted}${words.length === 0 ? '' : `BT 3 Tr\n${words.map(shown).join('\n')}\nET`}`) })
  }

  const glyph = await packed(`${String(ADVANCE)} 0 d0`)
  const characters = Array.from(codes.keys())
  const fonts: number[] = []
  for (let from = 0; from < characters.length; from += PER_FONT) {
    const held = characters.slice(from, from + PER_FONT)
    const lines = held.map((character, at) => `<${(at + 1).toString(16).padStart(2, '0')}> <${hex16(character)}>`)
    let ranges = ''
    // A table of characters holds at most 100 a block.
    for (let at = 0; at < lines.length; at += 100) ranges += `${String(Math.min(100, lines.length - at))} beginbfchar\n${lines.slice(at, at + 100).join('\n')}\nendbfchar\n`
    const unicode = await packed('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def ' +
      `/CMapName /Adobe-Identity-UCS def /CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${ranges}endcmap CMapName currentdict /CMap defineresource pop end end`)
    fonts.push(add(`<< /Type /Font /Subtype /Type3 /FontBBox [0 -250 ${String(ADVANCE)} 950] /FontMatrix [0.001 0 0 0.001 0 0] /CharProcs << /g ${String(glyph)} 0 R >> /Resources << >> ` +
      `/Encoding << /Type /Encoding /Differences [1 ${'/g '.repeat(held.length)}] >> /FirstChar 1 /LastChar ${String(held.length)} /Widths [${`${String(ADVANCE)} `.repeat(held.length)}] /ToUnicode ${String(unicode)} 0 R >>`))
  }
  const fontList = fonts.map((id, at) => `/F${String(at)} ${String(id)} 0 R`).join(' ')

  document.pages.forEach((page, at) => {
    const links = page.links.map(({ box, to }) => add(`<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${box.map(number).join(' ')}] ` +
      `${typeof to === 'string' ? `/A << /S /URI /URI (${to.replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, encodeURIComponent)}) >>` : `/Dest ${place(to)}`} >>`))
    const { content, pictures } = drawn[at] as { content: number, pictures: readonly number[] }
    put(pageIds[at] as number, `<< /Type /Page /Parent ${String(tree)} 0 R /MediaBox [0 0 ${number(page.width)} ${number(page.height)}] /Contents ${String(content)} 0 R ` +
      `/Resources << /Font << ${fontList} >> /XObject << ${pictures.map((id, each) => `/I${String(each)} ${String(id)} 0 R`).join(' ')} >> >>` +
      `${links.length === 0 ? '' : ` /Annots [${links.map((id) => `${String(id)} 0 R`).join(' ')}]`} >>`)
  })
  put(tree, `<< /Type /Pages /Count ${String(pageIds.length)} /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] >>`)

  const outline = document.outline.length === 0 ? '' : ` /Outlines ${String(writeOutline(document.outline, reserve, put, place))} 0 R /PageMode /UseOutlines`
  put(catalog, `<< /Type /Catalog /Pages ${String(tree)} 0 R${outline} >>`)
  const info = add(`<< /Title ${pdfText(document.title)} /Creator ${pdfText(document.creator)} /Producer (Orivon) /CreationDate ${pdfDate(document.date)} /ModDate ${pdfDate(document.date)} >>`)

  const parts: Uint8Array[] = [new Uint8Array([...encoder.encode('%PDF-1.4\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 10])]
  let at = (parts[0] as Uint8Array).length
  let table = `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  objects.forEach((body, index) => {
    table += `${String(at).padStart(10, '0')} 00000 n \n`
    const written = joined([encoder.encode(`${String(index + 1)} 0 obj\n`), body ?? encoder.encode('null'), encoder.encode('\nendobj\n')])
    parts.push(written)
    at += written.length
  })
  parts.push(encoder.encode(`${table}trailer\n<< /Size ${String(objects.length + 1)} /Root ${String(catalog)} 0 R /Info ${String(info)} 0 R >>\nstartxref\n${String(at)}\n%%EOF\n`))
  return joined(parts)
}

/** The headings as a tree of bookmarks; answers its root. */
function writeOutline (headings: readonly PdfHeading[], reserve: () => number, put: (id: number, body: string) => number, place: (at: PdfPlace) => string): number {
  interface Node { readonly id: number, readonly level: number, readonly heading: PdfHeading | undefined, readonly children: Node[] }
  const root: Node = { id: reserve(), level: 0, heading: undefined, children: [] }
  const open = [root]
  for (const heading of headings) {
    while ((open.at(-1) as Node).level >= heading.level) open.pop()
    const node: Node = { id: reserve(), level: heading.level, heading, children: [] }
    ;(open.at(-1) as Node).children.push(node)
    open.push(node)
  }
  const count = (node: Node): number => node.children.reduce((sum, child) => sum + 1 + count(child), 0)
  const write = (node: Node, parent: number | undefined, before: number | undefined, after: number | undefined): void => {
    const [first] = node.children
    const last = node.children.at(-1)
    put(node.id, `<< ${node.heading === undefined ? '/Type /Outlines' : `/Title ${pdfText(node.heading.title)} /Dest ${place(node.heading)}`}${parent === undefined ? '' : ` /Parent ${String(parent)} 0 R`}` +
      `${before === undefined ? '' : ` /Prev ${String(before)} 0 R`}${after === undefined ? '' : ` /Next ${String(after)} 0 R`}` +
      `${first === undefined || last === undefined ? '' : ` /First ${String(first.id)} 0 R /Last ${String(last.id)} 0 R /Count ${String(count(node))}`} >>`)
    node.children.forEach((child, at) => { write(child, node.id, node.children[at - 1]?.id, node.children[at + 1]?.id) })
  }
  write(root, undefined, undefined, undefined)
  return root.id
}
