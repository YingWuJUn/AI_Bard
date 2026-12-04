using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Locations;

namespace StardewAgentBridge.Game
{
    /// <summary>
    /// Named places to "use" in a location: shop counters, the calendar and help-wanted board, the mailbox, the mine
    /// ladders and elevator. Found from the map's tile actions (the same ones the action button triggers), so
    /// "visit Willy" can walk to the right counter without the agent knowing tile numbers.
    /// </summary>
    internal static class Spots
    {
        internal class Spot
        {
            public string Name;       // calendar, help_wanted, mailbox, shop:SeedShop, elevator, ladder, shaft, exit_up, bundle
            public string Location;
            public Point Tile;
            public string Action;     // raw tile action (or "tile 173" for mine ladders)
            public bool StandBelow;   // counters only answer from the customer side (below the counter)
            public string Room;       // community-center bundle notes: which room (茶水间, 工艺室, 鱼缸...)
        }

        // Community-center rooms in area order (CommunityCenter area numbers 0..5) and the words that name them.
        internal static readonly string[] CcRooms = { "茶水间", "工艺室", "鱼缸", "锅炉房", "金库", "布告栏" };
        private static readonly string[][] CcRoomWords =
        {
            new[] { "茶水间", "pantry", "储藏室", "食品" },
            new[] { "工艺室", "craftsroom", "crafts", "craft", "工艺" },
            new[] { "鱼缸", "fishtank", "fish_tank", "tank", "鱼缸房" },
            new[] { "锅炉房", "boilerroom", "boiler", "锅炉" },
            new[] { "金库", "vault" },
            new[] { "布告栏", "bulletin", "bulletinboard", "公告栏", "布告板" },
        };

        // Shopkeepers and common words → the location their counter is in.
        private static readonly Dictionary<string, string> Aliases = new(StringComparer.OrdinalIgnoreCase)
        {
            ["pierre"] = "SeedShop", ["seeds"] = "SeedShop", ["general"] = "SeedShop", ["seedshop"] = "SeedShop", ["皮埃尔"] = "SeedShop", ["杂货店"] = "SeedShop",
            ["marnie"] = "AnimalShop", ["ranch"] = "AnimalShop", ["animalshop"] = "AnimalShop", ["玛妮"] = "AnimalShop", ["牧场"] = "AnimalShop",
            ["robin"] = "ScienceHouse", ["carpenter"] = "ScienceHouse", ["sciencehouse"] = "ScienceHouse", ["罗宾"] = "ScienceHouse", ["木匠"] = "ScienceHouse",
            ["clint"] = "Blacksmith", ["blacksmith"] = "Blacksmith", ["克林特"] = "Blacksmith", ["铁匠"] = "Blacksmith", ["铁匠铺"] = "Blacksmith",
            ["willy"] = "FishShop", ["fishshop"] = "FishShop", ["fish"] = "FishShop", ["威利"] = "FishShop", ["鱼店"] = "FishShop",
            ["gus"] = "Saloon", ["saloon"] = "Saloon", ["格斯"] = "Saloon", ["酒吧"] = "Saloon",
            ["harvey"] = "Hospital", ["hospital"] = "Hospital", ["clinic"] = "Hospital", ["哈维"] = "Hospital", ["诊所"] = "Hospital",
            ["joja"] = "JojaMart", ["jojamart"] = "JojaMart", ["乔家"] = "JojaMart",
            ["museum"] = "ArchaeologyHouse", ["gunther"] = "ArchaeologyHouse", ["博物馆"] = "ArchaeologyHouse",
            ["dwarf"] = "Mine", ["krobus"] = "Sewer",
            ["communitycenter"] = "CommunityCenter", ["社区中心"] = "CommunityCenter",
        };

