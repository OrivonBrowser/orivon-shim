// The mounts a program sees: the site's files, the memory folders and what the host makes up.

import { lines } from '../node.js'

interface Mount { readonly device: string, readonly at: string, readonly type: string, readonly options: string }

export const MOUNTS: readonly Mount[] = [
  { device: '/dev/root', at: '/', type: 'ext4', options: 'rw,relatime' },
  { device: 'proc', at: '/proc', type: 'proc', options: 'rw,nosuid,nodev,noexec,relatime' },
  { device: 'sysfs', at: '/sys', type: 'sysfs', options: 'ro,nosuid,nodev,noexec,relatime' },
  { device: 'devtmpfs', at: '/dev', type: 'devtmpfs', options: 'rw,nosuid,relatime' },
  { device: 'devpts', at: '/dev/pts', type: 'devpts', options: 'rw,nosuid,noexec,relatime' },
  { device: 'tmpfs', at: '/dev/shm', type: 'tmpfs', options: 'rw,nosuid,nodev' }
]

export const mountsText = (): string => lines(MOUNTS.map((m) => `${m.device} ${m.at} ${m.type} ${m.options} 0 0`))

export const mountinfoText = (): string => lines(MOUNTS.map((m, i) =>
  `${20 + i} ${i === 0 ? 1 : 20} 0:${20 + i} / ${m.at} ${m.options} shared:${i + 1} - ${m.type} ${m.device} ${m.options.split(',')[0]!}`))

export const mountstatsText = (): string => lines(MOUNTS.map((m) => `device ${m.device} mounted on ${m.at} with fstype ${m.type}`))
