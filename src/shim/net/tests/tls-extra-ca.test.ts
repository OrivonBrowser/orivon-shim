// `NODE_EXTRA_CA_CERTS`, beside Node: the same file, the same program, the same answers.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as certs from '../../tls-engine/tests/fixtures/certs.js'
import type { Orivon } from '../../../contracts/capability-api.js'

const NODE_PROGRAM = `const tls = require('tls')
console.log(JSON.stringify([tls.getCACertificates('extra').length, tls.getCACertificates().length - tls.rootCertificates.length]))`

/** Node's counts and what it says on stderr. An environment of its own: Node's warning is read from a plain one. */
function node (content: string | undefined): { counts: unknown, warning: string } {
  const folder = mkdtempSync(join(tmpdir(), 'extra-ca-'))
  try {
    const file = join(folder, 'extra.pem')
    if (content !== undefined) writeFileSync(file, content)
    const run = spawnSync(process.execPath, ['-e', NODE_PROGRAM], { env: { PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: file } })
    return { counts: JSON.parse(String(run.stdout)), warning: String(run.stderr).trim().replace(file, 'extra.pem') }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

async function shim (content: string | undefined): Promise<{ counts: unknown, ca: unknown, warnings: string[] }> {
  vi.resetModules()
  const files: Record<string, string> = content === undefined ? {} : { 'extra.pem': content }
  ;(globalThis as { orivon?: unknown }).orivon = {
    fs: { readFileSync: (path: string) => { const found = files[path]; if (found === undefined) throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); return new TextEncoder().encode(found) } }
  } as unknown as Orivon
  vi.stubEnv('NODE_EXTRA_CA_CERTS', 'extra.pem')
  const warned = vi.spyOn(console, 'error').mockImplementation(() => {})
  const tls = await import('../tls.js')
  const { planTls } = await import('../tls-options.js')
  const counts = [tls.getCACertificates('extra').length, tls.getCACertificates().length - tls.rootCertificates.length]
  const plan = planTls({ host: 'localhost' }, 'tls.connect') as { broker: { ca?: unknown } }
  const warnings = warned.mock.calls.map((call) => String(call[0]))
  warned.mockRestore()
  return { counts, ca: plan.broker.ca, warnings }
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete (globalThis as { orivon?: unknown }).orivon
})

const BROKEN = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n'

describe('NODE_EXTRA_CA_CERTS', () => {
  it('adds the file\'s roots to the default list, and sends them with Node\'s own to the browser', async () => {
    const ours = await shim(certs.CA)
    expect(ours.counts).toEqual(node(certs.CA).counts)
    expect(ours.counts).toEqual([1, 1])
    expect(String(ours.ca).split('BEGIN CERTIFICATE').length - 1).toBe(147)
    expect(ours.warnings).toEqual([])
  }, 60000)

  it('warns of a missing file in Node\'s words, and passes over one with no certificate', async () => {
    for (const content of [undefined, 'hello\n']) {
      const [ours, theirs] = [await shim(content), node(content)]
      expect(ours.counts).toEqual(theirs.counts)
      expect(ours.ca).toBeUndefined()
      expect(ours.warnings.join('\n')).toBe(theirs.warning)
    }
  }, 60000)

  it('warns once of a broken certificate', async () => {
    const ours = await shim(BROKEN)
    expect(ours.counts).toEqual(node(BROKEN).counts)
    expect(ours.warnings).toHaveLength(1)
    expect(ours.warnings[0]).toMatch(/^Warning: Ignoring extra certs from `extra\.pem`, load failed: /)
  }, 60000)
})
