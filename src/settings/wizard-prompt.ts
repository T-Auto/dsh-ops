/**
 * What the wizard asks the model, as fixed text.
 *
 * The instruction is a constant rather than a user-editable prompt: it encodes the
 * catalog grammar the parser enforces, and a drifted copy of that grammar would make
 * every proposal unparsable. The tool list is the only variable part.
 *
 * @module dsh-ops/settings/wizard-prompt
 */
import type { HostTool } from './wizard-tools.js'

/** The system prompt of one catalog proposal call. */
export const WIZARD_SYSTEM = [
  'You write a tool catalog for a coding agent whose only tools are a JSON directory.',
  'Reply with JSON and nothing else: {"tools": [...]}. No prose, no code fence.',
  'Each entry has exactly these fields and no others:',
  '- "id": lowercase, starts with a letter, then letters, digits, dot, underscore or dash, at most 64 characters.',
  '- "name": one line, at most 80 printable characters, no control or zero-width characters.',
  '- "description": one line, at most 96 printable characters, no control or zero-width characters; it is the only text the agent will read before deciding.',
  '- "kind": "host" for a tool the profile publishes, then a "target" field holding that exact tool name. Use "host" for every tool below.',
  'Never invent a tool name. Never use the "ops_" prefix or "run_code" as a target. Prefer at most 20 entries.',
].join('\n')

/**
 * The one user message of a proposal call.
 * @param tools - the enumerable host tools of this profile.
 * @returns the message text.
 */
export function wizardUserMessage(tools: readonly HostTool[]): string {
  const lines = tools.map(tool => '- ' + tool.name + ': ' + tool.description)
  return ['The profile publishes these tools:', ...lines,
    '',
    'Group or rename them as you see fit, but every "target" must be one of the names above, verbatim.',
    'Write one entry per tool unless two tools are obviously used as one pair.'].join('\n')
}