        private static readonly Dictionary<string, string> SpotWords = new(StringComparer.OrdinalIgnoreCase)
        {
            ["calendar"] = "calendar", ["日历"] = "calendar", ["billboard"] = "calendar",
            ["help_wanted"] = "help_wanted", ["helpwanted"] = "help_wanted", ["quests"] = "help_wanted", ["quest"] = "help_wanted", ["board"] = "help_wanted", ["任务板"] = "help_wanted", ["委托"] = "help_wanted",
            ["mailbox"] = "mailbox", ["mail"] = "mailbox", ["信箱"] = "mailbox",
            ["backpack"] = "backpack", ["背包"] = "backpack", ["大背包"] = "backpack", ["豪华背包"] = "backpack",
            ["elevator"] = "elevator", ["电梯"] = "elevator",
            ["ladder"] = "ladder", ["梯子"] = "ladder",
            ["bundle"] = "bundle", ["bundles"] = "bundle", ["scroll"] = "bundle", ["golden_scroll"] = "bundle", ["收集包"] = "bundle", ["金色卷轴"] = "bundle", ["卷轴"] = "bundle",
        };

        // Where to look for a spot that is not in the current location.
        private static readonly string[] Places = { "Town", "Farm", "SeedShop", "AnimalShop", "ScienceHouse", "Blacksmith", "FishShop", "Saloon", "Hospital", "JojaMart", "ArchaeologyHouse", "Mine", "Beach", "Forest", "Mountain", "CommunityCenter" };

        private static readonly Dictionary<string, (int day, List<Spot> spots)> cache = new();

        public static void Invalidate() => cache.Clear();

        /// <summary>Spots of a location. Map tile actions are cached per day; mine ladders are read live (they appear while playing).</summary>
        public static List<Spot> Of(GameLocation loc)
        {
            int day = Game1.Date?.TotalDays ?? 0;
            List<Spot> list;
            if (cache.TryGetValue(loc.NameOrUniqueName, out var hit) && hit.day == day) list = hit.spots;
            else { list = Scan(loc); cache[loc.NameOrUniqueName] = (day, list); }
            if (loc is MineShaft) return list.Concat(MineTiles(loc)).ToList();
            // bundle notes appear in new rooms while playing (finishing a bundle opens the next rooms), so read them live
            if (loc is CommunityCenter cc) return list.Concat(BundleNotes(cc)).ToList();
            return list;
        }

        private static List<Spot> Scan(GameLocation loc)
        {
            var list = new List<Spot>();
            if (loc is MineShaft) return list;   // mine levels: see MineTiles
            int w = Walk.Width(loc), h = Walk.Height(loc);
            for (int x = 0; x < w; x++)
            {
                for (int y = 0; y < h; y++)
                {
                    string action = null;
                    try { action = loc.doesTileHaveProperty(x, y, "Action", "Buildings"); } catch { }
                    if (string.IsNullOrEmpty(action)) continue;
                    Spot s = FromAction(action, loc, x, y);
                    if (s != null && !list.Any(o => o.Name == s.Name && Math.Abs(o.Tile.X - x) + Math.Abs(o.Tile.Y - y) <= 2)) list.Add(s);
                }
            }
            if (loc is Farm farm)
            {
                try { list.Add(new Spot { Name = "mailbox", Location = loc.NameOrUniqueName, Tile = farm.GetMainMailboxPosition(), Action = "Mailbox", StandBelow = true }); } catch { }
            }
            return list;
        }

