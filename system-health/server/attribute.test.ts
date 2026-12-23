import assert from "node:assert/strict";
import test from "node:test";
import { attribute, groupProcesses, processLabel, unusedFolders, type Proc } from "./attribute.ts";
import { parseDu } from "./disk.ts";

const DAEMON = 10;
const context = {
  daemonPid: DAEMON,
  home: "/root",
  agentWorkspaces: new Map([["agent-b", "wks_b"]]),
  workspaces: [
    { id: "wks_a", title: "A", dir: "/root/wt/a" },
    { id: "wks_b", title: "B", dir: "/root/wt/b" },
    { id: "wks_home", title: "Home", dir: "/root" },
  ],
};
const proc = (pid: number, ppid: number, extra: Partial<Proc> = {}): Proc => ({ pid, ppid, label: `p${pid}`, value: 1, ...extra });
const daemon = proc(DAEMON, 1, { cwd: "/root" });

test("children count for the workspace of the agent that started them, wherever they run", () => {
  const owner = attribute([daemon, proc(11, DAEMON, { workspaceId: "wks_a" }), proc(12, 11, { cwd: "/root/wt/b" })], context);
  assert.equal(owner.get(12), "wks_a");
});

test("a process whose parent died keeps its workspace through its own id", () => {
  assert.equal(attribute([daemon, proc(12, 1, { workspaceId: "wks_a" })], context).get(12), "wks_a");
});

test("older daemons: agent id, then folder, and a shared agent server stays unassigned", () => {
  const owner = attribute([
    daemon,
    proc(20, DAEMON, { cwd: "/root/.paseo/opencode-home" }),
    proc(21, 20, { agentId: "agent-b", cwd: "/root" }),
    proc(22, 20, { cwd: "/root/wt/a/apps" }),
    proc(23, 22, { cwd: "/tmp" }),
  ], context);
  assert.equal(owner.get(20), undefined);
  assert.equal(owner.get(21), "wks_b");
  assert.equal(owner.get(22), "wks_a");
  assert.equal(owner.get(23), "wks_a");
});

test("a folder name that only starts like a workspace, or the home folder, is not a match", () => {
  const owner = attribute([proc(30, 1, { cwd: "/root/wt/a-copy" }), proc(31, 1, { cwd: "/root" })], context);
  assert.equal(owner.size, 0);
});

test("ids the daemon itself inherited are not attributed to that workspace", () => {
  const ids = { workspaceId: "wks_a", agentId: "agent-a" };
  const owner = attribute([{ ...daemon, ...ids }, proc(40, DAEMON, ids), proc(41, DAEMON, { workspaceId: "wks_b", agentId: "agent-b" })], context);
  assert.equal(owner.get(40), undefined);
  assert.equal(owner.get(41), "wks_b");
});

test("every process lands in exactly one group", () => {
  const groups = groupProcesses([
    daemon,
    proc(11, DAEMON, { workspaceId: "wks_a", value: 5, label: "opencode" }),
    proc(12, 11, { value: 3, label: "opencode" }),
    proc(13, 1, { workspaceId: "wks_gone", value: 2 }),
    proc(14, 1, { value: 4 }),
  ], context);
  assert.deepEqual(groups.map((g) => [g.kind, g.value]), [["workspace", 8], ["outside", 4], ["closed", 2], ["paseo", 1]]);
  assert.deepEqual(groups[0].items, [{ label: "opencode", count: 2, value: 8 }]);
});

test("labels name the app or script and never show arguments", () => {
  assert.equal(processLabel("/Applications/Dia.app/Contents/MacOS/Dia", []), "Dia");
  assert.equal(processLabel("/usr/bin/node", ["/x/node_modules/.bin/vite", "--token=secret"]), "node vite");
  assert.equal(processLabel("/usr/bin/python3", ["-c", "print('secret')"]), "python3");
  assert.equal(processLabel("/usr/bin/python3", ["-m", "pytest"]), "python3 pytest");
  assert.equal(processLabel("/opt/chrome/chrome --type=renderer --user-data-dir=/home/me/profile --key=secret", []), "chrome");
  assert.equal(processLabel("Paseo Daemon", []), "Paseo Daemon");
  assert.equal(processLabel("curl", ["-H", "secret"]), "curl");
});

test("a workspace in the home folder does not hide unused worktrees", () => {
  assert.deepEqual(unusedFolders(["/root/wt/a", "/root/wt/old", "/root/wt/b"], context.workspaces, "/root"), ["/root/wt/old"]);
});

test("du output gives the total and drills into the folder that dominates", () => {
  const out = "900\t/w/repos/app\n50\t/w/repos/api\n1000\t/w/repos\n20\t/w/docs\n1100\t/w\n";
  const result = parseDu(out, "/w");
  assert.equal(result?.bytes, 1100 * 1024);
  assert.deepEqual(result?.folders.map((f) => f.path), ["repos/app", "docs"]);
  assert.equal(parseDu("900\t/w/repos\n", "/w"), null);
});
