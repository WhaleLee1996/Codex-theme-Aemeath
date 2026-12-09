$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$taskPackages = @(Get-AppxPackage -Name OpenAI.Codex | ForEach-Object {
    @{name=$_.Name; version=[string]$_.Version; installLocation=$_.InstallLocation}
})
$taskRuntimePrefix = (Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime') + [IO.Path]::DirectorySeparatorChar
$taskProcesses = @(Get-Process -Name ChatGPT,codex,codex-code-mode-host,codex-windows-sandbox-service,node,node_repl -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'ChatGPT' -or ($_.Path -and $_.Path.StartsWith($taskRuntimePrefix,[StringComparison]::OrdinalIgnoreCase)) } | ForEach-Object {
    @{pid=$_.Id; path=$_.Path; hasWindow=($_.MainWindowHandle -ne 0)}
})
@{packages=$taskPackages; processes=$taskProcesses} | ConvertTo-Json -Depth 4 -Compress
