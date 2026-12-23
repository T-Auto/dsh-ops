/**
 * Batch-call guidance entry: teaching text, static program analysis and the
 * per-turn latch live in `teaching.ts`, `analyzer.ts` and `latch.ts`.
 *
 * This module keeps the historical import path and re-exports every symbol, so
 * publication code and tests share one stable entry while the three modules
 * stay independently sized and testable.
 */
export * from './analyzer.js'
export * from './latch.js'
export * from './teaching.js'
