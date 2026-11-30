Agy usage shows the Antigravity CLI quota in Paseo's usage views. It reports the Gemini models weekly and five-hour limits (percent used and reset time), with only the weekly percentage pinned to the sidebar summary by default.

The card appears in the usage popover of an Antigravity agent and in the host-wide Usage modal. Other agents' popovers do not show it.

## Setup

The Antigravity CLI (`agy`) must be installed and signed in on the daemon machine. The plugin looks for it at `~/.local/bin/agy`; set `AGY_BIN` in the daemon environment to use another path.

## How it works

The daemon runs `agy -p /usage` and parses the Gemini quota rows it prints. Readings are cached for one minute. The plugin reads no credentials and writes no files.
