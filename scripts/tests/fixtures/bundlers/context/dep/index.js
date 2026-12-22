// A package's own async function, which the dev server serves pre-bundled.
export async function across (read) {
  await 0
  await new Promise((resolve) => setTimeout(resolve, 1))
  return read()
}
