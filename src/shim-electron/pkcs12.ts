// What `app.importCertificate` reads of a PKCS#12 file (RFC 7292): its MAC, which tells a wrong password and a damaged
// file apart, and the certificates in it. The key is not opened here: the file and its password go to the browser with
// each connection that presents them. A certificate bag encrypted any other way than PBES2 with AES (an old file's RC2
// or 3DES) is not listed.

export class BadPkcs12 extends Error {}
export class BadPassword extends Error {}

interface Node { readonly tag: number, readonly body: Uint8Array, readonly children: () => Node[] }

function read (bytes: Uint8Array, at: number): { node: Node, next: number } {
  const tag = bytes[at]
  let length = bytes[at + 1]
  if (tag === undefined || length === undefined) throw new BadPkcs12('truncated')
  let start = at + 2
  if (length === 0x80) throw new BadPkcs12('indefinite length')
  if (length > 0x80) {
    const count = length & 0x7f
    length = 0
    for (let i = 0; i < count; i++) length = length * 256 + (bytes[start++] ?? 0)
  }
  if (start + length > bytes.length) throw new BadPkcs12('truncated')
  const body = bytes.subarray(start, start + length)
  return { node: { tag, body, children: () => all(body) }, next: start + length }
}

function all (bytes: Uint8Array): Node[] {
  const nodes: Node[] = []
  for (let at = 0; at < bytes.length;) {
    const { node, next } = read(bytes, at)
    nodes.push(node)
    at = next
  }
  return nodes
}

const need = (node: Node | undefined): Node => {
  if (node === undefined) throw new BadPkcs12('missing field')
  return node
}

const oid = (node: Node): string => {
  const parts = [Math.floor(node.body[0]! / 40), node.body[0]! % 40]
  let value = 0
  for (const byte of node.body.subarray(1)) {
    value = value * 128 + (byte & 0x7f)
    if ((byte & 0x80) === 0) { parts.push(value); value = 0 }
  }
  return parts.join('.')
}

const integer = (node: Node): number => node.body.reduce((sum, byte) => sum * 256 + byte, 0)

/** A string as PKCS#12's own key derivation reads a password: UTF-16 big endian, ended by two zero bytes. */
function bmp (password: string): Uint8Array {
  const out = new Uint8Array((password.length + 1) * 2)
  for (let i = 0; i < password.length; i++) {
    out[i * 2] = password.charCodeAt(i) >> 8
    out[i * 2 + 1] = password.charCodeAt(i) & 0xff
  }
  return out
}

const HASHES: Readonly<Record<string, { name: string, block: number }>> = {
  '1.3.14.3.2.26': { name: 'SHA-1', block: 64 },
  '2.16.840.1.101.3.4.2.1': { name: 'SHA-256', block: 64 },
  '2.16.840.1.101.3.4.2.2': { name: 'SHA-384', block: 128 },
  '2.16.840.1.101.3.4.2.3': { name: 'SHA-512', block: 128 }
}

const filled = (source: Uint8Array, block: number): Uint8Array => {
  const length = source.length === 0 ? 0 : block * Math.ceil(source.length / block)
  return Uint8Array.from({ length }, (_, at) => source[at % source.length]!)
}

/** RFC 7292 appendix B with ID 3, the MAC key: one output block, which is as long as the key. */
async function macKey (hash: { name: string, block: number }, password: Uint8Array, salt: Uint8Array, iterations: number): Promise<Uint8Array<ArrayBuffer>> {
  let data: Uint8Array<ArrayBuffer> = new Uint8Array([...new Uint8Array(hash.block).fill(3), ...filled(salt, hash.block), ...filled(password, hash.block)])
  for (let i = 0; i < iterations; i++) data = new Uint8Array(await crypto.subtle.digest(hash.name, data))
  return data
}

