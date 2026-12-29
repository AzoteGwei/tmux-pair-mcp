# Changes

## 0.3.1

- Rainbow flag, heart on fire, mending heart and broken chain are drawn as one emoji, not as two side by side.
- tmux 3.4: joined emoji that it stores in two cells, such as the rainbow flag and keycaps, are put together again, and text after joined emoji has the right column.
- `TMUX_PAIR_CJK` now works when one font holds the glyphs of all regions, as Noto Sans CJK does on Linux. Before, that always drew the Japanese forms. `hk` is new.
- Licensed under MIT or Apache-2.0.

## 0.3.0

A full review of the code. Update if you use an earlier version: the first three problems could mislead the agent or lose input.

**Fixed**

- One line of text over about 16 KB was lost, but reported as sent. The same went for any other input that tmux refused.
- If the connection broke while the new screen was being read, `act` could say "Nothing was sent" although everything had been.
- Two `act` calls at the same time could use the same lease and both type.
- Input that closed the pane, such as `exit`, was reported as an error.
- `Shift+a` typed the text `S-a`. It now types `A`. Keys that a terminal can't send, such as `Shift+1`, are refused with an explanation.
- After a restart of tmux, a new pane could be resized to the size of an old one.
- `#` in window names and folders was expanded by tmux.
- A window title could hide panes from `list`.
- If tmux was not installed, `list` said that there were no panes.
- Shutting down could take 10 seconds if the other machine was gone.

**Changed**

- A lease is good for one `act` only, even if that `act` is refused. The error says how to go on.
- The hint for joining is shorter: `tmux -L pair attach`.

**Added**

- Documentation of the design, and this list.

## 0.2.1

- Works with BusyBox as built for OpenWrt, where `sleep` takes whole seconds only and `stty` is missing.
- The mouse works with tmux 3.7 and later.
- A new window has its size before the program starts.

## 0.2.0

- `--host`: share a tmux on another machine over ssh.
- Checking, sending and waiting are one script, so `act` needs far fewer round trips.
- Waits longer after a resize, so clicks don't use an old layout.

## 0.1.0

- First version: pictures with rulers, exact text, leases, keys and mouse.
