# Offline Niubash lightweight-entry candidate

This is an **offline, unreleased candidate layout**, not a release default. The release stage
(`npm run stage:niubash`), the packaged runtime, the manifest, the release pins, the build and CI
are unchanged. The ordinary tree and package checks still reject this layout.

## What it produces

The candidate keeps every one of the 164 frozen upstream members (including `winuxcmd.exe`, `env.exe`
and the gawk entries) and replaces only the 176 existing generated argv0 faces
(`NIUBASH_GENERATED_FACES`) with the reviewed 109568-byte launcher artifact. Each face is an
independent launcher file, so no large copy of `winuxcmd.exe` is materialized for a supplemental
entry. The candidate directory also carries a `provenance.json` receipt that restates the complete
340-member candidate inventory; the receipt is descriptive only and never authorizes bytes.

The stage entry uses the repository's real `native/niubash-launcher/launcher.cpp` and the explicit
local launcher file together through `verifyLauncherCandidate`. The frozen archive is checked by
the existing archive reader before any write. A failed check stops before the target is created.

## Offline commands

Run from the repository root after the normal build (`npm run build`) so `lib/` exists. Both the
archive and the launcher are explicit local paths; there is no download, default path or fallback.
The target's parent must already exist and the target itself must be new.

```console
node scripts/lib/build/niubash-candidate.mjs stage \
  --archive <absolute path to niubash-v1.5.8-win-x64.tar.gz> \
  --launcher <absolute path to the reviewed launcher.exe> \
  --target <new candidate directory outside the formal outputs>

node scripts/lib/build/niubash-candidate.mjs verify-tree --tree <candidate directory>
node scripts/lib/build/niubash-candidate.mjs verify-tarball --tarball <candidate package .tgz>
```

The reviewed launcher is not committed. The real-input regression suite therefore requires
`DSH_OPS_NIUBASH_ARCHIVE` and `DSH_OPS_NIUBASH_LAUNCHER`; without both it prints an explicit note
and does not claim a verified candidate:

```console
node test/run.mjs niubash-candidate
```

`verify-tarball` expects the npm package layout (`package/runtime/win32-x64/niubash/...`); packing
the package remains a separate step and is not performed by this entry.

## Boundaries

- The stage entry refuses an existing target, a target or ancestor that is a link, filesystem roots,
  and targets inside `dist/stage` or `runtime/win32-x64/niubash`. It never overwrites or recursively
  deletes anything. A failed write leaves the fresh directory for inspection instead of repairing it.
- Candidate verification checks all 340 members plus the receipt. The 164 upstream members are pinned
  item by item to the frozen manifest; the 176 supplemental faces are pinned to the candidate
  artifact's SHA-256 and size. Missing, extra, linked, misplaced, tampered and mixed
  release/candidate layouts are refused. The ordinary release checks are not relaxed.
- This candidate is not a release pin (`pinned: false`), is not registered in `dsh-plugin.json`,
  and is not selected by the runtime. It adds no automatic detection, fallback or install hook.
  Adopting this layout in a release remains a separate decision and trust-model change.
- The offline entry only checks bytes and layout; it does not execute the launcher or the payload
  and does not run `npm pack`. The launcher artifact, candidate staging, packaging and execution
  are to be exercised in the test area after merge.
