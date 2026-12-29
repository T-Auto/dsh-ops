# Batch tool calls

## Core rules

- Use `await tools.<name>(args)` inside run_code. Limit each program to 128 calls.
- Check Outcome status and per-file errors. Catch dispatch exceptions per call and use `e.message`.
- Prefer scoped OPS file APIs, then authorized host tools. Never bypass path policy, the sandbox or auditing with shell or Node IO.
- **Load only missing APIs**. **Recheck the SDK after a mode change**.
- **Return JSON-safe summaries** via the host output API. Use lossless JSON, omit `key: undefined` or use `?? null`. Avoid non-finite numbers, `-0`, class instances and cycles.

## Sandbox permissions

`sandbox_permissions` accepts only `workspace-write` or `danger-full-access`, and
`justification` must accompany it. Never invent a tier name: an invalid value rejects
the whole program before any line runs.

- **read-only**: reads and searches only. To write, request `workspace-write` (or
  `danger-full-access`) with a reason.
- **workspace-write**: work inside the workspace needs no request. Request
  `danger-full-access` only to leave the workspace.
- **danger-full-access**: the widest tier. Never send `sandbox_permissions` or
  `justification`: no wider target exists, and any value invents one.

## Step 0 - the plan line

Declare the intended calls on the first line of every program:

```ts
// plan: <operation>; <operation>; <operation>
```

Use one entry per tool call; a full-width semicolon also separates entries. The plan
must be the first line of the program, before code or blank lines.

## Step 1 - split by dependency

Run independent calls under Promise.all. Await dependencies sequentially in the same
program.
SDK loading requires a separate program before using the new bindings.

## Step 2 - reconcile

Compare planned and actual calls. A one-entry plan is valid when its result determines
the next operation.

## Step 3 - load before you call

Use names already present in the current SDK. The default resident reader is
ops_inspect_local_file; load absent names only. Loading takes effect on the NEXT program,
never in the one that requested it:

```ts
// plan: load glob/read_files/stat; read the manifest head with the resident reader
const [load, head] = await Promise.all([
  tools.ops_load_sdk({ tools: ["glob", "read_files", "stat"] }),
  tools.ops_inspect_local_file({ path: "package.json", limit: 30 }),
])
__DSH_OUTPUT__({ loaded: load.data?.tools ?? null, headLines: head.data?.text?.split("\n").length ?? null });
```

Recheck bindings each turn. A completed user turn releases unused selections.

## Trajectory 1 - reconnaissance: independent probes in one program

```ts
// plan: top-level directory list; source file list; manifest head
const [dirs, src, manifest] = await Promise.all([
  tools.ops_glob({ pattern: ["*"], kind: "directory", outputMode: "paths", limit: 40 }),
  tools.ops_glob({ pattern: ["src/**/*.ts"], outputMode: "paths", limit: 60 }),
  tools.ops_read_files({ files: [{ path: "package.json", limit: 30 }] }),
])
__DSH_OUTPUT__({
  status: [dirs.status, src.status, manifest.status],
  dirs: dirs.data?.items ?? [],
  src: (src.data?.items ?? []).slice(0, 20),
  manifestLines: manifest.data?.items?.[0]?.lineCount ?? null,
});
```

Three probes, one round trip. Glob paths are `data.items: string[]`; details are
`{path,bytes,modified,kind?}[]`. Grep content is `{path,line,text}[]`,
files_with_matches is `{path}[]`, count is `{path,count}[]`, definitions adds `kind`
to content rows, and summary has empty items with `data.files`/`data.matches` totals.
Read-files contains per-file results in `data.items`, with lines in each file's
`items`. Check status, scan/page completeness and each file's error before claiming success.

## Trajectory 2 - search, then read the hits: one dependency, then a fan-out

```ts
// plan: find the batching sites; read the first five files
const hits = await tools.ops_grep({ pattern: "batchingGuidance", glob: ["**/*.ts"],
  outputMode: "files_with_matches", limit: 50 })
const files = (hits.data?.items ?? []).map(item => item.path).slice(0, 5)
const reads = await Promise.all(files.map(async file => {
  try {
    const read = await tools.ops_read_files({ files: [{ path: file, limit: 20 }] })
    return { file, status: read.status, ...("error" in read ? { error: read.error } : {}),
      lines: read.data?.items?.[0]?.lineCount ?? null }
  } catch (error) { return { file, ok: false, reason: error instanceof Error ? error.message : String(error) } }
}))
__DSH_OUTPUT__({
  search: { status: hits.status, ...("error" in hits ? { error: hits.error } : {}), complete: hits.data?.complete ?? null,
    scanComplete: hits.data?.scanComplete ?? null, pageComplete: hits.data?.pageComplete ?? null,
    matchedObserved: hits.data?.matchedObserved ?? null, matchedTotal: hits.data?.matchedTotal ?? null,
    nextOffset: hits.data?.nextOffset ?? null,
    continuation: hits.status === "partial" ? hits.continuation : (hits.data?.continuation ?? null) },
  reads,
});
```

## Trajectory 3 - a verified edit: revision first, patch second

```ts
// plan: read the revision; read the surrounding context; patch against that revision
const [stat, context] = await Promise.all([
  tools.ops_stat({ path: "src/policy.ts" }),
  tools.ops_inspect_local_file({ path: "src/policy.ts", offset: 1, limit: 20 }),
])
if (stat.status !== "completed" || !stat.data.revision) {
  __DSH_OUTPUT__({ status: stat.status, ...("error" in stat ? { error: stat.error } : {}) });
} else {
  const edit = await tools.ops_edit_file({
    path: "src/policy.ts",
    expectedRevision: stat.data.revision,
    edits: [{ oldText: "export const VERSION = 1", newText: "export const VERSION = 2" }],
  })
  __DSH_OUTPUT__({ status: edit.status, ...("error" in edit ? { error: edit.error } : {}),
    context: context.data?.text?.split("\n").length ?? null, changed: edit.data?.changed ?? null });
}
```

## Trajectory 4 - paging: a loop is still one program

```ts
// plan: read every page of the event log until it reports complete
const rows = []
let offset = 1
let complete = false
let error = null
for (let page = 0; page < 40; page++) {
  const read = await tools.ops_read_files({ files: [{ path: "events.jsonl", offset, limit: 200 }] })
  const file = read.data?.items?.[0]
  if ("error" in read || file?.error) {
    error = ("error" in read ? read.error : file?.error) ?? null
    break
  }
  rows.push(...(file?.items ?? []))
  const next = file?.nextOffset ?? 0
  if (file?.complete) { complete = true; break }
  if (!next || next <= offset) break
  offset = next
}
__DSH_OUTPUT__({ lines: rows.length, complete, error, nextOffset: complete ? null : offset });
```

Advance by nextOffset, never by page count, and stop when the result reports complete.

## Common mistakes

| Mistake | Correct approach |
|---|---|
| No plan line, or one that is not the first line | Open every program with it |
| Dependent calls inside Promise.all | await the dependency first, then fan out |
| More than 128 dispatches in one program | slice(0, 128) before mapping, continue in the next program |
| Returning the whole payload | Return only the fields the next step needs |
| One failure aborting the batch | Check Outcome status; catch dispatch exceptions and keep e.message |
| Shell standing in for a file tool | Use a file API available in this scope |
| ops_read_files before it is loaded | ops_load_sdk in the previous program |
| Using e.toolName as the error reason | Use e.message |