        private static Spot FromAction(string action, GameLocation loc, int x, int y)
        {
            string[] p = action.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (p.Length == 0) return null;
            string name = p[0] switch
            {
                "Billboard" => p.Length > 1 && p[1] == "3" ? "help_wanted" : "calendar",
                "OpenShop" when p.Length > 1 => "shop:" + p[1],
                "Buy" when p.Length > 1 => "shop:" + p[1],
                "Shop" when p.Length > 1 => "shop:" + p[1],   // festival stalls
                "Carpenter" => "shop:Carpenter",
                "AnimalShop" => "shop:AnimalShop",
                "Blacksmith" => "shop:Blacksmith",
                "Saloon" => "shop:Saloon",
                "IceCreamStand" => "shop:IceCreamStand",
                "MineElevator" => "elevator",
                "Mine" or "NextMineLevel" => "ladder",
                "Mailbox" => "mailbox",
                "Gunther" => "museum",
                "BuyBackpack" => Game1.player.MaxItems < 36 ? "backpack" : null,   // Pierre's counter: bigger backpack (yes/no question)
                "MinecartTransport" => "minecart",
                "Dialogue" or "Message" or "MessageOnce" or "Warp" or "LockedDoorWarp" or "Door" or "WarpCommunityCenter" or "WarpWomensLocker" or "WarpMensLocker" => null,
                _ => null,
            };
            if (name == null) return null;
            bool below = p[0] is "Carpenter" or "AnimalShop" or "Blacksmith" or "Saloon" or "Buy" or "Shop" or "Gunther" || (p[0] == "OpenShop" && (p.Length < 3 || p[2] == "down"));
            return new Spot { Name = name, Location = loc.NameOrUniqueName, Tile = new Point(x, y), Action = action, StandBelow = below };
        }

        /// <summary>The golden scrolls (bundle notes): one per room that is open and not finished yet.</summary>
        private static IEnumerable<Spot> BundleNotes(CommunityCenter cc)
        {
            string[] areas = { "Pantry", "CraftsRoom", "FishTank", "BoilerRoom", "Vault", "Bulletin" };
            for (int i = 0; i < areas.Length; i++)
            {
                Spot s = null;
                try
                {
                    bool done = false;
                    try { done = cc.areasComplete[i]; } catch { }
                    if (!done && (cc.isJunimoNoteAtArea(i) || cc.shouldNoteAppearInArea(i)))
                        s = new Spot { Name = "bundle", Location = cc.NameOrUniqueName, Tile = (Point)R.Call(cc, "getNotePosition", i), Action = "bundle " + areas[i], Room = CcRooms[i] };
                }
                catch { }
                if (s != null) yield return s;
            }
        }

        /// <summary>"鱼缸", "bundle 鱼缸", "收集包 fishtank" → area number; -1 when the query names no room.</summary>
        internal static int CcRoomOf(string query)
        {
            string q = query.Trim().ToLowerInvariant();
            foreach (string w in new[] { "bundle", "bundles", "收集包", "金色卷轴", "卷轴", "golden_scroll", "scroll" })
                if (q.StartsWith(w) && q.Length > w.Length) { q = q[w.Length..].Trim(' ', ':', '：', '_', '-', '的'); break; }
            q = q.Replace(" ", "");
            if (q.EndsWith("的收集包")) q = q[..^4]; else if (q.EndsWith("收集包")) q = q[..^3];
            for (int i = 0; i < CcRoomWords.Length; i++)
                if (CcRoomWords[i].Any(w => q == w.Replace("_", "") || q == w)) return i;
            return -1;
        }

        /// <summary>Ladders (173), shafts (174), the way up (115) and the elevator (112) on a mine level.</summary>
        private static IEnumerable<Spot> MineTiles(GameLocation loc)
        {
            int w = Walk.Width(loc), h = Walk.Height(loc);
            for (int x = 0; x < w; x++)
            {
                for (int y = 0; y < h; y++)
                {
                    int i;
                    try { i = loc.getTileIndexAt(x, y, "Buildings", "mine"); } catch { continue; }
                    string name = i switch { 173 => "ladder", 174 => "shaft", 115 => "exit_up", 112 => "elevator", _ => null };
                    if (name != null) yield return new Spot { Name = name, Location = loc.NameOrUniqueName, Tile = new Point(x, y), Action = "tile " + i };
                }
            }
        }

