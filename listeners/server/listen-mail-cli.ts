/** Shell fallback of the mail tools, for providers that do not receive plugin tools (OpenCode today). */
export const LISTEN_MAIL_CLI = String.raw`#!/usr/bin/env python3
"""listen-mail: wake this Paseo conversation when a matching mail arrives.

  listen-mail [--from ADDR] [--query GMAIL_SEARCH] [--account EMAIL] [--label NAME] [--once] [--hours N]
  listen-mail --list
  listen-mail --stop ID
"""
import argparse, json, os, secrets, sys, time

base = os.path.join(os.environ.get("LISTENERS_DIR") or os.path.expanduser("~/.local/state/listeners"), "mail")
p = argparse.ArgumentParser(prog="listen-mail")
p.add_argument("--from", dest="sender")
p.add_argument("--query")
p.add_argument("--account")
p.add_argument("--label")
p.add_argument("--once", action="store_true")
p.add_argument("--hours", type=float, default=168)
p.add_argument("--list", action="store_true")
p.add_argument("--stop")
a = p.parse_args()
agent = os.environ.get("PASEO_AGENT_ID")

if a.stop:
    path = os.path.join(base, os.path.basename(a.stop) + ".json")
    if not os.path.exists(path):
        sys.exit(f"no mail listener {a.stop}")
    os.remove(path)
    print(f"Stopped {a.stop}.")
    sys.exit(0)

if a.list:
    rows = []
    for name in sorted(os.listdir(base)) if os.path.isdir(base) else []:
        if name.endswith(".json"):
            with open(os.path.join(base, name)) as f:
                w = json.load(f)
            if not agent or w.get("agentId") == agent:
                rows.append({k: w.get(k) for k in ("id", "account", "query", "once", "expiresAt", "matches")})
    print(json.dumps(rows, indent=2))
    sys.exit(0)

if not agent:
    sys.exit("PASEO_AGENT_ID is not set: run this from a Paseo agent")
if not 0 <= a.hours <= 720:
    sys.exit("--hours must be between 0 (until stopped) and 720")
requests = os.path.join(base, "requests")
os.makedirs(requests, exist_ok=True)
rid = secrets.token_hex(4)
request = {"agentId": agent, "from": a.sender, "query": a.query, "account": a.account, "label": a.label, "once": a.once, "hours": a.hours}
with open(os.path.join(requests, rid + ".tmp"), "w") as f:
    json.dump(request, f)
os.rename(os.path.join(requests, rid + ".tmp"), os.path.join(requests, rid + ".json"))
result = os.path.join(requests, rid + ".result.json")
for _ in range(120):
    if os.path.exists(result):
        with open(result) as f:
            r = json.load(f)
        os.remove(result)
        print(r["text"]) if r["ok"] else sys.exit(r["text"])
        sys.exit(0)
    time.sleep(0.5)
sys.exit("the listeners plugin did not answer in 60 s: is it running? (paseo plugin ls)")
`;
