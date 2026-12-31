/** The command agents run. Installed as ~/.local/bin/ask-secret when the plugin starts (no backtick or ${ inside). */
export const ASK_SECRET_CLI = String.raw`#!/usr/bin/env python3
"""ask-secret: get a secret from the user without ever seeing it.

  ask-secret request NAME --why TEXT [--url URL] [--multiline] [--again]
      Show the user a hidden field in this conversation. Returns at once: end your turn, a message
      wakes you when it is filled.
  ask-secret run NAME[,NAME...] -- COMMAND...   run COMMAND with the secrets as environment variables
  ask-secret pipe NAME -- COMMAND...            run COMMAND with the secret on its standard input
  ask-secret put NAME FILE [--key KEY]          write KEY=<secret> in a .env file (KEY: NAME by default)
  ask-secret fill FILE                          replace every {{secret:NAME}} in FILE
  ask-secret list                               names stored on this machine, and open requests
  ask-secret rm NAME | ask-secret cancel ID

No command prints a value: the output of run and pipe is masked.
"""
import argparse, base64, json, os, re, secrets, subprocess, sys, tempfile, threading, time
from urllib.parse import quote

BASE = os.environ.get("ASK_SECRET_DIR") or os.path.expanduser("~/.local/state/ask-secret")
REQUESTS, VALUES = os.path.join(BASE, "requests"), os.path.join(BASE, "values")
NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{1,79}$")
KEEP_S = 7 * 86400


def die(text):
    sys.exit("ask-secret: " + text)


def own(path):
    """Root answering for another user's agent (a chat app of its own): that user keeps the files."""
    if os.geteuid() == 0:
        st = os.stat(BASE)
        os.chown(path, st.st_uid, st.st_gid)


def dirs():
    for d in (BASE, REQUESTS, VALUES):
        if not os.path.isdir(d):
            os.makedirs(d, mode=0o700)
            own(d)


def write(path, data, like=None):
    """Atomic and private; keeps the mode and owner of the file it replaces."""
    path = os.path.realpath(path)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".ask-secret-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        if like and os.path.exists(like):
            st = os.stat(like)
            os.chmod(tmp, st.st_mode & 0o777)
            if os.geteuid() == 0:
                os.chown(tmp, st.st_uid, st.st_gid)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def check(name):
    if not NAME.match(name):
        die("a name is letters, digits and _ (like OPENAI_API_KEY), not %r" % name)
    return name


def value(name):
    try:
        with open(os.path.join(VALUES, check(name)), "rb") as f:
            return f.read()
    except FileNotFoundError:
        die("%s is not stored here. Ask for it: ask-secret request %s --why '...'" % (name, name))


def stored():
    return sorted(n for n in os.listdir(VALUES) if NAME.match(n)) if os.path.isdir(VALUES) else []


def requests():
    out = []
    for n in sorted(os.listdir(REQUESTS)) if os.path.isdir(REQUESTS) else []:
        if not n.endswith(".json"):
            continue
        path = os.path.join(REQUESTS, n)
        try:
            with open(path) as f:
                r = json.load(f)
        except (OSError, ValueError):
            continue
        if time.time() - r["at"] / 1000 > KEEP_S:
            os.unlink(path)
            continue
        out.append(r)
    return sorted(out, key=lambda r: r["at"])


def save(r):
    path = os.path.join(REQUESTS, r["id"] + ".json")
    write(path, json.dumps(r).encode())
    own(path)


def origin():
    if os.environ.get("PASEO_AGENT_ID"):
        return {"kind": "paseo", "agentId": os.environ["PASEO_AGENT_ID"]}
    if os.environ.get("HERMES_SESSION_ID") or os.environ.get("HERMES_HOME"):
        home = os.environ.get("HERMES_HOME") or os.path.expanduser("~/.hermes")
        return {"kind": "hermes", "home": os.path.realpath(home), "session": os.environ.get("HERMES_SESSION_ID")}
    die("run this from a Paseo or Hermes agent (no PASEO_AGENT_ID, no HERMES_SESSION_ID here)")


def same(a, b):
    key = "agentId" if a["kind"] == "paseo" else "home"
    return a["kind"] == b["kind"] and a[key] == b[key]


USE = """Use it by name, never print it:
  ask-secret run {n} -- COMMAND        ({n} is in COMMAND's environment)
  ask-secret pipe {n} -- COMMAND       (on its standard input)
  ask-secret put {n} FILE [--key KEY]  (writes KEY=... in a .env file)
  ask-secret fill FILE                 (replaces {{{{secret:{n}}}}} in a config file)"""


def request(a):
    who = origin()
    name = check(a.name)
    if name in stored() and not a.again:
        print("%s is already stored on this machine (--again asks for a new value).\n%s" % (name, USE.format(n=name)))
        return
    if a.url and not re.match(r"^https://", a.url):
        die("--url must start with https://")
    dirs()
    r = next((x for x in requests() if x["state"] == "pending" and x["name"] == name and same(x["origin"], who)), None)
    r = {"id": r["id"] if r else secrets.token_hex(6), "name": name, "why": a.why.strip()[:400], "url": a.url,
         "multiline": a.multiline, "replaces": name in stored(), "at": int(time.time() * 1000), "state": "pending", "origin": who}
    save(r)
    print("The user now sees a hidden field for %s in this conversation (request %s).\n"
          "End your turn now, without waiting or polling: a message arrives here once it is filled.\n%s" % (name, r["id"], USE.format(n=name)))


def answer(a):
    """Used by the plugin and the bridge: the value comes on standard input."""
    everything = requests()
    r = next((x for x in everything if x["id"] == a.id and x["state"] == "pending"), None)
    if not r:
        print(json.dumps({"ok": False, "error": "This request is no longer open."}))
        return
    if a.decline:
        r["state"] = "declined"
    else:
        raw = sys.stdin.buffer.read()
        data = raw.strip()
        if not data or b"\0" in data:
            print(json.dumps({"ok": False, "error": "The value is empty or not text."}))
            return
        dirs()
        path = os.path.join(VALUES, check(r["name"]))
        write(path, data + b"\n" if b"\n" in data else data)
        own(path)
        r["state"] = "saved"
    save(r)
    # wake the agent once, when nothing it asked for is still open
    mine = [r if x["id"] == r["id"] else x for x in everything if same(x["origin"], r["origin"])]
    message = None
    if not any(x["state"] == "pending" for x in mine):
        saved = [x["name"] for x in mine if x["state"] == "saved"]
        no = [x["name"] for x in mine if x["state"] == "declined"]
        parts = []
        if saved:
            parts.append("%s %s saved." % (", ".join(saved), "is" if len(saved) == 1 else "are"))
        if no:
            parts.append("I did not give %s." % ", ".join(no))
        message = " ".join(parts + ["Carry on."])
        for x in mine:
            os.unlink(os.path.join(REQUESTS, x["id"] + ".json"))
    print(json.dumps({"ok": True, "name": r["name"], "state": r["state"], "message": message}))


def needles(pairs):
    """Every form of a value worth masking, longest first."""
    out = {}
    for name, v in pairs:
        text = v.decode("utf-8", "surrogateescape").strip()
        forms = [text, json.dumps(text)[1:-1]] + ([l for l in text.splitlines() if len(l) > 15] if "\n" in text else [])
        if len(v.strip()) >= 8:
            for raw in (v, v.strip()):
                b = base64.b64encode(raw).decode()
                forms += [b, b.rstrip("="), b.replace("+", "-").replace("/", "_")]
            forms.append(quote(text, safe="", errors="surrogateescape"))
        for f in forms:
            if len(f) >= 4:
                out.setdefault(f.encode("utf-8", "surrogateescape"), b"[secret:" + name.encode() + b"]")
    return out


def pump(src, dst, table):
    if not table:
        for chunk in iter(lambda: src.read1(65536), b""):
            dst.write(chunk)
            dst.flush()
        return
    pattern = re.compile(b"|".join(re.escape(n) for n in sorted(table, key=len, reverse=True)))
    longest, buf = max(map(len, table)), b""
    while True:
        chunk = src.read1(65536)
        buf += chunk
        # keep back what could be the start of a value cut by the read
        keep = 0
        if chunk:
            for size in range(min(longest - 1, len(buf)), 0, -1):
                tail = buf[-size:]
                if any(n.startswith(tail) for n in table):
                    keep = size
                    break
        # a value that ends inside the kept part must be matched whole, later
        cut = len(buf) - keep
        for m in pattern.finditer(buf):
            if m.start() < cut < m.end():
                cut = m.start()
        dst.write(pattern.sub(lambda m: table[m.group(0)], buf[:cut]))
        dst.flush()
        buf = buf[cut:]
        if not chunk:
            if buf:
                dst.write(pattern.sub(lambda m: table[m.group(0)], buf))
                dst.flush()
            return


def execute(command, env, data, table):
    if command and command[0] == "--":
        command = command[1:]
    if not command:
        die("give the command after --")
    try:
        p = subprocess.Popen(command, env=env, stdin=subprocess.PIPE if data is not None else None,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as e:
        die("cannot run %s: %s" % (command[0], e.strerror))
    pumps = [threading.Thread(target=pump, args=(s, d.buffer, table), daemon=True) for s, d in ((p.stdout, sys.stdout), (p.stderr, sys.stderr))]
    for t in pumps:
        t.start()
    if data is not None:
        try:
            p.stdin.write(data)
            p.stdin.close()
        except BrokenPipeError:
            pass
    try:
        code = p.wait()
    except KeyboardInterrupt:
        p.terminate()
        code = p.wait()
    for t in pumps:
        t.join()
    sys.exit(code if code >= 0 else 128 - code)


def run(a):
    names = [check(n) for n in a.names.split(",") if n]
    pairs = [(n, value(n)) for n in names]
    env = dict(os.environ)
    for n, v in pairs:
        env[n] = v.decode("utf-8", "surrogateescape")
    execute(a.command, env, None, needles(pairs))


def pipe(a):
    v = value(a.name)
    execute(a.command, None, v, needles([(a.name, v)]))


def put(a):
    text = value(a.name).decode("utf-8", "surrogateescape")
    key = check(a.key or a.name)
    if "\n" in text:
        die("%s has several lines: use fill, or pipe it into a file" % a.name)
    if re.search(r"[\s#'\"$\\]", text) or chr(96) in text:
        if "'" in text:
            die("%s holds a quote, which .env readers treat differently: use fill" % a.name)
        text = "'" + text + "'"
    path = os.path.expanduser(a.file)
    old = b""
    if os.path.exists(path):
        with open(path, "rb") as f:
            old = f.read()
    lines, done, out = old.decode("utf-8", "surrogateescape").splitlines(), False, []
    for line in lines:
        m = re.match(r"^(\s*(?:export\s+)?)" + re.escape(key) + r"\s*=", line)
        if not m:
            out.append(line)
        elif not done:
            out.append(m.group(1) + key + "=" + text)
            done = True
    if not done:
        out.append(key + "=" + text)
    write(path, ("\n".join(out) + "\n").encode("utf-8", "surrogateescape"), like=path)
    print("%s %s in %s." % (key, "replaced" if done else "added", path))


def fill(a):
    path = os.path.expanduser(a.file)
    with open(path, "rb") as f:
        old = f.read()
    names = sorted(set(re.findall(rb"\{\{secret:([A-Za-z0-9_]+)\}\}", old)))
    if not names:
        die("no {{secret:NAME}} in %s" % path)
    new = old
    for n in names:
        new = new.replace(b"{{secret:" + n + b"}}", value(n.decode()).rstrip(b"\n"))
    write(path, new, like=path)
    print("Filled %s in %s." % (", ".join(n.decode() for n in names), path))


def show(a):
    print("Stored: " + (", ".join(stored()) or "none"))
    for r in requests():
        if r["state"] == "pending":
            print("Open: %s (request %s): %s" % (r["name"], r["id"], r["why"]))


def remove(a):
    value(a.name)
    os.unlink(os.path.join(VALUES, a.name))
    print("Removed %s. Files it was written to keep their copy." % a.name)


def cancel(a):
    r = next((x for x in requests() if x["id"] == a.id), None)
    if not r:
        die("no request %s" % a.id)
    os.unlink(os.path.join(REQUESTS, r["id"] + ".json"))
    print("Cancelled %s." % r["name"])


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(prog="ask-secret", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="cmd", metavar="COMMAND")
    s.required = True

    def add(name, fn, *args):
        c = s.add_parser(name)
        for flags, kw in args:
            c.add_argument(*flags, **kw)
        c.set_defaults(fn=fn)

    flag = {"action": "store_true"}
    add("request", request, (["name"], {}), (["--why"], {"required": True}), (["--url"], {}), (["--multiline"], flag), (["--again"], flag))
    add("run", run, (["names"], {}), (["command"], {"nargs": argparse.REMAINDER}))
    add("pipe", pipe, (["name"], {}), (["command"], {"nargs": argparse.REMAINDER}))
    add("put", put, (["name"], {}), (["file"], {}), (["--key"], {}))
    add("fill", fill, (["file"], {}))
    add("list", show)
    add("rm", remove, (["name"], {}))
    add("cancel", cancel, (["id"], {}))
    add("_answer", answer, (["id"], {}), (["--decline"], flag))
    a = p.parse_args()
    a.fn(a)


main()
`;
