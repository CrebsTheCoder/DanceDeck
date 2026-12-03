using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Presenters;
using Avalonia.Controls.Templates;
using Avalonia.Animation;
using Avalonia.Data;
using Avalonia.Layout;
using Avalonia.Input;
using Avalonia.Media;
using Avalonia.Controls.Shapes;

namespace DanceDeck.NativeUi;

internal static class DeckDesign
{
    internal static readonly IBrush Ink = Brush.Parse("#171717"), Paper = Brush.Parse("#FFFDF7"), Green = Brush.Parse("#C7FB65"),
        Red = Brush.Parse("#FF8972"), Yellow = Brush.Parse("#FFF16B"), Muted = Brush.Parse("#EAE5DB"),
        ActiveTab = Brush.Parse("#FF8C72"), TextSelection = Brush.Parse("#1768C4");
    internal static readonly IBrush Canvas = Checker(Color.Parse("#F5F0E6"), Color.Parse("#F0EBE1"), 18);
    internal static readonly IBrush Preview = Checker(Color.Parse("#F5F1E9"), Color.Parse("#ECE7DE"), 24);
    internal static readonly IBrush Dotted = DottedPaper("#FFFDF7", "#14171717");
    internal static readonly IBrush HeaderDots = DotPattern("#22171717");
    internal static readonly BoxShadows Shadow = BoxShadows.Parse("4 5 0 0 #171717");
    internal static readonly BoxShadows CardShadow = BoxShadows.Parse("5 5 0 #171717");
    internal static readonly BoxShadows ButtonShadow = BoxShadows.Parse("0 4 0 0 #171717");
    internal static readonly BoxShadows FieldShadow = BoxShadows.Parse("3 3 0 0 #171717");
    internal static readonly FuncControlTemplate<Button> ButtonTemplate = new((button, _) => {
        var content = new ContentPresenter();
        content.Bind(ContentPresenter.ContentProperty, button.GetObservable(ContentControl.ContentProperty));
        content.Bind(ContentPresenter.HorizontalContentAlignmentProperty, button.GetObservable(ContentControl.HorizontalContentAlignmentProperty));
        content.Bind(ContentPresenter.VerticalContentAlignmentProperty, button.GetObservable(ContentControl.VerticalContentAlignmentProperty));
        var offset = new TranslateTransform();
        var outline = new Border { Child = content, RenderTransform = offset };
        bool square = button.Classes.Contains("square");
        offset.Transitions = new Transitions { new DoubleTransition { Property = TranslateTransform.YProperty, Duration = TimeSpan.FromMilliseconds(160) } };
        void Paint() {
            var fill = button.Background;
            bool pressed = button.IsPressed && button.IsEnabled;
            bool hovered = button.IsPointerOver && button.IsEnabled && !square;
            outline.Background = !hovered ? fill : fill switch {
                var color when ReferenceEquals(color, Green) => Brush.Parse("#D5FF8C"),
                var color when ReferenceEquals(color, Red) || ReferenceEquals(color, ActiveTab) => Brush.Parse("#FFAC99"),
                var color when ReferenceEquals(color, Yellow) => Brush.Parse("#FFF796"),
                var color when ReferenceEquals(color, Paper) => Muted,
                var color when ReferenceEquals(color, Muted) => Brush.Parse("#F1ECE2"),
                _ => fill,
            };
            offset.Y = pressed ? (square ? 2 : 3) : hovered ? -1 : 0;
            outline.BoxShadow = square ? (pressed || !button.IsEnabled ? default : BoxShadows.Parse("3 3 0 #171717"))
                : pressed ? BoxShadows.Parse("0 1 0 #171717") : hovered ? BoxShadows.Parse("0 5 0 #171717") : ButtonShadow;
            outline.Opacity = !button.IsEnabled && !button.Classes.Contains("busy") ? .4 : 1;
        }
        button.PropertyChanged += (_, changed) => {
            if (changed.Property == Button.IsPressedProperty || changed.Property == InputElement.IsPointerOverProperty ||
                changed.Property == InputElement.IsEnabledProperty || changed.Property == TemplatedControl.BackgroundProperty) Paint();
        };
        Paint();
        outline.Bind(Border.BorderBrushProperty, button.GetObservable(TemplatedControl.BorderBrushProperty));
        outline.Bind(Border.BorderThicknessProperty, button.GetObservable(TemplatedControl.BorderThicknessProperty));
        outline.Bind(Border.CornerRadiusProperty, button.GetObservable(TemplatedControl.CornerRadiusProperty));
        outline.Bind(Border.PaddingProperty, button.GetObservable(TemplatedControl.PaddingProperty));
        return outline;
    });
    internal static readonly FuncControlTemplate<Button> FlatButtonTemplate = new((button, _) => {
        var content = new ContentPresenter();
        content.Bind(ContentPresenter.ContentProperty, button.GetObservable(ContentControl.ContentProperty));
        content.Bind(ContentPresenter.HorizontalContentAlignmentProperty, button.GetObservable(ContentControl.HorizontalContentAlignmentProperty));
        content.Bind(ContentPresenter.VerticalContentAlignmentProperty, button.GetObservable(ContentControl.VerticalContentAlignmentProperty));
        var outline = new Border { Child = content };
        outline.Bind(Border.BackgroundProperty, button.GetObservable(TemplatedControl.BackgroundProperty));
        outline.Bind(Border.BorderBrushProperty, button.GetObservable(TemplatedControl.BorderBrushProperty));
        outline.Bind(Border.BorderThicknessProperty, button.GetObservable(TemplatedControl.BorderThicknessProperty));
        outline.Bind(Border.CornerRadiusProperty, button.GetObservable(TemplatedControl.CornerRadiusProperty));
        outline.Bind(Border.PaddingProperty, button.GetObservable(TemplatedControl.PaddingProperty));
        return outline;
    });
    internal static readonly FuncControlTemplate<CheckBox> CheckBoxTemplate = new((checkBox, _) => {
        var square = new Border {
            Width = 19, Height = 19, Background = checkBox.IsChecked == true ? Green : Paper, BorderBrush = Ink,
            BorderThickness = new Thickness(2),
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center,
        };
        var mark = new TextBlock {
            Text = "✓", FontSize = 14, FontWeight = FontWeight.Black, Foreground = Ink,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            IsVisible = checkBox.IsChecked == true,
        };
        var visual = new Grid { Width = 20, Height = 20, Children = { square, mark } };
        var content = new ContentPresenter { VerticalAlignment = VerticalAlignment.Center };
        content.Bind(ContentPresenter.ContentProperty, checkBox.GetObservable(ContentControl.ContentProperty));
        content.Bind(ContentPresenter.ForegroundProperty, checkBox.GetObservable(TemplatedControl.ForegroundProperty));
        var layout = new Grid { ColumnDefinitions = new ColumnDefinitions("20,*"), ColumnSpacing = 8 };
        layout.Children.Add(visual);
        Grid.SetColumn(content, 1); layout.Children.Add(content);
        checkBox.IsCheckedChanged += (_, _) => {
            mark.IsVisible = checkBox.IsChecked == true;
            square.Background = checkBox.IsChecked == true ? Green : Paper;
        };
        checkBox.PointerEntered += (_, _) => { if (checkBox.IsEnabled) square.Background = checkBox.IsChecked == true ? Brush.Parse("#D5FF8C") : Brush.Parse("#EAE5DB"); };
        checkBox.PointerExited += (_, _) => square.Background = checkBox.IsChecked == true ? Green : Paper;
        return layout;
    });
    internal static readonly FuncControlTemplate<CheckBox> CardCheckBoxTemplate = new((checkBox, _) => {
        var check = new TextBlock {
            Text = "✓", FontSize = 17, FontWeight = FontWeight.Bold, Foreground = Ink,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
        };
        var box = new Border { BorderBrush = Ink, BorderThickness = new Thickness(2), Child = check };
        void Paint() {
            bool selected = checkBox.IsChecked == true;
            check.IsVisible = selected;
            box.Background = selected ? Green : Muted;
        }
        checkBox.IsCheckedChanged += (_, _) => Paint();
        Paint();
        return box;
    });
    internal static readonly FuncControlTemplate<CheckBox> UpdateCheckBoxTemplate = new((checkBox, _) => {
        var mark = new TextBlock { Text = "✓", Foreground = Paper, FontSize = 10, FontWeight = FontWeight.Bold,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        var box = new Border { Width = 12, Height = 12, CornerRadius = new CornerRadius(2), BorderBrush = Ink,
            BorderThickness = new Thickness(1), VerticalAlignment = VerticalAlignment.Center, Child = mark };
        void Paint() {
            mark.IsVisible = checkBox.IsChecked == true;
            box.Background = mark.IsVisible ? Ink : Paper;
        }
        checkBox.IsCheckedChanged += (_, _) => Paint();
        Paint();
        var content = new ContentPresenter { VerticalAlignment = VerticalAlignment.Center };
        content.Bind(ContentPresenter.ContentProperty, checkBox.GetObservable(ContentControl.ContentProperty));
        return new StackPanel { Background = Brushes.Transparent, Orientation = Orientation.Horizontal,
            Spacing = 9, Children = { box, content } };
    });
    internal static readonly FuncControlTemplate<Slider> SliderTemplate = CreateSliderTemplate(false);
    internal static readonly FuncControlTemplate<Slider> SettingsSliderTemplate = CreateSliderTemplate(true);

    static FuncControlTemplate<Slider> CreateSliderTemplate(bool compact) => new((slider, scope) => {
        var segment = new FuncControlTemplate<Button>((_, _) => new Border { Background = Brushes.Transparent });
        var accent = Brush.Parse("#087BFF");
        Button Segment() => new() { Focusable = false, Template = segment, Padding = new Thickness(0),
            HorizontalAlignment = HorizontalAlignment.Stretch, VerticalAlignment = VerticalAlignment.Stretch };
        var before = Segment();
        var after = Segment();
        var thumb = new Thumb {
            Width = compact ? 15 : 19, Height = compact ? 15 : 25, Background = accent,
            BorderBrush = Ink, BorderThickness = new Thickness(compact ? 0 : 2),
        };
        thumb.Template = new FuncControlTemplate<Thumb>((value, _) => {
            var border = new Border {
                BoxShadow = compact ? default : BoxShadows.Parse("2 2 0 #171717"),
                CornerRadius = new CornerRadius(compact ? 8 : 0),
            };
            border.Bind(Border.BackgroundProperty, value.GetObservable(TemplatedControl.BackgroundProperty));
            border.Bind(Border.BorderBrushProperty, value.GetObservable(TemplatedControl.BorderBrushProperty));
            border.Bind(Border.BorderThicknessProperty, value.GetObservable(TemplatedControl.BorderThicknessProperty));
            return border;
        });
        var track = new Track {
            Name = "PART_Track",
            Orientation = Orientation.Horizontal,
            Thumb = thumb,
            DecreaseButton = before,
            IncreaseButton = after,
        };
        scope.Register("PART_Track", track);
        scope.Register("PART_DecreaseButton", before);
        scope.Register("PART_IncreaseButton", after);
        track.Bind(Track.MinimumProperty, slider.GetObservable(RangeBase.MinimumProperty));
        track.Bind(Track.MaximumProperty, slider.GetObservable(RangeBase.MaximumProperty));
        track.Bind(Track.ValueProperty, new Binding(nameof(Slider.Value)) { Source = slider, Mode = BindingMode.TwoWay });
        track.Bind(Track.OrientationProperty, slider.GetObservable(Slider.OrientationProperty));
        track.Bind(Track.IsDirectionReversedProperty, slider.GetObservable(Slider.IsDirectionReversedProperty));
        var line = new Border { Height = compact ? 8 : 12, Background = compact ? Brush.Parse("#E9E9E9") : Green,
            BorderBrush = compact ? Brush.Parse("#B5B5B5") : Ink, BorderThickness = new Thickness(compact ? 1 : 2),
            CornerRadius = new CornerRadius(compact ? 4 : 0), VerticalAlignment = VerticalAlignment.Center };
        var layout = new Grid { Height = compact ? 16 : 28, Background = Brushes.Transparent, Children = { line } };
        if (compact) {
            var fill = new Border { Background = accent, Height = 8, CornerRadius = new CornerRadius(4),
                HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
            void UpdateFill() {
                double fraction = (slider.Value - slider.Minimum) / (slider.Maximum - slider.Minimum);
                fill.Width = thumb.Width / 2 + Math.Max(0, layout.Bounds.Width - thumb.Width) * fraction;
            }
            layout.SizeChanged += (_, _) => UpdateFill();
            slider.ValueChanged += (_, _) => UpdateFill();
            layout.Children.Add(fill);
        }
        layout.Children.Add(track);
        return layout;
    });

    internal static readonly FuncControlTemplate<CheckBox> SwitchTemplate = new((toggle, _) => {
        var thumb = new Border {
            Width = 22, Height = 22, CornerRadius = new CornerRadius(11), BorderBrush = Ink,
            BorderThickness = new Thickness(2), Background = Paper,
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center,
        };
        var offset = new TranslateTransform();
        thumb.RenderTransform = offset;
        offset.Transitions = new Transitions { new DoubleTransition { Property = TranslateTransform.XProperty, Duration = TimeSpan.FromMilliseconds(180) } };
        var track = new Border {
            Width = 56, Height = 32, CornerRadius = new CornerRadius(16), BorderBrush = Ink,
            BorderThickness = new Thickness(2), Padding = new Thickness(3, 0), Child = thumb,
        };
        void Paint() {
            track.Background = toggle.IsChecked == true ? Green : Brush.Parse("#D6D1C7");
            offset.X = toggle.IsChecked == true ? 24 : 0;
        }
        toggle.IsCheckedChanged += (_, _) => Paint();
        Paint();
        return track;
    });

    internal static Control GearIcon() => new Avalonia.Controls.Shapes.Path {
        Data = Geometry.Parse("M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 0 0-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 0 0-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 0 0-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 0 0-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 0 0 1.066-2.573c-.94-1.543.826-3.31 2.37-2.37 1 .608 2.296.07 2.572-1.065 M9 12a3 3 0 1 0 6 0a3 3 0 0 0-6 0"),
        Stroke = Ink, StrokeThickness = 1.8, Width = 22, Height = 22, Stretch = Stretch.Uniform,
    };
    internal static Control SearchIcon() => new Avalonia.Controls.Shapes.Path {
        Data = Geometry.Parse("M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0 M21 21l-6-6"),
        Stroke = Ink, StrokeThickness = 2, Width = 18, Height = 18, Stretch = Stretch.Uniform,
    };
    internal static Control UploadIcon() => new Avalonia.Controls.Shapes.Path {
        Data = Geometry.Parse("M12 15V3 M7 8l5-5 5 5 M4 15v5h16v-5"),
        Stroke = Ink, StrokeThickness = 2, Width = 18, Height = 18, Stretch = Stretch.Uniform,
    };
    internal static Control CloseIcon(double size) => new Avalonia.Controls.Shapes.Path {
        Data = Geometry.Parse("M0 2 L2 0 L5 3 L8 0 L10 2 L7 5 L10 8 L8 10 L5 7 L2 10 L0 8 L3 5 Z"),
        Fill = Ink, Width = size, Height = size, Stretch = Stretch.Fill, IsHitTestVisible = false,
    };
    internal static Control MoreIcon() => new Avalonia.Controls.Shapes.Path {
        Data = new GeometryGroup {
            Children = [
                new EllipseGeometry(new Rect(0, 0, 4, 4)),
                new EllipseGeometry(new Rect(6, 0, 4, 4)),
                new EllipseGeometry(new Rect(12, 0, 4, 4)),
            ],
        },
        Fill = Ink, Width = 16, Height = 4, Stretch = Stretch.Fill, IsHitTestVisible = false,
    };

    internal static void StyleField(Control control)
    {
        if (control is TemplatedControl field) {
            field.Background = Paper;
            field.Foreground = Ink;
            field.BorderBrush = Ink;
            field.BorderThickness = new Thickness(2);
            field.CornerRadius = new CornerRadius(8);
            field.Padding = new Thickness(10, 7);
        }
        control.MinHeight = 40;
    }

    internal static void StyleCheckBox(CheckBox checkBox)
    {
        checkBox.Foreground = Ink;
        checkBox.Template = CheckBoxTemplate;
        checkBox.FontSize = 13;
        checkBox.MinHeight = 28;
    }

    internal static Control HeaderSurface(Control content, double radius = 12)
    {
        var corners = new CornerRadius(radius);
        var surface = new Grid();
        var baseLayer = new Border { CornerRadius = corners };
        var highlight = new Border { CornerRadius = corners };
        surface.Children.Add(baseLayer);
        surface.Children.Add(highlight);
        surface.Children.Add(new Border { Background = HeaderDots, CornerRadius = corners });
        surface.Children.Add(new Border {
            BorderBrush = Paper, BorderThickness = new Thickness(0, 2, 0, 0), CornerRadius = corners,
        });
        surface.Children.Add(content);
        surface.SizeChanged += (_, _) => {
            baseLayer.Background = CssGradient(surface.Bounds.Size, 110, [new(Color.Parse("#439BFF"), 0), new(Color.Parse("#076DE3"), 1)]);
            var clear = Color.Parse("#00FFFDF7");
            var bar = Color.Parse("#26FFFDF7");
            highlight.Background = CssGradient(surface.Bounds.Size, 115, [
                new(clear, 0), new(clear, .55), new(bar, .55), new(bar, .73), new(clear, .73), new(clear, 1),
            ]);
        };
        return surface;
    }

    static IBrush CssGradient(Size size, double degrees, GradientStops stops)
    {
        double radians = degrees * Math.PI / 180;
        double x = Math.Sin(radians), y = -Math.Cos(radians);
        double halfLength = (size.Width * Math.Abs(x) + size.Height * Math.Abs(y)) / 2;
        return new LinearGradientBrush {
            StartPoint = new RelativePoint(size.Width / 2 - x * halfLength, size.Height / 2 - y * halfLength, RelativeUnit.Absolute),
            EndPoint = new RelativePoint(size.Width / 2 + x * halfLength, size.Height / 2 + y * halfLength, RelativeUnit.Absolute),
            GradientStops = stops,
        };
    }

    static IBrush DotPattern(string dot)
    {
        var dots = new DrawingGroup();
        dots.Children.Add(new GeometryDrawing {
            Brush = Brushes.Transparent, Geometry = new RectangleGeometry(new Rect(0, 0, 8, 8)),
        });
        dots.Children.Add(new GeometryDrawing {
            Brush = Brush.Parse(dot), Geometry = new EllipseGeometry(new Rect(3.2, 3.2, 1.6, 1.6)),
        });
        return Repeat(dots, 8);
    }

    internal static IBrush Checker(Color light, Color dark, int size)
    {
        var tile = new DrawingGroup();
        tile.Children.Add(new GeometryDrawing { Brush = new SolidColorBrush(light), Geometry = new RectangleGeometry(new Rect(0, 0, size * 2, size * 2)) });
        var shade = new SolidColorBrush(dark);
        tile.Children.Add(new GeometryDrawing { Brush = shade, Geometry = new RectangleGeometry(new Rect(size, 0, size, size)) });
        tile.Children.Add(new GeometryDrawing { Brush = shade, Geometry = new RectangleGeometry(new Rect(0, size, size, size)) });
        return Repeat(tile, size * 2);
    }

    static IBrush DottedPaper(string background, string dot)
    {
        var tile = new DrawingGroup();
        tile.Children.Add(new GeometryDrawing { Brush = Brush.Parse(background), Geometry = new RectangleGeometry(new Rect(0, 0, 8, 8)) });
        tile.Children.Add(new GeometryDrawing { Brush = Brush.Parse(dot), Geometry = new EllipseGeometry(new Rect(3, 3, 2, 2)) });
        return Repeat(tile, 8);
    }

    static IBrush Repeat(Drawing drawing, int size) => new DrawingBrush {
        Drawing = drawing, DestinationRect = new RelativeRect(0, 0, size, size, RelativeUnit.Absolute), TileMode = TileMode.Tile,
    };
}
