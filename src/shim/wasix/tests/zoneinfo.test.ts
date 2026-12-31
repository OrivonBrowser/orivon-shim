// The time zone files the host writes: the names a zone is called by, which the engine's language data no longer holds for
// every zone, and so must not be asked of it.

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import esbuild from 'esbuild'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunningKernel } from '../kernel/kernel.js'
import { machineOf } from '../kernel/vfs/made/machine.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram } from './support/run-program.js'
import { zoneFile } from '../kernel/vfs/made/zoneinfo.js'

/** The rule after the last change, a TZif file's last line. */
const ruleOf = (zone: string): string => new TextDecoder('latin1').decode(zoneFile(zone)).trimEnd().split('\n').at(-1) as string

afterEach(() => { vi.restoreAllMocks() })

describe('the names of time zones', () => {
  it('are the letters of the zone database where it has some, and the offset elsewhere', () => {
    expect(['Europe/London', 'America/New_York', 'Asia/Shanghai', 'Europe/Moscow', 'Asia/Kolkata', 'America/Sao_Paulo', 'Asia/Kathmandu', 'UTC'].map(ruleOf)).toEqual([
      'GMT0BST,M3.5.0/1,M10.5.0', 'EST5EDT,M3.2.0,M11.1.0', 'CST-8', 'MSK-3', 'IST-5:30', '<-03>3', '<+0545>-5:45', 'UTC0'
    ])
  })

  it('do not come from the language data, which calls a winter in London GMT+0', () => {
    const parts = Intl.DateTimeFormat.prototype.formatToParts
    vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation(function (this: Intl.DateTimeFormat, at) {
      return parts.call(this, at).map((part) => part.type === 'timeZoneName' ? { ...part, value: 'GMT+0' } : part)
    })
    expect(ruleOf('Europe/Jersey')).toBe('GMT0BST,M3.5.0/1,M10.5.0')
    expect(ruleOf('Europe/Dublin')).toContain('IST')
  })
})

describe('the zone file of the computer itself', () => {
  const here = process.env.TZ
  afterEach(() => { if (here === undefined) delete process.env.TZ; else process.env.TZ = here })

  // Monrovia was 44 minutes and 30 seconds west until 1972, Lord Howe moves by half an hour, Casablanca's year has four changes.
  it.each(['Europe/Rome', 'America/New_York', 'Africa/Monrovia', 'Australia/Lord_Howe', 'Africa/Casablanca', 'Asia/Tehran', 'UTC'])('is read from Date and is what Intl says: %s', async (zone) => {
    const bytesIn = async (own: string): Promise<{ bytes: Uint8Array | undefined, formats: number }> => {
      process.env.TZ = own
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(own)
      vi.resetModules()
      const { zoneFile: write } = await import('../kernel/vfs/made/zoneinfo.js')
      const format = vi.spyOn(Intl.DateTimeFormat.prototype as { readonly format: unknown }, 'format', 'get')
      const bytes = write(zone)
      const formats = format.mock.calls.length
      format.mockRestore()
      return { bytes, formats }
    }
    const away = await bytesIn('Asia/Tokyo')
    const own = await bytesIn(zone)
    expect(own.bytes).toEqual(away.bytes)
    expect(away.formats).toBeGreaterThan(4000)
    expect(own.formats).toBeLessThan(1500)
  })

  it('is written before a program asks for it', async () => {
    const input = new InputQueue()
    let kernel: RunningKernel | undefined
    const guestSource = await buildGuest(esbuild)
    await runProgram(new Uint8Array(gunzipSync(readFileSync(new URL('../programs/dash.wasm.gz', import.meta.url)))), {
      guestSource,
      args: ['sh', '-c', 'echo ready; read x'],
      stdin: input,
      onStart: (made) => { kernel = made },
      stdout: () => {
        const format = vi.spyOn(Intl, 'DateTimeFormat')
        expect(zoneFile(machineOf(kernel as RunningKernel).timeZone)).toBeDefined()
        expect(format).not.toHaveBeenCalled()
        input.end()
      }
    })
    expect.assertions(2)
  }, 60_000)
})
