/** Bash operation semantics, independent of the host's PowerShell tool and prompt slot. */
import { BASH_TOOL } from '../policy.js'

export const BASH_PROMPT_SECTION = 'dsh-ops:tool-bash'

/**
 * The parse contract the model reads next to both Bash tool projections.
 *
 * One source, two consumers: the host definition and the standalone rung concatenate
 * this exact sentence, so the wording cannot drift between them (#892). Keep it short:
 * it joins the resident per-request bytes of every preset that publishes `ops_bash`.
 */
export const BASH_PARSE_CONTRACT = 'stdout/stderr.text is decoded as UTF-8 and may be partial: check truncated before parsing structured output; keep U+FFFD replacement characters; spillPath is optional, not a completeness guarantee.'

/** Describe the executor honestly without changing the host's OS identity. */
export function bashOperationDescription(platform: string = process.platform): string {
  return 'Run a Bash command in a fresh non-login shell; no state persists. Use Bash syntax for quoting, $VAR, '
    + '$(command), globs, redirects and pipelines. '
    + (platform === 'win32'
      ? 'On Windows this is a local MSYS Bash environment, not Linux, WSL or PowerShell. '
      : 'This uses the local host Bash, not a remote shell. ')
}

/** Cross-call guidance belongs only to a scope that can actually call OPS Bash. */
export function renderBashGuidance(background: boolean, platform: string = process.platform): string {
  return [
    `# ${BASH_TOOL}: Bash command execution`,
    'Provide exactly one of command or script_path. Pass dynamic parameters via args ("$1", "$2") and multi-line/raw text via stdin instead of interpolating into command. For scripts over ~1 KB or with heredocs, quotes, backslashes or non-ASCII text, write a file and pass script_path. In PTC, `${...}` in a TS template literal is TypeScript interpolation, not Bash; Bash single quotes do not stop it. Use a plain JS string or `\\${...}` to keep the text for Bash. Command reaches Bash verbatim with normal expansions (`$$`, `${VAR}`, `$(...)`), quotes, backslashes, newlines, `//`, URL `&`; script_path is still parsed by Bash.',
    ...(platform === 'win32' ? ['On Windows, workdir accepts D:/repo or /d/repo; drive-less /tmp or / is not a Windows workdir. In command, use MSYS paths such as /d/repo, quote paths with spaces, and Bash (not PowerShell) syntax. Use stdin for literal braces/globs ({...}, *, ?) because Windows MSYS argv expands unquoted braces.'] : []),
    'The host session sandbox remains authoritative; never bypass a denial or rejected approval.',
    // Non-Windows presets do not publish `ops_bash`, so this sentence is the only place the
    // completeness caveat reaches the model there: it stays even though the tool text says it too.
    'Missing exitCode or failed status is not success. stdout/stderr.text is decoded as UTF-8; check truncated before parsing and keep U+FFFD replacement characters. Truncation and spill paths describe retained output, not completeness.',
    background
      ? 'Promotion is not command completion; use job_output to collect and job_kill to stop.'
      : 'Host jobs are unavailable; the foreground timeout stops the command.',
  ].join('\n\n')
}

/**
 * Explain a Bash slot whose executor never resolved, instead of rendering nothing.
 * Quotes the resolution `source` and `detail` verbatim; `detail` already ends with the remedy.
 * Kept short on purpose: this text rides on every request of the session.
 * @param source - the resolution rung that failed (`missing`, `disabled`, `config`, `host`, ...).
 * @param detail - the resolution explanation, which already carries the remedy.
 * @returns the model-facing section text.
 */
export function renderBashUnavailable(source: string, detail: string): string {
  return [
    `# ${BASH_TOOL}: unavailable in this session`,
    `The Bash executor did not resolve (resolution source: ${source}): ${detail} Use the OPS file tools for file work and do not run Bash syntax in another shell.`,
  ].join('\n\n')
}