async function checkMac (content: Uint8Array, mac: Node, password: string): Promise<void> {
  const [digestInfo, salt, iterations] = mac.children()
  const [algorithm, expected] = need(digestInfo).children()
  const hash = HASHES[oid(need(need(algorithm).children()[0]))]
  if (hash === undefined) throw new BadPkcs12('unknown MAC')
  const rounds = iterations === undefined ? 1 : integer(iterations)
  // An empty password is two zero bytes in some files and nothing in others.
  for (const secret of password === '' ? [bmp(''), new Uint8Array(0)] : [bmp(password)]) {
    const key = await crypto.subtle.importKey('raw', await macKey(hash, secret, need(salt).body, rounds), { name: 'HMAC', hash: hash.name }, false, ['sign'])
    const sum = new Uint8Array(await crypto.subtle.sign('HMAC', key, new Uint8Array(content)))
    if (sum.length === need(expected).body.length && sum.every((byte, at) => byte === need(expected).body[at])) return
  }
  throw new BadPassword('MAC does not verify')
}

const PRFS: Readonly<Record<string, string>> = { '1.2.840.113549.2.7': 'SHA-1', '1.2.840.113549.2.9': 'SHA-256', '1.2.840.113549.2.10': 'SHA-384', '1.2.840.113549.2.11': 'SHA-512' }
const CIPHERS: Readonly<Record<string, number>> = { '2.16.840.1.101.3.4.1.2': 16, '2.16.840.1.101.3.4.1.22': 24, '2.16.840.1.101.3.4.1.42': 32 }

async function decrypt (algorithm: Node, data: Uint8Array, password: string): Promise<Uint8Array | undefined> {
  const [id, params] = algorithm.children()
  if (oid(need(id)) !== '1.2.840.113549.1.5.13') return undefined
  const [kdf, cipher] = need(params).children()
  const [salt, iterations, ...rest] = need(need(kdf).children()[1]).children()
  const prf = rest.find((node) => node.tag === 0x30)
  const hash = prf === undefined ? 'SHA-1' : PRFS[oid(need(prf.children()[0]))]
  const [cipherId, iv] = need(cipher).children()
  const length = CIPHERS[oid(need(cipherId))]
  if (hash === undefined || length === undefined) return undefined
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash, salt: new Uint8Array(need(salt).body), iterations: integer(need(iterations)) }, base, { name: 'AES-CBC', length: length * 8 }, false, ['decrypt'])
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(need(iv).body) }, key, new Uint8Array(data)))
}

function certificatesIn (safeContents: Uint8Array): Uint8Array[] {
  const found: Uint8Array[] = []
  for (const bag of need(all(safeContents)[0]).children()) {
    const [id, value] = bag.children()
    if (oid(need(id)) !== '1.2.840.113549.1.12.10.1.3') continue
    const [, wrapped] = need(need(value).children()[0]).children()
    found.push(need(need(wrapped).children()[0]).body)
  }
  return found
}

/** The DER of each certificate `file` holds. Throws `BadPkcs12` for a file that is none, `BadPassword` for a password that is not its. */
export async function readPkcs12 (file: Uint8Array, password: string): Promise<Uint8Array[]> {
  let content: Uint8Array
  let mac: Node
  try {
    const [version, authSafe, macData] = need(all(file)[0]).children()
    if (integer(need(version)) !== 3) throw new BadPkcs12('not version 3')
    content = need(need(need(authSafe).children()[1]).children()[0]).body
    mac = need(macData)
  } catch (error) {
    throw error instanceof BadPkcs12 ? error : new BadPkcs12(String(error))
  }
  await checkMac(content, mac, password)
  const certificates: Uint8Array[] = []
  for (const part of need(all(content)[0]).children()) {
    try {
      const [type, wrapped] = part.children()
      const inner = need(need(wrapped).children()[0])
      if (oid(need(type)) === '1.2.840.113549.1.7.1') certificates.push(...certificatesIn(inner.body))
      else {
        const [, info] = inner.children()
        const [, algorithm, data] = need(info).children()
        const plain = await decrypt(need(algorithm), need(data).body, password)
        if (plain !== undefined) certificates.push(...certificatesIn(plain))
      }
    } catch { /* A bag that cannot be read is not listed. */ }
  }
  return certificates
}
