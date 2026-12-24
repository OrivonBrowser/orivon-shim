// What a program sees of the members a newer browser offers, and that without them nothing changes
// (fixtures/linux-members.c against support/browser-fake.ts).

import esbuild from 'esbuild'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Datagram } from '../../../contracts/handles.js'
import { familyResources, threadCeiling } from '../kernel/family-resources.js'
import { fakeNet, newerFs } from './support/browser-fake.js'
import { countFs } from './support/count-fs.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { runProgram, type RunOptions, type RunResult } from './support/run-program.js'

let guestSource = ''
beforeAll(async () => { guestSource = await buildGuest(esbuild) }, 30_000)

const run = async (which: string, options: Partial<RunOptions> = {}): Promise<RunResult> =>
  await runProgram(fixture('linux-members'), { guestSource, args: ['linux-members.wasm', which], ...options })

const PEERS = ['192.0.2.5', '2001:db8::5']
const ARRIVING: Datagram[] = [
  { data: new TextEncoder().encode('x'), address: '2001:db8::9', port: 5, family: 'IPv6' },
  { data: new TextEncoder().encode('y'), address: '192.0.2.9', port: 6, family: 'IPv4' }
]

describe('IPv6 sockets', () => {
  it('listen for both versions, name an IPv4 peer in mapped form and keep the versions apart', async () => {
    const fake = fakeNet(true, PEERS)
    const got = await run('sockets', { socketNet: fake.net })
    expect(got.stdout).toBe(`server on [::]:8000: 0
accept: 0
peer [::ffff:192.0.2.5]:5000 on [::ffff:192.0.2.1]:8000
accept: 0
peer [2001:db8::5]:5001 on [2001:db8::1]:8000
then 0.0.0.0:8000: EADDRINUSE
[::] V6ONLY on 8001: 0
then 0.0.0.0:8001: 0
[::1]:8002: 0
then 127.0.0.1:8002: 0
`)
    expect(fake.asked.filter((each) => each.port !== 0).map((each) => `${each.port} ${each.family ?? '-'}`))
      .toEqual(['8000 both', '8001 ipv6', '8001 -', '8002 ipv6', '8002 -'])
  })

  it('are as before on a browser that opens IPv4 only', async () => {
    const fake = fakeNet(false, PEERS.slice(0, 1).concat('192.0.2.6'))
    const got = await run('sockets', { socketNet: fake.net })
    expect(got.stdout).toContain('server on [::]:8000: 0\naccept: 0\npeer [::ffff:192.0.2.5]:5000')
    expect(got.stdout).toContain('[::] V6ONLY on 8001: 0\nthen 0.0.0.0:8001: 0\n[::1]:8002: 0\nthen 127.0.0.1:8002: 0\n')
  })

  it('send and hear datagrams over IPv6 with the TTL the program set', async () => {
    const fake = fakeNet(true, [], ARRIVING)
    const got = await run('datagrams', { socketNet: fake.net })
    expect(got.stdout).toBe(`send over IPv6: 0
send with 7 hops: 0
send to a mapped address: 0
send to a group: 0
from [2001:db8::9]:5: x
from [::ffff:192.0.2.9]:6: y
`)
    expect(fake.sent).toMatchObject([
      { to: '2001:db8:0:0:0:0:0:1', data: 'a', ttl: undefined },
      { to: '2001:db8:0:0:0:0:0:1', data: 'b', ttl: 7 },
      { to: '192.0.2.1', data: 'c' },
      { to: 'ff02:0:0:0:0:0:0:fb', data: 'g', ttl: 1 }
    ])
  })

  it('cannot leave over IPv6 on a browser without it, as before', async () => {
    const fake = fakeNet(false, [], [ARRIVING[1]!, ARRIVING[1]!])
    const got = await run('datagrams', { socketNet: fake.net })
    expect(got.stdout).toContain('send over IPv6: ENETUNREACH\nsend with 7 hops: ENETUNREACH\nsend to a mapped address: 0\nsend to a group: ENETUNREACH\n')
    expect(fake.sent.map((each) => each.data)).toEqual(['c'])
  })
})

describe('the computer\'s own addresses', () => {
  it('are the ones the browser lists, and loopback alone without them or without the grant', async () => {
    const listing = (localAddresses: () => Promise<unknown>): Partial<RunOptions> => ({ socketNet: { ...fakeNet(true).net, localAddresses } as never })
    const own = await run('addresses', listing(async () => [{ address: '192.0.2.7', family: 'IPv4' }, { address: '2001:db8::7', family: 'IPv6' }]))
    expect(own.stdout).toBe('lo 127.0.0.1\nlo ::1\neth0 192.0.2.7\neth0 2001:db8::7\ntrie 127.0.0.1\ntrie 192.0.2.7\n')
    const alone = 'lo 127.0.0.1\nlo ::1\ntrie 127.0.0.1\n'
    expect((await run('addresses', listing(async () => { throw Object.assign(new Error('no'), { code: 'denied' }) }))).stdout).toBe(alone)
    expect((await run('addresses', { socketNet: fakeNet(false).net })).stdout).toBe(alone)
  })
})

