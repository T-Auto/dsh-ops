/** Static contract for the candidate Windows launcher's private Job binding: the Job must be armed
 * with kill-on-close before CreateProcessW and handed to CreateProcessW through
 * PROC_THREAD_ATTRIBUTE_JOB_LIST so assignment is atomic. These are source assertions only: no
 * launcher is compiled or executed here, so build, forced-kill, pipe and descendant behaviour
 * remain unverified by this suite. */
import fs from 'node:fs'
import path from 'node:path'
import { assert, test, report, PACKAGE_ROOT } from './lib/harness.mjs'

const source = fs.readFileSync(path.join(PACKAGE_ROOT, 'native/niubash-launcher/launcher.cpp'), 'utf8')
const codeOnly = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '')
const compact = codeOnly.replace(/\s+/gu, ' ')
const prose = source.replace(/\/\/\s?/gu, ' ').replace(/\s+/gu, ' ')
const buildScript = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin/build-niubash-launcher.mjs'), 'utf8')
const buildHelper = fs.readFileSync(path.join(PACKAGE_ROOT, 'bin/lib/niubash-launcher-build.mjs'), 'utf8')

function at(haystack, needle) {
  const index = haystack.indexOf(needle)
  assert.ok(index >= 0, `expected source to contain: ${needle}`)
  return index
}

/** Innermost brace block around an index, its nesting depth (1 = RunLauncher body) and header. */
function enclosingBlock(text, index) {
  const stack = []
  for (let cursor = 0; cursor < index; ++cursor) {
    if (text[cursor] === '{') stack.push(cursor)
    else if (text[cursor] === '}') stack.pop()
  }
  assert.ok(stack.length > 0, 'expected an enclosing block')
  const open = stack[stack.length - 1]
  let depth = 0
  let close = -1
  for (let cursor = open; cursor < text.length; ++cursor) {
    if (text[cursor] === '{') ++depth
    else if (text[cursor] === '}') {
      --depth
      if (depth === 0) {
        close = cursor
        break
      }
    }
  }
  assert.ok(close > open, 'expected a matching closing brace')
  return { open, close, depth: stack.length, header: text.slice(0, open).trimEnd() }
}

const runStart = at(compact, 'DWORD RunLauncher()')
const run = compact.slice(runStart, at(compact, 'int wmain()'))

await test('CreateProcessW binds the child to the armed private Job through the Job list attribute', () => {
  const jobIndex = at(run, 'job = CreateJobObjectW(nullptr, nullptr);')
  const armedIndex = at(run, 'jobLimits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;')
  const handleListIndex = at(run, 'PROC_THREAD_ATTRIBUTE_HANDLE_LIST')
  const jobListIndex = at(run, 'PROC_THREAD_ATTRIBUTE_JOB_LIST')
  const createIndex = at(run, 'CreateProcessW(targetPath, commandLine, nullptr, nullptr, inheritHandles, creationFlags, nullptr, nullptr, &startup.StartupInfo, &process)')
  assert.ok(armedIndex < jobListIndex, 'kill-on-close must be armed before the Job list attribute is set')
  assert.ok(jobListIndex < createIndex, 'the Job list attribute must be set before CreateProcessW')
  assert.ok(handleListIndex < jobListIndex, 'the handle list must share the attribute list used by creation')
  assert.ok(jobIndex < createIndex, 'the Job must exist before the child is created')
  assert.match(run, /UpdateProcThreadAttribute\(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof\(job\), nullptr, nullptr\)/u,
    'the Job list value must be one live HMANDLE-sized job handle')
  assert.match(run, /DWORD creationFlags = CREATE_UNICODE_ENVIRONMENT \| EXTENDED_STARTUPINFO_PRESENT;/u)
  for (const oldPath of ['AssignProcessToJobObject', 'CREATE_SUSPENDED', 'ResumeThread', 'CREATE_BREAKAWAY_FROM_JOB']) {
    assert.equal(run.includes(oldPath), false, `${oldPath} must not bind the child after creation`)
  }
})

