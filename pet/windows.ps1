# Lists top-level windows, or streams the rectangle of one window, for edge snapping.
# Compiled inline with Add-Type; run from the Electron main process.
#
# list mode writes JSON to -Out (a file) instead of stdout: reading a file avoids the console
# code page and BOM problems that made the caller see an empty list.
param(
  [string]$Mode = 'list',
  [string]$Target = '',
  [string]$ExcludePid = '0',
  [string]$KeepAbove = '',
  [string]$Below = '',
  [string]$ParentPid = '0'
)

try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

try {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class PetWin {
  public delegate bool EnumProc(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr param);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT rect, int size);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] public static extern IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetLastError();

  public const int GWLP_HWNDPARENT = -8;
  public const uint GW_HWNDPREV = 3;
  public const uint GW_HWNDNEXT = 2;

  /// Walks the z order from `from` in `direction` looking for `wanted`.
  ///
  /// Adjacency is not enough: input-method windows (Default IME / MSCTFIME UI) can sit between
  /// two ordinary windows, so "directly above" and "directly below" must be read as "on that
  /// side, near by". The old exact-neighbour tests never matched in that case, so every tick
  /// re-posted SetWindowPos (and a bottom snap logged FAIL forever).
  public static bool IsWithin(IntPtr from, IntPtr wanted, uint direction, int limit) {
    IntPtr cursor = from;
    for (int i = 0; i < limit; i++) {
      cursor = GetWindow(cursor, direction);
      if (cursor == IntPtr.Zero) return false;
      if (cursor == wanted) return true;
    }
    return false;
  }

  /// Puts `petHex` directly BELOW `targetHex` in z-order (used for top-edge snapping, where the
  /// pet hangs above the window but must let the window cover the overlap).
  ///
  /// Idempotent on purpose: when the pet already sits below the target no SetWindowPos is posted.
  /// Re-posting it on every tick is what made a transparent pet shimmer wherever it overlapped
  /// the window while a second helper kept lifting it back above.
  public static string PlaceBelow(string targetHex, string petHex) {
    IntPtr target = new IntPtr(Convert.ToInt64(targetHex, 16));
    IntPtr pet = new IntPtr(Convert.ToInt64(petHex, 16));
    if (IsWithin(target, pet, GW_HWNDNEXT, 12)) return "OK";
    // Insert after the target = immediately below it.
    SetWindowPos(pet, target, 0, 0, 0, 0, 0x0002 | 0x0001 | 0x0010);
    return IsWithin(target, pet, GW_HWNDNEXT, 12) ? "OK" : "FAIL";
  }

  /// Puts the pet directly ABOVE the followed window, in the same band as that window.
  ///
  /// "Same layer" is literal here: the pet is not topmost, it is the neighbour above the window
  /// in the normal z order, so a window opened later lands above both and covers both — while
  /// the pet is still drawn over the window it hangs from.
  public static string PlaceWith(string targetHex, string petHex) {
    IntPtr target = new IntPtr(Convert.ToInt64(targetHex, 16));
    IntPtr pet = new IntPtr(Convert.ToInt64(petHex, 16));
    const uint flags = 0x0002 | 0x0001 | 0x0010;   // NOMOVE | NOSIZE | NOACTIVATE

    // Already on the window's side of the z order: nothing to do (see IsWithin).
    if (IsWithin(target, pet, GW_HWNDPREV, 12)) return "OK";

    // Insert after whatever currently sits above the target = land directly above the target.
    IntPtr above = GetWindow(target, GW_HWNDPREV);
    if (above != pet) {
      // HWND_TOPMOST is never used here: it would lift the pet out of the window's band.
      SetWindowPos(pet, above == IntPtr.Zero ? IntPtr.Zero : above, 0, 0, 0, 0, flags);
    }
    if (IsWithin(target, pet, GW_HWNDPREV, 12)) return "OK";

    // Relative insertion can lose against a window that keeps re-raising itself; retry once,
    // then report the failure instead of silently lifting the pet out of the band.
    above = GetWindow(target, GW_HWNDPREV);
    SetWindowPos(pet, above == IntPtr.Zero ? IntPtr.Zero : above, 0, 0, 0, 0, flags);
    return IsWithin(target, pet, GW_HWNDPREV, 12) ? "OK" : "FAIL";
  }

  /// True when the window is minimised: its rect becomes meaningless (-32000), so callers
  /// must not position anything from it.
  public static bool IsMinimized(IntPtr hwnd) {
    return IsIconic(hwnd);
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  static bool Bounds(IntPtr hwnd, out RECT rect) {
    if (DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) == 0) {
      if (rect.Right - rect.Left > 0 && rect.Bottom - rect.Top > 0) return true;
    }
    return GetWindowRect(hwnd, out rect);
  }

  public static string RectOf(IntPtr hwnd) {
    RECT r;
    if (!Bounds(hwnd, out r)) return null;
    int w = r.Right - r.Left, h = r.Bottom - r.Top;
    if (w <= 0 || h <= 0) return null;
    return r.Left + "," + r.Top + "," + w + "," + h;
  }

  public static List<string> ListVisible(long excludePid) {
    var result = new List<string>();
    EnumWindows((hwnd, param) => {
      try {
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid != 0 && pid == excludePid) return true;
        var sb = new StringBuilder(512);
        int len = GetWindowText(hwnd, sb, sb.Capacity);
        if (len <= 0) return true;
        RECT r;
        if (!Bounds(hwnd, out r)) return true;
        int w = r.Right - r.Left, h = r.Bottom - r.Top;
        if (w < 220 || h < 160) return true;
        string title = sb.ToString().Replace("|", " ").Replace("\r", " ").Replace("\n", " ");
        result.Add(hwnd.ToInt64().ToString("x") + "|" + title + "|" + r.Left + "," + r.Top + "," + w + "," + h);
        return true;
      } catch {
        return true;
      }
    }, IntPtr.Zero);
    return result;
  }
}
'@
} catch {
  [Console]::Error.WriteLine('Add-Type : failed - ' + $_.Exception.Message)
  exit 1
}

