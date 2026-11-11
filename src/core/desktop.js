// 读取桌面上的窗口：当前窗口的句柄、标题、程序名、位置。
// Windows 用 koffi 调 user32；macOS 用 koffi 调 CoreGraphics（见 desktop-mac.js）。
// 其他系统或者 koffi 没装时，所有函数返回 null，桌宠照常运行，只是不能爬窗口、不能看应用。
let api = null;
try {
  if (process.platform === 'win32') {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll'), kernel32 = koffi.load('kernel32.dll'), dwmapi = koffi.load('dwmapi.dll');
    const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    api = {
      RECT,
      GetForegroundWindow: user32.func('void* __stdcall GetForegroundWindow()'),
      GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void* hWnd, _Out_ uint16_t* lpString, int nMaxCount)'),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(void* hWnd, _Out_ RECT* lpRect)'),
      IsIconic: user32.func('bool __stdcall IsIconic(void* hWnd)'),
      IsZoomed: user32.func('bool __stdcall IsZoomed(void* hWnd)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(void* hWnd)'),
      GetAsyncKeyState: user32.func('int16 __stdcall GetAsyncKeyState(int vKey)'),
      GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32* lpdwProcessId)'),
      OpenProcess: kernel32.func('void* __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(void* h)'),
      QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(void* h, uint32 flags, _Out_ uint16_t* name, _Inout_ uint32* size)'),
      DwmGetWindowAttribute: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(void* hWnd, uint32 attr, _Out_ RECT* value, uint32 size)'),
      address: koffi.address,
      // 按句柄（数字）查询：给"站在某个窗口上"用，那个窗口不一定是当前窗口
      IsWindowN: user32.func('bool __stdcall IsWindow(intptr hWnd)'),
      IsIconicN: user32.func('bool __stdcall IsIconic(intptr hWnd)'),
      IsWindowVisibleN: user32.func('bool __stdcall IsWindowVisible(intptr hWnd)'),
      GetWindowRectN: user32.func('bool __stdcall GetWindowRect(intptr hWnd, _Out_ RECT* lpRect)'),
      DwmGetWindowAttributeN: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr hWnd, uint32 attr, _Out_ RECT* value, uint32 size)'),
    };
  }
} catch (e) { console.error('读取窗口功能不可用：', e.message); api = null; }

const wstr = (buf, n) => Buffer.from(buf.buffer, buf.byteOffset, n * 2).toString('utf16le');
const procCache = new Map();
function processName(pid) {
  if (procCache.has(pid)) return procCache.get(pid);
  let name = '';
  const h = api.OpenProcess(0x1000, false, pid);  // PROCESS_QUERY_LIMITED_INFORMATION
  if (h) {
    const buf = new Uint16Array(1024), size = [1024];
    if (api.QueryFullProcessImageNameW(h, 0, buf, size)) name = wstr(buf, size[0]).split('\\').pop();
    api.CloseHandle(h);
  }
  if (procCache.size > 500) procCache.clear();
  procCache.set(pid, name); return name;
}

// 当前窗口：{ hwnd（数字，和 desktopCapturer 的 window:<hwnd>:0 对得上）, title, process, rect（物理像素）, minimized, maximized }
function foreground() {
  if (!api) return null;
  try {
    const h = api.GetForegroundWindow(); if (!h) return null;
    const buf = new Uint16Array(512), n = api.GetWindowTextW(h, buf, 512);
    const pidBox = [0]; api.GetWindowThreadProcessId(h, pidBox);
    const r = {};
    // 优先用 DWM 的可见边框（不含阴影），失败再用 GetWindowRect
    if (api.DwmGetWindowAttribute(h, 9, r, 16) !== 0) api.GetWindowRect(h, r);
    return {
      hwnd: Number(api.address(h)), title: wstr(buf, n), pid: pidBox[0], process: processName(pidBox[0]),
      rect: { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top },
      minimized: api.IsIconic(h), maximized: api.IsZoomed(h), visible: api.IsWindowVisible(h),
    };
  } catch (e) { return null; }
}

// 某个窗口现在的位置：{ rect（物理像素）, minimized, visible }；窗口已经关了返回 null
function info(hwnd) {
  if (!api || !hwnd) return null;
  try {
    if (!api.IsWindowN(hwnd)) return null;
    const r = {};
    if (api.DwmGetWindowAttributeN(hwnd, 9, r, 16) !== 0) api.GetWindowRectN(hwnd, r);
    return { rect: { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }, minimized: api.IsIconicN(hwnd), visible: api.IsWindowVisibleN(hwnd) };
  } catch (e) { return null; }
}

// 鼠标左键现在是不是按着（拖文件到桌宠身上要用）；读不到返回 null
function mouseDown() { if (!api) return null; try { return (api.GetAsyncKeyState(0x01) & 0x8000) !== 0; } catch { return null; } }
if (process.platform === 'darwin') module.exports = require('./desktop-mac');
else module.exports = { available: () => !!api, foreground, info, mouseDown };
