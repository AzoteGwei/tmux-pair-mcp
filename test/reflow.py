import curses, json, sys, time
OUT = sys.argv[1]; N = 40
def main(s):
    curses.curs_set(0); curses.mousemask(curses.ALL_MOUSE_EVENTS); curses.mouseinterval(0); s.timeout(200); f = open(OUT, "a", buffering=1)
    while True:
        H, W = s.getmaxyx(); s.erase(); cols = max(1, W // 13); pos = {}
        for i in range(N):
            y, x = 1 + i // cols, (i % cols) * 13; t = f"[⚠️i{i:02}中]" if i % 5 == 0 else f"[item{i:02}]"
            if y < H - 1 and x + 11 < W:
                s.addstr(y, x, t)
                for q in range(9): pos[y, x + q] = i
        s.refresh(); k = s.getch()
        if k == curses.KEY_RESIZE: curses.update_lines_cols(); continue
        if k == curses.KEY_MOUSE:
            try: _, x, y, _, b = curses.getmouse()
            except curses.error: continue
            if b & curses.BUTTON1_PRESSED: f.write(json.dumps([pos.get((y, x)), y + 1, x + 1, W, H]) + "\n")
curses.wrapper(main)
