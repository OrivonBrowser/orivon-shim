// `/etc/passwd` and `/etc/group` as a common Linux system fills them (Debian's base accounts): programs look these names up to own files, to drop to another
// user and to print `ls -l`. The user is a member of its own group alone, as `useradd` leaves one, so `getgroups` and these files agree.

import { USER } from '../../../../user.js'
import { VIRTUAL_ROOT } from '../../../../virtual-root.js'
import { lines, type Asker } from './node.js'

type Account = readonly [name: string, uid: number, gid: number, gecos: string, home: string, shell?: string]

const NOLOGIN = '/usr/sbin/nologin'

const ACCOUNTS: readonly Account[] = [
  ['root', 0, 0, 'root', '/root', '/bin/sh'],
  ['daemon', 1, 1, 'daemon', '/usr/sbin'],
  ['bin', 2, 2, 'bin', '/bin'],
  ['sys', 3, 3, 'sys', '/dev'],
  ['sync', 4, 65534, 'sync', '/bin', '/bin/sync'],
  ['games', 5, 60, 'games', '/usr/games'],
  ['man', 6, 12, 'man', '/var/cache/man'],
  ['lp', 7, 7, 'lp', '/var/spool/lpd'],
  ['mail', 8, 8, 'mail', '/var/mail'],
  ['news', 9, 9, 'news', '/var/spool/news'],
  ['uucp', 10, 10, 'uucp', '/var/spool/uucp'],
  ['proxy', 13, 13, 'proxy', '/bin'],
  ['www-data', 33, 33, 'www-data', '/var/www'],
  ['backup', 34, 34, 'backup', '/var/backups'],
  ['list', 38, 38, 'Mailing List Manager', '/var/list'],
  ['irc', 39, 39, 'ircd', '/run/ircd'],
  ['nobody', 65534, 65534, 'nobody', '/nonexistent']
]

const GROUPS: ReadonlyArray<readonly [name: string, gid: number]> = [
  ['root', 0], ['daemon', 1], ['bin', 2], ['sys', 3], ['adm', 4], ['tty', 5], ['disk', 6], ['lp', 7], ['mail', 8], ['news', 9], ['uucp', 10],
  ['man', 12], ['proxy', 13], ['kmem', 15], ['dialout', 20], ['fax', 21], ['voice', 22], ['cdrom', 24], ['floppy', 25], ['tape', 26], ['sudo', 27],
  ['audio', 29], ['dip', 30], ['www-data', 33], ['backup', 34], ['operator', 37], ['list', 38], ['irc', 39], ['src', 40], ['shadow', 42],
  ['utmp', 43], ['video', 44], ['sasl', 45], ['plugdev', 46], ['staff', 50], ['games', 60], ['users', 100], ['nogroup', 65534]
]

/** The environment may rename the user, as the C library's own stand-in for these two files has it. */
function userName (asker: Asker): string {
  const set = asker.process.env.find((each) => each.startsWith('USER='))?.slice(5)
  return set !== undefined && set !== '' && !/[:,\n]/.test(set) ? set : USER.username
}

export function passwd (asker: Asker): string {
  const name = userName(asker)
  const home = asker.process.env.find((each) => each.startsWith('HOME='))?.slice(5)
  const own = home === undefined || home === '' || /[:\n]/.test(home) ? VIRTUAL_ROOT : home
  const { uid, gid } = asker.process.credentials
  // The user's own line stands for any system account that has its name or its number, so a lookup finds the user.
  const system = ACCOUNTS.filter((each) => each[0] !== name && each[1] !== uid)
    .map(([account, id, group, gecos, folder, shell = NOLOGIN]) => `${account}:x:${id}:${group}:${gecos}:${folder}:${shell}`)
  return lines([...system, `${name}:x:${uid}:${gid}::${own}:/bin/sh`])
}

export function group (asker: Asker): string {
  const name = userName(asker)
  const { gid } = asker.process.credentials
  const system = GROUPS.filter(([each, id]) => each !== name && id !== gid).map(([each, id]) => `${each}:x:${id}:`)
  return lines([...system, `${name}:x:${gid}:`])
}
