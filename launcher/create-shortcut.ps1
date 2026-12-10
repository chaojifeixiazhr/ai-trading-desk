# 生成图标、编译启动程序，并在桌面创建「棋谱」快捷方式。换电脑或快捷方式丢了时重新运行一次即可：
#   powershell -NoProfile -ExecutionPolicy Bypass -File launcher\create-shortcut.ps1
# 同时设置开机自启（登录后在后台拉起服务，不打开浏览器）：加 -Autostart
# 取消开机自启：加 -RemoveAutostart
# 改了图标设计后加 -RebuildIcon 重新生成图标和 exe
param([switch]$Autostart, [switch]$RemoveAutostart, [switch]$RebuildIcon)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$icon = Join-Path $here 'qipu.ico'
$exe = Join-Path $here 'Qipu.exe'
$name = '棋谱'
if ($RebuildIcon) { Remove-Item $icon, $exe -ErrorAction SilentlyContinue }

# ── 图标：深色棋盘一角，一白一金两颗棋子；和 web/public/qipu.svg 是同一张图（64×64 坐标系） ──
if (-not (Test-Path $icon)) {
  Add-Type -AssemblyName System.Drawing
  $pngs = foreach ($size in 256, 48, 32, 16) {
    $bitmap = New-Object System.Drawing.Bitmap -ArgumentList $size, $size
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = 'AntiAlias'
    $graphics.PixelOffsetMode = 'HighQuality'
    $k = $size / 64.0
    $radius = [float](28 * $k)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $edge = [float]($size - 0.5)
    $path.AddArc(0, 0, $radius, $radius, 180, 90)
    $path.AddArc($edge - $radius, 0, $radius, $radius, 270, 90)
    $path.AddArc($edge - $radius, $edge - $radius, $radius, $radius, 0, 90)
    $path.AddArc(0, $edge - $radius, $radius, $radius, 90, 90)
    $path.CloseFigure()
    $board = [System.Drawing.Color]::FromArgb(255, 20, 18, 15)
    $gold = [System.Drawing.Color]::FromArgb(255, 212, 162, 76)
    $paper = [System.Drawing.Color]::FromArgb(255, 236, 229, 214)
    $graphics.FillPath((New-Object System.Drawing.SolidBrush -ArgumentList $board), $path)
    # 16 像素太小，网格只会糊成一片，只保留两颗放大的棋子
    $stone = if ($size -ge 32) { 8.2 } else { 11 }
    if ($size -ge 32) {
      $graphics.SetClip($path)
      $grid = New-Object System.Drawing.Pen -ArgumentList ([System.Drawing.Color]::FromArgb(97, 212, 162, 76)), ([float](1.6 * $k))
      foreach ($at in 23, 41) {
        $graphics.DrawLine($grid, [float](6 * $k), [float]($at * $k), [float](58 * $k), [float]($at * $k))
        $graphics.DrawLine($grid, [float]($at * $k), [float](6 * $k), [float]($at * $k), [float](58 * $k))
      }
      $graphics.ResetClip()
    }
    $diameter = [float](2 * $stone * $k)
    $graphics.FillEllipse((New-Object System.Drawing.SolidBrush -ArgumentList $paper), [float]((41 - $stone) * $k), [float]((23 - $stone) * $k), $diameter, $diameter)
    $graphics.FillEllipse((New-Object System.Drawing.SolidBrush -ArgumentList $gold), [float]((23 - $stone) * $k), [float]((41 - $stone) * $k), $diameter, $diameter)
    $stream = New-Object System.IO.MemoryStream
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    ,@($size, $stream.ToArray())
  }
  # ICO 容器：文件头 + 每个尺寸一条目录项 + PNG 数据（Vista 起支持 PNG 压缩的 ICO）
  $out = New-Object System.IO.MemoryStream
  $writer = New-Object System.IO.BinaryWriter $out
  $writer.Write([UInt16]0); $writer.Write([UInt16]1); $writer.Write([UInt16]$pngs.Count)
  $offset = 6 + 16 * $pngs.Count
  foreach ($entry in $pngs) {
    $size = $entry[0]; $data = $entry[1]
    $writer.Write([byte]($(if ($size -ge 256) { 0 } else { $size }))); $writer.Write([byte]($(if ($size -ge 256) { 0 } else { $size })))
    $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([UInt16]1); $writer.Write([UInt16]32)
    $writer.Write([UInt32]$data.Length); $writer.Write([UInt32]$offset)
    $offset += $data.Length
  }
  foreach ($entry in $pngs) { $writer.Write([byte[]]$entry[1]) }
  [System.IO.File]::WriteAllBytes($icon, $out.ToArray())
}

# ── 启动程序：用系统自带的 .NET Framework 编译器把 Launcher.cs 编成无窗口的 exe ──
$source = Join-Path $here 'Launcher.cs'
if (-not (Test-Path $exe) -or (Get-Item $source).LastWriteTime -gt (Get-Item $exe).LastWriteTime) {
  $csc = Get-ChildItem (Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4*\csc.exe') | Select-Object -Last 1
  if (-not $csc) { throw '没有找到 .NET Framework 的 csc.exe，无法编译启动程序' }
  & $csc.FullName /nologo /codepage:65001 /target:winexe /optimize+ "/out:$exe" "/win32icon:$icon" /r:System.Windows.Forms.dll $source
  if ($LASTEXITCODE -ne 0) { throw '编译启动程序失败' }
}

# ── 快捷方式：直接运行 exe，没有任何窗口 ──
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop "$name.lnk"
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $exe
$shortcut.Arguments = ''
$shortcut.WorkingDirectory = Split-Path -Parent $here
$shortcut.IconLocation = "$icon,0"
$shortcut.WindowStyle = 1
$shortcut.Description = '棋谱 · 交易复盘（服务没在运行时自动启动）'
$shortcut.Save()
Write-Output "shortcut: $shortcutPath"

# ── 开机自启：「启动」文件夹里放一个 --background 快捷方式 ──
$startupPath = Join-Path ([Environment]::GetFolderPath('Startup')) "$name.lnk"
if ($RemoveAutostart) {
  if (Test-Path $startupPath) { Remove-Item $startupPath }
  Write-Output "autostart removed"
} elseif ($Autostart) {
  $startup = $shell.CreateShortcut($startupPath)
  $startup.TargetPath = $exe
  $startup.Arguments = '--background'
  $startup.WorkingDirectory = Split-Path -Parent $here
  $startup.IconLocation = "$icon,0"
  $startup.WindowStyle = 7
  $startup.Description = '登录后在后台启动棋谱服务（不打开浏览器）'
  $startup.Save()
  Write-Output "autostart: $startupPath"
}
