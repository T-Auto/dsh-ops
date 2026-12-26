/** Command family the frozen Niubash winuxcmd actually implements (#966, #973).
 *
 * Two measured sources: upstream's activate-winuxcmd.sh and the applet list the
 * frozen payload advertises through `winuxcmd wpm links list` (172 applets,
 * including env). The five external utility faces non-shell callers need that the
 * advertised list omits (`[`, `false`, `kill`, `test`, `true`) are added on top,
 * for 177 declared faces. env is not among them: it is advertised and ships with
 * the payload as `winuxcmd/usr/bin/env.exe`, so it is never generated. The list
 * leaves out the applets the multi-call binary answers with "command not found"
 * (measured: jq, link): a generated argv0 stub for those would only shadow the
 * system command with an entry that cannot run it. bash/sh keep their original
 * Niubash shims.
 *
 * The list must stay in step with the binary in both directions: an omitted
 * applet is simply missing from the prepared PATH (#973), while a face the
 * binary no longer implements keeps shadowing a system command (#966).
 */
export const NIUBASH_FACES: readonly string[] = Object.freeze([
  'arch', 'b2sum', 'base32', 'base64', 'basename', 'basenc', 'cal', 'cat', 'chattr', 'chcon',
  'chgrp', 'chmod', 'chown', 'chroot', 'cksum', 'clear', 'cmp', 'col', 'column', 'comm',
  'cp', 'cpio', 'csplit', 'cut', 'cygpath', 'd2u', 'date', 'dd', 'df', 'diff',
  'diff3', 'dirname', 'dir', 'dircolors', 'dos2unix', 'du', 'echo', 'env', 'egrep', 'envsubst',
  'expand', 'expr', 'factor', 'false', 'fgrep', 'file', 'find', 'fmt', 'fold', 'free',
  'getconf', 'getfacl', 'getopt', 'grep', 'groups', 'head', 'hexdump', 'hmac256', 'hostid', 'hostname',
  'id', 'infocmp', 'install', 'join', 'kill', 'killall', 'ldd', 'less', 'ln', 'locale',
  'locate', 'logger', 'logname', 'look', 'ls', 'lsattr', 'lsof', 'man', 'md5sum', 'mkdir',
  'mkfifo', 'mkgroup', 'mknod', 'mkpasswd', 'mktemp', 'more', 'mpicalc', 'mv', 'namei', 'nice',
  'nl', 'nohup', 'nproc', 'numfmt', 'od', 'paste', 'patch', 'pathchk', 'pgrep', 'pidof',
  'pinky', 'pkill', 'pldd', 'pr', 'printenv', 'printf', 'ps', 'ptx', 'pwd', 'readlink',
  'realpath', 'regtool', 'renice', 'reset', 'rev', 'rm', 'rmdir', 'runcon', 'sdiff', 'sed',
  'seq', 'sha1sum', 'sha224sum', 'sha256sum', 'sha384sum', 'sha512sum', 'shred', 'shuf', 'sleep', 'sort',
  'split', 'stat', 'stdbuf', 'strings', 'stty', 'sum', 'sync', 'tac', 'tail', 'tee',
  'test', '[', 'tic', 'timeout', 'toe', 'top', 'touch', 'tput', 'tr', 'tree',
  'true', 'truncate', 'tsort', 'tty', 'tzset', 'u2d', 'uname', 'unexpand', 'uniq', 'unix2dos',
  'unlink', 'updatedb', 'uptime', 'users', 'vdir', 'vmstat', 'w', 'watch', 'wc', 'whereis',
  'which', 'who', 'whoami', 'wpm', 'xargs', 'xxd', 'yes'
])
/** The multi-call binary every face dispatches to. */
export const NIUBASH_WINUXCMD = 'winuxcmd/usr/bin/winuxcmd.exe'
/** Payload-relative path of one argv0 face. */
export const niubashFacePath = (face: string): string => `winuxcmd/usr/bin/${face}.exe`
