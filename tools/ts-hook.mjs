/**
 * Lets Node run the app's TypeScript as is: Node 24 strips the types, and this resolve hook lets the repo's
 * extensionless relative imports (`./score`) find their `.ts` file. Use with `node --import ./tools/ts-hook.mjs`.
 */
import { register } from 'node:module'

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (err) {
    if (!/^\\.{1,2}\\//.test(specifier) || /\\.[cm]?[jt]s$/.test(specifier)) throw err
    for (const ext of ['.ts', '/index.ts']) {
      try {
        return await next(specifier + ext, context)
      } catch {}
    }
    throw err
  }
}`),
  import.meta.url,
)
