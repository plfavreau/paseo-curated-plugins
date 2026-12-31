Secret input lets an agent ask you for an API key, a token or a password in the conversation, instead of asking you to open a shell and edit a file.

When an agent needs one, a card appears at the bottom of its chat: the name of the secret, what it is for, a link to the page where you get it, and a hidden field with an eye to check what you typed. Press Send and the agent continues. "Not now" tells it you did not give it. You get a notification when you are not looking at that conversation.

## What the agent sees

Only the name. The value goes from the field to a private file on the daemon machine; it is never put in the conversation. The agent uses it by name with the `ask-secret` command:

- `ask-secret run API_KEY -- command`: the command gets it as an environment variable
- `ask-secret pipe API_KEY -- gh secret set API_KEY`: on its standard input
- `ask-secret put API_KEY .env`: writes or replaces one line of a `.env` file
- `ask-secret fill config.json`: replaces `{{secret:API_KEY}}` in a file

What the command prints is masked, so a tool that echoes the value shows `[secret:API_KEY]`.

## Limits

An agent works with the rights of the daemon's user, so it could open the stored file, or a `.env` it filled, if it decided to. The plugin keeps the value out of the conversation and out of normal output; it is not a wall against an agent that ignores its instructions. Give keys with the smallest rights that do the job.

A stored secret can be used by every agent of that user on that machine. `ask-secret list` shows the names, `ask-secret rm NAME` deletes one.

## Setup

Needs `python3` on the daemon machine (Linux or macOS). The plugin installs the command in `~/.local/bin/ask-secret` and tells agents about it when the provider accepts extra instructions. For the others, `skill/ask-secret/SKILL.md` is the same thing as a skill: link the `skill/ask-secret` folder into your agent's skills folder.

Values are in `~/.local/state/ask-secret/values`, one file each, readable by you only. Requests left unanswered for 7 days are dropped.
