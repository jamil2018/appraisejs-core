"""Exercise the installed CLI's interactive path on a disposable Linux runner."""
import os
import pty
import sys

installer, cli, flavor = sys.argv[1:]
automatic = flavor == "starter"
answers = [
    (b"Where should we create your app", b"First project\r"),
    (b"Which package manager", b"\r"),
    (b"production setup now", b"y\r" if automatic else b"n\r"),
    (b"Which Playwright browsers", b"\r"),
]
buffer = b""


def respond(fd):
    global buffer
    chunk = os.read(fd, 4096)
    buffer = (buffer + chunk)[-4096:]
    if answers and answers[0][0] in buffer:
        _, keys = answers.pop(0)
        os.write(fd, keys)
        buffer = b""
    return chunk


command = ["npm", "exec", "--yes", "--package=" + installer, "--",
           "create-appraisejs", "--template", flavor]
if automatic:
    command.append("--with-agent=" + cli)
status = pty.spawn(command, master_read=respond, stdin_read=lambda _: b"")
if os.waitstatus_to_exitcode(status) or answers:
    sys.exit("Installer failed or skipped expected prompts")
