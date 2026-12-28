// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "disableCSSFileLoading": true, "disableJavaScriptFileLoading": true, "handleDisabledFileLoadingAsSuccess": true } }
// `savePage`, `HTMLOnly`, `HTMLComplete` and `MHTML`. What Electron 44 writes for the same page (recorded by hand in
// a run of it): the four files of `<name>_files`, the addresses rewritten, the comment naming where it came from,
// and `Path must be absolute` for a relative path.

import { describe, expect, it } from 'vitest'
import { headerValue, quotedPrintable, writeMhtml } from '../save-mhtml.js'
import { checkSave, cssAddresses, resourceName, savePage } from '../save-page.js'

const BASE = 'http://127.0.0.1:1/'
const FILES: Record<string, [string, string]> = {
  [`${BASE}css/a.css`]: ['text/css', '@import "b.css"; body{background:url(../img/bg.png)}'],
  [`${BASE}css/b.css`]: ['text/css', 'p{margin:0}'],
  [`${BASE}img/p.png`]: ['image/png', 'PNG'],
  [`${BASE}img/bg.png`]: ['image/png', 'BG'],
  [`${BASE}js/s.js`]: ['text/javascript', '1'],
  [BASE]: ['text/html', '<title>as sent</title>']
}

const read = async (url: string) => {
  const found = FILES[url]
  return found === undefined ? null : { type: found[0], bytes: new TextEncoder().encode(found[1]) }
}

function page (url = BASE): Document {
  const document = window.document.implementation.createHTMLDocument('Save me')
  document.head.innerHTML = '<title>Save me</title><meta charset="utf-8"><base href="/"><link rel="stylesheet" href="css/a.css">'
  document.body.innerHTML = '<img src="img/p.png"><img src="gone.png"><a href="other.html">o</a><a href="#in">i</a><script src="js/s.js"></script><p onclick="x()">t</p>'
  Object.defineProperty(document, 'URL', { value: url })
  Object.defineProperty(document, 'baseURI', { value: BASE })
  return document
}

async function saved (type: 'HTMLOnly' | 'HTMLComplete' | 'MHTML'): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  const writeFile = async (path: string, data: Uint8Array | string): Promise<void> => { files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data)) }
  await savePage({ document: page(), read, fs: { writeFile } }, '/out/page.html', type)
  return files
}

describe('savePage arguments', () => {
  it('refuses what Electron refuses, with its words', () => {
    expect(() => checkSave('rel.html', 'HTMLOnly')).toThrow('Path must be absolute')
    expect(() => checkSave('/a', 'Nope')).toThrow('Error processing argument at index 1, conversion failure from Nope')
    expect(() => checkSave('/a', undefined)).toThrow('Insufficient number of arguments.')
  })
})

describe('savePage HTMLOnly', () => {
  it('writes the document as the site sent it', async () => {
    expect((await saved('HTMLOnly')).get('/out/page.html')).toBe('<title>as sent</title>')
  })
})

describe('savePage HTMLComplete', () => {
  it('saves what the page names beside it and makes the other addresses absolute', async () => {
    const files = await saved('HTMLComplete')
    expect([...files.keys()].sort()).toEqual(['/out/page.html', '/out/page_files/a.css', '/out/page_files/p.png', '/out/page_files/s.js'])
    const html = files.get('/out/page.html') as string
    expect(html).toContain(`<!-- saved from url=(0019)${BASE} -->`)
    expect(html).toContain('href="./page_files/a.css"')
    expect(html).toContain('src="./page_files/p.png"')
    expect(html).toContain(`src="${BASE}gone.png"`)
    expect(html).toContain(`href="${BASE}other.html"`)
    expect(html).toContain('href="#in"')
    expect(html).toContain('<base href=".">')
    expect(html).not.toContain('charset="utf-8"')
  })
})

