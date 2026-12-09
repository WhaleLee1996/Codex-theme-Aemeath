param([int]$OwnerPid,[string]$Token)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$taskRoot=Split-Path -Parent $PSScriptRoot
$taskStatusFile=Join-Path $taskRoot 'updates\startup-progress.json'
$taskForm=New-Object System.Windows.Forms.Form
$taskForm.Text='小爱 · 自动准备'
$taskForm.Size=New-Object System.Drawing.Size(460,190)
$taskForm.StartPosition='CenterScreen'
$taskForm.FormBorderStyle='FixedDialog'
$taskForm.MaximizeBox=$false
$taskForm.BackColor=[System.Drawing.Color]::FromArgb(47,32,53)
$taskForm.ForeColor=[System.Drawing.Color]::FromArgb(250,229,242)
$taskLabel=New-Object System.Windows.Forms.Label
$taskLabel.SetBounds(24,24,398,90)
$taskLabel.Font=New-Object System.Drawing.Font('Microsoft YaHei UI',11)
$taskLabel.Text="正在检查小爱…`n完成后会自动打开。"
$taskForm.Controls.Add($taskLabel)
$taskTimer=New-Object System.Windows.Forms.Timer
$taskTimer.Interval=350
$taskTimer.Add_Tick({
 try {
  if(-not (Get-Process -Id $OwnerPid -ErrorAction SilentlyContinue)){$taskForm.Close();return}
  $taskState=[IO.File]::ReadAllText($taskStatusFile,[Text.Encoding]::UTF8) | ConvertFrom-Json
  if($taskState.token -ne $Token -or $taskState.state -ne 'working'){$taskForm.Close();return}
  $taskLabel.Text=$taskState.message+"`n`n完成后会自动打开。无需重复点击入口。"
 }catch{}
})
$taskForm.Add_Shown({$taskTimer.Start()})
$taskForm.Add_FormClosed({$taskTimer.Stop();$taskTimer.Dispose()})
[System.Windows.Forms.Application]::Run($taskForm)
