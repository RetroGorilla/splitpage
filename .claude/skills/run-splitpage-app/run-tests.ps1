# Run the Splitpage test suites and report pass/fail.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .claude/skills/run-splitpage-app/run-tests.ps1
#   ... -Only 02            run just the suite whose filename starts with 02
#   ... -Headed             watch it happen in a real Edge window (forces -Parallel 1)
#   ... -Port 9601 -CdpPort 10201   pin the port bases instead of auto-picking
#
# Each suite gets its own driver process, its own server port and its own
# browser, so one wedged suite cannot take the others down with it. Up to
# -Parallel suites run at once; nothing is shared between them (distinct
# ports, distinct Edge profiles, distinct log files), which is what makes
# the lanes safe. When -Port/-CdpPort are omitted the bases are auto-picked
# (see below) so two runs on the same machine - two worktrees, two agents -
# don't fight over the same fixed ports. Two runs are also safe together on
# why: Edge too: this runner and each driver.mjs tag profiles with the run's id, so a sweep takes only its own run's.

[CmdletBinding()]
param(
  [string]$Only,
  [int]$Port = 0,
  [int]$CdpPort = 0,
  [int]$TimeoutSec = 180,
  [int]$Parallel,
  [switch]$Headed,
  [string]$LogDir
)

$ErrorActionPreference = 'Stop'
$FreezeCaches = $env:SPLITPAGE_FREEZE_CACHES -eq '1'
$DocumentGuard = $env:SPLITPAGE_DOCUMENT_GUARD -eq '1'
$here  = $PSScriptRoot
. (Join-Path $here 'edge-names.ps1')
$tests = Join-Path $here 'tests'
$logs  = if ($LogDir) { $LogDir } else { Join-Path $env:TEMP 'splitpage-testlogs' }
New-Item -ItemType Directory -Force -Path $logs | Out-Null
Remove-Item (Join-Path $logs 'digest.txt'), (Join-Path $logs 'verdicts.json') -ErrorAction SilentlyContinue
function Get-DefaultLanes([int]$Processors, [int]$OtherRuns, $FreeBytes) {
  $lanes = [Math]::Floor($Processors * 9 / 16 / ($OtherRuns + 1))
  if ($null -ne $FreeBytes) {
    # why: driver plus Edge peaked at 0.47-0.51 GB a lane (4 and 8 lanes); 4 GB stays for whoever is using the PC
    $lanes = [Math]::Min($lanes, [Math]::Floor(($FreeBytes - 4GB) / 0.5GB))
  }
  return [int][Math]::Max(1, $lanes)
}

if ($Headed) { $Parallel = 1 }
elseif (-not $PSBoundParameters.ContainsKey('Parallel')) {
  try {
    $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID").ParentProcessId
    $otherRuns = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe' OR Name = 'pwsh.exe'" |
      Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne $parentId -and $_.CommandLine -match 'run-tests\.ps1' }).Count
  } catch { $otherRuns = 0 }
  $free = $null
  try {
    $freeKb = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    if ($null -ne $freeKb) { $free = [long]$freeKb * 1KB }
  } catch {}
  $byCpu = Get-DefaultLanes ([Environment]::ProcessorCount) $otherRuns $null
  $Parallel = Get-DefaultLanes ([Environment]::ProcessorCount) $otherRuns $free
  if ($otherRuns) { Write-Host ("{0} other run-tests.ps1 run(s) on this machine; this run takes {1} lanes" -f $otherRuns, $Parallel) }
  if ($Parallel -lt $byCpu) { Write-Host ("only {0:n1} GB of memory is free; this run takes {1} lanes instead of {2}" -f ($free / 1GB), $Parallel, $byCpu) }
}
if ($Parallel -lt 1) { $Parallel = 1 }

# Start-Process returns Edge's launcher, which hands off to a process tree and
# exits - so the driver's own Stop-Process kills a corpse and leaves the real
# browser running. Worse, this runner kills the driver the moment it sees the
# RESULT line, which can be before that teardown runs at all. Left alone the
# orphans pile up (20 of them after one six-suite run) until a later suite's
# browser is too slow to answer and its CDP socket times out on the very first
# command - a suite that passes alone and fails in a full run.
#
# Matched on the profile directory, never on the process name: killing every
# msedge.exe would take down the browser the person running the tests is
# reading this in. And matched on a tag this run minted, not on the bare
# "splitpage-edge-*" glob, so a second concurrent run-tests.ps1 on this
# machine (different runId) is never swept - that used to kill a second
# run's browser mid-suite with "The WebSocket is in an invalid state
# ('Aborted')". With parallel lanes the same reasoning applies INSIDE a run:
# why: each suite gets its own tag "<runId>s<NN>", and driver.mjs appends "-" and 8 random hex digits to it,
# so the per-suite sweep below only touches that suite's browsers and never
# a sibling lane's live one. The final sweep uses the bare runId prefix and
# takes everything this run left behind.
function Clear-SplitpageEdge([string]$Tag, [string]$DriverLog) {
  try {
    $left = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction Stop |
      Where-Object { $_.CommandLine -and $_.CommandLine -like "*splitpage-edge-$Tag*" })
    $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if ($left) { Wait-Process -Id $left.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }
    if ($DriverLog -and (Test-Path $DriverLog)) {
      # why: a driver killed before its own clean-up leaves its browser's name, which only its log can tell
      foreach ($m in @(Select-String -Path $DriverLog -Pattern "profile=(splitpage-edge-$Tag-[0-9a-f]{8})")) {
        Remove-EdgeProfileName $m.Matches[0].Groups[1].Value
      }
    }
  } catch { Write-Host "    browser clean-up failed for ${Tag}: $($_.Exception.Message)" }
}

