# Acts as a person: attaches to a tmux socket in a real pty. Commands on stdin: "size C R", "type TEXT", "quit".
import os, pty, sys, struct, fcntl, termios, threading
sock, cols, rows = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.environ.pop("TMUX", None); os.environ["TERM"] = "xterm-256color"
    os.execvp("tmux", ["tmux", "-u", "-L", sock, "attach", "-t", "pair"])
def size(c, r): fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
size(cols, rows)
def drain():
    try:
        while os.read(fd, 65536): pass
    except OSError: pass
threading.Thread(target=drain, daemon=True).start()
print("ready", flush=True)
for line in sys.stdin:
    cmd, _, rest = line.rstrip("\n").partition(" ")
    if cmd == "size": size(*map(int, rest.split()))
    elif cmd == "type": os.write(fd, rest.encode().decode("unicode_escape").encode("latin-1"))
    elif cmd == "quit": break