describe('savePage MHTML', () => {
  it('holds the page without scripts and every resource it draws, under its address', async () => {
    const file = (await saved('MHTML')).get('/out/page.html') as string
    expect(file).toMatch(/^From: <Saved by Blink>\r\n/)
    expect(file).toContain('Content-Type: multipart/related;\r\n\ttype="text/html";')
    for (const name of ['', 'css/a.css', 'css/b.css', 'img/p.png', 'img/bg.png']) expect(file).toContain(`Content-Location: ${BASE}${name}\r\n`)
    expect(file).not.toContain('<script')
    expect(file).not.toContain('onclick')
    expect(file).toContain('=\r\n')
  })
})

describe('the MHTML writer', () => {
  it('encodes quoted-printable within 76 columns, keeping a trailing space', () => {
    expect(quotedPrintable(new TextEncoder().encode('a=b \né'))).toBe('a=3Db=20\r\n=C3=A9')
    for (const line of quotedPrintable(new TextEncoder().encode('x'.repeat(300))).split('\r\n')) expect(line.length).toBeLessThanOrEqual(76)
  })

  it('encodes a subject that is not ASCII', () => {
    expect(headerValue('Save me')).toBe('Save me')
    expect(headerValue('é x')).toBe('=?utf-8?Q?=C3=A9=20x?=')
  })

  it('ends the file with its closing boundary', () => {
    const file = writeMhtml({ url: BASE, title: 't', date: new Date(0), parts: [{ location: BASE, type: 'text/html', bytes: new Uint8Array(0) }] })
    expect(file).toMatch(/--\r\n$/)
  })
})

describe('names and addresses', () => {
  it('files a resource under its address, numbering a second of the name', () => {
    const taken = new Set<string>()
    expect(resourceName(`${BASE}a/p.png`, 'image/png', taken)).toBe('p.png')
    expect(resourceName(`${BASE}b/p.png`, 'image/png', taken)).toBe('p(1).png')
    expect(resourceName(BASE, 'text/html', taken)).toBe('saved_resource.html')
  })

  it('reads the url()s and @imports of a style sheet', () => {
    expect(cssAddresses('@import "b.css"; a{background:url( \'c.png\' )} /* url(no.png) */ b{x:url(data:,1)}', `${BASE}css/a.css`))
      .toEqual({ urls: [`${BASE}css/c.png`], imports: [`${BASE}css/b.css`] })
  })
})

describe('savePage addresses that hold their own content', () => {
  it.each(['HTMLComplete', 'MHTML'] as const)('%s leaves a data: and a vbscript: link as written', async (type) => {
    const files = new Map<string, string>()
    const document = page()
    document.body.innerHTML = '<a href="data:,\u00e9">d</a><a href="vbscript:\u00e9">v</a>'
    await savePage({ document, read, fs: { writeFile: async (path, data) => { files.set(path, typeof data === 'string' ? data : new TextDecoder().decode(data)) } } }, '/out/page.html', type)
    // MHTML is quoted-printable, which breaks long lines with `=` and writes a byte outside ASCII as `=XX`.
    const out = (files.get('/out/page.html') as string).replace(/=\r\n/g, '')
    for (const address of ['data:,', 'vbscript:']) {
      expect(out).toContain(type === 'MHTML' ? `href=3D"${address}=C3=A9"` : `href="${address}\u00e9"`)
    }
  })
})

describe('savePage and file: addresses in markup', () => {
  async function asked (url: string, type: 'HTMLComplete' | 'MHTML'): Promise<string[]> {
    const document = page(url)
    document.body.innerHTML = '<img src="file:///orivon/app/private.json"><p style="background:url(file:///orivon/app/private.json)">t</p><img src="img/p.png">'
    const seen: string[] = []
    const noting = async (address: string) => { seen.push(address); return await read(address) }
    await savePage({ document, read: noting, fs: { writeFile: async () => {} } }, '/out/page.html', type)
    return seen.filter((address) => address.startsWith('file:'))
  }

  it.each(['HTMLComplete', 'MHTML'] as const)('%s reads none for a page the site serves', async (type) => {
    expect(await asked(BASE, type)).toEqual([])
  })

  it.each(['HTMLComplete', 'MHTML'] as const)('%s reads them for a page that is itself a file', async (type) => {
    expect(await asked('file:///orivon/app/index.html', type)).toContain('file:///orivon/app/private.json')
  })
})