await test('the Job list block is unconditional and the zero-handle and non-zero-handle paths are identical for Job binding', () => {
  const jobListIndex = at(run, 'if (!UpdateProcThreadAttribute(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST')
  const block = enclosingBlock(run, jobListIndex)
  // RunLauncher body is depth 1; this standalone block is depth 2. A branch such as
  // `if (inheritedCount > 0) {` would add a third brace level and fail this check.
  assert.equal(block.depth, 2, 'the Job list must be set unconditionally for zero and non-zero standard handles')
  assert.match(block.header, /\}$/u, 'the Job list block must be a standalone block, not a conditional branch')
  const text = run.slice(block.open, block.close + 1)
  assert.match(text, /const DWORD attributeCount = inheritedCount > 0 \? 2 : 1;/u,
    'the handle list is conditional but the Job list is always present')
  assert.equal(text.includes('if (inheritedCount > 0) {'), false, 'no whole-block branch may skip the Job list')
  assert.match(text, /if \(inheritedCount > 0 && !UpdateProcThreadAttribute\(attributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,/u,
    'only the handle list is conditioned on duplicated standard handles')
  assert.match(text, /if \(!UpdateProcThreadAttribute\(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof\(job\), nullptr, nullptr\)\)/u)
  assert.match(text, /startup\.lpAttributeList = attributeList;/u)
  assert.match(text, /startup\.StartupInfo\.cb = static_cast<DWORD>\(sizeof\(startup\)\);/u)
  assert.equal(run.includes('sizeof(startup.StartupInfo)'), false, 'the attribute list path must not fall back to a short STARTUPINFO')

  const createIndex = at(run, 'CreateProcessW(targetPath')
  const creation = enclosingBlock(run, createIndex)
  assert.equal(creation.depth, 2)
  assert.match(creation.header, /\}$/u, 'creation must not be nested under a standard-handle branch')
  const creationText = run.slice(creation.open, creation.close + 1)
  assert.match(creationText, /DWORD creationFlags = CREATE_UNICODE_ENVIRONMENT \| EXTENDED_STARTUPINFO_PRESENT;/u)
  assert.match(creationText, /const BOOL inheritHandles = inheritedCount > 0 \? TRUE : FALSE;/u)
})

await test('the attribute list and Job handle stay valid until CreateProcessW and are released afterwards', () => {
  const createIndex = at(compact, 'CreateProcessW(targetPath')
  const attributeAssignment = at(compact, 'startup.lpAttributeList = attributeList;')
  const deleteIndex = at(compact, 'DeleteProcThreadAttributeList(attributeList)')
  const freeIndex = at(compact, 'HeapFree(GetProcessHeap(), 0, attributeList)')
  const firstJobClose = at(compact, 'CloseHandle(job)')
  assert.ok(attributeAssignment < createIndex, 'the attribute list must be attached before creation')
  assert.ok(createIndex < deleteIndex, 'the attribute list must outlive CreateProcessW')
  assert.ok(deleteIndex < freeIndex, 'the attribute list must be deleted before its heap storage is freed')
  assert.ok(createIndex < firstJobClose, 'the Job handle must stay open through CreateProcessW')
  assert.match(compact, /if \(attributeListInitialized\) DeleteProcThreadAttributeList\(attributeList\);/u)
  assert.match(compact, /if \(attributeList != nullptr\) HeapFree\(GetProcessHeap\(\), 0, attributeList\);/u)
})