# why: a killed browser holds its profile folder until it exits, which can take 20 s on a busy machine
function Remove-RunProfiles([string]$Id) {
  $deadline = (Get-Date).AddSeconds(60)
  do {
    $left = @(Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter "splitpage-edge-${Id}s*" -ErrorAction SilentlyContinue)
    $left | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    $left = @($left | Where-Object { Test-Path -LiteralPath $_.FullName })
    if ($left) { Start-Sleep -Seconds 1 }
  } while ($left -and (Get-Date) -lt $deadline)
}

$RunId = [guid]::NewGuid().ToString('N').Substring(0, 8)
Clear-SplitpageEdge $RunId

$files = Get-ChildItem -Path $tests -Filter '*.txt' | Sort-Object Name
if ($Only) { $files = $files | Where-Object { $_.Name -like "$Only*" } }
if (-not $files) { Write-Host "no test files matched"; exit 1 }

# Auto-pick free port bases when the caller didn't pin one. Each suite i gets
# ports ($Port + $i) / ($CdpPort + $i), so the block each run actually needs
# is base+1 .. base+files.Count on both ranges. Two suites on one machine
# (different worktrees, two agents) used to collide on the old fixed
# defaults (9601/10201) and fail with "static server did not come up" -
# instead, derive a starting base from a stable hash of this worktree's own
# path (so two worktrees rarely even try the same block), probe every port
# the run needs with a real TcpListener bind, and step the base forward by
# 100 until the whole block is free on both ranges at once. An explicit
# -Port/-CdpPort bypasses this entirely and is used as-is, as before.
function Test-PortFree([int]$p) {
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), $p)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch { return $false }
}

function Get-StableSeed([string]$s) {
  $md5 = [System.Security.Cryptography.MD5]::Create()
  try {
    $bytes = $md5.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($s))
    return [BitConverter]::ToUInt32($bytes, 0)
  } finally { $md5.Dispose() }
}

$autoPort = -not $PSBoundParameters.ContainsKey('Port')
$autoCdp  = -not $PSBoundParameters.ContainsKey('CdpPort')
if ($autoPort -or $autoCdp) {
  $seed     = Get-StableSeed $here
  $portBase = 20000 + ([int]($seed % 100)) * 100         # 20000..29900
  $cdpBase  = 30000 + ([int](($seed / 100) % 100)) * 100 # 30000..39900
  while ($true) {
    $free = $true
    for ($k = 1; $k -le $files.Count; $k++) {
      if ($autoPort -and -not (Test-PortFree ($portBase + $k))) { $free = $false }
      if ($autoCdp  -and -not (Test-PortFree ($cdpBase  + $k))) { $free = $false }
    }
    if ($free) { break }
    if ($autoPort) { $portBase += 100 }
    if ($autoCdp)  { $cdpBase  += 100 }
  }
  if ($autoPort) { $Port = $portBase }
  if ($autoCdp)  { $CdpPort = $cdpBase }
  Write-Host "auto-picked port bases: Port=$Port CdpPort=$CdpPort"
}
Write-Host ("running {0} suite(s), {1} at a time" -f $files.Count, $Parallel)
if ($FreezeCaches) { Write-Host 'cache freezing on (SPLITPAGE_FREEZE_CACHES=1): every suite opens the app with freeze-caches=1' }
if ($DocumentGuard) { Write-Host 'document guard on (SPLITPAGE_DOCUMENT_GUARD=1): every suite opens the app with document-guard=1' }

# One lane record per suite. Lanes are started in file order as slots free
# up; results are printed in the order lanes FINISH, each line prefixed with
# the suite name so interleaving is never ambiguous.
function New-Lane($f, [int]$n) {
  return [pscustomobject]@{
    Index = $n; File = $f; Tag = ('{0}s{1:d2}' -f $RunId, $n); Token = [guid]::NewGuid().ToString('N')
    Out = Join-Path $logs ($f.BaseName + '.out.txt')
    Err = Join-Path $logs ($f.BaseName + '.err.txt')
    Proc = $null; Watch = $null; Done = $false; DoneAt = $null; Reported = $false; TimedOut = $false
  }
}

