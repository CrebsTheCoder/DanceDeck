using System.Runtime.InteropServices;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Threading;

namespace DanceDeck.NativeUi;

internal sealed class OutsidePointer : IDisposable
{
    readonly Window window;
    readonly Action dismiss;
    readonly MouseProc callback;
    nint hook;
    bool closing;

    internal OutsidePointer(Window window, Action dismiss)
    {
        this.window = window;
        this.dismiss = dismiss;
        callback = MouseEvent;
        hook = SetWindowsHookExW(14, callback, GetModuleHandleW(null), 0);
    }

    nint MouseEvent(int code, nint message, nint data)
    {
        if (!closing && code >= 0 && (long)message is 0x201 or 0x204 or 0x207 or 0x20B && window.IsVisible) {
            var point = Marshal.PtrToStructure<PixelPoint>(data);
            if (!Platform.Bounds(window).Contains(point)) {
                closing = true;
                Dispatcher.UIThread.Post(() => { if (window.IsVisible) dismiss(); });
            }
        }
        return CallNextHookEx(hook, code, message, data);
    }

    public void Dispose() { if (hook != 0) { UnhookWindowsHookEx(hook); hook = 0; } }
    delegate nint MouseProc(int code, nint message, nint data);
    [DllImport("user32.dll")] static extern nint SetWindowsHookExW(int id, MouseProc proc, nint module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] static extern nint CallNextHookEx(nint hook, int code, nint message, nint data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandleW(string? name);
}
