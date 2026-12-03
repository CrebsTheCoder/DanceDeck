using System.Text.Json;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;

namespace DanceDeck.NativeUi;

internal sealed partial class LibraryWindow
{
    readonly Border updateOverlay = new() { Background = Brush.Parse("#70171717"), IsVisible = false };
    JsonElement pendingStartupUpdate;
    UpdateDialog? currentUpdateDialog;
    bool checkingStartupUpdate, savingUpdatePreference;

    async Task CheckUpdates(bool startupCheck)
    {
        if (startupCheck) {
            if (checkingStartupUpdate || hidden || !IsVisible) return;
            if (pendingStartupUpdate.Flag("available")) { TryShowStartupUpdate(); return; }
            checkingStartupUpdate = true;
            try {
                pendingStartupUpdate = await Call("app-updates", "startup");
                TryShowStartupUpdate();
            } catch (Exception) {
                // A failed startup check can be retried from Settings.
            } finally { checkingStartupUpdate = false; }
            return;
        }

        settingsPopup.IsOpen = false;
        var dialog = OpenUpdateDialog();
        _ = ReadUpdatePreference(dialog);
        try {
            var update = await Call("app-updates", "check");
            pendingStartupUpdate = default;
            if (currentUpdateDialog == dialog) dialog.Paint(update);
        } catch (Exception error) {
            if (currentUpdateDialog == dialog) {
                dialog.Status.Text = $"Could not check for updates. {error.Message}";
                dialog.Release.IsVisible = true;
            }
        }
    }

    void TryShowStartupUpdate()
    {
        if (hidden || !IsActive || hideUpdatePrompt.IsChecked == true ||
            currentUpdateDialog != null || !pendingStartupUpdate.Flag("available")) return;
        var update = pendingStartupUpdate;
        pendingStartupUpdate = default;
        var dialog = OpenUpdateDialog();
        dialog.Paint(update);
        _ = ReadUpdatePreference(dialog);
    }

    async Task ReadUpdatePreference(UpdateDialog dialog)
    {
        try {
            var value = await Call("app-updates", "preference");
            if (currentUpdateDialog == dialog && !savingUpdatePreference) {
                ApplyUpdatePreference(value.ValueKind == JsonValueKind.True);
                dialog.Preference.IsEnabled = true;
            }
        } catch (Exception) {
            if (currentUpdateDialog == dialog) dialog.Preference.IsEnabled = false;
        }
    }

    void ApplyUpdatePreference(bool hidden)
    {
        bool wasSettingOptions = settingOptions;
        settingOptions = true;
        try {
            hideUpdatePrompt.IsChecked = hidden;
            if (currentUpdateDialog is { } dialog) dialog.Preference.IsChecked = hidden;
            if (hidden) pendingStartupUpdate = default;
        } finally { settingOptions = wasSettingOptions; }
    }

    async Task SaveUpdatePreference(CheckBox source)
    {
        if (savingUpdatePreference) return;
        bool hidePrompt = source.IsChecked == true;
        savingUpdatePreference = true;
        hideUpdatePrompt.IsEnabled = false;
        if (currentUpdateDialog is { } dialog) dialog.Preference.IsEnabled = false;
        try {
            var result = await Call("app-updates", "set-preference", hidePrompt);
            ApplyUpdatePreference(result.ValueKind == JsonValueKind.True);
        } catch (Exception) {
            ApplyUpdatePreference(!hidePrompt);
            if (currentUpdateDialog is { } open) open.Status.Text = "Could not save the update preference.";
            else Status("Could not save the update preference.");
        } finally {
            savingUpdatePreference = false;
            hideUpdatePrompt.IsEnabled = true;
            if (currentUpdateDialog is { } open) open.Preference.IsEnabled = true;
        }
    }

    internal UpdateDialog OpenUpdateDialog()
    {
        if (currentUpdateDialog is { } existing) return existing;
        var previousFocus = FocusManager?.GetFocusedElement();
        var dialog = new UpdateDialog();
        currentUpdateDialog = dialog;
        var title = Label("Dance Deck updates", 23, true);
        var header = new Border {
            BorderBrush = Ink, BorderThickness = new Thickness(0, 0, 0, 2),
            Child = DeckDesign.HeaderSurface(new Border { Padding = new Thickness(22, 16), Child = title }, 0),
        };
        var close = Action("Close", () => {
            currentUpdateDialog = null;
            updateOverlay.IsVisible = false;
            updateOverlay.Child = null;
            previousFocus?.Focus();
            TryShowStartupUpdate();
            return Task.CompletedTask;
        });
        close.Content = "Close";
        dialog.Release.Click += async (_, _) => await Run(async () => {
            await Call("app-updates", "open-release", dialog.ReleaseTag);
        });
        dialog.Preference.IsCheckedChanged += async (_, _) => {
            if (!settingOptions) await SaveUpdatePreference(dialog.Preference);
        };
        var footer = new Border {
            Padding = new Thickness(22, 12, 22, 16), Background = DeckDesign.Dotted,
            BorderBrush = Ink, BorderThickness = new Thickness(0, 2, 0, 0),
            Child = new StackPanel {
                Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
                Spacing = 10, Children = { close, dialog.Release },
            },
        };
        var modal = new Border {
            Name = "UpdateDialog", Width = 460, HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center, Background = Pale, BorderBrush = Ink,
            BorderThickness = new Thickness(3), CornerRadius = new CornerRadius(14),
            ClipToBounds = true,
            Child = new StackPanel {
                Children = { header, new StackPanel {
                    Margin = new Thickness(22, 18), Spacing = 16,
                    Children = { dialog.Status, dialog.Preference },
                }, footer },
            },
        };
        AutomationProperties.SetName(modal, "Dance Deck updates");
        KeyboardNavigation.SetTabNavigation(modal, KeyboardNavigationMode.Cycle);
        modal.KeyDown += (_, e) => {
            if (e.Key != Key.Escape) return;
            close.RaiseEvent(new Avalonia.Interactivity.RoutedEventArgs(Button.ClickEvent));
            e.Handled = true;
        };
        updateOverlay.Child = new Border {
            Child = modal, Background = Pale, CornerRadius = new CornerRadius(14), BoxShadow = BoxShadows.Parse("6 7 0 #171717"),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
        };
        updateOverlay.IsVisible = true;
        close.Focus();
        return dialog;
    }

    internal sealed class UpdateDialog
    {
        internal readonly TextBlock Status = Label("Checking GitHub for a release…", 16);
        internal readonly CheckBox Preference = new() {
            Content = "Turn off startup update prompts", Template = DeckDesign.UpdateCheckBoxTemplate,
            FontSize = 12, FontWeight = FontWeight.Bold, MinHeight = 16, Padding = new Thickness(0), IsEnabled = false,
        };
        internal readonly Button Release = Action("View release", () => Task.CompletedTask, Green);
        internal string ReleaseTag = "";

        internal UpdateDialog()
        {
            Release.Content = "View release";
            Release.IsVisible = false;
            AutomationProperties.SetLiveSetting(Status, AutomationLiveSetting.Polite);
        }

        internal void Paint(JsonElement update)
        {
            string current = update.Text("currentVersion"), tag = update.Text("tag");
            ReleaseTag = update.Flag("available") ? tag : "";
            Release.IsVisible = ReleaseTag.Length > 0;
            Status.Text = update.Flag("available")
                ? $"Dance Deck {tag} is available. You have {current}."
                : $"You’re up to date. Installed version {current}. Latest release {tag}.";
        }
    }
}
