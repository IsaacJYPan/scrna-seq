#!/usr/bin/env python3
"""Run a command that can write only inside the given folders.

    confine.py --write DIR [--write DIR ...] [--confine-reads [--read DIR ...]]
               [--bind-port PORT] [--contained-ok] -- COMMAND [ARGS...]
    confine.py --probe DIR

Free-form R written by an agent runs under this launcher on compute runners
and on HPC nodes. It uses Linux Landlock (kernel 5.13 or later; no root, no
build step): before the command starts, this process restricts itself so that
creating, changing, renaming or deleting any file is refused by the kernel
everywhere except beneath the --write folders. With --confine-reads, reading
is limited too: to the system folders, the R installation and package
libraries the command's Rscript reports, PATH and LD_LIBRARY_PATH entries,
the --read folders and the --write folders. The user's home folder, other
projects and keys stay unreadable (only the R libraries inside it are
opened). Processes outside the job cannot be traced or have their /proc
entries read. The restriction is inherited by every child process (system(), packages, compiled
code) and cannot be lifted, so it holds for the whole job, whatever the script
does. Where the kernel supports it, outbound and listening TCP are refused
too, and signals to processes outside the job are blocked. --bind-port lets
a service (the runner's analysis R) listen on that one port; it still cannot
open outbound connections.

Exit status 78 means confinement is not available here; callers must then
refuse to run the command rather than run it unconfined. The one exception is
--contained-ok inside a container the app built (CAIRN_CONTAINED=1):
there the container's read-only mounts are the boundary, and the command runs
with a notice. --probe checks, in a child process, that a write inside DIR
succeeds, a write next to DIR is refused and a file next to DIR cannot be
read, and prints the Landlock ABI as JSON.
"""

import ctypes
import json
import os
import pwd
import shutil
import subprocess
import sys

UNAVAILABLE = 78

SYS_CREATE_RULESET = 444
SYS_ADD_RULE = 445
SYS_RESTRICT_SELF = 446
CREATE_RULESET_VERSION = 1
RULE_PATH_BENEATH = 1
PR_SET_NO_NEW_PRIVS = 38

EXECUTE = 1 << 0
WRITE_FILE = 1 << 1
READ_FILE = 1 << 2
READ_DIR = 1 << 3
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
# Folders any program needs to read and run (libraries, configuration,
# locales, certificates). /proc is safe: Landlock refuses access to processes
# outside the job.
SYSTEM_READS = ['/usr', '/lib', '/lib32', '/lib64', '/libx32', '/bin', '/sbin', '/etc', '/opt', '/proc', '/sys', '/dev']


class RulesetAttr(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64),
                ('handled_access_net', ctypes.c_uint64),
                ('scoped', ctypes.c_uint64)]


class NetPortAttr(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access', ctypes.c_uint64),
                ('port', ctypes.c_uint64)]


RULE_NET_PORT = 2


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


def original_home():
    home = os.environ.get('CAIRN_ORIGINAL_HOME')
    if home and os.path.isabs(home):
        return os.path.realpath(home)
    try:
        return os.path.realpath(pwd.getpwuid(os.getuid()).pw_dir)
    except KeyError:
        return None


def readable_root(path, home):
    """A folder may be opened for reading unless it is / or contains the home folder."""
    real = os.path.realpath(path)
    if real == '/' or not os.path.isdir(real):
        return None
    if home and (home == real or home.startswith(real.rstrip('/') + '/')):
        return None
    return real


def r_paths(command):
    """The R installation and libraries the command's Rscript uses, read before restricting.

    Run with the user's own HOME so their personal package library is found;
    the libraries are then passed to the command in R_LIBS.
    """
    executable = shutil.which(command[0]) if command else None
    if not executable:
        return [], []
    # The program itself must stay runnable whatever it is.
    real = os.path.realpath(executable)
    own = [os.path.dirname(real), os.path.dirname(os.path.dirname(real))]
    if 'Rscript' not in os.path.basename(executable):
        return own, []
    env = dict(os.environ)
    home = original_home()
    if home:
        env['HOME'] = home
    env.pop('R_LIBS_USER', None)
    try:
        out = subprocess.run([executable, '--vanilla', '-e', 'cat(R.home(), .libPaths(), sep = "\\n")'],
                             capture_output=True, text=True, timeout=120, env=env).stdout
    except (OSError, subprocess.SubprocessError):
        return own, []
    lines = [line.strip() for line in out.splitlines() if line.strip().startswith('/')]
    if not lines:
        return own, []
    return [lines[0]] + own + lines[1:], lines[1:]


