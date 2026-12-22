// The support rows of `safeStorage`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Encryption with a key the browser keeps for the site'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('safeStorage')('different', 'isAsyncEncryptionAvailable encryptStringAsync decryptStringAsync',
    'Need the `secrets` permission. The key is the browser\'s, made for your site alone: what the desktop app encrypted cannot be decrypted here, nor the reverse.',
    'the key is the browser\'s, made for this site alone', { level: 'security', permission: 'secrets' }),
  ...of('safeStorage')('inert', 'isEncryptionAvailable', 'Always answers `false`, though the `Async` forms work.',
    'always false; use the Async forms', { returns: false }),
  ...of('safeStorage')('throws', 'encryptString decryptString getSelectedStorageBackend setUsePlainTextEncryption', 'Throw an error that names the ' +
    'function: a page cannot reach the key without waiting, and has no backend to choose. Use the `Async` forms.', 'throws: use the Async forms')
]
