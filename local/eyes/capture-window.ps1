param(
  [string]$Pattern = '',
  [int]$TargetProcessId = 0,
  [string]$Out = '',
  [switch]$List
)

$ErrorActionPreference = 'Stop'
try { Add-Type -AssemblyName System.Drawing.Common -ErrorAction Stop }
catch { Add-Type -AssemblyName System.Drawing -ErrorAction Stop }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class CompanionWinCapture
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();

    public class WinInfo
    {
        public long Handle;
        public string Title;
        public string ProcessName;
        public int ProcessId;
        public int X, Y, Width, Height;
        public string ClassName;
    }

    public static List<WinInfo> Enumerate()
    {
        var found = new List<WinInfo>();
        EnumWindows((hWnd, lParam) =>
        {
            if (!IsWindowVisible(hWnd)) return true;
            int titleLength = GetWindowTextLength(hWnd);
            if (titleLength <= 0) return true;
            var title = new StringBuilder(titleLength + 1);
            GetWindowText(hWnd, title, title.Capacity);
            if (title.Length == 0) return true;
            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width < 240 || height < 160) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            var cls = new StringBuilder(128);
            GetClassName(hWnd, cls, cls.Capacity);
            string processName = "";
            try { processName = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
            found.Add(new WinInfo
            {
                Handle = hWnd.ToInt64(),
                Title = title.ToString(),
                ProcessName = processName,
                ProcessId = (int)pid,
                X = rect.Left,
                Y = rect.Top,
                Width = width,
                Height = height,
                ClassName = cls.ToString()
            });
            return true;
        }, IntPtr.Zero);
        return found;
    }

}
'@

try { [void][CompanionWinCapture]::SetProcessDPIAware() } catch { }

$windows = [CompanionWinCapture]::Enumerate()
$foreground = [CompanionWinCapture]::GetForegroundWindow().ToInt64()

if ($List) {
  $windows | ForEach-Object {
    [pscustomobject]@{
      title = $_.Title; process = $_.ProcessName; processId = $_.ProcessId
      x = $_.X; y = $_.Y; width = $_.Width; height = $_.Height
      class = $_.ClassName; foreground = ($_.Handle -eq $foreground)
    }
  } | ConvertTo-Json -Depth 4
  exit 0
}

$candidates = @($windows)
if ($TargetProcessId -gt 0) {
  $candidates = @($candidates | Where-Object { $_.ProcessId -eq $TargetProcessId })
}
if ($Pattern) {
  $escaped = [System.Management.Automation.WildcardPattern]::Escape($Pattern)
  $candidates = @($candidates | Where-Object { $_.Title -like "*$escaped*" -or $_.ProcessName -like "*$escaped*" })
}

$selected = $null
foreach ($candidate in $candidates) {
  if ($candidate.Handle -eq $foreground) { $selected = $candidate; break }
}
if (-not $selected -and @($candidates).Count -gt 0) {
  $selected = $candidates | Sort-Object @{ Expression = { $_.Width * $_.Height }; Descending = $true } | Select-Object -First 1
}
if (-not $selected) {
  throw New-Object System.InvalidOperationException '没有找到符合条件的游戏窗口。请确认游戏开着；也可以在电脑窗设置里填一小段游戏窗口标题。'
}
if (-not $Out) {
  $Out = Join-Path ([System.IO.Path]::GetTempPath()) ('coplay-shot-' + [Guid]::NewGuid().ToString('N') + '.png')
}
$bitmap = New-Object System.Drawing.Bitmap $selected.Width, $selected.Height, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$printed = $false
$hdc = $graphics.GetHdc()
try { $printed = [CompanionWinCapture]::PrintWindow([IntPtr]$selected.Handle, $hdc, 2) }
finally { $graphics.ReleaseHdc($hdc) }
if ($printed) {
  $method = 'printwindow'
  $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
} else {
  if ($selected.Handle -ne $foreground) {
    # A desktop copy would capture whatever window is on top (for example
    # the companion chat), so refuse rather than sending the wrong picture.
    $graphics.Dispose()
    $bitmap.Dispose()
    throw New-Object System.InvalidOperationException '游戏窗口被别的窗口挡住了。先切回游戏再截图。'
  }
  $method = 'screen'
  $graphics.CopyFromScreen($selected.X, $selected.Y, 0, 0, (New-Object System.Drawing.Size $selected.Width, $selected.Height))
  $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
}
$graphics.Dispose()
$bitmap.Dispose()
[pscustomobject]@{
  ok = $true
  file = $Out
  method = $method
  title = $selected.Title
  process = $selected.ProcessName
  processId = $selected.ProcessId
  width = $selected.Width
  height = $selected.Height
} | ConvertTo-Json -Compress
