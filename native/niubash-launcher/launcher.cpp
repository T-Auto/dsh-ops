// Minimal Windows x64 argv0 entry for the frozen Niubash winuxcmd.
//
// Build contract: bin/build-niubash-launcher.mjs compiles this file with MSVC /O1 /GS /guard:cf
// /sdl /MT and links it with /Brepro as a console executable. The build passes no installation
// directory or winuxcmd path: the entry is one relocatable byte sequence. No runtime argument
// selects the target either. The build also supplies no _WIN32_WINNT or SDK-target define: this
// source owns the Windows 10 SDK target, and a lower target or a missing Job list declaration is
// rejected at compile time by the target guard below.
//
// Target resolution:
// - GetModuleFileNameW(nullptr, ...) returns this image's actual full path. It does not depend on
//   argv[0], the current directory, PATH or an environment variable. The final component is
//   replaced with the fixed sibling name winuxcmd.exe (the same directory, not a search). The same
//   bytes therefore work after a rename or move in another user's offline installation tree and in
//   the light directory used by the offline comparison tool, as long as winuxcmd.exe sits next to
//   them. There is deliberately no baked build-machine path.
// - lpApplicationName is that resolved absolute sibling. CreateProcessW never searches PATH or the
//   current directory for it.
// - lpCommandLine is the original UTF-16 command line copied byte-for-byte into writable heap
//   storage. CreateProcessW may modify its lpCommandLine buffer, so GetCommandLineW's buffer is
//   never passed directly. Keeping the caller's argv[0] is what makes a renamed launcher
//   (true.exe, cat.exe, ...) and a direct command-name invocation dispatch inside winuxcmd. There
//   is no shell, command reconstruction, quoting or escaping.
// - Environment, current directory and the three standard streams are inherited unchanged.
//
// Lifecycle:
// - No CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS, CREATE_NO_WINDOW, CREATE_BREAKAWAY_FROM_JOB or
//   shell. The child stays in the caller's Job and console process group. The launcher waits
//   without a timeout and returns the child's exact exit code.
// - To avoid an orphan when a host cancels by terminating only this launcher, the launcher creates
//   a private kill-on-close Job before starting the child and arms KILL_ON_JOB_CLOSE before
//   CreateProcessW. The private Job handle is passed in PROC_THREAD_ATTRIBUTE_JOB_LIST, so
//   CreateProcessW assigns the new child to that Job atomically as part of creation; the child
//   never runs between process creation and Job assignment, and there is no create-then-assign
//   fallback. A Windows version or Job policy that rejects the Job list attribute fails closed
//   before creating any child at all, never falling back to an unprotected child.
// - The child remains in the caller's Job: on Windows 8+ jobs nest and the caller's limits stay
//   authoritative; this does not break away. Nested Jobs are unavailable before Windows 8.
//   Nested-Job runtime support is a separate fact from the SDK declaration of
//   PROC_THREAD_ATTRIBUTE_JOB_LIST and from runtime acceptance of that creation attribute: this
//   candidate targets a modern Windows 10 SDK with _WIN32_WINNT 0x0A00 and does not claim
//   Windows 8 availability. A source compiled without the attribute declaration fails at compile
//   time (see the target guard below); an older system or a host Job policy that rejects nested
//   Jobs fails closed before creation instead of running without the cleanup guarantee. A host
//   that terminates the containing Job kills the child through that Job as well.
// - Ctrl+C and Ctrl+Break are broadcast by Windows to the whole console process group. This
//   launcher's handler returns TRUE for those two events so the launcher remains alive to reap the
//   child, while the child still receives the event unchanged in the same group. Closing the
//   console/logoff/shutdown keeps the default handler.
// - Pipe EOF is preserved by passing the standard handles directly: no pump reads or writes them.
//   Inheritable duplicates are used only for the creation call and are closed immediately after
//   CreateProcessW; a PROC_THREAD_ATTRIBUTE_HANDLE_LIST restricts inheritance to those handles so
//   unrelated inheritable handles are not leaked to the child.
// - Timeout cancellation remains the host's choice. Terminating this launcher (or its containing
//   Job) closes the private Job and kills the child and descendants; the launcher has no timeout of
//   its own. Do not replace this guarantee with TerminateProcess on only the child. On a normal
//   direct-child exit, the launcher disarms kill-on-close before closing the private Job so an
//   intentionally background descendant is not treated as a cancellation orphan. Setup failure or
//   any abnormal launcher exit leaves the limit armed and kills the whole Job.
//
// Self-start guard:
// - The launcher refuses to start if the resolved sibling is the same file as this executable,
//   either by name (a launcher installed as winuxcmd.exe) or by volume/file identity (a hardlink).
//   This prevents recursive self-start. The running launcher is one invocation only; there is no
//   retry or recursive invocation on failure.
//
// The launcher never writes files or registry entries at run time; diagnostics go only to stderr.
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
// Target guard:
// - The candidate is built against a modern Windows 10 SDK with _WIN32_WINNT 0x0A00. The build
//   command defines neither _WIN32_WINNT nor an SDK target (checked by the static Job contract),
//   so this source owns the target here instead of inheriting a default. A lower externally
//   supplied target, an SDK older than NTDDI_WIN10, or a missing PROC_THREAD_ATTRIBUTE_JOB_LIST
//   declaration fails at compile time with an explicit #error rather than silently compiling a
//   launcher without the atomic Job binding. Nested Jobs since Windows 8 are a runtime property
//   and do not by themselves establish the SDK declaration or the runtime acceptance of the
//   creation-time Job list attribute. No local SDK header evidence is consulted by this source's
//   static contract, so the declaration itself is verified only by the compiler; no Windows 8
//   availability is claimed.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#elif _WIN32_WINNT < 0x0A00
#error "niubash launcher requires _WIN32_WINNT 0x0A00 (Windows 10) or later"
#endif
#include <sdkddkver.h>
#if !defined(NTDDI_WIN10)
#error "niubash launcher requires a modern Windows 10 SDK (NTDDI_WIN10)"
#endif
#if defined(NTDDI_VERSION) && NTDDI_VERSION < NTDDI_WIN10
#error "niubash launcher requires NTDDI_VERSION for Windows 10 or later"
#endif
#include <windows.h>
#if !defined(PROC_THREAD_ATTRIBUTE_JOB_LIST)
#error "niubash launcher requires the Windows 10 SDK declaration of PROC_THREAD_ATTRIBUTE_JOB_LIST"
#endif

