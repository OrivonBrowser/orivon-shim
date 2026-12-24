// A page build that names no `Buffer` has no global one, and some packages under `crypto-browserify` read it. A private
// key under a passphrase is exported, read back and used in such a bundle, run in a fresh Node whose `Buffer` global is
// taken away first.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

// Fixed keys, so a fixed salt and IV: whether a wrong passphrase leaves a bad padding depends on them, and with random
// ones it leaves a good one about once in 256 runs, which the decoder then refuses in other words.
const LOCKED = {
  "pkcs1": "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,C2F98456F11EC4AB8E829934FB9E3CAA\n\n32qPrcZ49cK0Xp2rPCIvh5Fs4gvd1R4wwwTL8Xk5S9din6phgYFtCGDh4kgZpmp7\noosky1c11DUUsTK70N1sNUsp16SVTz8fwKlIhpsenoseA3hV6QMKto2zGPMW+MDX\n/1eIoR8RBphmQmqhZAaXPLIh7QZAXdw4EJMxl2owetqjZXzwbv/ridtUN5GMLS38\n6H3hz6z66OXzAILW3eF81J2iHEc91bSU6D//rfx4numrMzvPrUC6EGyewC9aiF/o\nMyo8/3h642n3Sit9e//5pgGmCXwFmvEq3hJGMCcv3FPU7n4MmWzHiYSMtJH9XhGy\neEFqVIagYgUlKBbFB3la95KMskYZPy+JtIMtwQ63URCrFCi87dlq9MxKfw78qjW7\nlgqLt2QdVdl7RoCG44uWX80qgaTfCJ1YIPOJx6pLrJIkk4XgWYq1VfkBgdKlOLDq\nZwqhY4mgxGj8AJcpJeYwdcuIMDjOSrxvkW0x4hJkTz190WpW/CU9wLJJlE64hyhZ\nY+QPtVcc7Fl0kjlDNQqHF30d33qF6Z0muFWzbjwYMiJaQ1c7N4jqEot4YtsKmtkh\nKT+Od2UvOAtpfAKX0zHzeDREkJqxUHjDIawqjgVY6PZIZxxohge8YdwZMARH3o92\nQVMj7sVNh6WiF9Eq4t+DlhLSdsXUhxL7oHxftYyOBDes/escV0/14Jjc3wFOaAC6\nsEU+x4GD4/o8sSV+wsaJFYgnNb5eonlc7DFKzpFPDDFvcw7L+SdyKBaw7kxVOAUF\nQws7dcD+tJWsShv32/oR1DWe41GeS+JKH7dkIktZw/HUp9f+CZX7L7p7y2BmlP/+\n-----END RSA PRIVATE KEY-----\n",
  "pkcs8": "-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIC5TBfBgkqhkiG9w0BBQ0wUjAxBgkqhkiG9w0BBQwwJAQQA1H9FxdNYbNmf7ig\n67pr9wICCAAwDAYIKoZIhvcNAgkFADAdBglghkgBZQMEASoEELgh6XpWJNlnp00W\na72JiQIEggKAL1AiYOXCWS45UYL4cC+ts/qn4bikSSNuhBfnXAm3mPXthZ5Otmls\nctDIz/YlGm+CDP0AT6OE6Xf8qbHCd+LOjMvZjOf7Yals5kJpYPIIqMRvrkz1FH5i\n99/4+52enszQ4qmt9/SN7OxTEbpZq3Pm7vjI/3/HK3bJJlU3dHb3zXjQ35AC10Dd\n/e9AogS8K6uUSJZVI7xo2QKFgNd8Q8bglwdgh6nZgJjtETRYk7c/3hGNoSrq5LNV\nn9Cie2i+gx4zHK3mz+XKTFy/kr7wOkr8gQuYBTRhYg2w/glY+DwSfWHFaVn2Isky\nPi1OrxjlAY4talIiJPHOkamCqYg4CDrDY4Ya7017jZpFW5/joG2xtuZegJ0J59zt\n6aRem3Tmbh1rfqhKsS0c4VjO6+gztNNIgfyoqpaeBzpylxPedjLviYJezwrN3pFy\nOHGKY5wz+Ob1xZi4bsIA0lTG3HnF4DSronSdrTXkAbjEw2Vs4QkwK9EjEX6YrKd2\ntjRAdtirdT2VF7tM+yRZ9qY6+iJcRH1LnC5X9mfD+FCmHKnkuZi1GW6RvqyUVeVq\nwhuRIluwEEG7Y1WwnWPSm0FIxmMhMeYlkBUTBeyNcl0yOJxH08AEFqhMQg0fvtto\njLx6c8+/OqBOUfnETULPissV0aOrOley/n6Y7lqQ3VYo6crvCFqWKlb3iK4xzKTU\nMT2gj39hva2R6k/0/qCyNZL+JiLXgCUt3dF4GkhaqnY5E6OdtSoVdBVfzQ8z0ShJ\n66CBJrz1MJTxs34bUXu81fXs5uaaAU2VBeiDGAdxEZ2lBjrXHdX2TDwgyhXgJtDa\nU+km7VS3H7cKhFUtTJKj8CTBp6smiPa4pA==\n-----END ENCRYPTED PRIVATE KEY-----\n"
}

