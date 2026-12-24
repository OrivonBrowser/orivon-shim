// `/etc/passwd` and `/etc/group` as the host makes them up: a common system's accounts, and the user's own.
import { describe, expect, it } from 'vitest'
import { group, passwd } from '../kernel/vfs/made/accounts.js'
import type { Asker } from '../kernel/vfs/made/node.js'

const asker = (uid: number, gid: number, ...env: string[]): Asker =>
  ({ process: { env, credentials: { uid, euid: uid, suid: uid, gid, egid: gid, sgid: gid, groups: [gid] } } }) as unknown as Asker

const rows = (text: string): string[][] => text.trimEnd().split('\n').map((line) => line.split(':'))

describe('the accounts', () => {
  it('lists the system accounts a program looks up, and the user last', () => {
    const users = rows(passwd(asker(1000, 1000, 'USER=ann', 'HOME=/home/ann')))
    expect(users.map((each) => each[0])).toEqual(expect.arrayContaining(['root', 'daemon', 'bin', 'sys', 'mail', 'nobody']))
    expect(users.at(-1)).toEqual(['ann', 'x', '1000', '1000', '', '/home/ann', '/bin/sh'])
    const groups = rows(group(asker(1000, 1000, 'USER=ann')))
    expect(groups.map((each) => each[0])).toEqual(expect.arrayContaining(['root', 'tty', 'disk', 'users', 'nogroup']))
    expect(groups.at(-1)).toEqual(['ann', 'x', '1000', ''])
  })

  it('gives each name and number one line, the user\'s own where they meet', () => {
    for (const each of [asker(1000, 1000, 'USER=mail'), asker(33, 100, 'USER=ann')]) {
      for (const table of [rows(passwd(each)), rows(group(each))]) {
        expect(new Set(table.map((row) => row[0])).size).toBe(table.length)
        expect(new Set(table.map((row) => row[2])).size).toBe(table.length)
      }
    }
  })
})
