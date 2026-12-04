using System;
using System.Collections.Generic;
using System.Linq;

namespace StardewAgentBridge.Game
{
    /// <summary>Ring buffer of things that happened (warps, menus, HUD messages, action results) for /api/events.</summary>
    internal static class EventLog
    {
        private static readonly List<Dictionary<string, object>> Items = new();
        private static long next = 1;
        private const int Max = 300;

        public static void Add(string kind, string text, Dictionary<string, object> extra = null)
        {
            lock (Items)
            {
                var e = new Dictionary<string, object> { ["id"] = next++, ["t"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ["kind"] = kind, ["text"] = text ?? "" };
                try { e["time"] = StardewValley.Game1.timeOfDay; e["day"] = StardewValley.Game1.Date?.TotalDays ?? 0; } catch { }
                if (extra != null) foreach (var kv in extra) e[kv.Key] = kv.Value;
                Items.Add(e);
                if (Items.Count > Max) Items.RemoveRange(0, Items.Count - Max);
            }
        }

        public static object Since(long since, int limit = 100)
        {
            lock (Items)
            {
                var list = Items.Where(e => (long)e["id"] > since).TakeLast(limit).ToList();
                return new { ok = true, last = next - 1, events = list };
            }
        }

        public static long Last { get { lock (Items) return next - 1; } }
    }
}
