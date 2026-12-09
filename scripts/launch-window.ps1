param(
 [ValidateSet('original','isolated')][string]$LaunchMode='original',
 [switch]$Native,
 [switch]$WaitForExit,
 [switch]$ResumeTrial
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$taskRoot=Split-Path -Parent $PSScriptRoot
try {
 Set-Location -LiteralPath $taskRoot
 if($WaitForExit) {
  $taskDeadline=[DateTime]::UtcNow.AddSeconds(90)
  while($true) {
   $taskProcesses=@(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue)
   $taskLocked=$false
   $taskLockPath=Join-Path $taskRoot 'profiles\launcher.lock'
   if(Test-Path -LiteralPath $taskLockPath) {
    $taskOwner=0
    if([int]::TryParse([System.IO.File]::ReadAllText($taskLockPath).Trim(),[ref]$taskOwner)) { $taskLocked=$null -ne (Get-Process -Id $taskOwner -ErrorAction SilentlyContinue) }
   }
   if(-not $taskProcesses.Count -and -not $taskLocked) {break}
   if([DateTime]::UtcNow -gt $taskDeadline) {throw 'Codex 仍在运行，更新已保留。保存内容并完全退出后，再打开小爱即可。'}
   Start-Sleep -Milliseconds 500
  }
 }
 $taskNode=(Get-Command node.exe -ErrorAction Stop).Source
 $taskArgs=@((Join-Path $PSScriptRoot 'bootstrap.mjs'),"--$LaunchMode")
 if($Native){$taskArgs+='--native'}
 if($ResumeTrial){$env:AEMEATH_RESUME_TRIAL='1'}else{Remove-Item Env:AEMEATH_RESUME_TRIAL -ErrorAction SilentlyContinue}
 $ErrorActionPreference='Continue'
 $taskResult=(& $taskNode @taskArgs 2>&1 | Out-String).Trim()
 $taskExitCode=$LASTEXITCODE
 $ErrorActionPreference='Stop'
 if($taskExitCode -ne 0){throw $taskResult}
} catch {
 $taskFailure = $_.Exception.Message
 try {
  $taskErrorRecord = @{at=[DateTime]::UtcNow.ToString('o');mode=$LaunchMode;message=$taskFailure}
  [IO.Directory]::CreateDirectory((Join-Path $taskRoot 'diagnostics')) | Out-Null
  [IO.File]::WriteAllText((Join-Path $taskRoot 'diagnostics\last-startup-error.json'),($taskErrorRecord | ConvertTo-Json -Depth 3),[Text.UTF8Encoding]::new($false))
 } catch {}
 Add-Type -AssemblyName System.Windows.Forms
 [System.Windows.Forms.MessageBox]::Show($taskFailure,'小爱 Codex','OK','Information') | Out-Null
}
