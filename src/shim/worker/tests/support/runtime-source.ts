// The Worker runtime's script, unpacked, for the tests that run it in a thread or read it.

import { inflateRawSync } from 'node:zlib'
import runtime from '../../runtime.generated.json'

export const unpack = (packed: string): string => inflateRawSync(Buffer.from(packed, 'base64')).toString('utf8')

export const runtimeSource = unpack(runtime.packed)
