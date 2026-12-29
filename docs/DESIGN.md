# Design

How tmux-pair-mcp works and why. Read this before you change the code.

## Overview

```
agent ── MCP ──> server.ts ──> pair.ts ──> tmux.ts ──> channel.ts ──> sh ──> tmux
                     │             │                    (local or ssh)
                 render.ts     screen.ts ── width.ts
```

| File | Job |
|---|---|
| `cli.ts` | Options and shutdown |
| `server.ts` | MCP tools, and the wording the agent reads |
| `pair.ts` | Panes, leases, sending input |
| `tmux.ts` | tmux commands for scripts |
| `channel.ts` | Runs sh scripts on this machine or over ssh |
| `screen.ts` | Turns captured text into cells, finds text, compares screens |
| `width.ts` | Asks tmux how wide characters are |
| `render.ts` | Draws cells as a PNG |

## Rules to keep

1. **Never say that nothing was sent unless that is certain.** The agent would send it again.
2. **Never repeat input.** Only looking may be retried.
3. **Silence is not success.** tmux has to answer `SENT` after the input. An empty answer can also mean that the command failed.
4. **The person always wins.** A lease binds the agent, never the person.
5. **Scripts are POSIX sh.** No arrays, no `[[`, no `local`. Use `nap`, not `sleep 0.04`.

## Pictures and text

The agent gets both on the first look, and only the changes after that.

We compared text alone with text plus pictures in small trials: nine agents, a few apps they had not seen, two runs for each task. Once `read` reported all colours, both groups got every answer right. Pictures made the first look quicker, and cost about 20% more tokens in one of the trials. Exact values, such as a nearly grey tile that is slightly green, only came from the text. The trials were too small to prove more than that.

Both use the same coordinates, starting at row 1 and column 1. `capture` leaves out the rulers on purpose, so that nobody clicks by a picture that was only meant for watching.

## Leases

A lease holds the screen and the state of the pane from one look. It is used up by the first `act` that starts, so two calls at the same time can't both type.

`act` works like this for each action:

1. Compare the pane with the lease: tmux process, size, mode, program, and the last time a person typed. `client_activity` changes when a person types, but not when `send-keys` does.
2. Send **one script** that checks again, sends, waits for the screen to settle, and returns the new screen.
3. Inside that script, `if-shell -F` compares size, mode and process, and sends in the same step. tmux handles one command at a time, so nothing can come in between.

The last look of one action is the first look of the next, so `act` costs one round trip for each action plus one.

After a resize, a busy program can show its old layout for a while. A click would then hit whatever the new layout has there. So `capture_lock` waits longer when the size is new since the last lease. The size is kept in the pane option `@agent-size`.

Typing in scroll-back mode is refused, because keys would go to tmux. Some of them open a prompt there, and the command would hang.

## Channels

A `Channel` has two methods: `run(script)` and `close()`. A whole step is one script, so it costs one round trip, and its checks don't get old on the way.

- The script arrives on stdin of `sh -s`. The login shell on the other side only sees `exec sh -s`, so fish and csh work too.
- The script is one function that is called on the last line. If the connection breaks halfway through, nothing runs.
- ssh keeps one connection open and shares it. It runs `cat`, which ends when the server does, so no connection is left behind.

| Error | Meaning |
|---|---|
| `Unreachable` | No connection, so nothing ran |
| `NoAnswer` | It may have run, and nobody knows |
| `ToolError` | It ran and failed, or was refused |

mosh can't be a channel. It only carries the screen, and can't run commands next to it.

tmux control mode would also work, and could report changes without polling. Scripts were simpler, and they can also check the terminal settings for password prompts.

## Characters

tmux has already run the terminal emulation, so `capture-pane -e` only leaves colours and widths to resolve. That is why there is no xterm.js here.

Widths can't be hard-coded. They depend on the tmux version, on how it was built, and on the system's libc. `width.ts` prints unknown characters in a private tmux on the same machine and reads the cursor. Large blocks, such as Han characters, are asked for once.

Some characters leave an extra space. For a sign plus U+FE0F, such as ⚠️, `capture-pane` sometimes prints a space for the second cell, and the text alone doesn't show when. The row length does: with `-N`, tmux prints a row up to the length it allocated, which is a quarter, half or all of the width. Anything beyond that is extra.

tmux 3.4 also has the opposite case: joined emoji, such as 🏳️‍🌈, can take a cell more than the cursor moved, and the capture doesn't show it. Then the row is too short. `fitRow` in `screen.ts` handles both.

tmux 3.4 splits some joined emoji. It stores the second half of 🏳️‍🌈 or 1️⃣ in the next cell. `rejoin` in `width.ts` puts them together again. For a few others, such as 🏳️‍⚧️ and 🏴󠁧󠁢󠁥󠁮󠁧󠁿, tmux 3.4 drops the second half, and nothing can bring it back. tmux 3.8 keeps all of them whole.

The canvas library splits a few joined emoji too, such as 🏳️‍🌈 and ❤️‍🔥. `drawEmoji` in `render.ts` works around that.

Han characters depend on the language. One font file often holds the glyphs of every region, so the canvas gets a language from `TMUX_PAIR_CJK`.

Fonts don't decide positions. Each glyph is drawn in its own cell and squeezed if it is too wide. Lines, blocks, Braille dots and Powerline arrows are drawn as shapes, because fonts leave gaps between them.

## Mouse

tmux has no "click here" command, so the server writes mouse sequences into the pane, in the newer SGR form or the old X10 form, whichever the program asked for. The old form contains bytes that are not valid text, so they go through a paste buffer. Since tmux 3.7, that needs `paste-buffer -S`.

Press and release are sent separately, with a short gap. Some programs miss them if they arrive at once. Only the press is guarded: once it is sent, the release has to follow, or the button stays held.

If a program has not asked for the mouse, clicks are refused. A plain shell would print them as garbage.

## Portability

| Not everywhere | Instead |
|---|---|
| `sleep` with fractions | `nap`, which falls back to `tmux run-shell -d` |
| `stty` | If it is missing, only the text of a password prompt is checked |
| `stty -F` (Linux) and `stty -f` (BSD, macOS) | Both are tried |
| `paste-buffer -S` | Used if `list-commands` shows it |
| Commands over about 16 KB in tmux | Long text goes through a buffer |

## Tests

```sh
pnpm test                    # the main tests, over real MCP and real tmux
node test/fuzz.mjs 300       # random text: columns against tmux's own cursor (--joined adds joined emoji)
node test/stress.mjs 60      # clicks while simulated people join, leave and resize
```

They need Python 3 for the small test app and the simulated person. The ssh tests also need `sshd` and `ssh-keygen`, and are skipped without `sshd`. They start a private server on 127.0.0.1, with a slow network in front of it that can freeze or break.

The main tests can also run over ssh. The ssh server has to be on this same machine, because the tests look at tmux directly as well:

```sh
TP_HOST=name TP_SSH_CONFIG=file node --test --test-concurrency=1 test/pair.test.mjs
```

`dev/bridge.mjs` and `dev/call.mjs` let you call the tools from a shell:

```sh
node dev/bridge.mjs /tmp/b.sock my-socket &
node dev/call.mjs /tmp/b.sock /tmp/b.log open '{"command":"htop"}'
```

## Ideas for later

- Kitty images. The data can be read from `pipe-pane`, but only if `allow-passthrough` is on, and it is off by default.
- Several agents in one tmux. A server can't tell which of its client's agents is calling.
