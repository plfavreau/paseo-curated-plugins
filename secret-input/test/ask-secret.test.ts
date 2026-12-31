import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { ASK_SECRET_CLI } from "../server/ask-secret-cli";

const VALUE = "sk_fake_0123456789+/abcDEF";
let dir = "";
let agent: Record<string, string> = {};
const cli = (args: string[], input?: string, env: Record<string, string> = agent) => {
  const r = spawnSync("python3", [join(dir, "ask-secret"), ...args], { input, encoding: "utf8", env: { PATH: process.env.PATH!, HOME: dir, ASK_SECRET_DIR: join(dir, "s"), ...env } });
  return { code: r.status, out: r.stdout, all: r.stdout + r.stderr };
};
const requests = () => readdirSync(join(dir, "s/requests")).map((f) => JSON.parse(readFileSync(join(dir, "s/requests", f), "utf8")));
const give = (name: string, value: string, ...flags: string[]) => {
  assert.equal(cli(["request", name, "--why", "test", ...flags]).code, 0);
  return JSON.parse(cli(["_answer", requests().find((r) => r.name === name).id], value).out);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ask-secret-"));
  writeFileSync(join(dir, "ask-secret"), ASK_SECRET_CLI);
  agent = { PASEO_AGENT_ID: "a1" };
});

test("a request holds the name and the reason, the answer stores a private file", () => {
  const r = give("API_KEY", `  ${VALUE}\n`);
  assert.deepEqual(r, { ok: true, name: "API_KEY", state: "saved", message: "API_KEY is saved. Carry on." });
  assert.equal(readFileSync(join(dir, "s/values/API_KEY"), "utf8"), VALUE);
  assert.equal(statSync(join(dir, "s/values/API_KEY")).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "s/values")).mode & 0o777, 0o700);
  assert.deepEqual(requests(), []);
});

test("the agent is woken once, after the last of its requests", () => {
  for (const n of ["ONE", "TWO"]) cli(["request", n, "--why", "x"]);
  cli(["request", "OTHER", "--why", "x"], undefined, { PASEO_AGENT_ID: "a2" });
  const id = (n: string) => requests().find((r) => r.name === n).id;
  assert.equal(JSON.parse(cli(["_answer", id("ONE")], "v1").out).message, null);
  assert.equal(JSON.parse(cli(["_answer", id("TWO"), "--decline"]).out).message, "ONE is saved. I did not give TWO. Carry on.");
  assert.deepEqual(requests().map((r) => r.name), ["OTHER"]);
});

test("asking twice keeps one request; a stored name is not asked again without --again", () => {
  cli(["request", "K_1", "--why", "x"]);
  cli(["request", "K_1", "--why", "y"]);
  assert.deepEqual(requests().map((r) => r.why), ["y"]);
  cli(["_answer", requests()[0].id], "abc");
  assert.match(cli(["request", "K_1", "--why", "x"]).out, /already stored/);
  assert.equal(requests().length, 0);
  cli(["request", "K_1", "--why", "x", "--again"]);
  assert.equal(requests()[0].replaces, true);
});

test("hermes and paseo agents are told apart", () => {
  cli(["request", "K_2", "--why", "x"], undefined, { HERMES_HOME: dir, HERMES_SESSION_ID: "s1" });
  assert.deepEqual(requests()[0].origin.kind, "hermes");
  assert.equal(requests()[0].origin.session, "s1");
  assert.notEqual(cli(["request", "K_3", "--why", "x"], undefined, {}).code, 0);
});

test("run and pipe give the value to the command and mask it in the output, encoded or cut", () => {
  give("API_KEY", VALUE);
  const py = `import os,sys,time,base64,urllib.parse as u
v=os.environ["API_KEY"]
print(v, base64.b64encode(v.encode()).decode(), u.quote(v,safe=""))
sys.stdout.write("a"+v[:9]); sys.stdout.flush(); time.sleep(.2); print(v[9:]+"b")
print("err "+v, file=sys.stderr); sys.exit(3)`;
  const r = cli(["run", "API_KEY", "--", "python3", "-c", py]);
  assert.equal(r.code, 3);
  assert.equal(r.out, "[secret:API_KEY] [secret:API_KEY] [secret:API_KEY]\na[secret:API_KEY]b\n");
  assert.ok(!r.all.includes(VALUE));
  assert.equal(cli(["pipe", "API_KEY", "--", "wc", "-c"]).out.trim(), String(VALUE.length));
  assert.equal(cli(["pipe", "API_KEY", "--", "cat"]).out, "[secret:API_KEY]");
});

test("put adds or replaces one line and keeps the file's mode", () => {
  give("API_KEY", VALUE);
  const f = join(dir, "x.env");
  writeFileSync(f, "A=1\nexport TOKEN=old\nB=2\n", { mode: 0o644 });
  assert.ok(!cli(["put", "API_KEY", f, "--key", "TOKEN"]).all.includes(VALUE));
  cli(["put", "API_KEY", f]);
  assert.equal(readFileSync(f, "utf8"), `A=1\nexport TOKEN=${VALUE}\nB=2\nAPI_KEY=${VALUE}\n`);
  assert.equal(statSync(f).mode & 0o777, 0o644);
  cli(["put", "API_KEY", join(dir, "new.env")]);
  assert.equal(statSync(join(dir, "new.env")).mode & 0o777, 0o600);
});

test("fill replaces placeholders; several lines survive", () => {
  const pem = "-----BEGIN X-----\nabcdefghijklmnopqrst\n-----END X-----";
  give("PEM", pem, "--multiline");
  assert.notEqual(cli(["put", "PEM", join(dir, "x.env")]).code, 0);
  writeFileSync(join(dir, "c.txt"), "<{{secret:PEM}}>");
  cli(["fill", join(dir, "c.txt")]);
  assert.equal(readFileSync(join(dir, "c.txt"), "utf8"), `<${pem}>`);
  assert.ok(!cli(["run", "PEM", "--", "sh", "-c", 'echo "$PEM"']).all.includes("abcdefghij"));
});

test("bad names and closed requests are refused", () => {
  assert.notEqual(cli(["request", "../x", "--why", "x"]).code, 0);
  assert.notEqual(cli(["run", "NOPE", "--", "true"]).code, 0);
  cli(["request", "K_4", "--why", "x"]);
  assert.equal(JSON.parse(cli(["_answer", "ffffffffffff"], "v").out).ok, false);
  assert.equal(JSON.parse(cli(["_answer", requests()[0].id], " \n").out).ok, false);
  assert.equal(requests().length, 1);
});