describe('a folder', () => {
  const PRINTED = `symlink: 0
d: file=file link=link sub=dir
rmdir with things in it: ENOTEMPTY
rmdir of a file: ENOTDIR
rmdir of nothing: ENOENT
rmdir empty: 0
d: file=file link=link
/: d=dir
`
  it('is listed with the kinds the browser says and removed in one step', async () => {
    const counted = countFs()
    const got = await run('folders', { over: (fs) => counted.over(newerFs(fs)) })
    expect(got.stdout).toBe(PRINTED)
    expect(counted.kinds.get('rmdir')).toBe(1)
    const newer = counted.total()
    counted.reset()
    expect((await run('folders', { over: (fs) => counted.over(fs) })).stdout).toBe(PRINTED)
    expect(newer).toBeLessThan(counted.total())
  })
})

describe('what a family may hold', () => {
  it('has 1024 descriptors until it asks for more, up to far more', async () => {
    expect((await run('descriptors')).stdout).toBe(`nofile 1024 524288
raise to 4096: 0
open at once: 200
dup to 3099: 0
`)
  })

  it('gives back an idle file handle where the browser holds no more', async () => {
    let open = 0
    let most = 0
    const got = await run('descriptors', {
      over: (fs) => ({
        ...fs,
        open: async (path, flags) => {
          if (open >= 64) throw Object.assign(new Error('the site holds 64 open files'), { code: 'limit', platformCode: 'EMFILE' })
          const real = await fs.open(path, flags)
          most = Math.max(most, ++open)
          return Object.assign(Object.create(real) as typeof real, { close: async () => { open--; await real.close() } })
        }
      })
    })
    expect(got.stdout).toContain('open at once: 200\n')
    expect(most).toBe(64)
  })

  it('holds what the site was granted and says where it ends', async () => {
    const got = await run('limits', { resources: { programs: 100, threads: 8, sharedMemoryBytes: 1 << 26 } })
    expect(got.stdout).toContain('nproc 100\nproc threads-max 8\nproc shmall 1024\nthreads made 7 then EAGAIN\n')
    expect((await run('shared', { resources: { programs: 64, threads: 512, sharedMemoryBytes: 1 << 26 } })).stdout)
      .toBe('32 MiB shared: 0\n64 MiB more: ENOMEM\n')
  })

  it('refuses threads before the tab would fail, whatever was declared', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('navigator', { deviceMemory: 0.5, hardwareConcurrency: 4 })
    try {
      expect([threadCeiling(), threadCeiling(2), threadCeiling(8), threadCeiling(32)]).toEqual([64, 227, 800, 800])
      const got = await run('many', { resources: { programs: 64, threads: 2000, sharedMemoryBytes: 1 << 26, declarable: true } })
      expect(got.stdout).toBe('threads made 63 then EAGAIN\n')
      expect(warn.mock.calls.flat().join('\n')).toContain('a tab with more of them can crash')
    } finally {
      vi.unstubAllGlobals()
      warn.mockRestore()
    }
  }, 60_000)

  it('counts what a mapped file holds, not the addresses its mapping takes', async () => {
    expect((await run('mapped', { resources: { programs: 64, threads: 512, sharedMemoryBytes: 1 << 26 } })).stdout).toBe(`1 GiB over 10 MiB: 0
holds a a
write at 40 MiB: 0
seen b
8 MiB shared: 0
32 MiB more: ENOMEM
unmap: 0
32 MiB again: 0
`)
  })

  it('is read by the page from the resources grant, above what the browser says any site may use', async () => {
    const safe = { openFiles: 100_000, programs: 64, threads: 512, sharedMemoryBytes: 1 << 28 }
    const granted = [{ capability: 'resources', patterns: ['openFiles:200000', 'programs:2000', 'threads:2000', 'sharedMemoryBytes:1073741824'] }]
    const app = (grants: unknown[], undeclaredResources?: unknown): unknown => ({ app: { grants: async () => grants, undeclaredResources } })
    expect(await familyResources(app(granted, safe))).toEqual({ programs: 2000, threads: 2000, sharedMemoryBytes: 1 << 30, declarable: true })
    expect(await familyResources(app([], safe))).toEqual({ programs: 64, threads: 512, sharedMemoryBytes: 1 << 28, declarable: true })
    // A Worker's orivon answers every name with a call to the page.
    expect(await familyResources(app([], async () => safe))).toEqual({ programs: 64, threads: 512, sharedMemoryBytes: 1 << 28, declarable: true })
    // A browser that does not know the declaration keeps its own fixed limits.
    for (const older of [undefined, async () => { throw new TypeError('orivon has no method app.undeclaredResources') }]) {
      expect(await familyResources(app([], older))).toEqual({ programs: 64, threads: 512, sharedMemoryBytes: 1 << 30 })
    }
  })

  it('names the manifest member only where the browser knows it', async () => {
    // Each line is said once a page, and the tests above have had theirs.
    vi.resetModules()
    const { tellResource } = await import('../kernel/family-resources.js')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    tellResource('programs', 64, false)
    tellResource('threads', 512, true)
    expect(warn.mock.calls[0]?.[0]).not.toContain('capabilities')
    expect(warn.mock.calls[1]?.[0]).toContain('"capabilities": { "resources": { "threads"')
    warn.mockRestore()
  })
})