const PROGRAM = String.raw`
import crypto from 'crypto'
const out = { noBuffer: typeof globalThis.Buffer }
const locked = LOCKED_KEYS
const attempt = (name, fn) => { try { out[name] = fn() } catch (error) { out[name] = 'threw ' + error.message } }
const secret = { passphrase: 'pw' }

const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
for (const [type, format] of [['pkcs8', 'pem'], ['pkcs8', 'der'], ['sec1', 'pem']]) {
  for (const cipher of ['aes-128-cbc', 'aes-256-cbc', 'des-ede3-cbc']) {
    attempt(type + ' ' + format + ' ' + cipher, () => {
      const exported = ec.export({ type, format, cipher, ...secret })
      return crypto.createPrivateKey({ key: exported, format, type, ...secret }).asymmetricKeyType
    })
  }
}

for (const type of ['pkcs1', 'pkcs8']) {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024, privateKeyEncoding: { type, format: 'pem', cipher: 'aes-256-cbc', ...secret } })
  const held = { key: rsa.privateKey, ...secret }
  attempt(type + ' encrypt', () => crypto.privateDecrypt(held, crypto.publicEncrypt(held, new Uint8Array([1, 2, 3]))).length)
  attempt(type + ' signature', () => crypto.publicDecrypt(held, crypto.privateEncrypt(held, new Uint8Array([1, 2, 3]))).length)
  attempt(type + ' sign', () => crypto.createSign('sha256').update('a').sign(held).length)
  attempt(type + ' wrong passphrase', () => crypto.privateDecrypt({ key: locked[type], passphrase: 'no' }, new Uint8Array(128)).length)
}
console.log(JSON.stringify(out))
`

let dir = ''
let out: Record<string, unknown> = {}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'orivon-crypto-nobuffer-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, PROGRAM.replace('LOCKED_KEYS', () => JSON.stringify(LOCKED)))
  const built = await esbuild.build({
    entryPoints: [entry], bundle: true, platform: 'browser', format: 'iife', write: false, logLevel: 'silent',
    plugins: [orivonShimPlugin()], nodePaths: [fileURLToPath(new URL('../../../../node_modules', import.meta.url))],
    define: { global: 'globalThis' },
    banner: { js: 'globalThis.self = globalThis; delete globalThis.Buffer; globalThis.process = { env: {}, argv: [], version: "v24.11.1", versions: {}, nextTick: (f, ...a) => queueMicrotask(() => f(...a)), emitWarning () {}, on () {}, once () {}, emit () {}, listeners: () => [] };' }
  })
  const bundle = join(dir, 'bundle.js')
  writeFileSync(bundle, built.outputFiles[0]?.text ?? '')
  const run = spawnSync(process.execPath, ['--no-warnings', bundle], { encoding: 'utf8', cwd: dir, maxBuffer: 1 << 24 })
  if (run.status !== 0) throw new Error(`the bundle failed: ${run.stderr.slice(0, 600)}`)
  out = JSON.parse(run.stdout) as Record<string, unknown>
}, 120_000)

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

describe('a private key under a passphrase, in a bundle with no global Buffer', () => {
  it('runs with no Buffer global', () => {
    expect(out.noBuffer).toBe('undefined')
  })

  it('is exported and read back', () => {
    for (const [name, value] of Object.entries(out)) if (/ (pem|der) /.test(name)) expect(value, name).toBe('ec')
  })

  it('encrypts, decrypts and signs', () => {
    for (const type of ['pkcs1', 'pkcs8']) {
      expect([out[`${type} encrypt`], out[`${type} signature`], out[`${type} sign`]], type).toEqual([3, 3, 128])
      expect(out[`${type} wrong passphrase`], type).toMatch(/^threw .*bad decrypt/)
    }
  })
})
