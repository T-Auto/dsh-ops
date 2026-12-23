/**
 * The packaged `./client` build entry.
 *
 * The browser half lives in `src/ui/settings/`; the build still resolves its
 * lazy bundle from this path and publishes the stylesheet from `styles.ts`, so
 * this module stays as the thin entry seam.
 */
export { name, inject, apply } from '../ui/settings/index.js'
