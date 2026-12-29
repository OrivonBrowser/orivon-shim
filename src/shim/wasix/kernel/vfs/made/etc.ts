// `/etc`, for a site that ships none of it.

import { bundledRootCertificates } from '../../../../net/root-certificates.js'
import { familyNet } from '../../sockets/family.js'
import { hasIPv6 } from '../../sockets/local-addresses.js'
import { mountsText } from './proc/mounts.js'
import { group, passwd } from './accounts.js'
import { machineOf } from './machine.js'
import { machineId } from './machine-id.js'
import { PROTOCOLS, SERVICES } from './network-tables.js'
import { folder, lines, link, sized, type Asker, type MadeDirectory, type MadeNode } from './node.js'
import { terminfo } from './usr.js'
import { isZone, zoneFile } from './zoneinfo.js'

const fixed = (content: string): MadeNode => sized(() => content)

// A machine called localhost has no address of its own beside the loopback's, or "localhost" would have two IPv4 ones.
const ownName = (hostname: string): string[] => hostname === 'localhost' ? [] : [`127.0.1.1	${hostname}`]

const certificates = (): MadeNode => sized(() => `${bundledRootCertificates().join('\n')}\n`)

/** This computer's time zone, or UTC where there is no file for it. */
const ownZone = ({ kernel }: Asker): string => isZone(machineOf(kernel).timeZone) ? machineOf(kernel).timeZone : 'UTC'

const OPENSSL = '# Orivon: no engine and no provider beyond the default.\nopenssl_conf = openssl_init\n\n[openssl_init]\n'

const OS_RELEASE = lines([
  'PRETTY_NAME="Orivon"', 'NAME="Orivon"', 'ID=orivon', 'ID_LIKE=linux', 'VERSION_ID="1"', 'VERSION="1"', 'HOME_URL="https://orivon.dev"'
])

/** What fontconfig reads: the one font (usr.ts), for each of the three generic families. */
const FONTS_CONF = lines([
  '<?xml version="1.0"?>',
  '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
  '<fontconfig>',
  '  <dir>/usr/share/fonts</dir>',
  '  <dir prefix="xdg">fonts</dir>',
  '  <cachedir>/tmp/fontconfig</cachedir>',
  ...['serif', 'sans-serif', 'monospace'].map((family) => `  <alias><family>${family}</family><prefer><family>DejaVu Sans</family></prefer></alias>`),
  '</fontconfig>'
])

export function etcTree (): MadeDirectory {
  return folder({
    passwd: sized(passwd),
    group: sized(group),
    shadow: { kind: 'file', secret: true, read: () => '' },
    // A machine named localhost has no line of its own name: a second address for localhost breaks a program that looks it up.
    // `localhost` has 127.0.0.1 and, where the computer has IPv6, ::1, each on a line of its own, so that ::1 is still
    // named ip6-localhost. 127.0.0.1 comes first where a program asks for both (sockets/udp.ts `connect`).
    hosts: sized(async (a) => lines([
      '127.0.0.1\tlocalhost', ...ownName(machineOf(a.kernel).hostname), '::1\tip6-localhost ip6-loopback',
      ...(await hasIPv6(familyNet(a.kernel)) ? ['::1\tlocalhost'] : []), 'ff02::1\tip6-allnodes', 'ff02::2\tip6-allrouters'
    ])),
    // The C library's resolver asks the host whatever server is named. A resolver a program carries asks this one, which
    // the kernel answers where the browser has `net.resolve` (../../dns/server.ts); elsewhere it gets what it gets with no
    // server named, so the line a program looks for is always there.
    'resolv.conf': fixed('nameserver 127.0.0.53\noptions edns0 trust-ad\n'),
    'nsswitch.conf': fixed(lines(['passwd: files', 'group: files', 'shadow: files', 'hosts: files dns', 'networks: files', 'services: files', 'protocols: files'])),
    services: fixed(SERVICES),
    protocols: fixed(PROTOCOLS),
    hostname: sized((a) => `${machineOf(a.kernel).hostname}\n`),
    timezone: sized((a) => `${machineOf(a.kernel).timeZone}\n`),
    // A link, as Linux has it: ICU, and so Node's `Date`, reads the zone's name off where it leads, and where it is a file
    // compares it with every zone's file there is, which takes seconds.
    localtime: link((a) => `/usr/share/zoneinfo/${ownZone(a)}`, { through: (a) => sized(() => zoneFile(ownZone(a))!) }),
    'os-release': fixed(OS_RELEASE),
    'lsb-release': fixed('DISTRIB_ID=Orivon\nDISTRIB_RELEASE=1\nDISTRIB_DESCRIPTION="Orivon"\n'),
    'machine-id': sized(async (a) => `${await machineId(a.kernel)}\n`),
    shells: fixed('/bin/sh\n'),
    fonts: () => folder({ 'fonts.conf': fixed(FONTS_CONF) }),
    mtab: sized(() => mountsText()),
    fstab: fixed('# The mounts are the host\'s: see /proc/mounts.\n'),
    'host.conf': fixed('multi on\n'),
    issue: fixed('Orivon \\n \\l\n\n'),
    ssl: () => folder({ certs: () => folder({ 'ca-certificates.crt': certificates() }), 'cert.pem': certificates(), 'openssl.cnf': fixed(OPENSSL) }),
    pki: () => folder({ tls: () => folder({ certs: () => folder({ 'ca-bundle.crt': certificates() }) }) }),
    terminfo: () => terminfo()
  })
}

