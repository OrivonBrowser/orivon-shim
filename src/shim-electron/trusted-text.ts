// An app whose policy says `require-trusted-types-for 'script'` makes `innerHTML`, `srcdoc` and `DOMParser` throw on a
// plain string. The shim parses text that way only where nothing in it runs, so it names a policy of its own for that.

interface Policy { createHTML: (text: string) => unknown }
type Realm = { readonly trustedTypes?: { createPolicy: (name: string, rules: { createHTML: (text: string) => string }) => Policy } | undefined }

/** One for each realm: a `trusted-types` list may refuse a name given twice. `null` where the app's policy allows none of ours. */
const policies = new WeakMap<object, Policy | null>()

function policyOf (realm: object): Policy | null {
  let policy = policies.get(realm)
  if (policy === undefined) {
    try {
      policy = (realm as Realm).trustedTypes?.createPolicy('orivon-electron', { createHTML: (text) => text }) ?? null
    } catch {
      policy = null
    }
    policies.set(realm, policy)
  }
  return policy
}

/** `text` as `realm` takes it where it requires trusted types. Only for text that is parsed where nothing in it runs. */
export function inertText (realm: object, text: string): string {
  return (policyOf(realm)?.createHTML(text) ?? text) as string
}
