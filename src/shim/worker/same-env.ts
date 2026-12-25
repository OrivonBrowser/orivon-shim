// Apart from wasix-held.ts, which holds the kernel: a page compares a start with this alone.

/** Two environments with the same names and values, in whatever order each was written. */
export const sameEnv = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([name, value]) => Object.hasOwn(b, name) && b[name] === value)
