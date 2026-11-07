using System.Runtime.InteropServices;

namespace DanceDeck.Desktop;

// Nonactivating characters do not blur the controls when clicked. Observe
// mouse-downs across processes while the controls are open, without eating them.
internal sealed class OutsideClickDismissal : IDisposable
{
    readonly Form panel;
    readonly MouseProc callback;
    nint hook;
    bool closing;

    public OutsideClickDismissal(Form panel)
    {
        this.panel = panel;
        callback = MouseEvent;
        hook = SetWindowsHookExW(14, callback, GetModuleHandleW(null), 0); // WH_MOUSE_LL
        if (hook == 0) throw new System.ComponentModel.Win32Exception();
    }

    internal void Check(Point point)
    {
        if (closing || !panel.Visible || panel.IsDisposed || panel.Bounds.Contains(point)) return;
        closing = true;
        panel.BeginInvoke(new Action(() => { if (!panel.IsDisposed) panel.Close(); }));
    }

    nint MouseEvent(int code, nint message, nint data)
    {
        if (code >= 0 && ((long)message is 0x201 or 0x204 or 0x207 or 0x20B))
            Check(Marshal.PtrToStructure<MouseData>(data).point);
        return CallNextHookEx(hook, code, message, data);
    }

    public void Dispose() { if (hook != 0) { UnhookWindowsHookEx(hook); hook = 0; } }
    delegate nint MouseProc(int code, nint message, nint data);
    [StructLayout(LayoutKind.Sequential)] struct MouseData { public Point point; public uint mouseData, flags, time; public nuint extra; }
    [DllImport("user32.dll", SetLastError = true)] static extern nint SetWindowsHookExW(int id, MouseProc proc, nint module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] static extern nint CallNextHookEx(nint hook, int code, nint message, nint data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandleW(string? name);
}
