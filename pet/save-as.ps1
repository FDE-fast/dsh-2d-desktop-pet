param(
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$FileName,
  [switch]$Probe
)

# Native "save as" dialog for exporting a .mavatar. Prints the chosen path, or nothing when the
# user cancels. Must run with -STA for Windows Forms.
#
# `-Probe` only reports the DPI mode this process managed to claim (used by the plugin's tests);
# it never shows a window.
$ErrorActionPreference = 'Stop'

# WinForms is DPI-unaware by default: at 125/150/175% scaling Windows bitmap-stretches the window,
# which is exactly the blurry dialog users complain about. Claiming awareness must happen before
# the first window exists, and WinForms then scales the form itself. System awareness is the mode
# .NET Framework WinForms handles reliably; per-monitor v2 needs app.config plumbing it cannot see.
$dpiSignature = @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@

$dpiAwareness = 'unavailable'
try {
  Add-Type -Namespace PetDialog -Name Dpi -MemberDefinition $dpiSignature | Out-Null
  $dpiAwareness = if ([PetDialog.Dpi]::SetProcessDPIAware()) { 'system' } else { 'already-set' }
} catch {
  # A blurry dialog is still usable; never fail the export over sharpness.
  $dpiAwareness = 'unavailable'
}

if ($Probe) {
  Write-Output "dpi-awareness=$dpiAwareness"
  exit 0
}

Add-Type -AssemblyName System.Windows.Forms | Out-Null

$dialog = New-Object System.Windows.Forms.SaveFileDialog
$dialog.Filter = '2D 形象包 (*.mavatar)|*.mavatar|所有文件 (*.*)|*.*'
$dialog.DefaultExt = 'mavatar'
$dialog.AddExtension = $true
$dialog.OverwritePrompt = $true
$dialog.Title = '导出形象包'
$dialog.FileName = $FileName

if ($dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
  Write-Output ''
  exit 0
}

$target = $dialog.FileName
if (-not $target.ToLower().EndsWith('.mavatar')) { $target = "$target.mavatar" }
Copy-Item -LiteralPath $Source -Destination $target -Force
Write-Output $target
