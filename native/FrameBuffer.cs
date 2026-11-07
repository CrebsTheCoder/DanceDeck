using System.Buffers;
using System.Runtime.InteropServices;

// Exact-sized pixel storage with deterministic release, outside the GC's large-object heap.
sealed unsafe class FrameBuffer : MemoryManager<byte>
{
    static long activeBytes;
    public static long ActiveBytes => Interlocked.Read(ref activeBytes);
    sealed class Allocation : SafeHandle
    {
        readonly int length;
        public Allocation(int length) : base(0, true) {
            this.length = length;
            SetHandle((nint)NativeMemory.AllocZeroed((nuint)length));
            if (IsInvalid) throw new OutOfMemoryException();
            Interlocked.Add(ref activeBytes, length);
        }
        public override bool IsInvalid => handle == 0;
        protected override bool ReleaseHandle() { NativeMemory.Free((void*)handle); Interlocked.Add(ref activeBytes, -length); return true; }
    }
    readonly Allocation allocation;
    public int Length { get; }
    public FrameBuffer(int length) { Length = length; allocation = new Allocation(length); }
    public ref byte this[int index] => ref GetSpan()[index];
    public override Span<byte> GetSpan() {
        ObjectDisposedException.ThrowIf(allocation.IsClosed, this);
        return new Span<byte>((void*)allocation.DangerousGetHandle(), Length);
    }
    public override MemoryHandle Pin(int elementIndex = 0) {
        if ((uint)elementIndex > (uint)Length) throw new ArgumentOutOfRangeException(nameof(elementIndex));
        bool held = false;
        allocation.DangerousAddRef(ref held);
        return new MemoryHandle((byte*)allocation.DangerousGetHandle() + elementIndex, default, this);
    }
    public override void Unpin() => allocation.DangerousRelease();
    protected override void Dispose(bool disposing) => allocation.Dispose();
    public void Release() => ((IDisposable)this).Dispose();
    public static void SelfTest() {
        long before = ActiveBytes;
        var buffer = new FrameBuffer(1024);
        buffer[17] = 123;
        var pin = buffer.Memory.Pin();
        buffer.Release(); buffer.Release();
        if (((byte*)pin.Pointer)[17] != 123 || ActiveBytes != before + 1024) throw new Exception("Pinned frame ownership regression.");
        pin.Dispose();
        if (ActiveBytes != before) throw new Exception("Frame storage was not released.");
        Console.WriteLine("Frame ownership, pinned I/O lifetime and deterministic release passed.");
    }
}
