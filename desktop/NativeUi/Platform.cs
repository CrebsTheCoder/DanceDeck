using System.Runtime.InteropServices;
using System.Diagnostics;
using Avalonia;
using Avalonia.Controls;

namespace DanceDeck.NativeUi;

internal static class Platform
{
    const string EventPrefix = "Local\\DanceDeck.WebView2.";
    internal static string EventName(string action, string[] args) => EventPrefix + action + (args.Contains("--self-test") ? ".Test" : "");
    internal static void Signal(string action, string[] args)
    {
        try { using var signal = EventWaitHandle.OpenExisting(EventName(action, args)); signal.Set(); }
        catch (WaitHandleCannotBeOpenedException) { }
    }

    internal static object Geometry(PixelRect rect) => new { x = rect.X, y = rect.Y, width = rect.Width, height = rect.Height };
    internal static PixelPoint Cursor(Window? window) => OperatingSystem.IsWindows() && GetCursorPos(out var point) ? new PixelPoint(point.X, point.Y) : window?.Position ?? default;
    internal static PixelRect Bounds(Window window)
    {
        if (OperatingSystem.IsWindows() && window.TryGetPlatformHandle() is { } handle && GetWindowRect(handle.Handle, out var rect))
            return new(rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top);
        return new(window.Position, PixelSize.FromSize(window.FrameSize ?? window.ClientSize, window.RenderScaling));
    }

    internal static void Raise(Window window)
    {
        if (OperatingSystem.IsWindows() && window.IsVisible && window.TryGetPlatformHandle() is { } handle)
            SetWindowPos(handle.Handle, window.Topmost ? -1 : 0, 0, 0, 0, 0, 0x13);
    }

    internal static bool IsTopmost(Window window) =>
        OperatingSystem.IsWindows() && window.TryGetPlatformHandle() is { } handle
            ? (GetWindowLongW(handle.Handle, -20) & 8) != 0
            : window.Topmost;

    internal static string Downloads()
    {
        if (OperatingSystem.IsWindows()) {
            var id = new Guid("374DE290-123F-4565-9164-39C4925E467B");
            int result = SHGetKnownFolderPath(in id, 0x4000, 0, out var path);
            try { Marshal.ThrowExceptionForHR(result); return Marshal.PtrToStringUni(path)!; }
            finally { Marshal.FreeCoTaskMem(path); }
        }
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    }

    internal static nint Supervise(nint process)
    {
        if (!OperatingSystem.IsWindows()) return 0;
        var job = CreateJobObject(0, null);
        var limits = new JobLimit { Basic = new BasicLimit { Flags = 0x2000 } };
        if (job != 0 && SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf<JobLimit>()) && AssignProcessToJobObject(job, process)) return job;
        Release(job);
        throw new InvalidOperationException("Cannot supervise Dance Deck's background processes.");
    }

    internal static void Release(nint job) { if (job != 0) CloseHandle(job); }
    internal static void TrimWorkingSet(int processId)
    {
        if (!OperatingSystem.IsWindows()) return;
        try { using var process = Process.GetProcessById(processId); _ = EmptyWorkingSet(process.Handle); }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
    }

    [DllImport("shell32", EntryPoint = "SetCurrentProcessExplicitAppUserModelID", CharSet = CharSet.Unicode)] internal static extern int SetAppId(string value);
    [DllImport("shell32")] static extern int SHGetKnownFolderPath(in Guid id, uint flags, nint token, out nint path);
    [DllImport("user32")] static extern bool GetCursorPos(out NativePoint point);
    [DllImport("user32")] static extern bool GetWindowRect(nint window, out NativeRect rect);
    [DllImport("user32")] static extern int GetWindowLongW(nint window, int index);
    [DllImport("user32")] static extern bool SetWindowPos(nint window, nint after, int x, int y, int w, int h, uint flags);
    [DllImport("kernel32")] static extern nint CreateJobObject(nint attributes, string? name);
    [DllImport("kernel32")] static extern bool SetInformationJobObject(nint job, int info, ref JobLimit value, uint length);
    [DllImport("kernel32")] static extern bool AssignProcessToJobObject(nint job, nint process);
    [DllImport("kernel32")] static extern bool CloseHandle(nint handle);
    [DllImport("psapi.dll", SetLastError = true)] static extern bool EmptyWorkingSet(nint process);
    [StructLayout(LayoutKind.Sequential)] struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimit { public long PerProcess, PerJob; public uint Flags; public nuint Min, Max; public uint Active; public nuint Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct Io { public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; }
    [StructLayout(LayoutKind.Sequential)] struct JobLimit { public BasicLimit Basic; public Io Io; public nuint ProcessMemory, JobMemory, PeakProcess, PeakJob; }
}
