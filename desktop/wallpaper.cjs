/* Windows 真·桌面壁纸挂载模块（置于所有桌面图标后方，不挡任何图标，Win+D 持久不隐藏）
   完整兼容 Windows 10 / Windows 11 23H2（WorkerW）与 Windows 11 24H2/25H2（分层 Progman）
   首次编译缓存 DLL 到临时目录，后续挂载耗时仅 ~40ms */
const { execFile } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

function getHwndStr(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
}

const DLL_PATH = path.join(os.tmpdir(), 'oasis-wallpaper-v4.dll');

const CS_CODE = `
using System;
using System.Runtime.InteropServices;

public static class OasisWallpaper {
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [DllImport("user32.dll")]
  public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();

  public static void EnsureDpiAware() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr FindWindowEx(IntPtr parentHandle, IntPtr childAfter, string className, string windowTitle);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint crKey, byte bAlpha, uint dwFlags);

  [DllImport("user32.dll")]
  public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);

  public static bool Attach(long hwndVal, int screenX, int screenY, int w, int h) {
    EnsureDpiAware();
    IntPtr target = new IntPtr(hwndVal);
    IntPtr progman = FindWindow("Progman", null);
    if (progman == IntPtr.Zero) return false;

    UIntPtr result;
    SendMessageTimeout(progman, 0x052C, new UIntPtr(0xD), new IntPtr(0x1), 0x0, 1000, out result);
    SendMessageTimeout(progman, 0x052C, UIntPtr.Zero, IntPtr.Zero, 0x0, 1000, out result);

    IntPtr progmanDefView = FindWindowEx(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
    int progmanEx = GetWindowLong(progman, -20);
    bool isWin11LayeredProgman = (progmanEx & 0x00200000) != 0 && progmanDefView != IntPtr.Zero;

    int style = GetWindowLong(target, -16);
    style = (style & ~(unchecked((int)0x80000000) | 0x00CF0000)) | 0x40000000; // 移除 WS_POPUP 与所有非客户区边框，加上 WS_CHILD
    SetWindowLong(target, -16, style);

    int baseEx = GetWindowLong(target, -20) & ~0x00020301; // 清除任何扩展边框位

    if (isWin11LayeredProgman) {
      // Windows 11 24H2/25H2 (26100+)：Progman 含 WS_EX_NOREDIRECTIONBITMAP，子窗需带 WS_EX_LAYERED 并置于 SHELLDLL_DefView 紧后方
      SetWindowLong(target, -20, baseEx | 0x00080000 | 0x08000000 | 0x00000080);
      SetLayeredWindowAttributes(target, 0, 255, 0x2);
      POINT pt = new POINT { X = screenX, Y = screenY };
      ScreenToClient(progman, ref pt);
      SetParent(target, progman);
      SetWindowPos(target, progmanDefView, pt.X, pt.Y, w, h, 0x0010 | 0x0040 | 0x0020);
      return true;
    }

    SetWindowLong(target, -20, baseEx);
    IntPtr workerw = IntPtr.Zero;
    EnumWindows((tophandle, topparamhandle) => {
      IntPtr defView = FindWindowEx(tophandle, IntPtr.Zero, "SHELLDLL_DefView", null);
      if (defView != IntPtr.Zero) {
        workerw = FindWindowEx(IntPtr.Zero, tophandle, "WorkerW", null);
      }
      return true;
    }, IntPtr.Zero);

    if (workerw == IntPtr.Zero) {
      workerw = FindWindowEx(progman, IntPtr.Zero, "WorkerW", null);
    }
    IntPtr host = workerw != IntPtr.Zero ? workerw : progman;
    POINT hostPt = new POINT { X = screenX, Y = screenY };
    ScreenToClient(host, ref hostPt);
    SetParent(target, host);
    SetWindowPos(target, IntPtr.Zero, hostPt.X, hostPt.Y, w, h, 0x0010 | 0x0040 | 0x0020);
    return true;
  }

  public static bool Detach(long hwndVal) {
    EnsureDpiAware();
    IntPtr target = new IntPtr(hwndVal);
    int style = GetWindowLong(target, -16);
    SetWindowLong(target, -16, (style & ~0x40000000) | unchecked((int)0x80000000));
    SetParent(target, IntPtr.Zero);
    return true;
  }
}
`;

function runWallpaperOp(callExpr) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(false);
    const escDll = DLL_PATH.replace(/'/g, "''");
    const script = [
      `$dll = '${escDll}'`,
      'if (Test-Path -LiteralPath $dll) {',
      '  try { [Reflection.Assembly]::LoadFile($dll) | Out-Null } catch {}',
      '}',
      'if (-not ("OasisWallpaper" -as [type])) {',
      `  try { Add-Type -TypeDefinition @'\n${CS_CODE}\n'@ -OutputAssembly $dll -ErrorAction Stop | Out-Null } catch {}`,
      '  if (-not ("OasisWallpaper" -as [type])) {',
      `    Add-Type -TypeDefinition @'\n${CS_CODE}\n'@ | Out-Null`,
      '  }',
      '}',
      `${callExpr} | Out-Null`
    ].join('\n');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 6000, windowsHide: true },
      (err) => resolve(!err)
    );
  });
}

async function attachWallpaper(win, { screenX = 0, screenY = 0, width, height }) {
  if (!win || win.isDestroyed()) return false;
  const hwnd = getHwndStr(win);
  return runWallpaperOp(`[OasisWallpaper]::Attach(${hwnd}, ${Math.round(screenX)}, ${Math.round(screenY)}, ${Math.round(width)}, ${Math.round(height)})`);
}

async function detachWallpaper(win) {
  if (!win || win.isDestroyed()) return false;
  const hwnd = getHwndStr(win);
  return runWallpaperOp(`[OasisWallpaper]::Detach(${hwnd})`);
}

module.exports = { attachWallpaper, detachWallpaper };
