using System.ComponentModel;

// A DComp swapchain and WS_EX_LAYERED do not share a presentation contract.
// Keep submitting premultiplied pixels across input-style changes so Windows
// never has to swap presentation surfaces on hover.
sealed class LayeredPresenter : IDisposable
{
    nint dc, bitmap, previousBitmap, surface, renderer, texture;
    int width, height, textureWidth, textureHeight;
    Frame? uploaded;

    public void Present(nint hwnd, Frame frame, int w, int h, Sdl.Rect destination, int flip, float opacity, Sdl.Rect outline, bool snapped)
    {
        if (renderer == 0 || width != w || height != h) Create(w, h);
        if (texture == 0 || textureWidth != frame.Width || textureHeight != frame.Height) {
            if (texture != 0) Sdl.SDL_DestroyTexture(texture);
            texture = Sdl.SDL_CreateTexture(renderer, 0x16362004, 1, frame.Width, frame.Height);
            if (texture == 0) throw new InvalidOperationException(Sdl.Error);
            textureWidth = frame.Width; textureHeight = frame.Height; uploaded = null;
            Sdl.Require(Sdl.SDL_SetTextureBlendMode(texture, 1));
            Sdl.Require(Sdl.SDL_SetTextureScaleMode(texture, 1));
        }
        if (!ReferenceEquals(uploaded, frame)) {
            Upload(frame);
            uploaded = frame;
        }
        Sdl.Require(Sdl.SDL_SetRenderDrawColor(renderer, 0, 0, 0, 0));
        Sdl.Require(Sdl.SDL_RenderClear(renderer));
        Sdl.Require(Sdl.SDL_SetTextureAlphaModFloat(texture, opacity));
        Sdl.Require(flip == 0
            ? Sdl.SDL_RenderTexture(renderer, texture, 0, ref destination)
            : Sdl.SDL_RenderTextureRotated(renderer, texture, 0, ref destination, 0, 0, flip));
        if (outline.w > 0 && outline.h > 0) {
            Sdl.SDL_SetRenderDrawColor(renderer, 199, 251, 101, 255);
            Sdl.SDL_RenderRect(renderer, ref outline);
            Sdl.SDL_RenderDebugText(renderer, outline.x + 4, outline.y + 4, snapped ? "ALIGNED - ALT = FREE" : "ALT = FREE");
        }
        Sdl.Require(Sdl.SDL_FlushRenderer(renderer));
        if (!Win.GetWindowRect(hwnd, out var bounds)) return;
        var position = new Win.Point { x = bounds.left, y = bounds.top };
        var size = new Win.Size { width = w, height = h };
        var origin = new Win.Point();
        var blend = new Win.Blend { opacity = 255, alpha = 1 }; // AC_SRC_OVER, AC_SRC_ALPHA
        if (!Win.UpdateLayeredWindow(hwnd, 0, ref position, ref size, dc, ref origin, 0, ref blend, 2))
            throw new Win32Exception();
    }

    unsafe void Upload(Frame frame)
    {
        var source = frame.Data.GetSpan().Slice(frame.Offset);
        if (!frame.BottomUp) {
            fixed (byte* pixels = source)
                Sdl.Require(Sdl.SDL_UpdateTexture(texture, 0, (nint)pixels, frame.Stride));
            return;
        }

        // Normalize BMP row order at the source size so scaling can use SDL's direct blit.
        Sdl.Require(Sdl.SDL_LockTexture(texture, 0, out nint pixelsTop, out int pitch));
        try {
            int rowBytes = frame.Width * 4;
            for (int y = 0; y < frame.Height; y++)
                source.Slice((frame.Height - 1 - y) * frame.Stride, rowBytes)
                    .CopyTo(new Span<byte>((byte*)pixelsTop + y * pitch, rowBytes));
        } finally { Sdl.SDL_UnlockTexture(texture); }
    }

    void Create(int w, int h)
    {
        Dispose();
        width = w; height = h;
        try {
            dc = Win.CreateCompatibleDC(0);
            var info = new Win.BitmapInfo { size = 40, width = w, height = -h, planes = 1, bits = 32 };
            bitmap = Win.CreateDIBSection(dc, ref info, 0, out var pixels, 0, 0);
            if (dc == 0 || bitmap == 0 || pixels == 0) throw new Win32Exception();
            previousBitmap = Win.SelectObject(dc, bitmap);
            surface = Sdl.SDL_CreateSurfaceFrom(w, h, 0x16362004, pixels, checked(w * 4));
            if (surface == 0) throw new InvalidOperationException(Sdl.Error);
            renderer = Sdl.SDL_CreateSoftwareRenderer(surface);
            if (renderer == 0) throw new InvalidOperationException(Sdl.Error);
        } catch { Dispose(); throw; }
    }
    public void Capture(string file) => Sdl.Require(Sdl.SDL_SaveBMP(surface, file));

    public void Dispose()
    {
        uploaded = null;
        if (texture != 0) Sdl.SDL_DestroyTexture(texture);
        if (renderer != 0) Sdl.SDL_DestroyRenderer(renderer);
        if (surface != 0) Sdl.SDL_DestroySurface(surface);
        if (previousBitmap != 0) Win.SelectObject(dc, previousBitmap);
        if (bitmap != 0) Win.DeleteObject(bitmap);
        if (dc != 0) Win.DeleteDC(dc);
        texture = renderer = surface = previousBitmap = bitmap = dc = 0;
    }
}
