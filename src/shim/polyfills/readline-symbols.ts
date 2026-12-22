// The properties `readline`'s interface and its key reader both read: the key reader writes `kSawKeyPress` on the
// interface it feeds, and the interface reads it when a character arrives.

/** Whether the last chunk the key reader gave the interface was a single character, as Node names it. */
export const kSawKeyPress = Symbol('_sawKeyPress')
