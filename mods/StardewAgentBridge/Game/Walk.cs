using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Characters;

namespace StardewAgentBridge.Game
{
    /// <summary>Which tiles the farmer can stand on, A* paths inside one location, and the route between locations.</summary>
    internal static class Walk
    {
        public static readonly Point[] Dirs = { new(0, -1), new(1, 0), new(0, 1), new(-1, 0) };   // index = facing direction (0 up, 1 right, 2 down, 3 left)

        public static int Width(GameLocation loc) => loc.Map?.Layers[0]?.LayerWidth ?? 0;
        public static int Height(GameLocation loc) => loc.Map?.Layers[0]?.LayerHeight ?? 0;
        public static bool OnMap(GameLocation loc, int x, int y) => x >= 0 && y >= 0 && x < Width(loc) && y < Height(loc);

        /// <summary>Can the farmer stand on this tile right now (map collision, objects, terrain features, buildings, furniture)?</summary>
        public static bool Passable(GameLocation loc, int x, int y)
        {
            if (!OnMap(loc, x, y)) return false;
            var rect = new Rectangle(x * 64 + 1, y * 64 + 1, 62, 62);
            // the farmer's pet only blocks until she pushes into it (Pet.behaviorOnFarmerPushing makes it walk away),
            // so plan through it instead of giving up when it lies in a doorway
            var pets = loc.characters.OfType<Pet>().Where(p => !p.farmerPassesThrough).ToList();
            foreach (var p in pets) p.farmerPassesThrough = true;
            try { return !loc.isCollidingPosition(rect, Game1.viewport, true, 0, false, Game1.player, pathfinding: false, skipCollisionEffects: true); }
            catch { return false; }
            finally { foreach (var p in pets) p.farmerPassesThrough = false; }
        }

        public static int DirTo(Point from, Point to)
        {
            int dx = to.X - from.X, dy = to.Y - from.Y;
            if (Math.Abs(dx) > Math.Abs(dy)) return dx > 0 ? 1 : 3;
            return dy > 0 ? 2 : 0;
        }

        /// <summary>
        /// A* over 4-neighbour tiles. <paramref name="goals"/> are acceptable end tiles (they must be passable,
        /// except tiles in <paramref name="allowBlockedGoal"/> such as off-map warp tiles). Returns the tiles to walk
        /// through after <paramref name="start"/>, or null when no path exists.
        /// </summary>
        public static List<Point> FindPath(GameLocation loc, Point start, ICollection<Point> goals, bool allowBlockedGoal = false, int limit = 20000, Func<Point, bool> alsoOpen = null)
        {
            if (goals.Count == 0) return null;
            if (goals.Contains(start)) return new List<Point>();
            var goalSet = new HashSet<Point>(goals);
            var cache = new Dictionary<Point, bool>();
            bool Open(Point p)
            {
                if (goalSet.Contains(p) && allowBlockedGoal) return true;
                if (!cache.TryGetValue(p, out bool ok)) cache[p] = ok = Passable(loc, p.X, p.Y) || (alsoOpen != null && OnMap(loc, p.X, p.Y) && alsoOpen(p));
                return ok;
            }
            int H(Point p) => goalSet.Min(g => Math.Abs(g.X - p.X) + Math.Abs(g.Y - p.Y));

            var open = new PriorityQueue<Point, int>();
            var came = new Dictionary<Point, Point>();
            var cost = new Dictionary<Point, int> { [start] = 0 };
            open.Enqueue(start, H(start));
            int expanded = 0;
            while (open.Count > 0 && expanded++ < limit)
            {
                Point cur = open.Dequeue();
                if (goalSet.Contains(cur))
                {
                    var path = new List<Point>();
                    for (Point p = cur; p != start; p = came[p]) path.Add(p);
                    path.Reverse();
                    return path;
                }
                int c = cost[cur];
                foreach (Point d in Dirs)
                {
                    var n = new Point(cur.X + d.X, cur.Y + d.Y);
                    if (!Open(n)) continue;
                    if (cost.TryGetValue(n, out int old) && old <= c + 1) continue;
                    cost[n] = c + 1;
                    came[n] = cur;
                    open.Enqueue(n, c + 1 + H(n));
                }
            }
            return null;
        }

        /// <summary>Tiles from which the farmer can work on <paramref name="target"/> (the 4 neighbours that are passable).</summary>
        public static List<Point> StandTilesFor(GameLocation loc, Point target)
            => Dirs.Select(d => new Point(target.X + d.X, target.Y + d.Y)).Where(p => Passable(loc, p.X, p.Y)).ToList();

        // ── between locations ──────────────────────────────────────────

        internal enum ExitKind { Warp, Door }

        internal class Exit
        {
            public ExitKind Kind;
            public Point Tile;          // warp tile (may be just off the map) or the door tile to interact with
            public string Target;       // location name on the other side
            public Point? TargetTile;
            public override string ToString() => $"{Kind} ({Tile.X},{Tile.Y}) → {Target}";
        }

        private static Dictionary<string, List<Exit>> graph;
        private static int graphDay = -1;

        public static void Invalidate() { graph = null; exitCache.Clear(); }

        public static IEnumerable<GameLocation> AllLocations()
        {
            foreach (GameLocation loc in Game1.locations)
            {
                yield return loc;
                foreach (Building b in loc.buildings)
                {
                    // instanced interiors (barns, coops, sheds, cabins); non-instanced ones such as the farmhouse are in Game1.locations already
                    if (b.indoors.Value is GameLocation inside) yield return inside;
                }
            }
        }

