# Read-only Win32 and UI Automation queries for npm run selftest. It never moves the mouse,
# clicks, types, or opens or closes any window. Prints one JSON line.
param([long]$Hwnd, [string]$Name)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class W {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static int ZIndex(IntPtr target) {
    IntPtr h = GetTopWindow(IntPtr.Zero); int i = 0;
    while (h != IntPtr.Zero && i < 5000) { if (h == target) return i; h = GetWindow(h, 2); i++; }
    return -1;
  }
}
"@
$h = [IntPtr]::new($Hwnd)
$ex = [W]::GetWindowLong($h, -20)
$fg = [W]::GetForegroundWindow()
$out = [ordered]@{
  exstyle = $ex
  topmost = (($ex -band 0x8) -ne 0)
  toolwindow = (($ex -band 0x80) -ne 0)
  appwindow = (($ex -band 0x40000) -ne 0)
  noactivate = (($ex -band 0x08000000) -ne 0)
  transparent = (($ex -band 0x20) -ne 0)
  layered = (($ex -band 0x80000) -ne 0)
  owner = [W]::GetWindow($h, 4).ToInt64()
  visible = [W]::IsWindowVisible($h)
  zIndex = [W]::ZIndex($h)
  fgZIndex = [W]::ZIndex($fg)
  fgIsMe = ($fg -eq $h)
  taskbarButtons = @()
  taskbarError = $null
}
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cls = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Shell_TrayWnd')
  $bar = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cls)
  $btn = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  $names = @()
  foreach ($b in $bar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $btn)) { $names += $b.Current.Name }
  $out.taskbarButtons = $names
} catch { $out.taskbarError = $_.Exception.Message }
$out | ConvertTo-Json -Compress -Depth 4
