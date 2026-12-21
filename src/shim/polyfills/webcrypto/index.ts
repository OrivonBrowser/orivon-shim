// `crypto.webcrypto` and `crypto.subtle`. Importing this files the algorithms computed here in the table.

import './argon2.js'
import './sha3.js'
import './ciphers.js'
import './mac.js'
import './key-objects.js'
import './curves-pq.js'

export { webcrypto, Crypto } from './crypto.js'
export { subtle, SubtleCrypto } from './subtle.js'
export { registerAlgorithm } from './registry.js'