        public static GameLocation Find(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return null;
            GameLocation byName = Game1.getLocationFromName(name);
            if (byName != null) return byName;
            return AllLocations().FirstOrDefault(l => string.Equals(l.NameOrUniqueName, name, StringComparison.OrdinalIgnoreCase)
                || string.Equals(l.Name, name, StringComparison.OrdinalIgnoreCase)
                || string.Equals(l.DisplayName, name, StringComparison.OrdinalIgnoreCase));
        }

        private static readonly Dictionary<string, (int day, List<Exit> exits)> exitCache = new();

        /// <summary>Exits of a location (cached per day; scanning the Buildings layer of a big map takes a few ms).</summary>
        public static List<Exit> ExitsOf(GameLocation loc)
        {
            int day = Game1.Date?.TotalDays ?? 0;
            if (exitCache.TryGetValue(loc.NameOrUniqueName, out var hit) && hit.day == day) return hit.exits;
            var list = ScanExits(loc);
            exitCache[loc.NameOrUniqueName] = (day, list);
            return list;
        }

        private static List<Exit> ScanExits(GameLocation loc)
        {
            var list = new List<Exit>();
            foreach (Warp w in loc.warps)
                list.Add(new Exit { Kind = ExitKind.Warp, Tile = new Point(w.X, w.Y), Target = w.TargetName, TargetTile = new Point(w.TargetX, w.TargetY) });

            // door tiles: Buildings layer "Action Warp x y Location", "LockedDoorWarp x y Location open close", etc.
            int w0 = Width(loc), h0 = Height(loc);
            for (int x = 0; x < w0; x++)
            {
                for (int y = 0; y < h0; y++)
                {
                    string action = null;
                    try { action = loc.doesTileHaveProperty(x, y, "Action", "Buildings"); } catch { }
                    if (string.IsNullOrEmpty(action)) continue;
                    Exit e = ParseDoor(action, x, y);
                    if (e != null) list.Add(e);
                }
            }

            foreach (Building b in loc.buildings)
            {
                // GetIndoors covers both instanced interiors and non-instanced ones such as the farmhouse
                if (b.GetIndoors() is not GameLocation inside) continue;
                Point d = b.humanDoor.Value;
                if (d.X < 0 || d.Y < 0) continue;
                list.Add(new Exit { Kind = ExitKind.Door, Tile = new Point(b.tileX.Value + d.X, b.tileY.Value + d.Y), Target = inside.NameOrUniqueName });
            }
            return list;
        }

        private static Exit ParseDoor(string action, int x, int y)
        {
            string[] p = action.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (p.Length == 0) return null;
            switch (p[0])
            {
                case "Warp":
                case "LockedDoorWarp":
                case "WarpBoatTunnel":
                    if (p.Length >= 4 && int.TryParse(p[1], out int tx) && int.TryParse(p[2], out int ty))
                        return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = p[3], TargetTile = new Point(tx, ty) };
                    if (p.Length >= 4 && int.TryParse(p[2], out tx) && int.TryParse(p[3], out ty))
                        return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = p[1], TargetTile = new Point(tx, ty) };
                    return null;
                case "WarpCommunityCenter":
                    return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = "CommunityCenter" };
                case "WarpWomensLocker":
                    return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = "BathHouse_WomensLocker" };
                case "WarpMensLocker":
                    return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = "BathHouse_MensLocker" };
                case "EnterSewer":
                    return new Exit { Kind = ExitKind.Door, Tile = new Point(x, y), Target = "Sewer" };
                default:
                    return null;
            }
        }

        private static Dictionary<string, List<Exit>> Graph()
        {
            if (graph != null && graphDay == Game1.Date.TotalDays) return graph;
            graph = new Dictionary<string, List<Exit>>(StringComparer.OrdinalIgnoreCase);
            foreach (GameLocation loc in AllLocations())
            {
                try { graph[loc.NameOrUniqueName] = ExitsOf(loc); } catch { }
            }
            graphDay = Game1.Date.TotalDays;
            return graph;
        }

        /// <summary>Location names from <paramref name="from"/> to <paramref name="to"/> (both included), or null.</summary>
        public static List<string> Route(string from, string to, ICollection<(string, string)> avoid = null)
        {
            var g = Graph();
            if (string.Equals(from, to, StringComparison.OrdinalIgnoreCase)) return new List<string> { from };
            var prev = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { [from] = null };
            var queue = new Queue<string>();
            queue.Enqueue(from);
            while (queue.Count > 0)
            {
                string cur = queue.Dequeue();
                if (!g.TryGetValue(cur, out var exits)) continue;
                foreach (Exit e in exits)
                {
                    if (e.Target == null || prev.ContainsKey(e.Target)) continue;
                    if (avoid != null && avoid.Any(a => string.Equals(a.Item1, cur, StringComparison.OrdinalIgnoreCase) && string.Equals(a.Item2, e.Target, StringComparison.OrdinalIgnoreCase))) continue;
                    prev[e.Target] = cur;
                    if (string.Equals(e.Target, to, StringComparison.OrdinalIgnoreCase))
                    {
                        var route = new List<string>();
                        for (string s = e.Target; s != null; s = prev[s]) route.Add(s);
                        route.Reverse();
                        return route;
                    }
                    queue.Enqueue(e.Target);
                }
            }
            return null;
        }
    }
}
