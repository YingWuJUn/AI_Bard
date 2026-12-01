using System;
using System.Collections.Generic;
using System.Text.Json;

namespace StardewAgentBridge
{
    /// <summary>Loose reader over a parsed JSON action body.</summary>
    internal class Args
    {
        private readonly JsonElement el;
        public Args(JsonElement el) { this.el = el; }

        public bool Has(string key) => el.ValueKind == JsonValueKind.Object && el.TryGetProperty(key, out JsonElement v) && v.ValueKind != JsonValueKind.Null && v.ValueKind != JsonValueKind.Undefined;

        public string Str(string key, string def = null)
        {
            if (!Has(key)) return def;
            JsonElement v = el.GetProperty(key);
            return v.ValueKind == JsonValueKind.String ? v.GetString() : v.ToString();
        }

        public int? Int(string key)
        {
            if (!Has(key)) return null;
            JsonElement v = el.GetProperty(key);
            if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out double d)) return (int)Math.Round(d);
            if (v.ValueKind == JsonValueKind.String && int.TryParse(v.GetString(), out int i)) return i;
            return null;
        }

        public int Int(string key, int def) => Int(key) ?? def;

        public bool Bool(string key, bool def = false)
        {
            if (!Has(key)) return def;
            JsonElement v = el.GetProperty(key);
            if (v.ValueKind == JsonValueKind.True) return true;
            if (v.ValueKind == JsonValueKind.False) return false;
            if (v.ValueKind == JsonValueKind.String) return v.GetString() is "true" or "1" or "on" or "yes";
            if (v.ValueKind == JsonValueKind.Number) return v.GetDouble() != 0;
            return def;
        }

        /// <summary>Tiles from "tiles": [[x,y],...] or [{x,y},...], or a single x / y pair.</summary>
        public List<Microsoft.Xna.Framework.Point> Tiles()
        {
            var list = new List<Microsoft.Xna.Framework.Point>();
            if (Has("tiles") && el.GetProperty("tiles").ValueKind == JsonValueKind.Array)
            {
                foreach (JsonElement t in el.GetProperty("tiles").EnumerateArray())
                {
                    if (t.ValueKind == JsonValueKind.Array && t.GetArrayLength() >= 2)
                        list.Add(new Microsoft.Xna.Framework.Point(t[0].GetInt32(), t[1].GetInt32()));
                    else if (t.ValueKind == JsonValueKind.Object && t.TryGetProperty("x", out JsonElement x) && t.TryGetProperty("y", out JsonElement y))
                        list.Add(new Microsoft.Xna.Framework.Point(x.GetInt32(), y.GetInt32()));
                }
            }
            else if (Int("x") is int x && Int("y") is int y)
                list.Add(new Microsoft.Xna.Framework.Point(x, y));
            return list;
        }

        public override string ToString() => el.ToString();
    }

    internal static class JsonOut
    {
        private static readonly JsonSerializerOptions Opts = new() { WriteIndented = false, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        public static string Write(object value) => JsonSerializer.Serialize(value, value?.GetType() ?? typeof(object), Opts);
    }
}
