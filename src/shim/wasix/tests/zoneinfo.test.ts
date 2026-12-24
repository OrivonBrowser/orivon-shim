// The time zone files the host writes: the names a zone is called by, which the engine's language data no longer holds for
// every zone, and so must not be asked of it.

import { afterEach, describe, expect, it, vi } from 'vitest'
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
