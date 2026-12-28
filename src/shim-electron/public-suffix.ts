// The public suffixes a cookie's `Domain` may not name (`cookie-jar.ts`): names under which anybody registers a name of
// their own, so a cookie for one would reach sites that are strangers to each other. A short table of the common ones,
// not the whole public suffix list.

/** The second labels country registries sell names under, as in `co.uk` and `com.au`. */
const REGISTRY_LABELS = new Set(['ac', 'co', 'com', 'edu', 'gov', 'net', 'or', 'org'])

/** Hosts that give each customer a name of their own. */
const HOSTING = new Set([
  'appspot.com', 'azurewebsites.net', 'blogspot.com', 'cloudfront.net', 'firebaseapp.com', 'fly.dev', 'github.io',
  'gitlab.io', 'herokuapp.com', 'netlify.app', 'onrender.com', 'pages.dev', 'vercel.app', 'web.app', 'workers.dev'
])

/** Whether `domain`, lower case with no leading dot, is a suffix of the table. */
export function isPublicSuffix (domain: string): boolean {
  if (HOSTING.has(domain)) return true
  const [second = '', top = '', more] = domain.split('.')
  return more === undefined && top.length === 2 && REGISTRY_LABELS.has(second)
}
