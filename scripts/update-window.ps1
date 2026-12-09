param([switch]$SmokeTest)
$ErrorActionPreference = 'Stop'
$env:PYTHONIOENCODING = 'utf-8'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$taskRoot = Split-Path -Parent $PSScriptRoot
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$taskForm = New-Object System.Windows.Forms.Form
$taskForm.Text = '小爱 · 更新与恢复'
$taskForm.Size = New-Object System.Drawing.Size(620,470)
$taskForm.StartPosition = 'CenterScreen'
$taskForm.FormBorderStyle = 'FixedDialog'
$taskForm.MaximizeBox = $false
$taskForm.BackColor = [System.Drawing.Color]::FromArgb(48,33,55)
$taskForm.ForeColor = [System.Drawing.Color]::FromArgb(247,227,239)
$taskForm.Font = New-Object System.Drawing.Font('Microsoft YaHei UI',10)
$taskIcon = Join-Path $taskRoot 'Icons\aemeath-launcher.ico'
if(Test-Path -LiteralPath $taskIcon) { $taskForm.Icon = New-Object System.Drawing.Icon($taskIcon) }
$taskTitle = New-Object System.Windows.Forms.Label
$taskTitle.Text = '小爱一直在这里'
$taskTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI',17,[System.Drawing.FontStyle]::Bold)
$taskTitle.SetBounds(24,24,550,38)
$taskForm.Controls.Add($taskTitle)
$taskStatus = New-Object System.Windows.Forms.Label
$taskStatus.Text = '正在检查当前版本与存储…'
$taskStatus.SetBounds(26,80,548,170)
$taskForm.Controls.Add($taskStatus)
$taskNote = New-Object System.Windows.Forms.Label
$taskNote.Text = '下载和检查时可以继续使用小爱。安装或恢复前，请保存草稿并从应用菜单完全退出 Codex。'
$taskNote.SetBounds(26,258,548,60)
$taskForm.Controls.Add($taskNote)
$script:taskJob = $null
$script:taskResultPath = $null
$script:taskAction = $null
$script:taskButtons = @()
$taskNode = (Get-Command node.exe -ErrorAction Stop).Source
$taskPython = (Get-Command python.exe -ErrorAction Stop).Source
$taskPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
function Start-TaskOperation([string]$Action) {
 if ($script:taskJob) { return }
 try {
 $script:taskAction = $Action
 foreach ($button in $script:taskButtons) { $button.Enabled = $false }
 $taskStatus.Text = '正在处理，请稍候…'
 $taskJobDirectory = Join-Path $taskRoot ('updates\ui\' + $PID)
 [System.IO.Directory]::CreateDirectory($taskJobDirectory) | Out-Null
 $script:taskResultPath = Join-Path $taskJobDirectory 'result.json'
 $taskErrorPath = Join-Path $taskJobDirectory 'error.log'
 $taskExe = $taskNode
 $taskOperation = if($Action -eq 'apply'){'install'}else{$Action}
 $taskArguments = '"' + (Join-Path $taskRoot 'scripts\auto-care.mjs') + '" ' + $taskOperation
 $script:taskJob = Start-Process -FilePath $taskExe -ArgumentList $taskArguments -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput $script:taskResultPath -RedirectStandardError $taskErrorPath -PassThru
 } catch {
  $taskStatus.Text = $_.Exception.Message
  $script:taskJob = $null
  foreach ($button in $script:taskButtons) { $button.Enabled = $true }
 }
}
function Add-TaskButton([string]$Text,[int]$Left,[int]$Top,[scriptblock]$Handler) {
 $button = New-Object System.Windows.Forms.Button
 $button.Text = $Text
 $button.SetBounds($Left,$Top,170,38)
 $button.FlatStyle = 'Flat'
 $button.BackColor = [System.Drawing.Color]::FromArgb(95,62,91)
 $button.Add_Click($Handler)
 $taskForm.Controls.Add($button)
 $script:taskButtons += $button
}
Add-TaskButton '检查在线主题' 26 332 { Start-TaskOperation 'check' }
Add-TaskButton '自动检查并准备' 216 332 { Start-TaskOperation 'download' }
Add-TaskButton '安装并打开' 406 332 { Start-TaskOperation 'apply' }
Add-TaskButton '恢复上一版' 26 382 { Start-TaskOperation 'recover' }
Add-TaskButton '打开小爱' 216 382 {
 Start-Process -FilePath $taskPowerShell -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+(Join-Path $taskRoot 'scripts\launch-window.ps1')+'" -LaunchMode original') -WorkingDirectory $taskRoot -WindowStyle Hidden
}
Add-TaskButton '刷新状态' 406 382 { Start-TaskOperation 'status' }
$taskTimer = New-Object System.Windows.Forms.Timer
$taskTimer.Interval = 350
$taskTimer.Add_Tick({
 if (-not $script:taskJob -or -not $script:taskJob.HasExited) { return }
 try {
  $taskResult = [System.IO.File]::ReadAllText($script:taskResultPath,[System.Text.Encoding]::UTF8) | ConvertFrom-Json
  if ($taskResult.error) { $taskStatus.Text = $taskResult.error }
  elseif ($script:taskAction -eq 'status') {
   $taskUsed = [math]::Round($taskResult.storage.bytes / 1000000000,2)
   $taskPhaseNames = @{idle='可以正常使用';prepared='更新已准备，等待退出后安装';applying='上次更新中断，可恢复上一版';restoring='上次恢复中断，可以继续恢复';trial='等待新窗口就绪检查';stable='更新已完成就绪检查';'rolled-back'='已恢复上一版'}
   $taskStateText = $taskPhaseNames[$taskResult.update.phase]
   if($taskResult.nativeUpdate.phase -eq 'prepared'){$taskStateText='原生更新已准备；日常入口会自动安装并先做隔离启动检查'}
   $taskStatus.Text = "当前小爱：$($taskResult.themeVersion)`nCodex 运行版本：$($taskResult.appVersion)`n项目占用：$taskUsed / 4 GB（背景目录除外）`n`n$taskStateText"
  } elseif ($script:taskAction -eq 'apply' -and $taskResult.requiresExit) { $taskStatus.Text = $taskResult.message } elseif ($taskResult.message -and $script:taskAction -ne 'apply') { $taskStatus.Text = $taskResult.message }
  elseif ($script:taskAction -eq 'apply') {
   if($taskResult.prepared -or $taskResult.applied -or $taskResult.phase -in @('idle','stable','rolled-back','trial')) {
    $taskStatus.Text = '准备打开小爱，启动后会检查主题是否就绪。'
    Start-Process -FilePath $taskPowerShell -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+(Join-Path $taskRoot 'scripts\launch-window.ps1')+'" -LaunchMode original -ResumeTrial') -WorkingDirectory $taskRoot -WindowStyle Hidden
   } else { $taskStatus.Text = '没有可安装的更新。' }
  } elseif ($taskResult.cancelled) { $taskStatus.Text = '已撤销待安装更新，现有小爱保持不变。' } elseif ($taskResult.restored) { $taskStatus.Text = "已恢复小爱 $($taskResult.themeVersion)。可以重新打开。" }
  else { $taskStatus.Text = '处理完成，可以刷新状态。' }
 } catch { $taskStatus.Text = '检查未完成，当前版本保持不变。请稍后重试。' }
 finally {
  $script:taskJob.Dispose();$script:taskJob=$null
  foreach ($button in $script:taskButtons) { $button.Enabled=$true }
 }
})
if (-not $SmokeTest) { $taskForm.Add_Shown({ Start-TaskOperation 'status'; $taskTimer.Start() }) }
$taskForm.Add_FormClosing({
 param($taskSender,$taskEventArgs)
 if ($script:taskJob -and -not $script:taskJob.HasExited) { $taskEventArgs.Cancel = $true; $taskStatus.Text = '当前操作仍在进行，完成后即可关闭窗口。' }
})
$taskForm.Add_FormClosed({ $taskTimer.Stop();$taskTimer.Dispose() })
if ($SmokeTest) {
 $taskForm.StartPosition = 'Manual'
 $taskForm.Location = New-Object System.Drawing.Point(-5000,-5000)
 $taskForm.ShowInTaskbar = $false
 $taskForm.Show()
 [System.Windows.Forms.Application]::DoEvents()
 $taskStatus.Text = '当前小爱：0.2.0（预览）' + [Environment]::NewLine + 'Codex 运行版本：26.1123.101703' + [Environment]::NewLine + '项目占用：检查中 / 4 GB（背景目录除外）' + [Environment]::NewLine + [Environment]::NewLine + '更新已准备，等待退出后安装'
 $taskBitmap = New-Object System.Drawing.Bitmap($taskForm.Width,$taskForm.Height)
 $taskForm.DrawToBitmap($taskBitmap,(New-Object System.Drawing.Rectangle(0,0,$taskForm.Width,$taskForm.Height)))
 $taskBitmap.Save((Join-Path $taskRoot 'diagnostics\managed-updates-0.2.0\updater-preview.png'),[System.Drawing.Imaging.ImageFormat]::Png)
 $taskBitmap.Dispose()
 @{title=$taskForm.Text;buttons=@($script:taskButtons | ForEach-Object {$_.Text});width=$taskForm.Width;height=$taskForm.Height} | ConvertTo-Json -Compress
 $taskForm.Dispose()
} else { [System.Windows.Forms.Application]::Run($taskForm) }