        /// <summary>
        /// Find a spot by name ("calendar", "help_wanted", "mailbox", "shop:FishShop", "Willy", "Pierre", "ladder"...),
        /// in the current location first, then in the usual places. Returns null when nothing matches.
        /// </summary>
        public static Spot Find(string query, GameLocation here)
        {
            if (string.IsNullOrWhiteSpace(query)) return null;
            string q = query.Trim();
            int room = CcRoomOf(q);
            if (room >= 0)
            {
                // a community-center room: its scroll, or nothing when that room has not opened yet
                GameLocation cc = here is CommunityCenter ? here : Walk.Find("CommunityCenter");
                return cc == null ? null : Of(cc).FirstOrDefault(s => s.Name == "bundle" && s.Room == CcRooms[room]);
            }
            if (SpotWords.TryGetValue(q, out string word)) q = word;

            Spot Match(GameLocation loc)
            {
                var spots = Of(loc);
                return spots.FirstOrDefault(s => s.Name.Equals(q, StringComparison.OrdinalIgnoreCase))
                    ?? spots.FirstOrDefault(s => s.Name.Equals("shop:" + q, StringComparison.OrdinalIgnoreCase))
                    // festival stalls are named like shop:Festival_EggFestival_Pierre
                    ?? (q.Length >= 3 ? spots.FirstOrDefault(s => s.Name.StartsWith("shop:Festival", StringComparison.OrdinalIgnoreCase) && s.Name.Contains(q, StringComparison.OrdinalIgnoreCase)) : null);
            }

            Spot found = Match(here);
            if (found != null) return Nearest(here, found.Name);
            // a shopkeeper / shop word → the first counter in that shop
            string place = Aliases.TryGetValue(q, out string a) ? a : Places.FirstOrDefault(p => p.Equals(q, StringComparison.OrdinalIgnoreCase));
            if (place != null && Walk.Find(place) is GameLocation pl)
            {
                Spot s = Of(pl).FirstOrDefault(x => x.Name.StartsWith("shop:")) ?? Of(pl).FirstOrDefault();
                if (s != null) return s;
            }
            foreach (string name in Places)
            {
                if (Walk.Find(name) is not GameLocation loc || loc == here) continue;
                if (Match(loc) is Spot s) return s;
            }
            return null;
        }

        private static Spot Nearest(GameLocation loc, string name)
        {
            Point me = Game1.player.TilePoint;
            return Of(loc).Where(s => s.Name == name).OrderBy(s => Math.Abs(s.Tile.X - me.X) + Math.Abs(s.Tile.Y - me.Y)).First();
        }

        /// <summary>Tiles to stand on to use a spot, best first (counters: the customer side).</summary>
        public static List<Point> StandTiles(GameLocation loc, Spot s)
        {
            var below = new Point(s.Tile.X, s.Tile.Y + 1);
            var all = Walk.StandTilesFor(loc, s.Tile);
            if (s.StandBelow)
            {
                if (Walk.Passable(loc, below.X, below.Y)) return new List<Point> { below };
                // counters two tiles deep: stand below the counter row
                var below2 = new Point(s.Tile.X, s.Tile.Y + 2);
                if (Walk.Passable(loc, below2.X, below2.Y)) return new List<Point> { below2 };
                return all.Where(p => p.Y >= s.Tile.Y).ToList();
            }
            return all;
        }

        public static object Describe(GameLocation loc)
        {
            try
            {
                return Of(loc).GroupBy(s => s.Name).Select(g =>
                {
                    var d = new Dictionary<string, object>
                    {
                        ["name"] = g.Key,
                        ["tiles"] = g.Select(s => new[] { s.Tile.X, s.Tile.Y }).Take(6).ToList(),
                    };
                    if (g.Any(s => s.Room != null)) d["rooms"] = g.Where(s => s.Room != null).Select(s => s.Room).ToList();
                    return d;
                }).ToList();
            }
            catch { return null; }
        }
    }
}
