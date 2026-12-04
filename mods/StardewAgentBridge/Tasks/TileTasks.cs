using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewAgentBridge.Game;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;
using static StardewAgentBridge.Game.Control;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Tasks
{
    /// <summary>What to do on one tile: which item, which button, how many hits until the thing is gone.</summary>
    internal class TilePlan
    {
        public string Item;
        public int? Slot;
        public bool Action;          // true = action button, false = use-tool button
        public int MaxHits = 1;      // > 1: hit again until Gone() (trees, stumps, mine rocks)
        public Func<bool> Gone;      // the target is gone (counts as done)
        public string Skip;          // non-null: skip this tile with this reason

        public static TilePlan SkipBecause(string why) => new() { Skip = why };
    }

    /// <summary>Per-tile planners: harvest, forage, clear debris with the right tool, smart watering / hoeing.</summary>
    internal static class Planners
    {
        private static Farmer P => Game1.player;

        public static Func<GameLocation, Point, TilePlan> Fixed(string item, int? slot, bool action)
            => (_, _) => new TilePlan { Item = item, Slot = slot, Action = action };

        /// <summary>use_tool: like Fixed, but the watering can skips tiles that need no water and the hoe skips tiles it cannot till.</summary>
        public static Func<GameLocation, Point, TilePlan> Tool(string item, int? slot)
            => (loc, t) =>
            {
                Item tool = item != null || slot != null ? (FindSlot(item, slot) is int s && s >= 0 ? P.Items[s] : null) : P.CurrentItem;
                var plan = new TilePlan { Item = item, Slot = slot };
                var v = new Vector2(t.X, t.Y);
                if (tool is WateringCan)
                {
                    if (loc.CanRefillWateringCanOnTile(t.X, t.Y)) return plan;
                    if (loc.objects.TryGetValue(v, out SObject pot) && pot is StardewValley.Objects.IndoorPot ip)
                        return ip.hoeDirt.Value.state.Value == HoeDirt.watered ? null : plan;
                    if (!loc.terrainFeatures.TryGetValue(v, out TerrainFeature tf) || tf is not HoeDirt hd) return TilePlan.SkipBecause($"({t.X},{t.Y}) 不是耕地");
                    if (hd.state.Value == HoeDirt.watered) return null;   // already watered: nothing to do
                    return plan;
                }
                if (tool is Hoe)
                {
                    if (loc.terrainFeatures.TryGetValue(v, out TerrainFeature tf) && tf is HoeDirt) return null;   // already tilled
                    if (loc.objects.TryGetValue(v, out SObject o) && o.Name != "Artifact Spot" && o.Name != "Seed Spot") return TilePlan.SkipBecause($"({t.X},{t.Y}) 上面有 {o.DisplayName}");
                    if (loc.doesTileHaveProperty(t.X, t.Y, "Diggable", "Back") == null && !loc.objects.ContainsKey(v)) return TilePlan.SkipBecause($"({t.X},{t.Y}) 这里锄不了");
                }
                // stones, barrels and crates take a few hits: keep hitting until they are gone, like clear does
                if ((tool is Pickaxe || tool is Axe || tool is MeleeWeapon) && loc.objects.TryGetValue(v, out SObject ob)
                    && (ob is StardewValley.Objects.BreakableContainer || ob.IsBreakableStone() || ob.Name == "Stone" || ob.IsTwig()))
                {
                    plan.MaxHits = ob is StardewValley.Objects.BreakableContainer ? 6 : 8;
                    plan.Gone = () => !loc.objects.ContainsKey(v);
                }
                return plan;
            };

        /// <summary>Ripe crops (action button, or the scythe for crops like wheat), forage and finished machines.</summary>
        public static TilePlan Harvest(GameLocation loc, Point t)
        {
            var v = new Vector2(t.X, t.Y);
            if (loc.terrainFeatures.TryGetValue(v, out TerrainFeature tf) && tf is HoeDirt hd && hd.crop != null)
            {
                if (hd.crop.dead.Value) return new TilePlan { Item = "scythe", MaxHits = 1, Gone = () => !(loc.terrainFeatures.TryGetValue(v, out var f) && f is HoeDirt d && d.crop != null) };
                if (!hd.readyForHarvest()) return TilePlan.SkipBecause($"({t.X},{t.Y}) 还没熟");
                Func<bool> gone = () => !(loc.terrainFeatures.TryGetValue(v, out var f) && f is HoeDirt d && d.crop != null && d.readyForHarvest());
                if (hd.crop.GetHarvestMethod() == StardewValley.GameData.Crops.HarvestMethod.Scythe) return new TilePlan { Item = "scythe", Gone = gone };
                return new TilePlan { Action = true, Gone = gone };
            }
            if (loc.objects.TryGetValue(v, out SObject o))
            {
                if (o.IsSpawnedObject || o.readyForHarvest.Value || (o is StardewValley.Objects.IndoorPot pot && pot.hoeDirt.Value?.readyForHarvest() == true))
                    return new TilePlan { Action = true, Gone = () => !(loc.objects.TryGetValue(v, out SObject x) && (x.IsSpawnedObject || x.readyForHarvest.Value)) };
            }
            return null;
        }

        public static IEnumerable<Point> HarvestTiles(GameLocation loc)
        {
            foreach (var pair in loc.terrainFeatures.Pairs)
                if (pair.Value is HoeDirt hd && hd.crop != null && hd.readyForHarvest()) yield return Pt(pair.Key);
            foreach (var pair in loc.objects.Pairs)
                if (pair.Value.readyForHarvest.Value || (pair.Value is StardewValley.Objects.IndoorPot pot && pot.hoeDirt.Value?.readyForHarvest() == true)) yield return Pt(pair.Key);
        }

        public static IEnumerable<Point> ForageTiles(GameLocation loc)
        {
            foreach (var pair in loc.objects.Pairs)
                if (pair.Value.IsSpawnedObject) yield return Pt(pair.Key);
        }

        public static IEnumerable<Point> DryCropTiles(GameLocation loc)
        {
            foreach (var pair in loc.terrainFeatures.Pairs)
                if (pair.Value is HoeDirt hd && hd.crop != null && !hd.crop.dead.Value && hd.state.Value != HoeDirt.watered && hd.needsWatering()) yield return Pt(pair.Key);
            foreach (var pair in loc.objects.Pairs)
                if (pair.Value is StardewValley.Objects.IndoorPot pot && pot.hoeDirt.Value?.crop != null && pot.hoeDirt.Value.state.Value != HoeDirt.watered) yield return Pt(pair.Key);
        }

        /// <summary>Is there debris on this tile that clear can remove (weeds, stones, twigs, trees, stumps, rocks, grass)?</summary>
        public static bool HasDebris(GameLocation loc, Point t, bool trees)
        {
            TilePlan p = Clear(loc, t, trees);
            return p != null && p.Skip == null;
        }

        public static TilePlan Clear(GameLocation loc, Point t) => Clear(loc, t, true);

        /// <summary>clear: pick the tool from what is on the tile.</summary>
        public static TilePlan Clear(GameLocation loc, Point t, bool trees)
        {
            var v = new Vector2(t.X, t.Y);
            if (loc.objects.TryGetValue(v, out SObject o))
            {
                Func<bool> gone = () => !loc.objects.ContainsKey(v);
                if (o.IsWeeds() || o.Name.Contains("Weeds")) return new TilePlan { Item = Has("scythe") ? "scythe" : "sword", MaxHits = 3, Gone = gone };
                if (o.IsTwig()) return new TilePlan { Item = "axe", MaxHits = 3, Gone = gone };
                if (o.IsBreakableStone() || o.Name == "Stone") return new TilePlan { Item = "pickaxe", MaxHits = 8, Gone = gone };
                if (o is StardewValley.Objects.BreakableContainer) return new TilePlan { Item = Has("sword") ? "sword" : "pickaxe", MaxHits = 6, Gone = gone };
                if (o.Name is "Artifact Spot" or "Seed Spot") return new TilePlan { Item = "hoe", MaxHits = 1, Gone = gone };
                if (o.IsSpawnedObject) return new TilePlan { Action = true, Gone = gone };
                return TilePlan.SkipBecause($"({t.X},{t.Y}) 是 {o.DisplayName}（放置的东西，不清）");
            }
            if (loc.terrainFeatures.TryGetValue(v, out TerrainFeature tf))
            {
                Func<bool> gone = () => !loc.terrainFeatures.ContainsKey(v);
                switch (tf)
                {
                    case Grass: return new TilePlan { Item = Has("scythe") ? "scythe" : "sword", MaxHits = 2, Gone = gone };
                    case Tree tree:
                        if (!trees) return TilePlan.SkipBecause($"({t.X},{t.Y}) 是树");
                        if (tree.tapped.Value) return TilePlan.SkipBecause($"({t.X},{t.Y}) 的树上装着采集器");
                        return new TilePlan { Item = "axe", MaxHits = 40, Gone = gone };
                    case FruitTree: return TilePlan.SkipBecause($"({t.X},{t.Y}) 是果树（不砍）");
                    case HoeDirt hd when hd.crop != null && hd.crop.dead.Value: return new TilePlan { Item = "scythe", Gone = () => !(loc.terrainFeatures.TryGetValue(v, out var f) && f is HoeDirt d && d.crop != null) };
                    case HoeDirt: return null;
                }
            }
            foreach (var rc in loc.resourceClumps)
            {
                if (!rc.getBoundingBox().Contains(t.X * 64 + 32, t.Y * 64 + 32)) continue;
                int id = rc.parentSheetIndex.Value;
                Func<bool> gone = () => !loc.resourceClumps.Contains(rc);
                if (id is 600 or 602)
                {
                    int need = id == 600 ? 1 : 2;
                    if (ToolLevel<Axe>() < need) return TilePlan.SkipBecause($"({t.X},{t.Y}) 的{(id == 600 ? "大树桩要铜斧" : "空心原木要钢斧")}");
                    return new TilePlan { Item = "axe", MaxHits = 30, Gone = gone };
                }
                int pick = id == 672 ? 2 : id == 622 ? 3 : 0;
                if (ToolLevel<Pickaxe>() < pick) return TilePlan.SkipBecause($"({t.X},{t.Y}) 的{(id == 672 ? "大石头要钢镐" : "陨石要金镐")}");
                return new TilePlan { Item = "pickaxe", MaxHits = 30, Gone = gone };
            }
            return null;
        }

        public static IEnumerable<Point> DebrisTiles(GameLocation loc, Rectangle area, bool trees)
        {
            for (int x = area.Left; x < area.Right; x++)
                for (int y = area.Top; y < area.Bottom; y++)
                    if (Walk.OnMap(loc, x, y) && HasDebris(loc, new Point(x, y), trees)) yield return new Point(x, y);
        }

        private static bool Has(string tool) => FindSlot(tool) >= 0;
        private static int ToolLevel<T>() where T : Tool => P.Items.OfType<T>().Select(t => t.UpgradeLevel).DefaultIfEmpty(-1).Max();
        private static Point Pt(Vector2 v) => new((int)v.X, (int)v.Y);

        /// <summary>Visit order: always the nearest remaining tile next (cuts walking a lot for big lists).</summary>
        public static List<Point> NearestFirst(IEnumerable<Point> tiles, Point from)
        {
            var left = tiles.Distinct().ToList();
            var order = new List<Point>();
            Point cur = from;
            while (left.Count > 0)
            {
                int best = 0, bestD = int.MaxValue;
                for (int i = 0; i < left.Count; i++)
                {
                    int d = Math.Abs(left[i].X - cur.X) + Math.Abs(left[i].Y - cur.Y);
                    if (d < bestD) { bestD = d; best = i; }
                }
                cur = left[best];
                order.Add(cur);
                left.RemoveAt(best);
            }
            return order;
        }
    }

    /// <summary>
    /// use_tool / interact / harvest / forage / clear / water on one or more tiles: for each tile walk next to it,
    /// face it, select the item, press the button (again, until the target is gone, for trees and rocks) and wait
    /// for the animation. An empty watering can is refilled at the nearest water on the way.
    /// </summary>
    internal class TileWorkTask : AgentTask
    {
        private List<Point> tiles;
        private readonly Func<GameLocation, IEnumerable<Point>> source;
        private readonly Func<GameLocation, Point, TilePlan> planner;
        private readonly string emptyMessage;
        private readonly bool single;
        private int idx, phase, wait, hits;
        private bool lastOk;
        private TilePlan plan;
        private RefillTask refill;
        private readonly Walker walker = new();
        private readonly List<string> skipped = new();
        private int done, nothing;
        public bool AutoRefill = true;
        /// <summary>When a tile can't be reached, clear weeds / stones / twigs in the way first (off for ClearWay's own work).</summary>
        public bool ClearPaths = true;
        private ClearWay clearWay;
        private List<Point> clearGoals;
        private int clearedFor = -1;
        /// <summary>When nothing here needs doing but this location has some (water / harvest from inside the house): go there first.</summary>
        public string Fallback;
        private GoToTask goFallback;

        public override string MenuFailure => goFallback?.MenuFailure;

        /// <summary>Fixed tiles, one item, one button (the original use_tool / interact).</summary>
        public TileWorkTask(string name, List<Point> tiles, string item, int? slot, bool action)
            : this(name, tiles, null, action ? Planners.Fixed(item, slot, true) : Planners.Tool(item, slot), null)
        {
            string what = item ?? (slot is int s ? $"第 {s} 格" : action ? "" : "手上的工具");
            Desc = (action ? "对" : "用" + what + "对") + (tiles.Count == 1 ? $" ({tiles[0].X},{tiles[0].Y})" : $" {tiles.Count} 格") + (action ? (item != null ? $"用 {item}" : "按动作键") : "");
            singleAction = action && tiles.Count == 1;
        }

        private readonly bool singleAction;

        /// <summary>Tiles given now, or worked out when the task starts (<paramref name="source"/>), each with its own plan.</summary>
        public TileWorkTask(string name, List<Point> tiles, Func<GameLocation, IEnumerable<Point>> source, Func<GameLocation, Point, TilePlan> planner, string emptyMessage)
        {
            Name = name; this.tiles = tiles; this.source = source; this.planner = planner; this.emptyMessage = emptyMessage;
            single = tiles != null && tiles.Count == 1;
        }

        // a single "interact" that opens something (chest, shop counter, TV, mailbox) is done when it opens
        public override bool MenuMeansDone => singleAction;

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            if (goFallback != null)
            {
                goFallback.Ticks++;
                Step g = goFallback.Tick();
                if (g == Step.Failed) return Fail(goFallback.Message);
                if (g == Step.Running) return Step.Running;
                goFallback = null; Fallback = null;
                return Step.Running;
            }
            if (tiles == null)
            {
                if (!Idle) return Step.Running;
                tiles = Planners.NearestFirst(source(loc), P.TilePoint);
                if (tiles.Count == 0 && Fallback != null && !string.Equals(loc.NameOrUniqueName, Fallback, StringComparison.OrdinalIgnoreCase)
                    && Walk.Find(Fallback) is GameLocation other && source(other).Any())
                {
                    tiles = null;
                    goFallback = new GoToTask(Fallback, null);
                    return Step.Running;
                }
                if (tiles.Count == 0) return Ok(emptyMessage ?? "没有要做的格子");
                Desc += $"（{tiles.Count} 格）";
            }
            if (refill != null)
            {
                Step r = refill.Tick();
                refill.Ticks++;
                if (r == Step.Running) return Step.Running;
                if (r == Step.Failed) return Fail($"水壶空了，装水没成：{refill.Message}" + (done > 0 ? $"（之前做了 {done} 格）" : ""));
                refill = null; phase = 0;
                return Step.Running;
            }
            if (idx >= tiles.Count) return Finish();
            Point t = tiles[idx];
            if (clearWay != null)
            {
                Step c = clearWay.Tick(clearGoals);
                if (c == Step.Running) return c;
                if (c == Step.Failed) { skipped.Add($"({t.X},{t.Y}) 走不过去" + (clearWay.Error != null ? "（" + clearWay.Error + "）" : Blockers(loc, clearGoals))); idx++; }
                clearWay = null; phase = 0;
                return Step.Running;
            }
            switch (phase)
            {
                case 0:   // plan this tile, select, check, walk
                {
                    if (!Idle) return Step.Running;
                    plan = planner(loc, t);
                    if (plan == null) { nothing++; idx++; return Step.Running; }
                    if (plan.Skip != null) { skipped.Add(plan.Skip); idx++; return Step.Running; }
                    if (plan.Item != null || plan.Slot != null)
                    {
                        int s = FindSlot(plan.Item, plan.Slot);
                        if (s < 0) return Fail($"背包里没有 {plan.Item ?? "第 " + plan.Slot + " 格"}" + (done > 0 ? $"（之前做了 {done} 格）" : ""));
                        Select(s);
                    }
                    if (!plan.Action && P.CurrentTool == null && P.CurrentItem is not SObject) return Fail("手上没有工具");
                    if (!plan.Action && P.CurrentTool is WateringCan can && can.WaterLeft <= 0 && !loc.CanRefillWateringCanOnTile(t.X, t.Y))
                    {
                        if (!AutoRefill) return Fail("水壶空了，先去水边装水（refill）");
                        refill = new RefillTask();
                        return Step.Running;
                    }
                    if (!plan.Action && P.CurrentTool != null && P.CurrentTool is not MeleeWeapon && P.Stamina < 2f)
                        return Fail($"体力快没了（{(int)P.Stamina}），别再干重活：吃点东西或者去睡觉" + (done > 0 ? $"（之前做了 {done} 格）" : ""));
                    hits = 0;
                    int dist = Math.Abs(P.TilePoint.X - t.X) + Math.Abs(P.TilePoint.Y - t.Y);
                    if (dist == 1) { phase = 2; return Step.Running; }
                    var stands = Walk.StandTilesFor(loc, t);
                    // a tile in the middle of a building (fish pond, coop...): the game reacts to any of its tiles,
                    // so act on the edge tile nearest to her from a free tile just outside
                    if (stands.Count == 0 && plan.Action && BuildingEdge(loc, t) is (Point edge, Point stand))
                    {
                        t = tiles[idx] = edge;
                        stands = new List<Point> { stand };
                        if (P.TilePoint == stand) { phase = 2; return Step.Running; }
                    }
                    if (stands.Count == 0) { skipped.Add($"({t.X},{t.Y}) 旁边站不了"); idx++; return Step.Running; }
                    if (!walker.Plan(stands))
                    {
                        // boxed in by weeds / stones / twigs: clear a way once per tile, then try again
                        if (ClearPaths && clearedFor != idx) { clearedFor = idx; clearGoals = stands; clearWay = new ClearWay(); return Step.Running; }
                        skipped.Add($"({t.X},{t.Y}) 走不过去" + Blockers(loc, stands)); idx++; return Step.Running;
                    }
                    phase = 1;
                    return Step.Running;
                }
                case 1:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) { skipped.Add($"({t.X},{t.Y}) {walker.Error}"); idx++; phase = 0; return Step.Running; }
                    if (s == Step.Done) phase = 2;
                    return Step.Running;
                }
                case 2:   // press
                {
                    if (!Idle) return Step.Running;
                    bool ok = plan.Action ? PressAction(t) : PressUseTool(t);
                    // seeds, fertilizer and furniture: if the action button did nothing, place the held item like a left click
                    if (!ok && plan.Action && P.ActiveObject != null)
                        ok = Utility.tryToPlaceItem(loc, P.ActiveObject, t.X * 64 + 32, t.Y * 64 + 32);
                    lastOk = ok || !plan.Action;
                    hits++;
                    phase = 3; wait = 0;
                    return Step.Running;
                }
                default:   // wait for the swing / pick-up animation, hit again if needed
                {
                    if (++wait < 8 || !Idle) return Step.Running;
                    bool gone = plan.Gone?.Invoke() ?? lastOk;
                    if (!gone && plan.Gone != null && hits < plan.MaxHits)
                    {
                        if (!plan.Action && P.CurrentTool is not MeleeWeapon && P.Stamina < 2f) { skipped.Add($"({t.X},{t.Y}) 体力不够了"); idx = tiles.Count; return Step.Running; }
                        phase = 2;
                        return Step.Running;
                    }
                    if (gone) done++;
                    else if (plan.Action && !P.Items.Any(i => i == null) && (
                        (loc.objects.TryGetValue(new Vector2(t.X, t.Y), out SObject held) && (held.IsSpawnedObject || held.readyForHarvest.Value) && !P.couldInventoryAcceptThisItem(held.heldObject.Value ?? held))
                        || (loc.terrainFeatures.TryGetValue(new Vector2(t.X, t.Y), out TerrainFeature tf) && tf is HoeDirt hd && hd.crop != null && hd.readyForHarvest())))
                        skipped.Add($"({t.X},{t.Y}) 捡不起来：背包满了（先 trash / 吃 / 放箱子腾一格）");
                    else skipped.Add(plan.Gone != null && hits > 1 ? $"({t.X},{t.Y}) 用了 {hits} 下还在" : $"({t.X},{t.Y}) 没反应");
                    idx++; phase = 0;
                    return Step.Running;
                }
            }
        }

        /// <summary>For a tile inside a building: its footprint tile and the free outside tile next to it that are closest to the player.</summary>
        internal static (Point edge, Point stand)? BuildingEdge(GameLocation loc, Point t)
        {
            Building b = loc.getBuildingAt(new Vector2(t.X, t.Y));
            if (b == null) return null;
            int x0 = b.tileX.Value, y0 = b.tileY.Value, w = b.tilesWide.Value, h = b.tilesHigh.Value;
            bool inside(Point p) => p.X >= x0 && p.X < x0 + w && p.Y >= y0 && p.Y < y0 + h;
            Point me = Game1.player.TilePoint;
            (Point, Point)? best = null; int bestD = int.MaxValue;
            for (int y = y0; y < y0 + h; y++)
                for (int x = x0; x < x0 + w; x++)
                {
                    var e = new Point(x, y);
                    foreach (Point st in Walk.StandTilesFor(loc, e))
                    {
                        if (inside(st)) continue;
                        int d = Math.Abs(st.X - me.X) + Math.Abs(st.Y - me.Y);
                        if (d < bestD) { bestD = d; best = (e, st); }
                    }
                }
            return best;
        }

        private Step Finish()
        {
            string skip = skipped.Count > 0 ? $"，跳过 {skipped.Count} 格（{string.Join("；", skipped.Take(3))}{(skipped.Count > 3 ? "…" : "")}）" : "";
            string none = nothing > 0 ? $"，{nothing} 格本来就不用做" : "";
            if (done == 0 && skipped.Count > 0) return Fail("一格都没做成：" + string.Join("；", skipped.Take(4)) + none);
            if (done == 0 && nothing > 0) return Ok($"都不用做（{nothing} 格已经好了）");
            return Ok($"做了 {done} 格{skip}{none}");
        }

        public override void Cancel() { refill?.Cancel(); clearWay?.Cancel(); StopWalking(); }

        /// <summary>What stands in the way to these tiles (trees, saplings, stumps, boulders, debris), for the failure message.</summary>
        internal static string Blockers(GameLocation loc, ICollection<Point> goals)
        {
            var path = Walk.FindPath(loc, Game1.player.TilePoint, goals, false, 20000, p => Planners.HasDebris(loc, p, true));
            if (path == null) return "（四周被墙、建筑、水或放着的东西围住了，走不进去）";
            var names = new List<string>();
            foreach (Point p in path)
            {
                if (Walk.Passable(loc, p.X, p.Y)) continue;
                names.Add($"({p.X},{p.Y}) {BlockerName(loc, p)}");
                if (names.Count >= 4) break;
            }
            if (names.Count == 0) return "（路被挡住了）";
            return "：挡路的是 " + string.Join("、", names) + "，要先 clear 掉（树要写 trees:true）";
        }

        private static string BlockerName(GameLocation loc, Point p)
        {
            var v = new Vector2(p.X, p.Y);
            if (loc.terrainFeatures.TryGetValue(v, out TerrainFeature tf))
            {
                if (tf is Tree tr) return tr.stump.Value ? "树桩" : tr.growthStage.Value >= 5 ? "树" : "树苗";
                if (tf is FruitTree) return "果树";
            }
            foreach (var rc in loc.resourceClumps)
                if (rc.occupiesTile(p.X, p.Y)) return rc.parentSheetIndex.Value == 600 || rc.parentSheetIndex.Value == 602 ? "大树桩" : "大石头";
            if (loc.objects.TryGetValue(v, out SObject o)) return o.DisplayName;
            return "杂物";
        }
    }

    /// <summary>refill: walk to the nearest water (river, pond, well, trough) in this location and fill the watering can.</summary>
    internal class RefillTask : AgentTask
    {
        private readonly Walker walker = new();
        private Dictionary<Point, Point> waterFor;   // stand tile → water tile
        private Point water;
        private int phase, wait;

        public RefillTask() { Name = "refill"; Desc = "给水壶装水"; }

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            switch (phase)
            {
                case 0:
                {
                    if (!Idle) return Step.Running;
                    int s = FindSlot("watering can");
                    if (s < 0) return Fail("没有水壶");
                    Select(s);
                    var can = (WateringCan)P.Items[s];
                    if (can.WaterLeft >= can.waterCanMax) return Ok("水壶本来就是满的");
                    waterFor = WaterStands(loc, P.TilePoint, 60);
                    if (waterFor.Count == 0) return Fail($"{loc.DisplayName} 附近没有能装水的水面，去有河或池塘的地方");
                    if (waterFor.TryGetValue(P.TilePoint, out water)) { phase = 2; return Step.Running; }
                    if (!walker.Plan(waterFor.Keys)) return Fail("走不到水边：" + walker.Error);
                    phase = 1;
                    return Step.Running;
                }
                case 1:
                {
                    Step r = walker.Tick();
                    if (r == Step.Failed) return Fail(walker.Error);
                    if (r == Step.Running) return Step.Running;
                    if (!waterFor.TryGetValue(P.TilePoint, out water))
                        water = waterFor.OrderBy(kv => Math.Abs(kv.Key.X - P.TilePoint.X) + Math.Abs(kv.Key.Y - P.TilePoint.Y)).First().Value;
                    phase = 2;
                    return Step.Running;
                }
                case 2:
                    if (!Idle) return Step.Running;
                    PressUseTool(water);
                    phase = 3; wait = 0;
                    return Step.Running;
                default:
                {
                    if (++wait < 10 || !Idle) return Step.Running;
                    var can = P.CurrentTool as WateringCan;
                    return can != null && can.WaterLeft > 0 ? Ok($"水壶装满了（{can.WaterLeft}/{can.waterCanMax}）") : Fail("对着水用了水壶，但没装上");
                }
            }
        }

        /// <summary>Passable tiles next to refill water within <paramref name="radius"/>, nearest first (at most 300).</summary>
        public static Dictionary<Point, Point> WaterStands(GameLocation loc, Point from, int radius)
        {
            var found = new List<(Point stand, Point water, int d)>();
            int x0 = Math.Max(0, from.X - radius), x1 = Math.Min(Walk.Width(loc) - 1, from.X + radius);
            int y0 = Math.Max(0, from.Y - radius), y1 = Math.Min(Walk.Height(loc) - 1, from.Y + radius);
            for (int x = x0; x <= x1; x++)
            {
                for (int y = y0; y <= y1; y++)
                {
                    bool w;
                    try { w = loc.CanRefillWateringCanOnTile(x, y); } catch { w = false; }
                    if (!w) continue;
                    foreach (Point d in Walk.Dirs)
                    {
                        var s = new Point(x + d.X, y + d.Y);
                        if (Walk.Passable(loc, s.X, s.Y)) found.Add((s, new Point(x, y), Math.Abs(s.X - from.X) + Math.Abs(s.Y - from.Y)));
                    }
                }
            }
            var map = new Dictionary<Point, Point>();
            foreach (var f in found.OrderBy(f => f.d).Take(300)) map.TryAdd(f.stand, f.water);
            return map;
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>
    /// When there is no path: if there is one through weeds, stones and twigs (not trees), clear those first.
    /// Tick returns Running while clearing, Done when the caller should plan again, Failed when that does not help.
    /// </summary>
    internal class ClearWay
    {
        private TileWorkTask work;
        private int tries;
        public string Error;

        public Step Tick(ICollection<Point> goals)
        {
            if (work == null)
            {
                if (tries++ >= 3) { Error = "清了几次路还是走不过去"; return Step.Failed; }
                GameLocation loc = P.currentLocation;
                var path = Walk.FindPath(loc, P.TilePoint, goals, false, 20000, p => Planners.HasDebris(loc, p, false));
                var block = path?.Where(p => !Walk.Passable(loc, p.X, p.Y)).ToList();
                if (block == null || block.Count == 0) { Error = null; return Step.Failed; }
                work = new TileWorkTask("clear", block, null, (l, t) => Planners.Clear(l, t, false), null) { ClearPaths = false };
            }
            work.Ticks++;
            Step s = work.Tick();
            if (s == Step.Running) return s;
            Error = s == Step.Failed ? "清路没成：" + work.Message : null;
            work = null;
            return s;
        }

        public void Cancel() => work?.Cancel();
    }

    /// <summary>pickup: walk over items lying on the ground (dropped wood, stone, fish...) so they are collected.</summary>
    internal class CollectDebrisTask : AgentTask
    {
        private readonly Walker walker = new();
        private readonly int radius;
        private Point target = new(-1, -1);
        private int got, fails, settle;
        private readonly HashSet<Point> unreachable = new();
        private readonly Dictionary<Point, int> visits = new();

        public CollectDebrisTask(int radius) { Name = "pickup"; this.radius = radius; Desc = "捡地上的东西"; }

        public static IEnumerable<(Point tile, string name)> Items(GameLocation loc)
        {
            foreach (Debris d in loc.debris)
            {
                if (d.Chunks.Count == 0) continue;
                bool isItem = d.item != null || !string.IsNullOrEmpty(d.itemId.Value);
                if (!isItem) continue;
                Vector2 pos = d.Chunks[0].position.Value;
                string name = d.item?.DisplayName;
                if (name == null) { try { name = ItemRegistry.GetDataOrErrorItem(d.itemId.Value).DisplayName; } catch { name = d.itemId.Value; } }
                yield return (new Point((int)(pos.X + 32) / 64, (int)(pos.Y + 32) / 64), name);
            }
        }

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            if (!Idle) return Step.Running;
            if (target.X < 0)
            {
                // let items that are still flying settle
                if (settle++ < 30) return Step.Running;
                Point me = P.TilePoint;
                var left = Items(loc).Select(i => i.tile).Where(p => !unreachable.Contains(p) && Math.Abs(p.X - me.X) + Math.Abs(p.Y - me.Y) <= radius).Distinct().ToList();
                if (left.Count == 0) return got == 0 && unreachable.Count == 0 ? Ok("地上没有能捡的东西") : Ok($"捡完了（走了 {got} 处{(unreachable.Count > 0 ? $"，{unreachable.Count} 处走不到" : "")}）");
                target = left.OrderBy(p => Math.Abs(p.X - me.X) + Math.Abs(p.Y - me.Y)).First();
                var goals = Walk.Passable(loc, target.X, target.Y) ? new List<Point> { target } : Walk.StandTilesFor(loc, target);
                if (goals.Count == 0 || !walker.Plan(goals)) { unreachable.Add(target); target = new Point(-1, -1); if (++fails > 20) return Ok("能捡的都捡了"); return Step.Running; }
            }
            Step s = walker.Tick();
            if (s == Step.Running) return Step.Running;
            if (s == Step.Failed) unreachable.Add(target);
            else
            {
                got++;
                // walked onto it twice and it is still there: the backpack is full or it cannot be picked up
                visits[target] = visits.GetValueOrDefault(target) + 1;
                if (visits[target] >= 2)
                {
                    unreachable.Add(target);
                    if (!P.Items.Any(i => i == null)) return Ok($"背包满了，地上的东西捡不起来（走了 {got} 处）");
                }
            }
            target = new Point(-1, -1); settle = 20;
            return Ticks > 60 * 90 ? Ok($"捡了一阵（{got} 处）") : Step.Running;
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>Several tasks run as one action (go somewhere, then do something there).</summary>
    internal class SequenceTask : AgentTask
    {
        private readonly List<AgentTask> steps;
        private int i;
        private readonly List<string> results = new();

        public SequenceTask(string name, string desc, params AgentTask[] steps) { Name = name; Desc = desc; this.steps = steps.ToList(); }

        private AgentTask Cur => i < steps.Count ? steps[i] : null;
        public override bool AllowMenus => Cur?.AllowMenus ?? false;
        public override bool MenuMeansDone => Cur?.MenuMeansDone ?? false;
        public override string MenuFailure => Cur?.MenuFailure;

        public override Step Tick()
        {
            AgentTask t = Cur;
            if (t == null) return Ok(string.Join("；", results.Where(r => r != "")));
            t.Ticks++;
            Step s = t.Tick();
            if (s == Step.Running) { Message = t.Message; return Step.Running; }
            if (s == Step.Failed) return Fail(t.Message);
            if (!(t is CollectDebrisTask && (t.Message ?? "").StartsWith("地上没有"))) results.Add(t.Message ?? "");
            i++;
            return Cur == null ? Ok(string.Join("；", results.Where(r => r != ""))) : Step.Running;
        }

        public override void Cancel() => Cur?.Cancel();
    }
}
