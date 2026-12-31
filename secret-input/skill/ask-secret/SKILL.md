---
name: ask-secret
description: MANDATORY whenever you need a secret from the user - API key, token, password, webhook secret, private key, service account JSON. Shows a hidden field directly in this conversation (Paseo); the user types the value, you only get its name and use it by name. Use it instead of asking the user to SSH in, edit a file with nano, export a variable or paste the value in chat. Triggers on "I need an API key", "missing token", "401 invalid key", "add your key to .env", "rotate the key", "here is my key", "give me the password".
---

# ask-secret: ask for a secret in the conversation

Never ask the user to open a shell, edit a file or paste a secret in chat. Do this instead.

## 1. Ask

```sh
ask-secret request RESEND_API_KEY --why "send the contact form mails of example.com" --url https://resend.com/api-keys
```

- NAME: letters, digits and `_`, precise enough to be reused (`STRAPI_PROD_TOKEN`, not `TOKEN`).
- `--why`: one short sentence for the user, in the user's language: what it is for, and which rights the key needs.
- `--url`: the exact page where the value is created or shown, when you know it.
- `--multiline`: a private key, a certificate, a JSON file.
- `--again`: a value is already stored under this name and it is wrong or was rotated.
- Several secrets: one `request` each, then end your turn once. The message comes after the last one.

Then **end your turn**: tell the user in one line what you are waiting for. Do not wait, sleep or poll. A message such as `RESEND_API_KEY is saved. Carry on.` wakes you. `I did not give X.` means no: do what you can without it, do not ask again at once.

`ask-secret list` first when the secret may already be on this machine.

## 2. Use it by name

```sh
ask-secret run RESEND_API_KEY -- sh -c 'curl -s -H "Authorization: Bearer $RESEND_API_KEY" https://api.resend.com/domains'
ask-secret pipe NPM_TOKEN -- gh secret set NPM_TOKEN --repo owner/repo      # on standard input
ask-secret put RESEND_API_KEY /srv/app/.env                                 # RESEND_API_KEY=...
ask-secret put STRIPE_LIVE /srv/app/.env --key STRIPE_SECRET_KEY            # another variable name
ask-secret fill /srv/app/config.json                                        # replaces {{secret:NAME}}
ask-secret run DEPLOY_KEY -- sh -c 'printf "%s\n" "$DEPLOY_KEY" | ssh host "umask 077; cat > /etc/app/key"'   # another machine
```

Single quotes around `sh -c '...'`, so that the variable is read inside the command and not by your own shell.
`put` and `fill` keep the owner and the mode of an existing file. Restart the service that reads it, then check that it works with a real call.

## Rules

- Never read, print, encode, copy into a message or commit the value. Do not open `~/.local/state/ask-secret/values` nor print a file you filled. `run` and `pipe` mask what they print; nothing else does.
- If the user pastes a secret in the chat anyway: say once that it is now in the history and should be replaced, then use `request --again` for the new one.
- If the command answers that it does not run inside a Paseo or Hermes agent, say so; do not fall back to asking for the value in chat.
