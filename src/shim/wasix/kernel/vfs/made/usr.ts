// `/usr/share`, for a site that ships none of it: time zones and the terminal descriptions ncurses asks for.

import { packagedBytes } from '../../programs/packaged.js'
import { folder, lines, sized, type MadeDirectory, type MadeNode } from './node.js'
import { TERMINFO } from './terminfo.js'
import { isZone, zoneData, zoneNames, zoneTable } from './zoneinfo.js'

/** A folder of the zone names that begin with `prefix` (`''`, `America/`, `America/Argentina/`). */
function zones (prefix: string): MadeDirectory {
  const names = (): string[] => [...new Set(zoneNames().filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length).split('/')[0]!))]
  return {
    kind: 'dir',
    list: () => prefix === '' ? [...names(), 'zone.tab', 'zone1970.tab', 'iso3166.tab', 'tzdata.zi'] : names(),
    child: (name): MadeNode | undefined => {
      const full = `${prefix}${name}`
      if (prefix === '' && (name === 'zone.tab' || name === 'zone1970.tab')) return sized(() => zoneTable('zones'))
      if (prefix === '' && name === 'iso3166.tab') return sized(() => zoneTable('countries'))
      if (prefix === '' && name === 'tzdata.zi') return sized(() => lines(['# version 2025b', ...zoneNames().map((zone) => `Z ${zone} 0 - UTC`)]))
      if (zoneNames().some((zone) => zone.startsWith(`${full}/`))) return zones(`${full}/`)
      return isZone(full) ? sized(async () => await zoneData(full)) : undefined
    }
  }
}

export function terminfo (): MadeDirectory {
  const names = Object.keys(TERMINFO)
  return {
    kind: 'dir',
    list: () => [...new Set(names.map((name) => name[0]!))],
    child: (letter) => {
      const own = names.filter((name) => name[0] === letter)
      if (own.length === 0) return undefined
      return folder(Object.fromEntries(own.map((name) => [name, sized(() => Uint8Array.from(atob(TERMINFO[name]!.replace(/\*(\d+)\*/g, (_, run) => '/'.repeat(+run))), (c) => c.charCodeAt(0)))])))
    }
  }
}

/** DejaVu Sans, where Debian keeps it, for a program that draws text: fetched from the site when it is first opened or measured. */
function dejavu (): MadeDirectory {
  return {
    kind: 'dir',
    list: (asker) => asker.kernel.options.packagedFile === undefined ? [] : [FONT],
    child: async (name, asker): Promise<MadeNode | undefined> => {
      if (name !== FONT) return undefined
      const bytes = await packagedBytes(asker.kernel.options, FONT)
      return bytes === undefined ? undefined : sized(() => bytes)
    }
  }
}

const FONT = 'DejaVuSans.ttf'

export function usrTree (): MadeDirectory {
  return folder({
    bin: folder({}),
    lib: () => folder({ terminfo: () => terminfo() }),
    local: folder({ share: folder({}), bin: folder({}), lib: folder({}) }),
    share: () => folder({ zoneinfo: zones(''), terminfo: terminfo(), fonts: () => folder({ truetype: () => folder({ dejavu: () => dejavu() }) }) })
  })
}
