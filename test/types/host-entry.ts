import type { Context } from '@deepseek-ai/cordis'
import { apply } from '../../src/index.js'

declare const ctx: Context
declare const raw: unknown
apply(ctx, raw)
// @ts-expect-error The component entry requires a real host Context.
apply({}, raw)
