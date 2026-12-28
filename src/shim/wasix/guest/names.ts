/** An object to gather what a program names in: it inherits nothing, so no name of a program's meets a built-in one. */
export const byName = <T>(): Record<string, T> => Object.create(null) as Record<string, T>
