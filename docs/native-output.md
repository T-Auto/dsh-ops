# Native output and tool-name audit

中文：[Native 输出](Native输出.md).

This audit concerns direct Native calls, not `run_code` SDK calls. Native rendering
does not change canonical values, PTC data, revisions, references, permissions or
search ordering. It does not add a tool, alias, schema or prompt section.

## Repeated facts

Search `complete` means the whole query is exhausted. `pageComplete` means the
requested page was captured, and `scanComplete` means traversal completed. Display
truncation is a fourth fact. These remain separate even when their booleans match.

- For glob and grep, legacy `matched` aliases `matchedObserved`; the latter remains.
  `matchedObserved` and `matchedTotal` retain their observed-versus-full-scan labels.
- For glob only, `total` duplicates `matchedTotal` after a complete scan. Grep
  `total` counts output rows, so it remains even when it equals the match count.
- `skippedFiles` appears once with scan diagnostics. Skip reasons, continuation,
  next offset, omitted rows and recovery guidance remain visible.
- `changed=0` is omitted only for successful glob/grep results. Failures, unknown
  effects, mutation receipts and nonzero values retain their applicable facts.
- A text inspection's `Lines first-last of total` heading already states its line
  count. Duplicate `lineCount` and identical `total` summaries are omitted. Hex
  headings do not state a line total and therefore keep these summaries.
- Failed searches retain their observed paths and scan diagnostics beside the
  error/effect guidance. They are not presented as mutation receipts.

`test/native-summary.test.mjs` compares identical canonical fixtures against UTF-8
text byte counts from `77cd34f9`. These are output sizes, not token or task gains:

| Fixture | Before | After |
| --- | ---: | ---: |
| Empty glob | 264 | 218 |
| Two glob paths | 280 | 234 |
| Paged glob | 298 | 252 |
| Glob scan gap | 317 | 290 |
| Short text inspection | 194 | 172 |
| Empty text inspection | 196 | 174 |
| Paged text inspection | 203 | 181 |

The suite also covers independent grep totals, hex, conflicting counts, scan
early-stop, display truncation, stale failures and unknown effects, and checks
that rendering never mutates canonical input.

## Tool names and the remaining host dependency

OPS routing already obtains names from `publicToolName()` and filters them against
the captured step's admitted definitions. `test/native-guidance.test.mjs` checks
those explicit call targets in assembled Native requests across readiness,
replacement hiding, dynamic selection, mode changes and unload.

The exact instruction “Use the read tool” belongs to the pinned host package
`@deepseek-ai/dsh-tool-fs` 0.2.2-rc.1: `applyReadTool()` registers prompt section
`tool:read` in `lib/index.js`. Its callback reads `ctx.tools.get("read", scope)`
without the captured `toolSet`. A conditional fallback can therefore exist in the
registry while the actual Native request admits only `ops_inspect_local_file`.
The test reproduces that mismatch with the real host plugin and records the
section's ownership. Correcting the host callback to honor current step admission
remains a host dependency of #866. OPS does not rewrite that third-party prompt or
modify the shared registry, and does not add a permanent name-mapping prompt.

The PTC side of that mismatch is closed at the supported assembly extension point
(#983, `src/publication/replacements.ts`): when the shadow hides
`read`/`glob`/`grep` for a PTC presentation, the assembled prompt retires the
provider's `tool:read`/`tool:glob`/`tool:grep` sections instead of teaching hidden
names. A kept official whose section still points at a hidden name — the pinned
host grep text cross-references read — is retired with it and one note names the
executable OPS counterpart; a kept section without such a pointer survives. Withdrawing
the replacement restores the provider text verbatim. `test/ptc-guidance-cleanup.test.mjs`
pins this against the real `@deepseek-ai/dsh-tool-fs`/`-fs-search` plugins, including
the byte deltas by section group on the Linux fixture: SDK −2,011 B, the three
guidance sections −338 B, outer wire 0 B.

The Native presentation gets the same treatment (#1085). `context.toolSet` reaches
the assembly waterfall, so a section retires exactly when the step admits the OPS
counterpart and not the official name. The verdict is recomputed from every
assembly's own admitted set rather than cached per agent: the shadow's admission is
precisely what changes between steps, and the host registry read that `applyReadTool()`
performs cannot see it. An assembly without a captured tool set (a registry
inspection, not a model step), a still-admitted official name (row withdrawn,
counterpart broken, `keepOfficial()`), or a counterpart the step does not admit
leaves every section untouched — the fail-open rule. Each retirement is replaced by
one `dsh-ops:replaced-official:<mode>` note that names the executable counterpart and
keeps the `offset`/`limit` paging hint the retired sentence carried. Because the
mounted host image reader was the only remaining `read*` name without an explanation,
the repository-tools table now also renders its `Images | read_image (host)` row from
the assembly's admitted names, plus one line that the reader handles images only —
only while `ops_inspect_local_file` is admitted too, so the two reminders never say the
same thing twice. `test/native-guidance.test.mjs` asserts the retired section, the note,
the image row and the fail-open restoration on the same real Native step. #866 stays
open for the host callback itself, which still reads registry visibility.
