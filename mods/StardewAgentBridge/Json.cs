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

        /// <summary>A rectangle of tiles from "area": [x0,y0,x1,y1] (corners included) or {x,y,w,h}.</summary>
        public Microsoft.Xna.Framework.Rectangle? Area()
        {
            if (!Has("area")) return null;
            JsonElement a = el.GetProperty("area");
            if (a.ValueKind == JsonValueKind.Array && a.GetArrayLength() >= 4)
            {
                int x0 = a[0].GetInt32(), y0 = a[1].GetInt32(), x1 = a[2].GetInt32(), y1 = a[3].GetInt32();
                if (x0 < 0 || y0 < 0 || x1 < 0 || y1 < 0) return null;   // [-1,-1,-1,-1] = not used
                return new Microsoft.Xna.Framework.Rectangle(Math.Min(x0, x1), Math.Min(y0, y1), Math.Abs(x1 - x0) + 1, Math.Abs(y1 - y0) + 1);
            }
            if (a.ValueKind == JsonValueKind.Object && a.TryGetProperty("x", out JsonElement x) && a.TryGetProperty("y", out JsonElement y))
            {
                int w = a.TryGetProperty("w", out JsonElement ww) ? ww.GetInt32() : 1, h = a.TryGetProperty("h", out JsonElement hh) ? hh.GetInt32() : 1;
                return new Microsoft.Xna.Framework.Rectangle(x.GetInt32(), y.GetInt32(), Math.Max(1, w), Math.Max(1, h));
            }
            return null;
        }

        public override string ToString() => el.ToString();
    }

    internal static class JsonOut
    {
        private static readonly JsonSerializerOptions Opts = new() { WriteIndented = false, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        public static string Write(object value) => JsonSerializer.Serialize(value, value?.GetType() ?? typeof(object), Opts);
    }
}
