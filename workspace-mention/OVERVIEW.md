Mention a workspace in a prompt without copying its name. Cmd+click (Ctrl+click on Windows and Linux) a workspace in the sidebar and a mention is written where your cursor is, in the composer or in any other text field you were typing in. The workspace does not open.

A mention is plain text, `@[name](wks_…)`, or `@[name · host](wks_…@srv_…)` for a workspace on another host, so the agent gets the exact workspace and host ids and you can still edit or delete it like any text. Agents are told what the notation means, so they can look the workspace up with Paseo's tools.

On desktop, mentions are drawn as soft pills: in the composer while you type (the raw ids stay, faded, so the caret and line breaks never move) and in sent messages, where a pill shows the workspace name and host and opens the workspace on click. On mobile the text shows as is.

The composer's attachment menu also gets a Workspace source, to search workspaces by name and attach one, on any platform.

Limits: the sidebar shortcut and the pills read Paseo's own page markup, so a Paseo release that changes it can break them until the plugin is updated. Host names come from `paseo host ls` on the daemon.
