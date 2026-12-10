# 打开云端棋谱：在本机开一条到云服务器的 SSH 隧道（本机 127.0.0.1:4320 → 服务器 127.0.0.1:4320），再用浏览器打开。
# 隧道用专用密钥 ~/.ssh/qipu-tunnel：服务器只允许它转发这一个端口，拿不到 shell。隧道在后台一直开着，断了再点一次图标就会重连。
# 桌面「棋谱」快捷方式通过 qipu-cloud.vbs 调这个脚本（不闪黑框）。本地旧版（Qipu.exe）也用 4320，两个不能同时开。
$ErrorActionPreference = 'Stop'
$port = 4320
$url = "http://127.0.0.1:$port/"
$key = Join-Path $env:USERPROFILE '.ssh/qipu-tunnel'
$ssh = Join-Path $env:WINDIR 'System32/OpenSSH/ssh.exe'
$hostName = if ($env:QIPU_HOST) { $env:QIPU_HOST } else { 'ubuntu@YOUR_SERVER' }  # 用环境变量 QIPU_HOST 指定你的服务器
Add-Type -AssemblyName System.Windows.Forms
function Show-Note($text) { [void][System.Windows.Forms.MessageBox]::Show($text, '棋谱') }
function Get-Listener { Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 }

$listener = Get-Listener
if ($listener) {
  $owner = (Get-Process -Id $listener.OwningProcess -ErrorAction SilentlyContinue).ProcessName
  if ($owner -eq 'ssh') { Start-Process $url; exit 0 }
  Show-Note "本机的 $port 端口被 $owner 占着（多半是本地旧版棋谱在运行）。先把它关掉，再点一次「棋谱」。"
  exit 1
}
if (-not (Test-Path $key)) { Show-Note "缺少隧道密钥 $key"; exit 1 }
$sshArgs = @('-N', '-T', '-i', $key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
  '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15',
  '-L', "127.0.0.1:${port}:127.0.0.1:4320", $hostName)
Start-Process -FilePath $ssh -ArgumentList $sshArgs -WindowStyle Hidden
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  if (Get-Listener) { Start-Process $url; exit 0 }
}
Show-Note '连不上云服务器（20 秒没连通）。看看网络，等一会儿再点一次「棋谱」。'
exit 1
