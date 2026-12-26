/** Regression tests for ops_bash args/stdin separation and device-redirect classification. */
import fs from 'node:fs'
import path from 'node:path'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import { Context } from '@deepseek-ai/cordis'
import { assert, test, report, withTempDir } from './lib/harness.mjs'
import { pinnedBashExecutable } from '../lib/shells/pinned.js'
import { bashToolDefinition, resolveBashInvocation } from '../lib/shells/tool.js'
import { BASH_ARGUMENTS, MAX_BASH_ARGS, MAX_BASH_STDIN_BYTES } from '../lib/shells/constants.js'
import { shellFileWork } from '../lib/ptc/shell-file-work.js'

let realBash = process.env.DSH_OPS_TEST_BASH ?? process.env.DSH_OPS_BASH_BIN
if (!realBash) {
  try { realBash = pinnedBashExecutable() } catch { realBash = undefined }
}
const bash = { file: realBash && fs.existsSync(realBash) ? realBash : undefined, source: 'pinned' }
const SPECIAL_VECTORS = [
  '$$',
  '${HOME}',
  '$(echo should-not-run)',
  '<tag attr="x">body</tag>',
  '//comment',
  "it's 'single'",
  'say "double"',
  'C:\\tmp\\name',
  'https://example.invalid/?a=1&b=2',
  '中文 🚀 Unicode',
  '',
  'line1\r\nline2\nline3',
  'path with spaces/file name.txt',
  '-n',
  '--flag',
]

async function withSubprocess(body) {
  const ctx = new Context()
  await ctx.plugin(Subprocess)
  try {
    const subprocess = ctx.get('subprocess')
    await body(subprocess)
  } finally {
    await ctx.fiber?.dispose()
  }
}

await test('resolveBashInvocation validates args and stdin without leaking raw payload', () => {
  const resolved = resolveBashInvocation({ command: 'cat', args: ['a', ''], stdin: '' })
  assert.deepEqual(resolved.args, ['a', ''])
  assert.equal(resolved.stdin, '')

  const omitted = resolveBashInvocation({ command: 'cat', args: [], stdin: undefined })
  assert.equal(omitted.args, undefined)
  assert.equal(omitted.stdin, undefined)

  const secret = 'SUPER_SECRET_TOKEN_XYZ'
  assert.throws(() => resolveBashInvocation({ command: 'cat', args: [`${secret}\0bad`] }), err => {
    assert.match(err.message, /NUL/)
    assert.equal(err.message.includes(secret), false)
    return true
  })
  assert.throws(() => resolveBashInvocation({ command: 'cat', args: [123] }), /expected a string/)
  assert.throws(
    () => resolveBashInvocation({ command: 'cat', args: Array.from({ length: MAX_BASH_ARGS + 1 }, () => 'x') }),
    /at most/,
  )
  assert.throws(() => resolveBashInvocation({ command: 'cat', stdin: 42 }), /expected a string/)
  assert.throws(
    () => resolveBashInvocation({ command: 'cat', stdin: secret + 'a'.repeat(MAX_BASH_STDIN_BYTES) }),
    err => {
      assert.match(err.message, /byte limit/)
      assert.equal(err.message.includes(secret), false)
      return true
    },
  )
})

await test('command + args preserves special vectors verbatim with separate argv entries', () => {
  if (!bash.file) return
  return withTempDir('bash-args', async root => withSubprocess(async subprocess => {
    let seenArgv
    const wrapped = {
      spawn(spec) {
        seenArgv = [...spec.argv]
        return subprocess.spawn(spec)
      },
    }
    const tool = bashToolDefinition({ file: bash.file, source: bash.source, subprocess: wrapped })
    assert.deepEqual(Object.keys(tool.parameters.properties), [...BASH_ARGUMENTS])

    const res = await tool.execute({
      command: 'printf "%s\\0" "$@"',
      args: SPECIAL_VECTORS,
      workdir: root,
    })
    assert.equal(res.status, 'completed', JSON.stringify(res))
    assert.equal(seenArgv[0], bash.file)
    assert.equal(seenArgv[1], '-c')
    assert.equal(seenArgv[3], 'ops_bash')
    assert.deepEqual(seenArgv.slice(4), SPECIAL_VECTORS)
    const parts = res.stdout.text.split('\0')
    assert.equal(parts.pop(), '')
    // MSYS2/Cygwin's Windows CRT expands unquoted `{...}` in argv before Bash runs,
    // turning `${HOME}` into `$HOME` even though `seenArgv` carried `${HOME}` verbatim.
    // `stdin` is unaffected and stays byte-for-byte lossless on every platform.
    const expected = process.platform === 'win32'
      ? SPECIAL_VECTORS.map(value => value === '${HOME}' ? '$HOME' : value)
      : SPECIAL_VECTORS
    assert.deepEqual(parts, expected)
  }))
})

