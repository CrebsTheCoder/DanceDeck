using System.Diagnostics;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Threading;

namespace DanceDeck.NativeUi;

internal sealed record CardItem(string Id, string Name, string Format, string Preview, string Stats, bool Workshop);

internal sealed class CardGrid : IDisposable
{
    readonly int cardWidth, cardHeight, gap;
    readonly bool compact;
    readonly Canvas canvas = new();
    readonly Dictionary<int, CardVisual> cards = [];
    readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMilliseconds(33) };
    readonly Func<CardItem, CardVisual> create;
    IReadOnlyList<CardItem> items = [];
    bool active, layoutQueued;
    internal ScrollViewer View { get; }
    internal Action? NearEnd;
    internal int ActiveCards => cards.Count;
    internal int AnimatingCards => cards.Values.Count(card => card.Preview is { Animated: true, Presented: > 1 });
    internal int LoadedCards => cards.Values.Count(card => card.Preview != null);
    internal int PlayingCards => cards.Values.Count(card => card.Preview?.Animated == true);

    internal CardGrid(Func<CardItem, CardVisual> create, bool compact)
    {
        this.create = create;
        this.compact = compact;
        cardWidth = compact ? 174 : 210;
        cardHeight = compact ? 218 : 329;
        gap = compact ? 12 : 22;
        View = new ScrollViewer {
            Padding = new Thickness(0),
            Margin = new Thickness(0, 0, -5, 0),
            Content = canvas, HorizontalScrollBarVisibility = Avalonia.Controls.Primitives.ScrollBarVisibility.Disabled,
            VerticalScrollBarVisibility = Avalonia.Controls.Primitives.ScrollBarVisibility.Hidden,
        };
        View.ScrollChanged += (_, _) => QueueLayout();
        View.SizeChanged += (_, _) => QueueLayout();
        timer.Tick += (_, _) => {
            long now = Stopwatch.GetTimestamp();
            foreach (var card in cards.Values) card.Preview?.Advance(card.Image, now);
            if (!cards.Values.Any(card => card.Preview?.Animated == true)) timer.Stop();
        };
    }

    internal void StartAnimation() { if (active) timer.Start(); }
    internal void AdvanceAnimationsForTest()
    {
        long now = Stopwatch.GetTimestamp() + Stopwatch.Frequency;
        foreach (var card in cards.Values) card.Preview?.Advance(card.Image, now);
    }

    internal void SetItems(IReadOnlyList<CardItem> value, bool reset = false)
    {
        if (!reset && items.SequenceEqual(value)) return;
        items = value;
        if (reset) View.Offset = default;
        QueueLayout();
    }

    internal void SetActive(bool value)
    {
        if (active == value) return;
        active = value;
        if (value) QueueLayout();
        else { timer.Stop(); foreach (var i in cards.Keys.ToArray()) Remove(i); }
    }

    internal void Reload() { foreach (var i in cards.Keys.ToArray()) Remove(i); QueueLayout(); }

    void QueueLayout()
    {
        if (layoutQueued || !active) return;
        layoutQueued = true;
        Dispatcher.UIThread.Post(() => { layoutQueued = false; if (active) Layout(); }, DispatcherPriority.Background);
    }

    void Layout()
    {
        double width = (View.Viewport.Width > 0 ? View.Viewport.Width : View.Bounds.Width) - 5;
        double height = View.Viewport.Height > 0 ? View.Viewport.Height : View.Bounds.Height;
        if (width <= 0 || height <= 0) return;
        int columns = Math.Max(1, (int)((width + gap) / (cardWidth + gap)));
        double cellWidth = (width - (columns - 1) * gap) / columns;
        int rows = (items.Count + columns - 1) / columns;
        var rowTops = new double[rows + 1];
        for (int row = 0; row < rows; row++) {
            bool hasStats = false;
            for (int i = row * columns; i < Math.Min(items.Count, (row + 1) * columns); i++)
                hasStats |= items[i].Stats.Length != 0;
            rowTops[row + 1] = rowTops[row] + cardHeight + gap + (!compact && hasStats ? 20 : 0);
        }
        canvas.Width = width + 5;
        canvas.Height = rows == 0 ? 0 : rowTops[rows] - gap + 24;
        double offset = View.Offset.Y;
        int firstRow = 0;
        while (firstRow < rows && rowTops[firstRow + 1] <= offset) firstRow++;
        int endRow = firstRow;
        while (endRow < rows && rowTops[endRow] < offset + height) endRow++;
        int first = firstRow * columns;
        int end = Math.Min(items.Count, endRow * columns);
        foreach (int index in cards.Keys.ToArray()) if (index < first || index >= end || cards[index].Item != items[index]) Remove(index);
        for (int i = first; i < end; i++) {
            if (!cards.TryGetValue(i, out var card)) {
                card = create(items[i]); cards.Add(i, card); canvas.Children.Add(card.Control);
            }
            int row = i / columns;
            card.Control.Width = cellWidth; card.Control.Height = rowTops[row + 1] - rowTops[row] - gap;
            Canvas.SetTop(card.Control, rowTops[row]);
            Canvas.SetLeft(card.Control, i % columns * (cellWidth + gap));
        }
        if (end >= items.Count - columns) NearEnd?.Invoke();
    }

    void Remove(int index)
    {
        var card = cards[index];
        cards.Remove(index); canvas.Children.Remove(card.Control);
        card.Dispose();
    }

    public void Dispose() => SetActive(false);
}

internal sealed class CardVisual(CardItem item, Control control, Border frame, Image image) : IDisposable
{
    internal readonly CancellationTokenSource Stop = new();
    internal CardItem Item => item;
    internal Control Control => control;
    internal Border Frame => frame;
    internal Image Image => image;
    internal PreviewImage? Preview { get; private set; }
    internal bool Styled;
    internal Action? ReleaseAnimationSlot;
    internal void ShowPreview(PreviewImage preview)
    {
        var previous = Preview;
        Preview = preview;
        preview.Attach(Image);
        previous?.Dispose();
    }
    public void Dispose() {
        Stop.Cancel(); Stop.Dispose(); Image.Source = null; Preview?.Dispose();
        Preview = null;
        ReleaseAnimationSlot?.Invoke(); ReleaseAnimationSlot = null;
    }
}
