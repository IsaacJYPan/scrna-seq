#!/usr/bin/env python3
"""Run a command that can write only inside the given folders.

    confine.py --write DIR [--write DIR ...] -- COMMAND [ARGS...]
    confine.py --probe DIR

Free-form R written by an agent runs under this launcher on compute runners
and on HPC nodes. It uses Linux Landlock (kernel 5.13 or later; no root, no
build step): before the command starts, this process restricts itself so that
creating, changing, renaming or deleting any file is refused by the kernel
everywhere except beneath the --write folders. Reading stays allowed. The
restriction is inherited by every child process (system(), packages, compiled
code) and cannot be lifted, so it holds for the whole job, whatever the script
does. Where the kernel supports it, outbound and listening TCP are refused
too, and signals to processes outside the job are blocked.

Exit status 78 means confinement is not available here; callers must then
refuse to run the command rather than run it unconfined. --probe checks, in a
child process, that a write inside DIR succeeds and a write next to DIR is
refused, and prints the Landlock ABI as JSON.
"""

import ctypes
import json
import os
import sys

UNAVAILABLE = 78

SYS_CREATE_RULESET = 444
SYS_ADD_RULE = 445
SYS_RESTRICT_SELF = 446
CREATE_RULESET_VERSION = 1
RULE_PATH_BENEATH = 1
PR_SET_NO_NEW_PRIVS = 38

WRITE_FILE = 1 << 1
REMOVE_DIR = 1 << 4
REMOVE_FILE = 1 << 5
MAKE_CHAR = 1 << 6
MAKE_DIR = 1 << 7
MAKE_REG = 1 << 8
MAKE_SOCK = 1 << 9
MAKE_FIFO = 1 << 10
MAKE_BLOCK = 1 << 11
MAKE_SYM = 1 << 12
REFER = 1 << 13      # ABI 2
TRUNCATE = 1 << 14   # ABI 3
NET_BIND_TCP = 1 << 0     # ABI 4
NET_CONNECT_TCP = 1 << 1  # ABI 4
SCOPE_ABSTRACT_UNIX_SOCKET = 1 << 0  # ABI 6
SCOPE_SIGNAL = 1 << 1                # ABI 6

# Files where writing is harmless and that R and its tools open for writing.
WRITABLE_DEVICES = ['/dev/null', '/dev/zero', '/dev/full', '/dev/tty']


class RulesetAttr(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64),
                ('handled_access_net', ctypes.c_uint64),
                ('scoped', ctypes.c_uint64)]


class PathBeneathAttr(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access', ctypes.c_uint64),
                ('parent_fd', ctypes.c_int32)]


libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long


class Unavailable(Exception):
    pass


def abi_version():
    version = libc.syscall(SYS_CREATE_RULESET, None, ctypes.c_size_t(0), ctypes.c_uint32(CREATE_RULESET_VERSION))
    if version < 1:
        raise Unavailable('Landlock is not available in this kernel (needs Linux 5.13+ with Landlock enabled).')
    return int(version)


def restrict(write_dirs):
    abi = abi_version()
    write = (WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG
             | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM)
    file_write = WRITE_FILE
    if abi >= 2:
        write |= REFER
    if abi >= 3:
        write |= TRUNCATE
        file_write |= TRUNCATE
    attr = RulesetAttr(handled_access_fs=write,
                       handled_access_net=(NET_BIND_TCP | NET_CONNECT_TCP) if abi >= 4 else 0,
                       scoped=(SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL) if abi >= 6 else 0)
    size = ctypes.sizeof(RulesetAttr) if abi >= 6 else (16 if abi >= 4 else 8)
    ruleset = libc.syscall(SYS_CREATE_RULESET, ctypes.byref(attr), ctypes.c_size_t(size), ctypes.c_uint32(0))
    if ruleset < 0:
        raise Unavailable('Could not create a Landlock ruleset (%s).' % os.strerror(ctypes.get_errno()))
    try:
        def allow(target, access):
            fd = os.open(target, os.O_PATH | os.O_CLOEXEC)
            try:
                rule = PathBeneathAttr(allowed_access=access, parent_fd=fd)
                if libc.syscall(SYS_ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(RULE_PATH_BENEATH),
                                ctypes.byref(rule), ctypes.c_uint32(0)) != 0:
                    raise Unavailable('Could not allow writes in %s (%s).' % (target, os.strerror(ctypes.get_errno())))
            finally:
                os.close(fd)

        for directory in write_dirs:
            if not os.path.isdir(directory):
                raise SystemExit('confine: %s is not a folder' % directory)
            allow(directory, write)
        for device in WRITABLE_DEVICES:
            if os.path.exists(device):
                try:
                    allow(device, file_write)
                except (OSError, Unavailable):
                    pass
        if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
            raise Unavailable('Could not set no_new_privs (%s).' % os.strerror(ctypes.get_errno()))
        if libc.syscall(SYS_RESTRICT_SELF, ctypes.c_int(ruleset), ctypes.c_uint32(0)) != 0:
            raise Unavailable('Could not apply the Landlock ruleset (%s).' % os.strerror(ctypes.get_errno()))
    finally:
        os.close(ruleset)
    return abi


def probe(directory):
    """Check in a child process that confinement really holds here."""
    inside = os.path.join(directory, '.confine-probe-inside')
    outside = os.path.join(os.path.dirname(os.path.abspath(directory)), '.confine-probe-outside-%d' % os.getpid())
    try:
        abi = abi_version()
    except Unavailable as error:
        print(json.dumps({'confined': False, 'reason': str(error)}))
        return UNAVAILABLE
    pid = os.fork()
    if pid == 0:
        code = 0
        try:
            restrict([directory])
            with open(inside, 'w') as handle:
                handle.write('ok')
            try:
                with open(outside, 'w') as handle:
                    handle.write('escaped')
                code = 2
            except PermissionError:
                pass
        except Unavailable:
            code = 3
        except Exception:  # noqa: BLE001 - any failure means "not confined"
            code = 4
        os._exit(code)
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else status >> 8
    for leftover in (inside, outside):
        try:
            os.unlink(leftover)
        except OSError:
            pass
    reasons = {2: 'A write outside the folder was not refused.', 3: 'Landlock could not be applied.',
               4: 'The confinement self-test failed.'}
    if code != 0:
        print(json.dumps({'confined': False, 'abi': abi, 'reason': reasons.get(code, 'The confinement self-test failed.')}))
        return UNAVAILABLE
    print(json.dumps({'confined': True, 'abi': abi, 'network': abi >= 4, 'signals': abi >= 6}))
    return 0


def main(argv):
    if len(argv) == 2 and argv[0] == '--probe':
        return probe(argv[1])
    write_dirs = []
    rest = list(argv)
    while rest and rest[0] != '--':
        if rest[0] == '--write' and len(rest) > 1:
            write_dirs.append(os.path.abspath(rest[1]))
            rest = rest[2:]
        else:
            sys.stderr.write(__doc__)
            return 64
    command = rest[1:]
    if not write_dirs or not command:
        sys.stderr.write(__doc__)
        return 64
    try:
        restrict(write_dirs)
    except Unavailable as error:
        sys.stderr.write('confine: %s Refusing to run unconfined.\n' % error)
        return UNAVAILABLE
    try:
        os.execvp(command[0], command)
    except OSError as error:
        sys.stderr.write('confine: could not start %s (%s)\n' % (command[0], error.strerror))
        return 127


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
