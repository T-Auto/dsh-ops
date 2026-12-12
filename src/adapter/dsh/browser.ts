/**
 * The adapter's browser facet: the only place the client half names a DSH module
 * that resolves to a value.
 *
 * `types.ts` stays type-only so importing the adapter never evaluates a DSH
 * package; the browser half needs the Host's native controls as values, so that
 * one seam lives here and nowhere else. `test/adapter-boundary.test.mjs` fails if
 * another source file imports `@deepseek-ai/*` directly, and checks that this
 * module exports nothing but the primitives client entry.
 *
 * The runtime request is the package's `./client` subpath, not the bare name:
 * every 0.3 Client row publishes its controls there, and the Host's module table
 * normalizes `<package>/client` onto the row that registered the bare package
 * (`package.json`'s `dsh.client.inject` keeps naming the bare package).
 */
export { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