await test('the candidate targets a modern Windows 10 SDK and _WIN32_WINNT 0x0A00 before windows.h', () => {
  const targetDefault = at(source, '#define _WIN32_WINNT 0x0A00')
  const sdkInclude = at(source, '#include <sdkddkver.h>')
  const windowsInclude = at(source, '#include <windows.h>')
  assert.ok(targetDefault < sdkInclude, 'the _WIN32_WINNT target must be set before the SDK version header')
  assert.ok(sdkInclude < windowsInclude, 'the SDK target guard must run before windows.h declares Job APIs')
  assert.match(source, /#ifndef _WIN32_WINNT\s+#define _WIN32_WINNT 0x0A00\s+#elif _WIN32_WINNT < 0x0A00\s+#error "[^"]+"/u,
    'an undefined target defaults to Windows 10 and a lower target must fail clearly')
  assert.match(source, /#include <sdkddkver\.h>\s+#if !defined\(NTDDI_WIN10\)\s+#error "[^"]+"/u,
    'an SDK older than Windows 10 must fail clearly')
  assert.match(source, /#if defined\(NTDDI_VERSION\) && NTDDI_VERSION < NTDDI_WIN10\s+#error "[^"]+"/u,
    'a lowered NTDDI_VERSION must fail clearly')
  assert.match(source.slice(targetDefault), /#include <windows\.h>\s+#if !defined\(PROC_THREAD_ATTRIBUTE_JOB_LIST\)\s+#error "[^"]+"/u,
    'a missing Job list declaration must fail clearly after windows.h')
  assert.equal(source.includes('0x0602'), false, 'the old Windows 8 _WIN32_WINNT target must not remain')
  assert.equal(prose.includes('declared by the Windows 8 SDK'), false, 'the SDK declaration must not be attributed to Windows 8')
  assert.equal(prose.includes('supported only on Windows 8'), false, 'nested Jobs must not be equated with creation-time Job list support')
  assert.match(prose, /does not claim Windows 8 availability/u, 'the candidate must not claim Windows 8 availability')
  assert.match(prose, /Nested-Job runtime support is a separate fact from the SDK declaration/u,
    'the SDK declaration, runtime acceptance and nested-Job support must stay distinct')
  assert.match(prose, /from runtime acceptance of that creation attribute/u)
  assert.match(prose, /No local SDK header evidence is consulted/u,
    'the static contract must state that it consults no local header evidence')
})

