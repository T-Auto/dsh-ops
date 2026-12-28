# Compact Native file ranges

中文：[紧凑文件范围](紧凑文件范围.md).

A fully returned `ops_read_files` range uses one workspace-relative path header, exact numbered text and one compact revision footer per file. Paths outside the resolved cwd stay absolute. There is no `Base` wrapper, and a complete default range has no aggregate `Notice`.

```text
=== FILE: "server.ts" (Lines 1-2 of 80) ===
1|import { createServer } from 'http';
2|const port = 8080;
[revision=cfd1bc81432fd6b88748b827f46bb4242db17cf8655cf4ea90f3ba0e62065355; nextOffset=3]
```

The characters after `N|` are the source line, including leading spaces. Line bodies use reversible JSON escapes: backslashes are doubled, controls and Unicode line separators are escaped, and quotes remain literal. For example, an actual tab appears as `\t`, while the two source characters backslash-plus-t appear as `\\t`. This shared encoding applies to compact ranges and ordinary numbered source output, and prevents source text from forging extra rows or headers. LF/CRLF accounting remains the worker's physical-line accounting. `ops_edit_file` first matches literal bytes; only after a raw miss may it decode this rendered form for `oldText` and `newText`, with `renderedMatches` in the receipt. It never decodes a raw match or `write_file` content.

An incomplete range footer carries `nextOffset`; use it to continue. A complete range footer carries only the full revision. Total line counts remain in the heading; byte sizes and duplicate counters remain available in canonical/PTC data. Default complete results omit metadata `Notice` lines, while clipping, gaps and errors still keep explicit recovery notices.

Physical clipping, missing files, unexpected coverage, stored references and other uncertain results retain the diagnostic renderer and explicit recovery notices. Final display clipping removes the successful aggregate claim and asks for the original range with a smaller limit. Deduplication recognizes both `N|` and the existing single-file `N | ` format; only an exact prior body in current provider context permits an unchanged-reference receipt.