if ($Mode -eq 'list') {
  $exclude = 0L
  [void][long]::TryParse($ExcludePid, [ref]$exclude)
  $rows = [PetWin]::ListVisible($exclude)
  $items = @()
  foreach ($row in $rows) {
    $parts = $row.Split('|')
    $rect = $parts[2].Split(',')
    $items += [pscustomobject]@{
      id = $parts[0]; title = $parts[1]
      x = [int]$rect[0]; y = [int]$rect[1]; w = [int]$rect[2]; h = [int]$rect[3]
    }
  }
  if ($items.Count -eq 0) { $json = '[]' } else { $json = $items | ConvertTo-Json -Compress -Depth 3 }
  # Base64 keeps the JSON ASCII-only, so the caller never has to guess the code page.
  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
}
elseif ($Mode -eq 'above') {
  [PetWin]::PlaceWith($Target, $KeepAbove)
}
else {
  $hwnd = [IntPtr]([Convert]::ToInt64($Target, 16))
  $parent = 0
  [void][int]::TryParse($ParentPid, [ref]$parent)
  $keep = [IntPtr]::Zero
  if ($KeepAbove -and $KeepAbove -ne '0') { $keep = [IntPtr]([Convert]::ToInt64($KeepAbove, 16)) }
  $tick = 0
  while ($true) {
    # Self-terminate instead of outliving what it follows: an orphaned tracker would keep
    # re-ordering windows after the pet restarted, and two trackers fight over the pet's layer.
    $tick++
    if ($keep -ne [IntPtr]::Zero -and -not [PetWin]::IsWindow($keep)) { break }
    if ($parent -gt 0 -and ($tick % 20) -eq 0 -and -not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { break }
    if ([PetWin]::IsMinimized($hwnd)) {
      # A minimised window reports a bogus rect; tell the caller to hide instead.
      'MIN'
    }
    else {
      $rect = [PetWin]::RectOf($hwnd)
      if ($rect) {
        $rect
        if ($KeepAbove -and $KeepAbove -ne '0') {
          if ($Below -eq '1') {
            if ([PetWin]::PlaceBelow($Target, $KeepAbove) -eq 'FAIL') { 'ZFAIL' }
          }
          else {
            $z = [PetWin]::PlaceWith($Target, $KeepAbove)
            if ($z -eq 'FAIL') { 'ZFAIL' }
          }
        }
      }
      else { 'GONE'; break }
    }
    Start-Sleep -Milliseconds 55
  }
}
