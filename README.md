# tmux-pair-mcp

An MCP server that lets an AI agent see and operate terminal apps in a tmux that you share with it. You can both be in the same program at the same time, and you can take over whenever you like.

The name comes from pair programming: one screen, two people, and whoever is watching can say "let me".

![What the agent sees: the terminal as a picture, with row and column rulers](docs/agent-view.png)

- Sees what you see: the agent gets the screen as a picture and as exact text, including colour, CJK text and emoji.
- Uses the mouse: it can click by text, scroll and drag, so it can find its way in a program it has never seen.
- Gives way to you: if you type, resize or scroll back, the agent has to look again before it does anything else.
- Works over ssh: the other machine only needs tmux and a POSIX `sh`.

## Set up

You need Node 20 or later on this machine, and tmux wherever the terminals run. It has been tested with tmux 3.4 and 3.8 on Linux.

Add it to your agent. For Claude Code:

```sh
claude mcp add tmux-pair -- npx -y tmux-pair-mcp
```

For other MCP clients:

```json
{
  "mcpServers": {
    "tmux-pair": { "command": "npx", "args": ["-y", "tmux-pair-mcp"] }
  }
}
```

To run from a local checkout instead, install dependencies with `pnpm install && pnpm build` and point the client at `node /path/to/tmux-pair-mcp/dist/cli.js`.

Ask the agent to open something, such as "open htop in tmux-pair". Then join it from your own terminal:

```sh
tmux -L pair attach
```

You can also start it yourself with `tmux -L pair new -s pair`, work as usual, and ask the agent to help with what is already there.

## What the agent may touch

**Everything on the socket you name, without asking again.** The default socket is `pair`. Your normal tmux sessions are on another socket, called `default`, and the tools can't reach them. Only use `--socket default` if you want to hand over all of those sessions.

This prevents accidents, not attacks. An agent that can also run shell commands can call `tmux` itself. If you need real isolation, use a separate system user or a container.

The agent reads whatever is on the screen, including secrets.

## Options

| Option | Meaning |
|---|---|
| `--socket NAME`, `-L` | The tmux socket to share. Default: `pair` |
| `--host [USER@]HOST`, `-H` | Use tmux on another machine, over ssh |
| `--ssh-config FILE`, `-F` | Use this file instead of `~/.ssh/config` |

| Environment variable | Meaning |
|---|---|
| `TMUX_PAIR_CJK` | Which Han glyphs to draw: `tc` (default), `sc`, `hk`, `jp` or `kr` |
| `TMUX_PAIR_FONT` | A font family to try first |

Pictures use the fonts installed on this machine. If no font covers CJK text or emoji, they show as boxes in the picture. The text the agent reads is still right.

The picture above uses these free fonts:

- [DejaVu Sans Mono](https://github.com/dejavu-fonts/dejavu-fonts) for Latin text
- [Noto Sans CJK](https://github.com/notofonts/noto-cjk) for Chinese, Japanese and Korean
- [Noto Color Emoji](https://github.com/googlefonts/noto-emoji) for emoji

On Debian and Ubuntu: `apt install fonts-dejavu fonts-noto-cjk fonts-noto-color-emoji`

## Tools

| Tool | What it does |
|---|---|
| `open` | Starts a shell or a program in a new window, and takes a first look |
| `list` | Lists the panes on the socket |
| `capture` | Takes a picture, only to watch |
| `capture_lock` | Takes a picture with rulers and gives the lease that `act` needs |
| `read` | Returns exact text, history, lines that match a pattern, or colours |
| `act` | Types, presses keys, clicks, scrolls or drags, then reports what changed |
| `close` | Ends a program and removes its pane |

## Working together

Before it can act, the agent needs a **lease**, which says "this is the screen I was looking at". A lease is good for one `act`, and each `act` returns the next one. Nothing is sent if, in the meantime:

- you typed, joined, resized the terminal or scrolled back
- another program took over the pane
- a click by position would land on text that has changed
- the text in `expect` is gone, or the text in `expect_selected` is not highlighted

A program that updates its own screen does not end the lease.

If the agent started the session, the tmux status line says "agent is using this pane" while it holds a lease. You don't have to wait for that to go away.

Windows take the size of whoever is attached. Once nobody is, a window that the agent opened goes back to the size it asked for.

`act` does not type into password prompts. Type the password yourself, and the agent can go on.

## Other machines

Add one server for each machine:

```sh
claude mcp add tmux-box -- npx -y tmux-pair-mcp --host me@box
ssh -t me@box tmux -L pair attach    # join it yourself
```

`ssh me@box true` has to work without any questions, so use a key and accept the host key once. Put ports and keys in `~/.ssh/config`. The agent can only reach the machine you name here.

If the connection breaks:

- Looking is tried once more, on a new connection if needed.
- **Input is never repeated.** `act` tells the agent whether nothing was sent, everything was sent, or nobody can know.

A request gets 5 seconds, plus any time it is meant to wait.

### Routers and other small systems

BusyBox is enough. On OpenWrt, install the `tmux` package first. Its BusyBox normally has no `stty`, so password prompts are recognised only by their text, such as `Password:`. This was tested with a BusyBox built with OpenWrt's settings and with Dropbear, but not on a real router.

### Without tmux on the other side

Open `ssh` or `mosh` inside a local pane. The program over there works like a local one, mouse included, but it ends when the connection does. If nothing changes on the screen, the link may just be slow.

## Limits

- tmux 3.4 drops part of some joined emoji, such as 🏳️‍⚧️, which then shows as a white flag. tmux 3.8 keeps them whole.
- Images (Kitty, Sixel, iTerm) and tmux popups are missing from the picture.
- tmux records typing to the second. If you press a key in the same second in which the agent looked, it may not notice.
- If you resize the terminal in the instant between a click and the program handling it, the click can land somewhere else. `act` warns the agent when the size changed.
- A password prompt with unusual wording on the far side of ssh can slip through.
- Models scale large pictures down, so small text in a large terminal is hard to read. The exact text helps there.
- macOS has not been tested. Windows has no tmux, so use WSL or `--host`.

## More

- [Design](docs/DESIGN.md): how it works, and why
- [Changes](CHANGELOG.md)

`pnpm test` runs the tests. [Design](docs/DESIGN.md#tests) says what they cover and what they need.

## License

Licensed under either of

- Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))
- MIT license ([LICENSE-MIT](LICENSE-MIT))

at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this work by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
