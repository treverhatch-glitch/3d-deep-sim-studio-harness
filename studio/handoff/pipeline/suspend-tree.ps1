# Suspends a process and every descendant (NtSuspendProcess). Used by pipeline.suspendCmd; exit 0 when all were suspended.
param([Parameter(Mandatory = $true)][int]$ProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Slot2 -Name Nt -MemberDefinition @'
[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr handle);
[DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr handle);
'@
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
$tree = New-Object System.Collections.Generic.List[int]
$tree.Add($ProcessId)
for ($i = 0; $i -lt $tree.Count; $i++) {
  foreach ($p in $all) { if ($p.ParentProcessId -eq $tree[$i] -and -not $tree.Contains([int]$p.ProcessId)) { $tree.Add([int]$p.ProcessId) } }
}
$failed = 0
foreach ($id in $tree) {
  try { $h = (Get-Process -Id $id).Handle; if ([Slot2.Nt]::NtSuspendProcess($h) -ne 0) { $failed++ } } catch { $failed++ }
}
if ($failed -gt 0) { exit 1 } else { exit 0 }
