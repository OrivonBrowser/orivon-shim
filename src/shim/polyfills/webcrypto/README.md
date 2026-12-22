# webcrypto/

`crypto.webcrypto` and `crypto.subtle` with Node's algorithms, argument checks and errors.

The platform computes what Chromium does as Node does. The rest is computed here and filed in the table of
`registry.ts`, or routed to by `dispatch.ts` when an algorithm shares its name with a platform one (AES-192, and
RSA and HMAC with SHA-3). ECDSA with SHA-3 signs with a platform key's numbers.

| File | What it holds |
|---|---|
| `subtle.ts`, `crypto.ts` | `SubtleCrypto` and `Crypto` |
| `webidl.ts`, `normalize.ts`, `errors.ts`, `usages.ts`, `supports.ts`, `key-length.ts` | Node's argument checks |
| `keys.ts`, `material.ts`, `platform.ts`, `key-objects.ts`, `public-key.ts` | Keys, their material, and `KeyObject` both ways |
| `registry.ts`, `dispatch.ts`, `import.ts`, `derive.ts` | Which implementation answers |
| the others | One algorithm each |

A key computed here holds its material in page memory and cannot be structured-cloned. Nothing computed here is
constant-time. The page's global `crypto` is not replaced.

May import: the shim's `polyfills/` and `@noble/*`. Never `src/contracts/`.
