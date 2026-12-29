import curses, sys
def main(s):
    curses.start_color(); curses.use_default_colors(); curses.curs_set(0)
    curses.init_pair(1, 2, -1); curses.init_pair(2, 1, -1)
    curses.mousemask(curses.ALL_MOUSE_EVENTS); curses.mouseinterval(0); s.timeout(300)
    items = [("api", 1), ("worker", 2), ("資料庫 db", 1), ("⚠️ cache", 2), ("👨‍👩‍👧 users", 1)]
    sel, log, tick = 0, "", 0
    while True:
        s.erase()
        for i, (n, c) in enumerate(items):
            s.addstr(2 + i, 4, "● ", curses.color_pair(c)); s.addstr(2 + i, 6, n, curses.A_REVERSE if i == sel else 0)
        s.addstr(9, 4, log)
        if "--tick" in sys.argv: tick += 1; s.addstr(11, 4, f"tick {tick}")
        s.refresh(); k = s.getch()
        if k == curses.KEY_MOUSE:
            _, x, y, _, b = curses.getmouse(); log = f"mouse {x},{y}"
            if 0 <= y - 2 < len(items): sel = y - 2
        elif k == curses.KEY_DOWN: sel = min(sel + 1, len(items) - 1)
        elif k == ord("d"): log = "deleted " + items[sel][0]
        elif k == ord("m"): items.insert(0, items.pop())
        elif k == ord("q"): return
curses.wrapper(main)
