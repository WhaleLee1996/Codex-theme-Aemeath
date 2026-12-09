param([Parameter(Mandatory=$true)][string]$Url)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Net.Http
$taskUri=[Uri]$Url
if($taskUri.Scheme -ne 'https' -or $taskUri.UserInfo) { throw '更新地址必须是无登录信息的 HTTPS 地址' }
$taskHandler=[System.Net.Http.HttpClientHandler]::new()
$taskHandler.AllowAutoRedirect=$false
# HttpClientHandler uses the configured Windows proxy, unlike a default Node fetch.
$taskClient=[System.Net.Http.HttpClient]::new($taskHandler)
$taskClient.DefaultRequestHeaders.UserAgent.ParseAdd('XiaoAiThemeUpdater/0.2.0')
$taskClient.DefaultRequestHeaders.CacheControl=[System.Net.Http.Headers.CacheControlHeaderValue]::new()
$taskClient.DefaultRequestHeaders.CacheControl.NoCache=$true
$taskClient.Timeout=[TimeSpan]::FromSeconds(20)
$taskCancel=[System.Threading.CancellationTokenSource]::new(20000)
$taskResponse=$null
$taskStream=$null
$taskMemory=[System.IO.MemoryStream]::new()
try {
 $taskResponse=$taskClient.GetAsync($taskUri,[System.Net.Http.HttpCompletionOption]::ResponseHeadersRead,$taskCancel.Token).GetAwaiter().GetResult()
 if(-not $taskResponse.IsSuccessStatusCode) { throw ('更新服务器返回 '+[int]$taskResponse.StatusCode) }
 if($taskResponse.Content.Headers.ContentLength -gt 4000000) { throw '更新下载过大' }
 $taskStream=$taskResponse.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
 $taskBuffer=New-Object byte[] 32768
 while($true) {
  $taskRead=$taskStream.ReadAsync($taskBuffer,0,$taskBuffer.Length,$taskCancel.Token).GetAwaiter().GetResult()
  if($taskRead -eq 0) {break}
  if($taskMemory.Length+$taskRead -gt 4000000) { throw '更新下载过大' }
  $taskMemory.Write($taskBuffer,0,$taskRead)
 }
 [Console]::Write([Convert]::ToBase64String($taskMemory.ToArray()))
} catch {
 [Console]::Error.WriteLine('暂时无法下载更新；当前小爱保持不变。'+$_.Exception.Message)
 exit 1
} finally {
 if($taskStream) {$taskStream.Dispose()}
 if($taskResponse) {$taskResponse.Dispose()}
 $taskMemory.Dispose();$taskClient.Dispose();$taskCancel.Dispose()
}
