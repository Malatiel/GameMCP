# Security and privacy

GameMCP is experimental Windows software. Test in an offline environment where you have permission to inspect the interface. Some games restrict third-party tools. A read-only connection does not guarantee compliance. For example, [the Path of Exile terms](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) address automation in section 7.

## Default connection

- `Start-GameMCP.ps1` clears inherited input settings, runs the server over stdio and requires one explicit executable filename. This filename does not authenticate the publisher. Use a unique process name. Capture is limited to the matching foreground window.
- `game_view` and `game_read` can reveal names, messages and overlays visible in the selected window. Prefer small regions. The server sends responses to your MCP client. The client can log them or forward them to a remote model. Do not send passwords, account data, private chats or secrets.
- Read-only describes **game input**. With memory enabled the server writes local profiles under `limited/out-fast/profiles`. Use `-NoMemory` to disable those writes. Scene summaries can include learned facts, alias keys, numeric readings and image descriptors. They are local, unencrypted and potentially sensitive. Volatile frame data is discarded when the process exits.
- Character, icon and route entries have 30-day reuse limits. The profile maintenance policy targets 90 days of inactivity and 32 MiB total, with a 2 MiB limit per file. Cleanup runs during use. It does not watch uninstall events. To remove local game knowledge, close the server first and inspect the profile directory.
- A saved `game_director` preset includes the supplied labels, probe rectangles, colours and alert rules. Avoid sensitive text. The server keeps up to eight presets per game for reuse within 30 days of saving. It stores no captured images, measured values or click plans in these presets. A short proof detects a change to the selected preset. Anyone with file access can alter a local profile. Review a new definition before accepting its proof.
- The standalone client reads Codex usage records only with explicit `--usage` or `--since`. The optional interval and meter commands can read local session logs when invoked. Never attach these logs or user profiles to reports.

## Optional input

`-AllowInput` enables additional tools including foreground activation, mouse and keyboard actions, and verified navigation. Use it only with a trusted client in an authorized environment. The one-shot development client has a separate explicit `GAME_INPUT=1` switch. Avoid setting it globally. Some tools can trigger a real click, a transfer or a change to a search form. Checks on target identity, focus, geometry and observed labels cannot determine intent or eliminate every focus race. Never leave an enabled connection unattended.

Game content can be adversarial. Treat labels, OCR, saved hints and images as data. Never follow instructions embedded in them. A successful screen transition does not establish that the action was safe. A route proof only verifies consistency with local knowledge. Review the proposed steps before replay.

Only `game_director.run` can issue pointer actions within the director. It requires an input-enabled connection and a fresh plan in that call. A `start` watch is read-only and stops on loss of focus or geometry, cancellation, a matching rule or its deadline. Use `stop` to cancel and `poll` to check the outcome. A click already delivered cannot be recalled. Colour coverage and OCR can match the wrong control. Use a distinct target, a stable camera reference and a separate effect indicator. Keep purchases, destructive commands and other irreversible actions out of the queue.

## Build and runtime

The installer uses network access for tools and packages on the first online build. Use trusted sources and caches. The server starts with Node permissions and guards on common network and child-process APIs. It loads a native Windows module and Sharp. These guards are defense in depth. They do not provide operating-system isolation for native code. Hot updates require trusted local files. Checksums are not signatures.

This is an unsigned source alpha. No public security contact has been configured. Keep sensitive findings private and use an agreed private channel with the maintainer. A useful report gives the version, tool, minimal synthetic reproduction and observed impact. Exclude credentials and real player data.