await test('legacy calls without args/stdin keep original argv shape', () => {
  if (!bash.file) return
  return withTempDir('bash-legacy', async root => withSubprocess(async subprocess => {
    let seenArgv
    let seenStdin
    const wrapped = {
      spawn(spec) {
        seenArgv = [...spec.argv]
        seenStdin = spec.stdio.stdin
        return subprocess.spawn(spec)
      },
    }
    const tool = bashToolDefinition({ file: bash.file, source: bash.source, subprocess: wrapped })
    const res = await tool.execute({ command: 'printf ok', workdir: root })
    assert.equal(res.status, 'completed')
    assert.deepEqual(seenArgv, [bash.file, '-c', 'printf ok'])
    assert.deepEqual(seenStdin, { data: '' })
  }))
})

await test('command + stdin and script_path + args + stdin preserve exact UTF-8 bytes and newlines', () => {
  if (!bash.file) return
  return withTempDir('bash-stdin', async root => withSubprocess(async subprocess => {
    const tool = bashToolDefinition({ file: bash.file, source: bash.source, subprocess })
    const payload = '$$ ${HOME} $(nope) <tag> // \' " C:\\tmp\\name 中文 🚀\r\nline2\nno-trailing-nl'

    const cmdRes = await tool.execute({
      command: 'cat',
      stdin: payload,
      workdir: root,
    })
    assert.equal(cmdRes.status, 'completed', JSON.stringify(cmdRes))
    assert.equal(cmdRes.stdout.text, payload)

    const comboRes = await tool.execute({
      command: 'printf "ARG=%s\\nSTDIN=" "$1"; cat',
      args: ['--literal=$HOME'],
      stdin: payload,
      workdir: root,
    })
    assert.equal(comboRes.status, 'completed', JSON.stringify(comboRes))
    assert.equal(comboRes.stdout.text, `ARG=--literal=$HOME\nSTDIN=${payload}`)

    const script = path.join(root, 'echo_args.sh')
    fs.writeFileSync(script, '#!/usr/bin/env bash\nprintf "A1=%s\\nA2=%s\\nIN=" "$1" "$2"\ncat\n', 'utf8')
    const scriptRes = await tool.execute({
      script_path: script,
      args: ['$$', '${HOME}'],
      stdin: payload,
      workdir: root,
    })
    assert.equal(scriptRes.status, 'completed', JSON.stringify(scriptRes))
    const expectedA2 = process.platform === 'win32' ? '$HOME' : '${HOME}'
    assert.equal(scriptRes.stdout.text, `A1=$$\nA2=${expectedA2}\nIN=${payload}`)

    const emptyStdin = await tool.execute({ command: 'wc -c', stdin: '', workdir: root })
    assert.equal(emptyStdin.status, 'completed')
    assert.equal(emptyStdin.stdout.text.trim(), '0')
  }))
})

await test('shellFileWork ignores null/stdio device redirects without weakening real file detection', () => {
  assert.equal(shellFileWork('node check.js > /dev/null'), false)
  assert.equal(shellFileWork('node check.js 2>/dev/null'), false)
  assert.equal(shellFileWork('node check.js 2>&1'), false)
  assert.equal(shellFileWork('node check.js 2>&1 > /dev/null'), false)
  assert.equal(shellFileWork('node check.js < /dev/null'), false)
  assert.equal(shellFileWork('node check.js > NUL'), false)

  assert.equal(shellFileWork('node check.js > out.txt'), true)
  assert.equal(shellFileWork('node check.js >> out.txt'), true)
  assert.equal(shellFileWork('cat a.txt'), true)
  assert.equal(shellFileWork('node check.js > /dev/null && cat a.txt'), true)
})

report('shells-bash-args-stdin')
