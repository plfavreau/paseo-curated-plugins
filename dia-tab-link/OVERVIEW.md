Dia tab link brings an existing tab of the Dia browser to the front when you click a link in a Paseo conversation, instead of opening a new tab.

Agents write links as `diatab://focus?url=<URL-encoded tab URL>`. Paseo only opens web links, so on desktop and web the plugin catches the click and asks the daemon to run `~/.local/bin/dia-focus-tab`, which focuses the tab whose URL matches exactly, else the first tab starting with that URL. Links to the local fallback server (`http://127.0.0.1:19990/focus?url=...`) are caught the same way.

Setup: macOS with Dia, and the `dia-focus-tab` script in `~/.local/bin` on the daemon machine. Phones are not supported.
