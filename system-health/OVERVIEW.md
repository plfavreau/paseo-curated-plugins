System health adds a row at the top of the sidebar with three pills for CPU, RAM and disk usage on the daemon machine. Each pill is green below 80%, orange from 80% to 95%, and red above 95%. The readings refresh every 15 seconds.

Clicking the row opens a popover with each reading, its detail (load average, used and total memory, free disk space), a ↻ button on each row to re-read that one metric right away, and a Clean button. Clean sends a message to a Paseo session you pick, with the current readings filled in, so an agent you keep open can run another cleanup round. The plugin itself never deletes anything.

## Usage by workspace

Click CPU, RAM or DISK to see who uses it, biggest first. Expand a workspace for its top processes or folders, and open it from there.

A process belongs to a workspace through the id Paseo gives to the agents and terminals it starts, else through its parent process, else through the folder it runs in. The rest is grouped:

- Paseo, shared: the daemon, its plugins, and agent servers used by several workspaces. Older Paseo versions run one OpenCode server for all workspaces, and its usage cannot be split.
- Archived workspaces: processes still running after their workspace was archived.
- Outside Paseo: everything else on the machine.

Disk also lists the Paseo worktrees that no open workspace uses. Folders are measured in the background at low priority, which can take several minutes, and the result is kept for 30 minutes. Files that folders share, such as hard links from a package store, count in each folder, so deleting one can free less than its size. A workspace in the home folder has no size of its own.

Process names never include arguments, since those can hold secrets.

## Setup

Pick the receiving session in the popover, or under Settings, Plugins, System health. The same screen lets you edit the message; `{stats}` is replaced with the current readings.

## How the readings are taken

- CPU: busy share across all cores between two samples.
- RAM: on macOS, `memory_pressure` free percentage, which ignores the file cache macOS reports as used. Other systems use free memory from Node.
- Disk: used share of the data volume (`/System/Volumes/Data` on macOS, `/` elsewhere), matching `df`.

Readings come from the daemon host, so a remote host shows that machine's usage.
