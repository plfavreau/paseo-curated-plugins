# Listeners

Everything that is waiting to wake an agent up, in one place: a button in the header of each workspace something listens for opens a popover listing its active listeners (or those of every workspace), grouped by kind, the one ending soonest first. A strip on top names the next listener to end; anything ending within a day is highlighted, and a `+7 d` button adds a week to it. Each row shows who it delivers to, when it last fired, and can be expanded, opened, extended, paused or stopped.

## Built-in listeners

- **Schedules and heartbeats** read from the daemon's schedule files. Expanding one shows its cadence, next run and full prompt; pause, resume, stop and `+7 d` go through `paseo schedule`.
- **Mail (Gmail).** Agents get three tools: `listen_mail` (a sender, the whole inbox, or any Gmail search), `list_mail_listeners` and `stop_mail_listener`. A matching mail is queued into the conversation that created the listener, with only its sender, subject, snippet and a link. A listener lasts 7 days by default (30 at most, or until stopped with `hours: 0`) and can stop after the first match. Several Google accounts can be listed in `gmail.json`, each with its own `gwsConfigDir`. OpenCode agents do not receive plugin tools, so they get the same thing as a command, `~/.local/state/listeners/bin/listen-mail` (`--from`, `--query`, `--once`, `--hours`, `--list`, `--stop`), named in their instructions.

  The plugin keeps one connection per Google account, whatever the number of listeners: new mail arrives as Gmail push events through Pub/Sub, with a catch-up search every 15 minutes. Without Pub/Sub it searches every 3 minutes.

## Setup

Requires the Google Workspace CLI (`gws`) on the daemon machine, signed in with the `gmail.readonly` scope (plus `pubsub` for push events). Without configuration, the plugin uses the account `gws` is signed in to and polls.

For push events, create a Pub/Sub topic that `gmail-api-push@system.gserviceaccount.com` may publish to, and one subscription per machine the signed-in user may read, then list them in `~/.config/listeners/gmail.json` (or the file named by `LISTENERS_GMAIL_CONFIG`):

```json
{
  "accounts": [
    {
      "email": "me@example.com",
      "topic": "projects/my-project/topics/gmail-me",
      "subscription": "projects/my-project/subscriptions/gmail-me-laptop",
      "gwsConfigDir": "~/.config/gws"
    }
  ]
}
```

`gwsConfigDir` selects the `gws` configuration of each account, so one machine can listen to several accounts. The plugin renews the Gmail watch every day.

## Adding other kinds of listeners

- **Providers.** An executable in `~/.config/listeners/providers/` (or `LISTENERS_PROVIDERS_DIR`) answers `<exe> list` with a JSON array of listeners (`id`, `kind`, `title`, and optionally `tag`, `detail`, `avatar`, `icon` as inline SVG, `link`, `webLink`, `agentId`, `startedAt`, `lastActivityAt`, `expiresAt`, `body`, `facts`, `paused`, `canStop`, `canPause`, `canExtend`), and to `<exe> stop|pause|resume|extend <id>` (`extend` adds a week).
- **Registry.** A process that waits on something writes `~/.local/state/listeners/<name>.json` (`kind`, `title`, optional `detail`, `link`, `icon`, `agentId`, `pid`, `startedAt`, `expiresAt`) and deletes it when done. Entries whose process has died or that have expired are removed, and stopping one sends it SIGTERM.

## Data

Mail listeners are stored in `~/.local/state/listeners/mail/`, with the ids of the messages they already delivered. Mail content is only read through `gws` and sent to the agent that asked for it. Sender avatars are favicons of the sender's domain, fetched from Google's favicon service.