namespace {

constexpr wchar_t kWinuxcmdName[] = L"winuxcmd.exe";
constexpr DWORD kPathCapacity = 32768;
constexpr DWORD kExitLauncherFailure = 126;
constexpr DWORD kExitTargetUnavailable = 127;

/** Write UTF-16 diagnostics to a console with WriteConsoleW, or as UTF-8 when redirected. */
void WriteText(HANDLE stream, const wchar_t* text) noexcept {
    if (stream == nullptr || stream == INVALID_HANDLE_VALUE || text == nullptr) return;
    const int length = lstrlenW(text);
    if (length <= 0) return;
    DWORD consoleMode = 0;
    if (GetConsoleMode(stream, &consoleMode) != 0) {
        DWORD written = 0;
        WriteConsoleW(stream, text, static_cast<DWORD>(length), &written, nullptr);
        return;
    }
    const int required = WideCharToMultiByte(CP_UTF8, 0, text, length, nullptr, 0, nullptr, nullptr);
    if (required <= 0) return;
    char* utf8 = static_cast<char*>(HeapAlloc(GetProcessHeap(), 0, static_cast<SIZE_T>(required)));
    if (utf8 == nullptr) return;
    if (WideCharToMultiByte(CP_UTF8, 0, text, length, utf8, required, nullptr, nullptr) == required) {
        DWORD written = 0;
        WriteFile(stream, utf8, static_cast<DWORD>(required), &written, nullptr);
    }
    HeapFree(GetProcessHeap(), 0, utf8);
}

void ReportMessage(const wchar_t* text) noexcept {
    WriteText(GetStdHandle(STD_ERROR_HANDLE), text);
}

void ReportFailure(const wchar_t* operation, DWORD error, const wchar_t* path) noexcept {
    const HANDLE stream = GetStdHandle(STD_ERROR_HANDLE);
    wchar_t digits[11] = {};
    int count = 0;
    DWORD value = error;
    do {
        digits[count++] = static_cast<wchar_t>(L'0' + (value % 10));
        value /= 10;
    } while (value != 0 && count < 10);
    for (int left = 0, right = count - 1; left < right; ++left, --right) {
        const wchar_t swap = digits[left];
        digits[left] = digits[right];
        digits[right] = swap;
    }
    digits[count] = L'\0';
    WriteText(stream, L"niubash launcher: ");
    WriteText(stream, operation);
    WriteText(stream, L" failed");
    if (path != nullptr) {
        WriteText(stream, L" for ");
        WriteText(stream, path);
    }
    WriteText(stream, L" (Windows error ");
    WriteText(stream, digits);
    WriteText(stream, L").\r\n");
}

void ReportSelfTarget(const wchar_t* selfPath, const wchar_t* targetPath) noexcept {
    const HANDLE stream = GetStdHandle(STD_ERROR_HANDLE);
    WriteText(stream, L"niubash launcher: refusing recursive self-start: ");
    WriteText(stream, selfPath);
    WriteText(stream, L" and ");
    WriteText(stream, targetPath);
    WriteText(stream, L" are the same file.\r\n");
}

bool IsFullyQualifiedPath(const wchar_t* path) noexcept {
    if (path == nullptr) return false;
    const bool drive = ((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z'))
        && path[1] == L':' && (path[2] == L'\\' || path[2] == L'/');
    return drive || (path[0] == L'\\' && path[1] == L'\\');
}

/** Index just after the final separator; paths are already absolute. */
SIZE_T FileNameStart(const wchar_t* path, SIZE_T length) noexcept {
    SIZE_T index = length;
    while (index > 0) {
        const wchar_t current = path[index - 1];
        if (current == L'\\' || current == L'/') break;
        --index;
    }
    return index;
}

/** Replace only the final path component with winuxcmd.exe; never resolve through PATH or CWD. */
bool BuildSiblingTarget(const wchar_t* selfPath, SIZE_T selfLength, wchar_t* target, SIZE_T capacity) noexcept {
    const SIZE_T prefix = FileNameStart(selfPath, selfLength);
    const SIZE_T nameLength = sizeof(kWinuxcmdName) / sizeof(kWinuxcmdName[0]) - 1;
    if (prefix == 0 || prefix + nameLength >= capacity) return false;
    for (SIZE_T index = 0; index < prefix; ++index) target[index] = selfPath[index];
    for (SIZE_T index = 0; index < nameLength; ++index) target[prefix + index] = kWinuxcmdName[index];
    target[prefix + nameLength] = L'\0';
    return IsFullyQualifiedPath(target);
}

bool EqualsName(const wchar_t* first, const wchar_t* second) noexcept {
    while (*first != L'\0' && *second != L'\0') {
        wchar_t left = *first;
        wchar_t right = *second;
        if (left >= L'A' && left <= L'Z') left = static_cast<wchar_t>(left - L'A' + L'a');
        if (right >= L'A' && right <= L'Z') right = static_cast<wchar_t>(right - L'A' + L'a');
        if (left != right) return false;
        ++first;
        ++second;
    }
    return *first == L'\0' && *second == L'\0';
}

bool ReadFileIdentity(const wchar_t* path, BY_HANDLE_FILE_INFORMATION* information) noexcept {
    const HANDLE file = CreateFileW(path, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    const BOOL read = GetFileInformationByHandle(file, information);
    CloseHandle(file);
    return read != FALSE;
}

bool IsSameFile(const wchar_t* first, const wchar_t* second) noexcept {
    BY_HANDLE_FILE_INFORMATION firstInformation{};
    BY_HANDLE_FILE_INFORMATION secondInformation{};
    if (!ReadFileIdentity(first, &firstInformation) || !ReadFileIdentity(second, &secondInformation)) return false;
    return firstInformation.dwVolumeSerialNumber == secondInformation.dwVolumeSerialNumber
        && firstInformation.nFileIndexHigh == secondInformation.nFileIndexHigh
        && firstInformation.nFileIndexLow == secondInformation.nFileIndexLow;
}

bool IsSelfTarget(const wchar_t* selfPath, const wchar_t* targetPath) noexcept {
    const SIZE_T selfLength = static_cast<SIZE_T>(lstrlenW(selfPath));
    const SIZE_T targetLength = static_cast<SIZE_T>(lstrlenW(targetPath));
    const wchar_t* selfName = selfPath + FileNameStart(selfPath, selfLength);
    const wchar_t* targetName = targetPath + FileNameStart(targetPath, targetLength);
    if (EqualsName(selfName, targetName)) return true;
    return IsSameFile(selfPath, targetPath);
}

BOOL WINAPI KeepLauncherAlive(DWORD controlEvent) {
    return (controlEvent == CTRL_C_EVENT || controlEvent == CTRL_BREAK_EVENT) ? TRUE : FALSE;
}

DWORD RunLauncher() noexcept {
    wchar_t selfPath[kPathCapacity] = {};
    const DWORD selfLengthValue = GetModuleFileNameW(nullptr, selfPath, kPathCapacity);
    if (selfLengthValue == 0 || selfLengthValue >= kPathCapacity) {
        ReportMessage(L"niubash launcher: GetModuleFileNameW failed\r\n");
        return kExitLauncherFailure;
    }
    const SIZE_T selfLength = static_cast<SIZE_T>(selfLengthValue);
    if (!IsFullyQualifiedPath(selfPath)) {
        ReportMessage(L"niubash launcher: own module path is not absolute\r\n");
        return kExitLauncherFailure;
    }
    wchar_t targetPath[kPathCapacity] = {};
    if (!BuildSiblingTarget(selfPath, selfLength, targetPath, kPathCapacity)) {
        ReportFailure(L"BuildSiblingTarget", ERROR_BUFFER_OVERFLOW, nullptr);
        return kExitLauncherFailure;
    }
    if (IsSelfTarget(selfPath, targetPath)) {
        ReportSelfTarget(selfPath, targetPath);
        return kExitLauncherFailure;
    }

    const wchar_t* originalCommandLine = GetCommandLineW();
    if (originalCommandLine == nullptr || originalCommandLine[0] == L'\0') {
        ReportMessage(L"niubash launcher: GetCommandLineW returned an empty command line\r\n");
        return kExitLauncherFailure;
    }
    const SIZE_T commandLength = static_cast<SIZE_T>(lstrlenW(originalCommandLine));
    const SIZE_T commandBytes = (commandLength + 1) * sizeof(wchar_t);
    wchar_t* commandLine = static_cast<wchar_t*>(HeapAlloc(GetProcessHeap(), 0, commandBytes));
    if (commandLine == nullptr) {
        ReportMessage(L"niubash launcher: out of memory copying the command line\r\n");
        return kExitLauncherFailure;
    }
    CopyMemory(commandLine, originalCommandLine, commandBytes);

    HANDLE stdHandles[3] = {nullptr, nullptr, nullptr};
    HANDLE inheritedHandles[3] = {nullptr, nullptr, nullptr};
    DWORD inheritedCount = 0;
    STARTUPINFOEXW startup{};
    LPPROC_THREAD_ATTRIBUTE_LIST attributeList = nullptr;
    bool attributeListInitialized = false;
    HANDLE job = nullptr;
    PROCESS_INFORMATION process{};
    DWORD launchError = ERROR_SUCCESS;
    const wchar_t* failedOperation = nullptr;
    bool operationNamesPath = false;

    const DWORD standardIds[3] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
    for (int index = 0; index < 3; ++index) {
        const HANDLE source = GetStdHandle(standardIds[index]);
        if (source == nullptr || source == INVALID_HANDLE_VALUE) continue;
        HANDLE duplicate = nullptr;
        if (!DuplicateHandle(GetCurrentProcess(), source, GetCurrentProcess(), &duplicate, 0, TRUE, DUPLICATE_SAME_ACCESS)) {
            launchError = GetLastError();
            failedOperation = L"DuplicateHandle";
            goto cleanup;
        }
        stdHandles[index] = duplicate;
        inheritedHandles[inheritedCount++] = duplicate;
    }
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = stdHandles[0];
    startup.StartupInfo.hStdOutput = stdHandles[1];
    startup.StartupInfo.hStdError = stdHandles[2];

    // Arm kill-on-close before the child exists, then pass the Job handle in the creation
    // attribute list: CreateProcessW assigns the new child to the private Job atomically, so no
    // child ever runs between creation and Job assignment. A Windows version or Job policy that
    // rejects the attribute fails closed before any child is created; there is no fallback that
    // binds after creation.
    job = CreateJobObjectW(nullptr, nullptr);
    if (job == nullptr) {
        launchError = GetLastError();
        failedOperation = L"CreateJobObjectW";
        goto cleanup;
    }
    {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jobLimits{};
        jobLimits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jobLimits,
                static_cast<DWORD>(sizeof(jobLimits)))) {
            launchError = GetLastError();
            failedOperation = L"SetInformationJobObject";
            goto cleanup;
        }
    }
    {
        // The Job list attribute is always present, so even a zero-standard-handle launch uses an
        // extended startup info and an attribute list. The handle list is added only when there
        // are duplicated standard handles to inherit; both attributes live in the same list.
        const DWORD attributeCount = inheritedCount > 0 ? 2 : 1;
        SIZE_T attributeListBytes = 0;
        InitializeProcThreadAttributeList(nullptr, attributeCount, 0, &attributeListBytes);
        if (attributeListBytes == 0) {
            launchError = GetLastError();
            if (launchError == ERROR_SUCCESS) launchError = ERROR_NOT_SUPPORTED;
            failedOperation = L"InitializeProcThreadAttributeList";
            goto cleanup;
        }
        attributeList = static_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(HeapAlloc(GetProcessHeap(), 0, attributeListBytes));
        if (attributeList == nullptr) {
            launchError = ERROR_NOT_ENOUGH_MEMORY;
            failedOperation = L"HeapAlloc(attribute list)";
            goto cleanup;
        }
        if (!InitializeProcThreadAttributeList(attributeList, attributeCount, 0, &attributeListBytes)) {
            launchError = GetLastError();
            failedOperation = L"InitializeProcThreadAttributeList";
            goto cleanup;
        }
        attributeListInitialized = true;
        if (inheritedCount > 0 && !UpdateProcThreadAttribute(attributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                inheritedHandles, static_cast<SIZE_T>(inheritedCount) * sizeof(HANDLE), nullptr, nullptr)) {
            launchError = GetLastError();
            failedOperation = L"UpdateProcThreadAttribute(HANDLE_LIST)";
            goto cleanup;
        }
        if (!UpdateProcThreadAttribute(attributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                &job, sizeof(job), nullptr, nullptr)) {
            launchError = GetLastError();
            failedOperation = L"UpdateProcThreadAttribute(JOB_LIST)";
            goto cleanup;
        }
        startup.lpAttributeList = attributeList;
        startup.StartupInfo.cb = static_cast<DWORD>(sizeof(startup));
    }
    {
        DWORD creationFlags = CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT;
        const BOOL inheritHandles = inheritedCount > 0 ? TRUE : FALSE;
        if (!CreateProcessW(targetPath, commandLine, nullptr, nullptr, inheritHandles, creationFlags,
                nullptr, nullptr, &startup.StartupInfo, &process)) {
            launchError = GetLastError();
            failedOperation = L"CreateProcessW";
            operationNamesPath = true;
            goto cleanup;
        }
    }

cleanup:
    for (int index = 0; index < 3; ++index) {
        if (stdHandles[index] != nullptr) CloseHandle(stdHandles[index]);
    }
    if (attributeListInitialized) DeleteProcThreadAttributeList(attributeList);
    if (attributeList != nullptr) HeapFree(GetProcessHeap(), 0, attributeList);
    HeapFree(GetProcessHeap(), 0, commandLine);
    if (launchError != ERROR_SUCCESS) {
        if (process.hProcess != nullptr) {
            if (TerminateProcess(process.hProcess, kExitLauncherFailure) != FALSE) {
                WaitForSingleObject(process.hProcess, INFINITE);
            }
            if (process.hThread != nullptr) CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
        }
        if (job != nullptr) CloseHandle(job);
        ReportFailure(failedOperation != nullptr ? failedOperation : L"CreateProcessW", launchError,
            operationNamesPath ? targetPath : nullptr);
        if (operationNamesPath && (launchError == ERROR_FILE_NOT_FOUND || launchError == ERROR_PATH_NOT_FOUND)) {
            return kExitTargetUnavailable;
        }
        return kExitLauncherFailure;
    }
    if (process.hThread != nullptr) CloseHandle(process.hThread);
    const DWORD waitResult = WaitForSingleObject(process.hProcess, INFINITE);
    if (waitResult != WAIT_OBJECT_0) {
        const DWORD waitError = GetLastError();
        ReportFailure(L"WaitForSingleObject", waitError, nullptr);
        CloseHandle(process.hProcess);
        if (job != nullptr) CloseHandle(job);
        return kExitLauncherFailure;
    }
    DWORD childExitCode = 0;
    if (!GetExitCodeProcess(process.hProcess, &childExitCode)) {
        const DWORD exitError = GetLastError();
        ReportFailure(L"GetExitCodeProcess", exitError, nullptr);
        CloseHandle(process.hProcess);
        if (job != nullptr) CloseHandle(job);
        return kExitLauncherFailure;
    }
    // The immediate child has finished normally. Keep intentionally background descendants alive:
    // disarm kill-on-close before closing the private Job; cancellation paths keep it armed.
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION normalLimits{};
    normalLimits.BasicLimitInformation.LimitFlags = 0;
    if (job != nullptr) {
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &normalLimits,
                static_cast<DWORD>(sizeof(normalLimits)))) {
            const DWORD disarmError = GetLastError();
            ReportFailure(L"SetInformationJobObject(disarm)", disarmError, nullptr);
            CloseHandle(process.hProcess);
            CloseHandle(job);
            return kExitLauncherFailure;
        }
        CloseHandle(job);
    }
    CloseHandle(process.hProcess);
    return childExitCode;
}

} // namespace

int wmain() {
    (void)SetConsoleCtrlHandler(KeepLauncherAlive, TRUE);
    return static_cast<int>(RunLauncher());
}