await test('the Job list attribute uses the SDK macro and no hand-written numeric value', () => {
  assert.match(run, /UpdateProcThreadAttribute\(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof\(job\), nullptr, nullptr\)/u)
  // Count call sites, not the diagnostic strings that name the failed call.
  assert.equal((codeOnly.match(/!UpdateProcThreadAttribute\(/gu) ?? []).length, 2,
    'only the handle list and the Job list attributes are updated')
  const attributeNames = [...codeOnly.matchAll(/UpdateProcThreadAttribute\(attributeList, 0, ([^,]+),/gu)]
    .map(match => match[1])
  assert.deepEqual(attributeNames, ['PROC_THREAD_ATTRIBUTE_HANDLE_LIST', 'PROC_THREAD_ATTRIBUTE_JOB_LIST'],
    'attribute identifiers must come from the SDK, never a hand-written numeric value')
  assert.equal(/#define\s+PROC_THREAD_ATTRIBUTE_JOB_LIST/u.test(source), false,
    'the Job list attribute identifier must not be defined locally')
  assert.equal(/PROC_THREAD_ATTRIBUTE_JOB_LIST\s*=\s*0x/iu.test(source), false,
    'the Job list attribute identifier must not be assigned a numeric value')
})

await test('the offline build command neither lowers _WIN32_WINNT nor supplies a conflicting SDK target', () => {
  for (const [name, text] of [['bin/build-niubash-launcher.mjs', buildScript], ['bin/lib/niubash-launcher-build.mjs', buildHelper]]) {
    assert.equal(/_WIN32_WINNT|NTDDI_VERSION|NTDDI_WIN10|WINVER/u.test(text), false,
      `${name} must not define or lower the source target`)
    assert.equal(/0x0602/u.test(text), false, `${name} must not carry the old Windows 8 target`)
  }
})

await test('unsupported Job list attributes and setup failures fail closed without creating an unbound child', () => {
  assert.match(source, /PROC_THREAD_ATTRIBUTE_JOB_LIST/u)

  assert.equal((compact.match(/CreateProcessW\(/gu) ?? []).length, 1, 'there must be exactly one process creation path')
  assert.equal(compact.includes('CreateProcessA('), false, 'no ANSI process creation path')
  for (const fallback of ['AssignProcessToJobObject', 'CREATE_SUSPENDED', 'ResumeThread']) {
    assert.equal(compact.includes(fallback), false, `${fallback} must not provide a post-creation fallback`)
  }

  const updateIndex = at(compact, 'if (!UpdateProcThreadAttribute(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST')
  const createIndex = at(compact, 'CreateProcessW(targetPath')
  assert.ok(updateIndex < createIndex, 'the Job list update must occur before creation')
  const updateFailure = compact.slice(updateIndex, at(compact, 'startup.lpAttributeList = attributeList;'))
  assert.match(updateFailure, /launchError = GetLastError\(\);/u)
  assert.match(updateFailure, /failedOperation = L"UpdateProcThreadAttribute\(JOB_LIST\)";/u)
  assert.match(updateFailure, /goto cleanup;/u, 'a rejected Job list attribute must jump to the fail-closed cleanup')

  const createFailure = compact.slice(createIndex, at(compact, 'cleanup:'))
  assert.match(createFailure, /launchError = GetLastError\(\);/u)
  assert.match(createFailure, /failedOperation = L"CreateProcessW";/u)
  assert.match(createFailure, /operationNamesPath = true;/u)
  assert.match(createFailure, /goto cleanup;/u)

  const cleanupStart = at(compact, 'cleanup:')
  const cleanupFailure = compact.slice(cleanupStart, at(compact, 'ReportFailure(failedOperation'))
  assert.match(cleanupFailure, /if \(launchError != ERROR_SUCCESS\)/u)
  assert.match(cleanupFailure, /TerminateProcess\(process\.hProcess, kExitLauncherFailure\)/u,
    'a process that exists after a failed launch must be terminated, not left running')
  assert.match(cleanupFailure, /WaitForSingleObject\(process\.hProcess, INFINITE\)/u)
  assert.match(cleanupFailure, /if \(job != nullptr\) CloseHandle\(job\);/u,
    'the Job stays armed until its handle closes, killing any child that escaped a failed launch')

  const firstGoto = at(compact, 'goto cleanup;')
  for (const declaration of ['HANDLE job = nullptr;', 'PROCESS_INFORMATION process{};',
    'bool attributeListInitialized = false;', 'DWORD launchError = ERROR_SUCCESS;',
    'const wchar_t* failedOperation = nullptr;', 'bool operationNamesPath = false;']) {
    assert.ok(at(compact, declaration) < firstGoto, `${declaration} must be initialized before any goto cleanup`)
  }
})

await test('normal child exit disarms kill-on-close only after checking the return value', () => {
  const normalStart = at(compact, 'normalLimits.BasicLimitInformation.LimitFlags = 0;')
  const normalEnd = at(compact, 'return childExitCode;')
  const normal = compact.slice(normalStart, normalEnd)
  assert.match(normal, /if \(!SetInformationJobObject\(job, JobObjectExtendedLimitInformation, &normalLimits, static_cast<DWORD>\(sizeof\(normalLimits\)\)\)\)/u,
    'the disarm call must be checked, not ignored')
  assert.match(normal, /const DWORD disarmError = GetLastError\(\);/u)
  assert.match(normal, /ReportFailure\(L"SetInformationJobObject\(disarm\)", disarmError, nullptr\);/u)

  const disarmStart = at(normal, 'if (!SetInformationJobObject')
  const failureReturn = 'return kExitLauncherFailure;'
  const disarmFailure = normal.slice(disarmStart, at(normal, failureReturn) + failureReturn.length)
  assert.match(disarmFailure, /CloseHandle\(job\);/u, 'the still-armed Job must close to clean up descendants')
  assert.match(disarmFailure, /return kExitLauncherFailure;/u,
    'a failed disarm must not be reported as normal child completion')

  assert.equal((compact.match(/SetInformationJobObject\(job, /gu) ?? []).length, 2, 'only arm and disarm calls exist')
  assert.equal((compact.match(/if \(!SetInformationJobObject\(/gu) ?? []).length, 2, 'both Job limit calls are checked')
})

report('niubash-launcher-job')