$lanes = @()
$i = 0
foreach ($f in $files) {
  $i++
  $lanes += New-Lane $f $i
}

function Get-DriverArgs($lane) {
  $a = @(
    ('"{0}"' -f (Join-Path $here 'driver.mjs')),
    '--port', ($Port + $lane.Index), '--cdp-port', ($CdpPort + $lane.Index), '--script', ('"{0}"' -f $lane.File.FullName),
    '--result-token', $lane.Token, '--run-id', $lane.Tag
  )
  if ($Headed) { $a += '--headed' }
  if ($FreezeCaches) { $a += '--freeze-caches' }
  if ($DocumentGuard) { $a += '--document-guard' }
  return ,$a
}

function Start-Lane($lane) {
  Remove-Item $lane.Out, $lane.Err -ErrorAction SilentlyContinue
  $a = Get-DriverArgs $lane
  Write-Host ("--- {0} (started)" -f $lane.File.Name)
  $lane.Proc = Start-Process node -ArgumentList $a -RedirectStandardOutput $lane.Out `
               -RedirectStandardError $lane.Err -PassThru -NoNewWindow
  $lane.Watch = [Diagnostics.Stopwatch]::StartNew()
}

# WaitForExit() on a redirected process can hang past the child's own exit,
# so poll the log for the RESULT line the driver always prints last. Once it
# is there, give the driver up to 5 s to reach its own finally block before
# killing it - it prints RESULT first and tears the browser down after.
function Test-LaneFinished($lane) {
  if ($lane.Done) {
    if ($lane.Proc.HasExited) { return $true }
    if (((Get-Date) - $lane.DoneAt).TotalSeconds -ge 5) { try { $lane.Proc.Kill() } catch {}; return $true }
    return $false
  }
  $resultSeen = (Test-Path $lane.Out) -and (Select-String -Path $lane.Out -Pattern ('^RESULT:.* \[run ' + [regex]::Escape($lane.Token) + '\]$') -Quiet)
  if ($resultSeen -or ($lane.Proc.HasExited -and $lane.Watch.Elapsed.TotalSeconds -gt 3)) {
    $lane.Done = $true; $lane.DoneAt = Get-Date
    return (Test-LaneFinished $lane)
  }
  if ($lane.Watch.Elapsed.TotalSeconds -ge $TimeoutSec) {
    $lane.Done = $true; $lane.TimedOut = $true
    try { $lane.Proc.Kill() } catch {}
    return $true
  }
  return $false
}

$totalChecks = 0; $totalFail = 0; $suiteFail = 0
$laneVerdicts = @()
$notStarted = New-Object System.Collections.ArrayList

function Count-FailedSuite {
  $script:suiteFail++
  $script:totalChecks++
  $script:totalFail++
}

function Report-Lane($lane) {
  $name = $lane.File.Name
  $c0 = $script:totalChecks; $f0 = $script:totalFail; $s0 = $script:suiteFail
  # Sweep this lane's own leftover browsers only (see Clear-SplitpageEdge).
  Clear-SplitpageEdge $lane.Tag $lane.Err

  if ($lane.TimedOut) {
    Write-Host ("--- {0}: TIMED OUT after {1}s" -f $name, $TimeoutSec) -ForegroundColor Red
    Count-FailedSuite
    $script:laneVerdicts += [pscustomobject]@{ name = [IO.Path]::GetFileNameWithoutExtension($name); failed = $true; timedOut = $true; checks = $script:totalChecks - $c0; failedChecks = $script:totalFail - $f0; result = $null }
    if (Test-Path $lane.Out) { Get-Content $lane.Out -Encoding UTF8 | Select-Object -Last 8 | ForEach-Object { Write-Host "    $_" } }
    return
  }

  $lines = @(Get-Content $lane.Out -Encoding UTF8 -ErrorAction SilentlyContinue)
  $tail = ' [run ' + $lane.Token + ']'
  $result = ($lines | Where-Object { $_ -match '^RESULT:' -and $_.EndsWith($tail) } | Select-Object -Last 1)
  if ($result) { $result = $result.Substring(0, $result.Length - $tail.Length) }
  $driverResult = if ($result) { [string]$result } else { $null }
  $failed = ($result -match 'FAILED') -or (-not $result)
  Write-Host ("--- {0}" -f $name)
  foreach ($l in $lines) {
    # -cmatch, not -match: PowerShell's -match is case-insensitive, so the
    # page's own lowercase "error: ..." console noise was being reported as
    # a driver failure.
    if ($l -cmatch '^FAIL')  { Write-Host "    $l" -ForegroundColor Red }
    elseif ($l -cmatch '^ *(expected|actual):') { Write-Host "    $l" -ForegroundColor Red }
    elseif ($l -cmatch '^ERROR') { Write-Host "    $l" -ForegroundColor Red }
    elseif ($l -cmatch '^NOT STARTED') { Write-Host "    $l" -ForegroundColor Red }
  }
  if ($lines | Where-Object { $_ -cmatch '^NOT STARTED' }) { [void]$script:notStarted.Add($name) }
  $counted = $false
  $unreadable = 'unreadable RESULT line'
  if ($result -match '^RESULT: (\d+)/(\d+)') {
    $ran = [int]$Matches[2]; $ok = [int]$Matches[1]
    if ($ran -eq 0) { $unreadable = 'no checks ran' }
    elseif ($ok -gt $ran) { $unreadable = 'more passed than ran' }
    else {
      $script:totalChecks += $ran
      $script:totalFail   += ($ran - $ok)
      $counted = $true
      if ($ok -lt $ran) { $failed = $true }
    }
  }
  if (-not $result) { $result = 'RESULT: (driver exited without a RESULT line) FAILED' }
  elseif (-not $counted) { $failed = $true; $result = "$result ($unreadable, counted as one failed check)" }
  if ($failed) {
    if ($counted) { $script:suiteFail++ } else { Count-FailedSuite }
    Write-Host "    $result" -ForegroundColor Red
  }
  else { Write-Host "    $result" -ForegroundColor Green }
  $script:laneVerdicts += [pscustomobject]@{ name = [IO.Path]::GetFileNameWithoutExtension($name); failed = ($script:suiteFail -gt $s0); timedOut = $false; checks = $script:totalChecks - $c0; failedChecks = $script:totalFail - $f0; result = $driverResult }
}

$pending = [System.Collections.Generic.Queue[object]]::new()
foreach ($lane in $lanes) { $pending.Enqueue($lane) }
$active = New-Object System.Collections.ArrayList

while ($pending.Count -gt 0 -or $active.Count -gt 0) {
  while ($pending.Count -gt 0 -and $active.Count -lt $Parallel) {
    $lane = $pending.Dequeue()
    Start-Lane $lane
    [void]$active.Add($lane)
  }
  Start-Sleep -Milliseconds 500
  foreach ($lane in @($active)) {
    if (Test-LaneFinished $lane) {
      Report-Lane $lane
      $active.Remove($lane)
    }
  }
}

Clear-SplitpageEdge $RunId
Remove-RunProfiles $RunId

function Write-Verdict([int]$SuiteCount) {
  Write-Host ''
  $passed = $script:totalChecks - $script:totalFail
  if ($FreezeCaches) { Write-Host 'caches were frozen (freeze-caches=1) for every suite' }
  if ($DocumentGuard) { Write-Host 'the document was guarded (document-guard=1) for every suite' }
  if ($script:suiteFail -gt 0) {
    Write-Host "FAILED - $passed/$($script:totalChecks) checks passed across $SuiteCount suite(s), $($script:suiteFail) suite(s) failed" -ForegroundColor Red
    if ($script:notStarted.Count -gt 0) {
      Write-Host ("{0} suite(s) never started and count as failed: {1}" -f $script:notStarted.Count, ($script:notStarted -join ', ')) -ForegroundColor Red
    }
    Write-Host "logs: $logs"
    return 1
  }
  Write-Host "ALL PASS - $passed/$($script:totalChecks) checks across $SuiteCount suite(s)" -ForegroundColor Green
  Write-Host "logs: $logs"
  return 0
}

function Write-Digest {
  $digest = Join-Path $logs 'digest.txt'
  $verdicts = Join-Path $logs 'verdicts.json'
  $json = ConvertTo-Json -InputObject @{ timeoutSec = $TimeoutSec; suites = @($laneVerdicts) } -Compress -Depth 4
  [IO.File]::WriteAllText($verdicts, $json, (New-Object System.Text.UTF8Encoding $false))
  $module = Join-Path (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $here))) 'tools\failure-digest.mjs'
  $names = ($files | ForEach-Object { $_.BaseName }) -join ','
  try {
    & node $module --logs $logs --out $digest --suites $names --verdicts $verdicts
    if ($LASTEXITCODE -ne 0) { Write-Host "digest not written: failure-digest.mjs exited with code $LASTEXITCODE (see stderr)" -ForegroundColor Yellow }
  }
  catch { Write-Host "digest not written: $($_.Exception.Message)" -ForegroundColor Yellow }
  if (Test-Path $digest) { Write-Host $digest }
}

$code = Write-Verdict $files.Count
Write-Digest
exit $code
