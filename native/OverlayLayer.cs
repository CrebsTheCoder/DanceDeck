// Desktop-composited fullscreen games can promote their own topmost window
// when activated. Repair that ordering in the native host, independently of
// Node's one-second tray timer. Never activate a character or touch the game.
sealed class OverlayLayer
{
    nint foreground;
    Win.Rect bounds;
    double nextCheck;

    public void Tick(double now)
    {
        if (now < nextCheck) return;
        nextCheck = now + .1;
        nint current = Win.GetForegroundWindow();
        Win.GetWindowRect(current, out var rect);
        bool transition = current != foreground || rect.left != bounds.left || rect.top != bounds.top || rect.right != bounds.right || rect.bottom != bounds.bottom;
        foreground = current; bounds = rect;
        Repair(current, transition);
    }

    internal static void Repair(nint game, bool transition = false)
    {
        if (game == 0 || !Win.IsWindow(game)) return;
        // Our controls are not a game to cover when they gain focus.
        bool protectedForeground = Host.Protected.Contains(game);
        // Include the foreground window's z-order predecessors. This catches
        // a delayed topmost promotion even if its handle and bounds stay put.
        var aboveGame = new HashSet<nint>();
        for (nint hwnd = Win.GetWindow(game, 3); hwnd != 0 && aboveGame.Count < 4096; hwnd = Win.GetWindow(hwnd, 3))
            if (!aboveGame.Add(hwnd)) break; // GW_HWNDPREV
        bool raised = false;
        foreach (var dancer in Host.Dancers.Values) {
            if (protectedForeground) break;
            if (!dancer.Visible || dancer.Hwnd == game) continue;
            bool topmost = (Win.GetWindowLongPtrW(dancer.Hwnd, -20).ToInt64() & 8) != 0;
            if (!transition && topmost && aboveGame.Contains(dancer.Hwnd)) continue;
            Win.SetWindowPos(dancer.Hwnd, Win.Topmost, 0, 0, 0, 0, 0x13);
            raised = true;
        }
        // A character can also be promoted outside this repair (for example by
        // a native window style change). Check the controls even on idle ticks.
        bool covered = Host.Protected.Any(control => {
            if (!Win.IsWindow(control) || !Win.IsWindowVisible(control)) return false;
            var visited = new HashSet<nint>();
            for (nint hwnd = Win.GetWindow(control, 3); hwnd != 0 && visited.Count < 4096; hwnd = Win.GetWindow(hwnd, 3)) {
                if (!visited.Add(hwnd)) break;
                if (Host.Dancers.Values.Any(dancer => dancer.Visible && dancer.Hwnd == hwnd)) return true;
            }
            return false;
        });
        if (raised || covered) Host.RaiseProtected();
    }
}
