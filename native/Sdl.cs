using System.Runtime.InteropServices;

static class Sdl
{
    const string Lib = "SDL3.dll";
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_Init(uint flags);
    [DllImport(Lib)] public static extern void SDL_Quit();
    [DllImport(Lib)] public static extern nint SDL_GetError();
    [DllImport(Lib)] public static extern uint SDL_CreateProperties();
    [DllImport(Lib)] public static extern void SDL_DestroyProperties(uint props);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetBooleanProperty(uint p, string key, [MarshalAs(UnmanagedType.I1)] bool value);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetNumberProperty(uint p, string key, long value);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetStringProperty(uint p, string key, string value);
    [DllImport(Lib)] public static extern nint SDL_GetPointerProperty(uint p, string key, nint fallback);
    [DllImport(Lib)] public static extern uint SDL_GetWindowProperties(nint window);
    [DllImport(Lib)] public static extern nint SDL_CreateWindowWithProperties(uint props);
    [DllImport(Lib)] public static extern void SDL_DestroyWindow(nint window);
    [DllImport(Lib)] public static extern uint SDL_GetWindowID(nint window);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_ShowWindow(nint window);
    [DllImport(Lib)] public static extern nint SDL_CreateRenderer(nint window, string? name);
    [DllImport(Lib)] public static extern nint SDL_CreateSurfaceFrom(int width, int height, uint format, nint pixels, int pitch);
    [DllImport(Lib)] public static extern nint SDL_CreateSoftwareRenderer(nint surface);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_FlushRenderer(nint renderer);
    [DllImport(Lib)] public static extern nint SDL_GetRendererName(nint renderer);
    [DllImport(Lib)] public static extern void SDL_DestroyRenderer(nint renderer);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetRenderVSync(nint renderer, int vsync);
    [DllImport(Lib)] public static extern nint SDL_CreateTexture(nint renderer, uint format, int access, int w, int h);
    [DllImport(Lib)] public static extern void SDL_DestroyTexture(nint texture);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_UpdateTexture(nint texture, nint rect, nint pixels, int pitch);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_LockTexture(nint texture, nint rect, out nint pixels, out int pitch);
    [DllImport(Lib)] public static extern void SDL_UnlockTexture(nint texture);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetTextureBlendMode(nint texture, uint blend);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetTextureScaleMode(nint texture, int mode);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetTextureAlphaModFloat(nint texture, float alpha);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SetRenderDrawColor(nint renderer, byte r, byte g, byte b, byte a);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderClear(nint renderer);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderTexture(nint renderer, nint texture, nint src, ref Rect dst);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderTextureRotated(nint renderer, nint texture, nint src, ref Rect dst, double angle, nint center, int flip);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderRect(nint renderer, ref Rect rect);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderDebugText(nint renderer, float x, float y, string text);
    [DllImport(Lib)] public static extern nint SDL_RenderReadPixels(nint renderer, nint rect);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_SaveBMP(nint surface, string file);
    [DllImport(Lib)] public static extern void SDL_DestroySurface(nint surface);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_RenderPresent(nint renderer);
    [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)] public static extern bool SDL_PollEvent(out Event ev);
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public float x, y, w, h; }
    [StructLayout(LayoutKind.Explicit, Size = 128)] public struct Event { [FieldOffset(0)] public uint type; [FieldOffset(16)] public uint windowId; }
    public static string Error => Marshal.PtrToStringUTF8(SDL_GetError()) ?? "SDL error";
    public static void Require(bool ok) { if (!ok) throw new InvalidOperationException(Error); }
}

static class Win
{
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(nint hwnd);
    [DllImport("user32.dll")] public static extern nint MonitorFromPoint(Point point, uint flags);
    [DllImport("user32.dll")] public static extern nint MonitorFromWindow(nint hwnd, uint flags);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
    public delegate nint WndProc(nint hwnd, uint msg, nint w, nint l);
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct WindowPos { public nint hwnd, after; public int x, y, width, height; public uint flags; }
    [DllImport("user32.dll")] public static extern nint SetWindowLongPtrW(nint hwnd, int index, nint value);
    [DllImport("user32.dll")] public static extern nint GetWindowLongPtrW(nint hwnd, int index);
    [DllImport("user32.dll")] public static extern nint CallWindowProcW(nint previous, nint hwnd, uint msg, nint w, nint l);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(nint hwnd, out Rect rect);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] public static extern nint SetCapture(nint hwnd);
    [DllImport("user32.dll")] public static extern bool ReleaseCapture();
    [DllImport("user32.dll")] public static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] public static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] public static extern nint GetWindow(nint hwnd, uint command);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(nint context);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool SetLayeredWindowAttributes(nint hwnd, uint key, byte alpha, uint flags);
    [StructLayout(LayoutKind.Sequential)] public struct Size { public int width, height; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct Blend { public byte operation, flags, opacity, alpha; }
    [StructLayout(LayoutKind.Sequential)] public struct BitmapInfo { public uint size; public int width, height; public ushort planes, bits; public uint compression, imageSize; public int xResolution, yResolution; public uint colors, importantColors; }
    [DllImport("user32.dll", SetLastError = true)] public static extern bool UpdateLayeredWindow(nint hwnd, nint destDC, ref Point position, ref Size size, nint sourceDC, ref Point source, uint key, ref Blend blend, uint flags);
    [DllImport("gdi32.dll")] public static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] public static extern nint CreateDIBSection(nint dc, ref BitmapInfo info, uint usage, out nint pixels, nint section, uint offset);
    [DllImport("gdi32.dll")] public static extern nint SelectObject(nint dc, nint value);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(nint value);
    [DllImport("gdi32.dll")] public static extern bool DeleteDC(nint dc);
    [DllImport("user32.dll")] public static extern nint WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern nint SendMessageW(nint hwnd, uint message, nint wParam, nint lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern nint CreateWindowExW(uint exStyle, string className, string title, uint style, int x, int y, int width, int height, nint parent, nint menu, nint instance, nint parameter);
    [DllImport("user32.dll")] public static extern bool DestroyWindow(nint hwnd);
    [DllImport("user32.dll")] public static extern nint GetDC(nint hwnd);
    [DllImport("user32.dll")] public static extern int ReleaseDC(nint hwnd, nint dc);
    [DllImport("gdi32.dll")] public static extern uint GetPixel(nint dc, int x, int y);
    [DllImport("dwmapi.dll")] public static extern int DwmFlush();
    public static nint Topmost => new(-1);
}
