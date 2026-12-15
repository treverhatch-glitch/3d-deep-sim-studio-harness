# Pipeline slot 2 on Windows: suspending a process tree

`harness/slot2.mjs` suspends the next batch's check ahead (slot 2) when the machine's commit headroom drops under
`pipeline.commitFloorGb`, and resumes it when the headroom has held for `pipeline.hysteresisMin` minutes. On Linux and
macOS it sends SIGSTOP / SIGCONT itself. Node has no suspend on Windows, so the studio names two commands. Without
them, slot 2 is ended instead of suspended (and says so once).

The two scripts here walk the process tree from the given pid (Win32_Process parent links) and call
`NtSuspendProcess` / `NtResumeProcess` from ntdll through `Add-Type`. Exit code 0 means every process was reached.

Copy them somewhere stable (for example the studio checkout) and add to `studio/game.json` (a protected file: the
owner approves the change). `{pid}` is replaced with the slot-2 child's pid:

```json
"pipeline": {
  "suspendCmd": ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:/studio/studio/handoff/pipeline/suspend-tree.ps1", "-ProcessId", "{pid}"],
  "resumeCmd": ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:/studio/studio/handoff/pipeline/resume-tree.ps1", "-ProcessId", "{pid}"]
}
```

Try them by hand on a harmless process first (`notepad`, then its pid): it must stop responding after the suspend and
come back after the resume. A suspended process keeps its memory committed: suspension stops growth, it frees nothing.
Untested on a real Windows machine by the harness's own tests (they run stand-in commands).
