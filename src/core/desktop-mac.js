// macOS 版的窗口读取：用 CoreGraphics 的 CGWindowListCopyWindowInfo。
// 返回的格式和 Windows 版一样：hwnd 是 CGWindowID（和 desktopCapturer 的 window:<id>:0 对得上），rect 已经是 DIP（点）。
// 不需要任何权限就能拿到窗口位置和程序名；窗口标题要在「系统设置 → 隐私与安全性 → 屏幕录制」里允许后才有。
let cg = null;
try {
  const koffi = require('koffi');
  const CF = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
  const CGL = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
  const CGRect = koffi.struct('CGRect', { x: 'double', y: 'double', w: 'double', h: 'double' });
  cg = {
    list: CGL.func('void* CGWindowListCopyWindowInfo(uint32 option, uint32 relativeToWindow)'),
    rectFromDict: CGL.func('bool CGRectMakeWithDictionaryRepresentation(void* dict, _Out_ CGRect* rect)'),
    buttonState: CGL.func('bool CGEventSourceButtonState(int32 stateID, uint32 button)'),
    count: CF.func('long CFArrayGetCount(void* arr)'),
    at: CF.func('void* CFArrayGetValueAtIndex(void* arr, long i)'),
    get: CF.func('void* CFDictionaryGetValue(void* dict, void* key)'),
    str: CF.func('void* CFStringCreateWithCString(void* alloc, const char* s, uint32 enc)'),
    cstr: CF.func('bool CFStringGetCString(void* s, _Out_ uint8_t* buf, long size, uint32 enc)'),
    num: CF.func('bool CFNumberGetValue(void* n, int type, _Out_ int32_t* value)'),
    bool: CF.func('bool CFBooleanGetValue(void* b)'),
    release: CF.func('void CFRelease(void* obj)'),
  };
  const UTF8 = 0x08000100;
  cg.UTF8 = UTF8;
  cg.K = {};
  for (const k of ['Layer', 'OwnerPID', 'OwnerName', 'Name', 'Number', 'Bounds', 'IsOnscreen']) cg.K[k] = cg.str(null, 'kCGWindow' + k, UTF8);
} catch (e) { console.error('读取窗口功能不可用（macOS）：', e.message); cg = null; }

const ON_SCREEN = 1, INCLUDING = 8, NO_DESKTOP = 16;
const buf = new Uint8Array(1024);
function s(dict, key) {
  const v = cg.get(dict, cg.K[key]); if (!v) return '';
  return cg.cstr(v, buf, buf.length, cg.UTF8) ? Buffer.from(buf.buffer, 0, buf.indexOf(0)).toString('utf8') : '';
}
function n(dict, key) { const v = cg.get(dict, cg.K[key]); if (!v) return null; const out = [0]; return cg.num(v, 3, out) ? out[0] : null; }
function rectOf(dict) { const b = cg.get(dict, cg.K.Bounds), r = {}; if (!b || !cg.rectFromDict(b, r)) return null; return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.w), height: Math.round(r.h) }; }
function each(option, rel, fn) {
  const arr = cg.list(option, rel); if (!arr) return null;
  try { const c = cg.count(arr); for (let i = 0; i < c; i++) { const r = fn(cg.at(arr, i)); if (r) return r; } return null; }
  finally { cg.release(arr); }
}

// 当前窗口：屏幕上从前往后第一个普通窗口（layer 0）。桌宠自己的窗口在更高的层，不会被算进去。
function foreground() {
  if (!cg) return null;
  try {
    return each(ON_SCREEN | NO_DESKTOP, 0, d => {
      if (n(d, 'Layer') !== 0) return null;
      const rect = rectOf(d); if (!rect || rect.width < 50 || rect.height < 50) return null;
      const pid = n(d, 'OwnerPID');
      return { hwnd: n(d, 'Number'), title: s(d, 'Name'), pid, process: s(d, 'OwnerName'), rect, minimized: false, maximized: false, visible: true, ownPid: pid === process.pid };
    });
  } catch (e) { return null; }
}

// 某个窗口现在的位置；关掉了返回 null。最小化或在别的桌面（Space）里时 minimized 为 true。
function info(hwnd) {
  if (!cg || !hwnd) return null;
  try {
    return each(INCLUDING, hwnd, d => {
      if (n(d, 'Number') !== hwnd) return null;
      const on = cg.get(d, cg.K.IsOnscreen), visible = !!on && cg.bool(on);
      return { rect: rectOf(d), minimized: !visible, visible };
    });
  } catch (e) { return null; }
}

// 鼠标左键现在是不是按着（0 = kCGEventSourceStateCombinedSessionState，0 = 左键）；读不到返回 null
function mouseDown() { if (!cg) return null; try { return !!cg.buttonState(0, 0); } catch { return null; } }

module.exports = { available: () => !!cg, foreground, info, mouseDown };
