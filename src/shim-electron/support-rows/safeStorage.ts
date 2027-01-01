// The support rows of `safeStorage`.

import { of, type SupportRow } from '../support-row.ts'

/** The `about` of the export's module in `support.json`. */
export const ABOUT = 'Encryption with a key the browser keeps for the site'

/** The rows of its members. */
export const MEMBERS: readonly SupportRow[] = [
  ...of('safeStorage')('different', 'isAsyncEncryptionAvailable encryptStringAsync decryptStringAsync', 'Need the `secrets` permission. The key is the browser\'s, made for your site alone: what the desktop app encrypted cannot be decrypted here, nor the reverse.', 'the key is the browser\'s, made for this site alone', { permission: 'secrets', level: 'security', limit: 'What the desktop app encrypted cannot be decrypted here, and the reverse: each site\'s key is its own, to protect other sites.', fix: 'rule' }),
  ...of('safeStorage')('different', 'isEncryptionAvailable encryptString decryptString getSelectedStorageBackend',
    'With the `secrets` and `fs` permissions, the key is opened before main runs, and the calls work at once; its sealed form is kept in `Local State` ' +
    'of the site\'s private folder, and what one site or the desktop app wrote cannot be read by another. Without them, or in a page with no boot, ' +
    '`isEncryptionAvailable()` answers `false`, the backend `unknown`, and the calls throw Electron\'s own errors.',
    'works with the secrets and fs permissions', { level: 'different', permission: 'secrets' }),
  ...of('safeStorage')('different', 'setUsePlainTextEncryption', 'As Electron on Linux with no keyring: where the key is not open, the calls then use a ' +
    'fixed key and write the same bytes, and the backend reads `basic_text`. Where the key is open it changes nothing.',
    'the fixed key of Linux with no keyring'),
]
