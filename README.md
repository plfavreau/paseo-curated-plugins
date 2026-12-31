# Paseo curated plugins

Plugins for [Paseo](https://paseo.sh). They turn what an agent does into something you can see at a glance. Each directory is a standalone plugin; its `OVERVIEW.md` has the details.

## Install

Enable plugins once (`"pluginsEnabled": true` at the top level of `~/.paseo/config.json`, then `paseo reload`), then:

```bash
paseo plugin install "git:https://github.com/plfavreau/paseo-curated-plugins.git:<plugin>"
```

Reload the Paseo app to load the new client code. `paseo plugin update <plugin>` pulls later changes.

## In the conversation

### [`image-preview`](./image-preview)
Images the agent reads show as thumbnails, with a full-size viewer and download. Needs `ffmpeg`.

<img src="docs/screenshots/image-preview.png" width="560" alt="image-preview">

### [`pdf-preview`](./pdf-preview)
PDFs the agent reads or runs a command on (`Read`, `pdftotext`…) show their first page, with a page-by-page viewer. Needs `poppler`.

<img src="docs/screenshots/pdf-preview.png" width="200" alt="pdf-preview">

### [`pr-card`](./pr-card)
`gh pr` commands become a live PR card: CI jobs as they run and fail, review and merge state, re-run failed jobs. Needs `gh`.

<img src="docs/screenshots/pr-card.png" width="680" alt="pr-card">

### [`sql-table`](./sql-table)
Query output (psql, Supabase, sqlite, MySQL…) shows as a table: tap a row to read it, copy as CSV, Markdown or JSON.

<img src="docs/screenshots/sql-table.png" width="680" alt="sql-table">

### [`notion-card`](./notion-card)
`ntn` commands on a Notion page become a live card: status, properties, to-do lists and their progress. Needs the [Notion CLI](https://ntn.dev).

<img src="docs/screenshots/notion-card.png" width="680" alt="notion-card">

### [`quote-selection`](./quote-selection)
Select text in a message and press Q to comment on it, like reviewing a doc: numbered badges in the chat, an "N annotations" pill with Clear all and Send now, and comments sent with your next message.

<img src="docs/screenshots/quote-selection.png" width="440" alt="quote-selection">

### [`workspace-mention`](./workspace-mention)
Cmd+click a workspace in the sidebar to mention it where you type, instead of copying its name. The mention carries the exact workspace and host ids for the agent, and shows as a soft pill in the composer and in the chat; a pill opens its workspace. The attachment menu can also search workspaces.

<img src="docs/screenshots/workspace-mention.png" width="680" alt="workspace-mention">

### [`secret-input`](./secret-input)
An agent that needs an API key or a password asks in the conversation: a hidden field, an eye to check it, Send. The agent only gets the name, and uses it with the `ask-secret` command. Needs `python3`. Setup: [secret-input/OVERVIEW.md](./secret-input/OVERVIEW.md).

<img src="docs/screenshots/secret-input.png" width="560" alt="secret-input">

## Around it

### [`system-health`](./system-health)
CPU, RAM and disk pills in the sidebar. Click a metric to see which workspace uses it, and which processes or folders inside it. A button sends a cleanup prompt to a session you pick.

<img src="docs/screenshots/system-health.png" width="320" alt="system-health"> <img src="docs/screenshots/system-health-breakdown.png" width="320" alt="RAM by workspace">

### [`ai-accounts`](./ai-accounts)
Several Claude subscriptions, with usage per account and conversations spread across them. Setup and OpenAI handoff: [ai-accounts/README.md](./ai-accounts/README.md).

<img src="docs/screenshots/ai-accounts.png" width="320" alt="ai-accounts">

### [`agy-usage`](./agy-usage)
Antigravity CLI quota (weekly and five-hour limits, per model group) in Paseo's usage views, shown only for Antigravity agents. Needs `agy`.

### [`pin-notes`](./pin-notes)
Pin notes and links to a conversation, shown as pills above the composer.

<img src="docs/screenshots/pin-notes.png" width="440" alt="pin-notes">

### [`listeners`](./listeners)
Every schedule, heartbeat and watch waiting to wake an agent, in one popover per workspace, with pause and stop. Gives agents a Gmail listener (a sender, the inbox or any search) that queues matching mail into their conversation, using one Pub/Sub connection per account. Other kinds plug in as small executables. Setup: [listeners/OVERVIEW.md](./listeners/OVERVIEW.md).

<img src="docs/screenshots/listeners.png" width="440" alt="listeners">

## License

MIT
