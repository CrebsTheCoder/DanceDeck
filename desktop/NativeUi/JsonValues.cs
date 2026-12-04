using System.Text.Json;

namespace DanceDeck.NativeUi;

internal static class JsonValues
{
    public static JsonElement Value(this JsonElement data, string name) => data.ValueKind == JsonValueKind.Object && data.TryGetProperty(name, out var value) ? value : default;
    public static string Text(this JsonElement data, string name, string fallback = "") => data.Value(name) is { ValueKind: JsonValueKind.String } value ? value.GetString() ?? fallback : fallback;
    public static int Int(this JsonElement data, string name, int fallback = 0)
    {
        var value = data.Value(name);
        if (value.ValueKind != JsonValueKind.Number) return fallback;
        if (value.TryGetInt32(out int integer)) return integer;
        return value.TryGetDouble(out double number) && double.IsFinite(number)
            && number >= int.MinValue && number <= int.MaxValue && Math.Truncate(number) == number
                ? (int)number : fallback;
    }
    public static double Number(this JsonElement data, string name, double fallback = 0) => data.Value(name) is { ValueKind: JsonValueKind.Number } value && value.TryGetDouble(out var number) ? number : fallback;
    public static bool Flag(this JsonElement data, string name) => data.Value(name).ValueKind == JsonValueKind.True;
    public static IEnumerable<JsonElement> Items(this JsonElement data) => data.ValueKind == JsonValueKind.Array ? data.EnumerateArray() : [];
    public static string? FilePath(this JsonElement data) => data.ValueKind == JsonValueKind.String && Uri.TryCreate(data.GetString(), UriKind.Absolute, out var uri) && uri.IsFile ? uri.LocalPath : null;
}
