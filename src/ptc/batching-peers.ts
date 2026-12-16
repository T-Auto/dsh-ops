/**
 * Other plugins that deliver batching guidance through the system prompt.
 *
 * DSH has no registry of guidance producers. The assembled presentation is the
 * public answer to what the model will read for this step, and unlike a check at
 * activation it follows per-session switches and plugin load order.
 */
export interface BatchingOwner {
  /** Plugin name written to the diagnostic log. */
  readonly plugin: string
  /** Prompt section the plugin renders its model-facing batching guidance under. */
  readonly section: string
}

/** Known producers of the batching rule `dsh-ops` teaches. */
export const BATCHING_OWNERS: readonly BatchingOwner[] = Object.freeze([
  Object.freeze({ plugin: 'dsh-fast-mode', section: 'fast-mode:execution-speed' }),
])

/** The part of an assembled prompt section that proves guidance is present. */
export interface PromptSectionLike {
  readonly name: string
  readonly text: string
}

/**
 * Find the plugin that already owns batching guidance in an assembled prompt.
 * A registered section is not enough: producers render it empty when switched off.
 * @param sections - the effective sections of one non-probe prompt assembly.
 * @returns the active producer and its section, or undefined when dsh-ops is the only one.
 */
export function activeBatchingOwner(sections: readonly PromptSectionLike[]): BatchingOwner | undefined {
  return BATCHING_OWNERS.find(owner =>
    sections.some(section => section.name === owner.section && section.text.trim().length > 0))
}