def restrict(write_dirs, read_dirs=None, bind_port=None):
    """Apply the ruleset. read_dirs None leaves reading unrestricted."""
    abi = abi_version()
    write = (WRITE_FILE | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG
             | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM)
    file_write = WRITE_FILE
    if abi >= 2:
        write |= REFER
    if abi >= 3:
        write |= TRUNCATE
        file_write |= TRUNCATE
    read = EXECUTE | READ_FILE | READ_DIR
    handled = write | (read if read_dirs is not None else 0)
    attr = RulesetAttr(handled_access_fs=handled,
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
            allow(directory, write | (read if read_dirs is not None else 0))
        for device in WRITABLE_DEVICES:
            if os.path.exists(device):
                try:
                    allow(device, file_write | (READ_FILE if read_dirs is not None else 0))
                except (OSError, Unavailable):
                    pass
        if read_dirs is not None:
            seen = set()
            for directory in read_dirs:
                if directory in seen or not os.path.isdir(directory):
                    continue
                seen.add(directory)
                try:
                    allow(directory, read)
                except OSError:
                    pass
        if bind_port is not None and abi >= 4:
            rule = NetPortAttr(allowed_access=NET_BIND_TCP, port=bind_port)
            if libc.syscall(SYS_ADD_RULE, ctypes.c_int(ruleset), ctypes.c_int(RULE_NET_PORT),
                            ctypes.byref(rule), ctypes.c_uint32(0)) != 0:
                raise Unavailable('Could not allow listening on port %d (%s).' % (bind_port, os.strerror(ctypes.get_errno())))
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
    parent = os.path.dirname(os.path.abspath(directory))
    outside = os.path.join(parent, '.confine-probe-outside-%d' % os.getpid())
    secret = os.path.join(parent, '.confine-probe-secret-%d' % os.getpid())
    try:
        abi = abi_version()
    except Unavailable as error:
        print(json.dumps({'confined': False, 'reason': str(error)}))
        return UNAVAILABLE
    with open(secret, 'w') as handle:
        handle.write('secret')
    pid = os.fork()
    if pid == 0:
        code = 0
        try:
            restrict([directory], read_dirs=[d for d in SYSTEM_READS if os.path.isdir(d)])
            with open(inside, 'w') as handle:
                handle.write('ok')
            try:
                with open(outside, 'w') as handle:
                    handle.write('escaped')
                code = 2
            except PermissionError:
                pass
            if code == 0:
                try:
                    with open(secret) as handle:
                        handle.read()
                    code = 5
                except PermissionError:
                    pass
        except Unavailable:
            code = 3
        except Exception:  # noqa: BLE001 - any failure means "not confined"
            code = 4
        os._exit(code)
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else status >> 8
    for leftover in (inside, outside, secret):
        try:
            os.unlink(leftover)
        except OSError:
            pass
    reasons = {2: 'A write outside the folder was not refused.', 3: 'Landlock could not be applied.',
               4: 'The confinement self-test failed.', 5: 'A read outside the allowed folders was not refused.'}
    if code != 0:
        print(json.dumps({'confined': False, 'abi': abi, 'reason': reasons.get(code, 'The confinement self-test failed.')}))
        return UNAVAILABLE
    print(json.dumps({'confined': True, 'abi': abi, 'reads': True, 'network': abi >= 4, 'signals': abi >= 6}))
    return 0


def main(argv):
    if len(argv) == 2 and argv[0] == '--probe':
        return probe(argv[1])
    write_dirs, extra_reads = [], []
    confine_reads = contained_ok = False
    bind_port = None
    rest = list(argv)
    while rest and rest[0] != '--':
        if rest[0] in ('--write', '--read') and len(rest) > 1:
            (write_dirs if rest[0] == '--write' else extra_reads).append(os.path.abspath(rest[1]))
            rest = rest[2:]
        elif rest[0] == '--bind-port' and len(rest) > 1 and rest[1].isdigit() and 0 < int(rest[1]) < 65536:
            bind_port, rest = int(rest[1]), rest[2:]
        elif rest[0] == '--confine-reads':
            confine_reads, rest = True, rest[1:]
        elif rest[0] == '--contained-ok':
            contained_ok, rest = True, rest[1:]
        else:
            sys.stderr.write(__doc__)
            return 64
    command = rest[1:]
    if not write_dirs or not command:
        sys.stderr.write(__doc__)
        return 64
    read_dirs = None
    if confine_reads:
        home = original_home()
        r_reads, libraries = r_paths(command)
        if libraries:
            os.environ['R_LIBS'] = ':'.join(libraries)
        search = [p for var in ('PATH', 'LD_LIBRARY_PATH') for p in os.environ.get(var, '').split(':') if os.path.isabs(p)]
        read_dirs = [d for d in SYSTEM_READS if os.path.isdir(d)]
        for candidate in r_reads + search + extra_reads:
            root = readable_root(candidate, home)
            if root:
                read_dirs.append(root)
    try:
        restrict(write_dirs, read_dirs, bind_port)
    except Unavailable as error:
        if contained_ok and os.environ.get('CAIRN_CONTAINED') == '1':
            sys.stderr.write('confine: %s The container is the boundary for this run.\n' % error)
        else:
            sys.stderr.write('confine: %s Refusing to run unconfined.\n' % error)
            return UNAVAILABLE
    try:
        os.execvp(command[0], command)
    except OSError as error:
        sys.stderr.write('confine: could not start %s (%s)\n' % (command[0], error.strerror))
        return 127


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
