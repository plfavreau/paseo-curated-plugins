import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import os from "node:os";
import { processLabel, type Proc } from "./attribute.ts";

const SAMPLE_MS = 1000;
/** Linux reports CPU time in USER_HZ, which is 100 on every platform Node supports. */
const TICKS_PER_SECOND = 100;

type Snapshot = Omit<Proc, "value"> & { rss: number };

/** Resolves with whatever was printed: ps and lsof exit non-zero when a process disappears midway. */
function output(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error && !stdout) reject(error);
      else resolve(stdout);
    });
  });
}

function paseoIds(environment: string) {
  return {
    workspaceId: environment.match(/(?:^|[\s\0])PASEO_WORKSPACE_ID=(wks_\w+)/)?.[1],
    agentId: environment.match(/(?:^|[\s\0])PASEO_AGENT_ID=([\w-]+)/)?.[1],
  };
}

/** Parses ps CPU time, `[[dd-]hh:]mm:ss[.cc]`, into seconds. */
function seconds(time: string): number {
  const [clock, days] = time.split("-").reverse();
  return clock.split(":").reduce((total, part) => total * 60 + Number(part), 0) + Number(days ?? 0) * 86_400;
}

async function macCpuTimes(): Promise<Map<number, number>> {
  const times = new Map<number, number>();
  for (const line of (await output("/bin/ps", ["-axo", "pid=,time="])).split("\n")) {
    const [pid, time] = line.trim().split(/\s+/);
    if (time) times.set(Number(pid), seconds(time));
  }
  return times;
}

async function macProcesses(): Promise<Snapshot[]> {
  const [executables, commands, environments, directories] = await Promise.all([
    output("/bin/ps", ["-axwwo", "pid=,ppid=,rss=,comm="]),
    output("/bin/ps", ["-axwwo", "pid=,command="]),
    output("/bin/ps", ["-axEwwo", "pid=,command="]),
    output("/usr/sbin/lsof", ["-a", "-u", String(os.userInfo().uid), "-d", "cwd", "-Fpn"]).catch(() => ""),
  ]);

  const byPid = (text: string) => new Map(text.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+) (.*)$/);
    return match ? [[Number(match[1]), match[2]] as const] : [];
  }));
  const commandOf = byPid(commands);
  const environmentOf = byPid(environments);

  const cwdOf = new Map<number, string>();
  let current = 0;
  for (const line of directories.split("\n")) {
    if (line[0] === "p") current = Number(line.slice(1));
    else if (line[0] === "n") cwdOf.set(current, line.slice(1));
  }

  return executables.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) return [];
    const pid = Number(match[1]);
    const executable = match[4];
    const command = commandOf.get(pid) ?? "";
    const args = command.startsWith(executable) ? command.slice(executable.length).trim().split(/\s+/) : [];
    const environment = (environmentOf.get(pid) ?? "").slice(command.length);
    return [{
      pid,
      ppid: Number(match[2]),
      rss: Number(match[3]) * 1024,
      label: processLabel(executable, args),
      cwd: cwdOf.get(pid),
      ...paseoIds(environment),
    }];
  });
}

async function linuxPids(): Promise<number[]> {
  return (await readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(Number);
}

async function linuxCpuTimes(): Promise<Map<number, number>> {
  const times = new Map<number, number>();
  await Promise.all((await linuxPids()).map(async (pid) => {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => null);
    if (!stat) return;
    // The name field can contain spaces and parentheses, so count from the last one.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    times.set(pid, (Number(fields[11]) + Number(fields[12])) / TICKS_PER_SECOND);
  }));
  return times;
}

async function linuxProcesses(): Promise<Snapshot[]> {
  const rows = await Promise.all((await linuxPids()).map(async (pid): Promise<Snapshot | null> => {
    const [status, cmdline, environment, cwd] = await Promise.all([
      readFile(`/proc/${pid}/status`, "utf8").catch(() => null),
      readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""),
      readFile(`/proc/${pid}/environ`, "utf8").catch(() => ""),
      readlink(`/proc/${pid}/cwd`).catch(() => undefined),
    ]);
    if (!status) return null;
    const [executable, ...args] = cmdline.split("\0").filter(Boolean);
    // A rewritten name comes as one string, so its arguments must be cut here: Linux paths rarely hold spaces.
    const program = executable?.split(/\s/)[0];
    const name = status.match(/^Name:\s*(.+)$/m)?.[1] ?? "unknown";
    return {
      pid,
      ppid: Number(status.match(/^PPid:\s*(\d+)/m)?.[1] ?? 0),
      rss: Number(status.match(/^VmRSS:\s*(\d+)/m)?.[1] ?? 0) * 1024,
      label: program ? processLabel(program, args) : name,
      cwd,
      ...paseoIds(environment),
    };
  }));
  return rows.filter((row) => row !== null);
}

const mac = process.platform === "darwin";
const snapshot = mac ? macProcesses : linuxProcesses;
const cpuTimes = mac ? macCpuTimes : linuxCpuTimes;

export async function processesByMemory(): Promise<Proc[]> {
  return (await snapshot()).map(({ rss, ...p }) => ({ ...p, value: rss }));
}

/** CPU used over one second, as a share of all cores so it adds up to the CPU reading. */
export async function processesByCpu(): Promise<Proc[]> {
  const before = await cpuTimes();
  const startedAt = performance.now();
  await new Promise((resolve) => setTimeout(resolve, SAMPLE_MS));
  const after = await cpuTimes();
  const capacity = ((performance.now() - startedAt) / 1000) * os.cpus().length;
  return (await snapshot()).map(({ rss: _rss, ...p }) => {
    const start = before.get(p.pid);
    const end = after.get(p.pid);
    const used = start === undefined || end === undefined ? 0 : Math.max(0, end - start);
    return { ...p, value: (used / capacity) * 100 };
  });
}
