using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewAgentBridge.Game;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Tools;
using static StardewAgentBridge.Game.Control;

namespace StardewAgentBridge.Tasks
{
    /// <summary>Follows an A* path inside the current location, one frame at a time. Re-plans when a tile on the way gets blocked.</summary>
    internal class Walker
    {
        private List<Point> path;
        private int i, replans, ticks, budget;
        private ICollection<Point> goals;
        private bool allowBlockedGoal;
        public string Error;
        public Point End => path == null || path.Count == 0 ? P.TilePoint : path[^1];

        public bool Plan(ICollection<Point> goals, bool allowBlockedGoal = false)
        {
            this.goals = goals;
            this.allowBlockedGoal = allowBlockedGoal;
            path = Walk.FindPath(P.currentLocation, P.TilePoint, goals, allowBlockedGoal);
            i = 0; ticks = 0;
            if (path == null) { Error = "走不过去（没找到路）"; return false; }
            // Not standing exactly on the tile: line up on it first so the first step does not cut a corner.
            // Skip that when the farmer is only off-centre along the first step's axis (re-planning mid-walk), or
            // every re-plan would step back to the tile centre (chasing a walking NPC never closes the gap).
            Vector2 off = P.Position - new Vector2(P.TilePoint.X * 64, P.TilePoint.Y * 64);
            if (off != Vector2.Zero)
            {
                bool alongAxis = path.Count > 0 && ((path[0].X != P.TilePoint.X && off.Y == 0) || (path[0].Y != P.TilePoint.Y && off.X == 0));
                if (!alongAxis) path.Insert(0, P.TilePoint);
            }
            budget = path.Count * 30 + 180;
            return true;
        }

        public Step Tick()
        {
            if (path == null) return Step.Failed;
            if (i >= path.Count) { StopWalking(); return Step.Done; }
            if (++ticks > budget) { StopWalking(); Error = "走了太久还没到"; return Step.Failed; }
            Point next = path[i];
            bool lastAndBlockedOk = allowBlockedGoal && i == path.Count - 1;
            if (!lastAndBlockedOk && P.TilePoint != next && !Walk.Passable(P.currentLocation, next.X, next.Y))
            {
                if (++replans > 4 || !Plan(goals, allowBlockedGoal)) { StopWalking(); Error = $"路被挡住了（{next.X},{next.Y}）"; return Step.Failed; }
                return Step.Running;
            }
            if (StepToward(next)) i++;
            return Step.Running;
        }
    }

    /// <summary>move_to: walk to a tile in the current location (or next to it when the tile itself is blocked).</summary>
    internal class MoveTask : AgentTask
    {
        private readonly Point dest;
        private readonly Walker walker = new();
        private bool planned;

        public MoveTask(Point dest) { this.dest = dest; Desc = $"走到 ({dest.X},{dest.Y})"; }

        public override Step Tick()
        {
            if (!Idle) return Step.Running;
            if (!planned)
            {
                planned = true;
                var loc = P.currentLocation;
                if (!Walk.OnMap(loc, dest.X, dest.Y)) return Fail("这个位置不在地图上");
                var goals = Walk.Passable(loc, dest.X, dest.Y) ? new List<Point> { dest } : Walk.StandTilesFor(loc, dest);
                if (goals.Count == 0) return Fail("那里和周围都站不了人");
                if (!walker.Plan(goals)) return Fail(walker.Error);
            }
            Step s = walker.Tick();
            if (s == Step.Failed) return Fail(walker.Error);
            if (s == Step.Done) return Ok(P.TilePoint == dest ? "到了" : $"那格站不了，停在旁边 ({P.TilePoint.X},{P.TilePoint.Y})");
            return Step.Running;
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>go_to: walk to another location through warps and doors, then optionally to a tile there.</summary>
    internal class GoToTask : AgentTask
    {
        private readonly string target;
        private readonly Point? dest;
        private List<string> route;
        private int phase;   // 0 plan next hop, 1 walking to exit, 2 going through, 3 final walk
        private readonly Walker walker = new();
        private Dictionary<Point, Walk.Exit> exitAt;
        private Walk.Exit exit;
        private string nextLoc;
        private int phaseTicks, reroutes;
        private bool finalPlanned;

        public GoToTask(string target, Point? dest)
        {
            this.target = target; this.dest = dest;
            Desc = dest is Point d ? $"去 {target} 的 ({d.X},{d.Y})" : $"去 {target}";
        }

        private static bool Same(string a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

        private static string PlaceName(GameLocation l) => l.DisplayName == l.NameOrUniqueName ? l.DisplayName : $"{l.DisplayName}（{l.NameOrUniqueName}）";

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            phaseTicks++;
            if (route == null)
            {
                GameLocation goal = Walk.Find(target);
                if (goal == null) return Fail($"没有叫 {target} 的地方");
                route = Walk.Route(loc.NameOrUniqueName, goal.NameOrUniqueName);
                if (route == null) return Fail($"找不到从 {loc.NameOrUniqueName} 去 {goal.NameOrUniqueName} 的路");
                // the farmhouse's display name is the farm's name, so also show the internal name when they differ
                Desc = dest is Point d ? $"去 {PlaceName(goal)} 的 ({d.X},{d.Y})" : $"去 {PlaceName(goal)}";
            }

            switch (phase)
            {
                case 0:
                {
                    if (!Idle) return Step.Running;
                    if (Same(loc.NameOrUniqueName, route[^1])) { phase = 3; phaseTicks = 0; return Step.Running; }
                    int at = route.FindIndex(r => Same(r, loc.NameOrUniqueName));
                    if (at < 0)
                    {
                        if (++reroutes > 3) return Fail("走错地方了，重新找路也没成");
                        route = null; return Step.Running;
                    }
                    nextLoc = route[at + 1];
                    exitAt = new Dictionary<Point, Walk.Exit>();
                    foreach (Walk.Exit e in Walk.ExitsOf(loc).Where(e => Same(e.Target, nextLoc)))
                    {
                        IEnumerable<Point> stands = e.Kind == Walk.ExitKind.Warp && Walk.OnMap(loc, e.Tile.X, e.Tile.Y) && Walk.Passable(loc, e.Tile.X, e.Tile.Y)
                            ? new[] { e.Tile }
                            : Walk.Dirs.Select(d => new Point(e.Tile.X + d.X, e.Tile.Y + d.Y)).Where(p => Walk.Passable(loc, p.X, p.Y));
                        foreach (Point s in stands) exitAt.TryAdd(s, e);
                    }
                    if (exitAt.Count == 0) return Fail($"在 {loc.DisplayName} 找不到去 {nextLoc} 的出口");
                    if (!walker.Plan(exitAt.Keys)) return Fail($"走不到去 {nextLoc} 的出口：{walker.Error}");
                    phase = 1; phaseTicks = 0;
                    return Step.Running;
                }
                case 1:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    if (s == Step.Running) return Step.Running;
                    exit = exitAt.TryGetValue(P.TilePoint, out var e) ? e : exitAt.Values.First();
                    if (exit.Kind == Walk.ExitKind.Warp)
                    {
                        Point t = exit.TargetTile ?? Point.Zero;
                        Game1.warpFarmer(exit.Target, t.X, t.Y, P.FacingDirection);
                    }
                    else PressAction(exit.Tile);
                    phase = 2; phaseTicks = 0;
                    return Step.Running;
                }
                case 2:
                {
                    if (Same(loc.NameOrUniqueName, nextLoc) && !Game1.isWarping && Idle) { phase = 0; phaseTicks = 0; return Step.Running; }
                    if (phaseTicks > 360) return Fail($"没进到 {nextLoc}（门可能锁着或者还没开门）");
                    return Step.Running;
                }
                default:
                {
                    if (dest is not Point d) return Ok($"到了 {PlaceName(loc)}");
                    if (!Idle) return Step.Running;
                    if (!finalPlanned)
                    {
                        finalPlanned = true;
                        var goals = Walk.Passable(loc, d.X, d.Y) ? new List<Point> { d } : Walk.StandTilesFor(loc, d);
                        if (goals.Count == 0 || !walker.Plan(goals)) return Fail($"到了 {loc.DisplayName}，但走不到 ({d.X},{d.Y})");
                    }
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    return s == Step.Done ? Ok($"到了 {PlaceName(loc)} ({P.TilePoint.X},{P.TilePoint.Y})") : Step.Running;
                }
            }
        }

        // a message box right after pressing a door: locked, or opening hours ("It's locked... (Open 9:00am - 9:00pm)")
        public override string MenuFailure => phase == 2 && exit?.Kind == Walk.ExitKind.Door ? $"进不去 {nextLoc}" : null;

        // going through a door shows a fade / warp: menus are not expected, but the farmer is not "free" for a moment
        public override void Cancel() => StopWalking();
    }

    /// <summary>
    /// use_tool / interact on one or more tiles: for each tile walk next to it, face it, select the item,
    /// press the button and wait for the animation.
    /// </summary>
    internal class TileWorkTask : AgentTask
    {
        private readonly List<Point> tiles;
        private readonly string item;
        private readonly int? slot;
        private readonly bool action;   // true = action button, false = use-tool button
        private int idx, phase, wait;
        private readonly Walker walker = new();
        private readonly List<string> skipped = new();
        private int done;

        public TileWorkTask(string name, List<Point> tiles, string item, int? slot, bool action)
        {
            Name = name; this.tiles = tiles; this.item = item; this.slot = slot; this.action = action;
            string what = item ?? (slot is int s ? $"第 {s} 格" : action ? "" : "手上的工具");
            Desc = (action ? "对" : "用" + what + "对") + (tiles.Count == 1 ? $" ({tiles[0].X},{tiles[0].Y})" : $" {tiles.Count} 格") + (action ? (item != null ? $"用 {item}" : "按动作键") : "");
        }

        public override bool MenuMeansDone => action && tiles.Count == 1;

        public override Step Tick()
        {
            if (idx >= tiles.Count)
                return done == 0 && skipped.Count > 0 ? Fail("一格都没做成：" + string.Join("；", skipped.Take(3)))
                    : Ok($"做了 {done} 格" + (skipped.Count > 0 ? $"，跳过 {skipped.Count} 格（{string.Join("；", skipped.Take(3))}）" : ""));
            Point t = tiles[idx];
            GameLocation loc = P.currentLocation;
            switch (phase)
            {
                case 0:   // select + plan
                {
                    if (!Idle) return Step.Running;
                    if (item != null || slot != null)
                    {
                        int s = FindSlot(item, slot);
                        if (s < 0) return Fail($"背包里没有 {item ?? "第 " + slot + " 格"}");
                        Select(s);
                    }
                    if (!action && P.CurrentTool == null && P.CurrentItem is not StardewValley.Object) return Fail("手上没有工具");
                    if (!action && P.CurrentTool is WateringCan can && can.WaterLeft <= 0 && !loc.isWaterTile(t.X, t.Y)) return Fail("水壶空了，先去水边装水（对水面用水壶）");
                    if (!action && P.CurrentTool != null && P.Stamina < 2f) return Fail("体力快没了，别再干重活");
                    int dist = Math.Abs(P.TilePoint.X - t.X) + Math.Abs(P.TilePoint.Y - t.Y);
                    if (dist == 1) { phase = 2; return Step.Running; }
                    var stands = Walk.StandTilesFor(loc, t);
                    if (stands.Count == 0 || !walker.Plan(stands)) { skipped.Add($"({t.X},{t.Y}) 旁边站不了"); idx++; return Step.Running; }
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
                case 2:
                {
                    if (!Idle) return Step.Running;
                    bool ok = action ? PressAction(t) : PressUseTool(t);
                    // seeds, fertilizer and furniture: if the action button did nothing, place the held item like a left click
                    if (!ok && action && P.ActiveObject != null)
                        ok = Utility.tryToPlaceItem(loc, P.ActiveObject, t.X * 64 + 32, t.Y * 64 + 32);
                    if (!ok && action) skipped.Add($"({t.X},{t.Y}) 没反应");
                    else done++;
                    phase = 3; wait = 0;
                    return Step.Running;
                }
                default:   // wait for the swing / pick-up animation
                {
                    if (++wait < 8 || !Idle) return Step.Running;
                    idx++; phase = 0;
                    return Step.Running;
                }
            }
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>talk / gift: walk up to an NPC in this location and press the action button (with the gift selected).</summary>
    internal class NpcTask : AgentTask
    {
        private readonly string who, item;
        private readonly int? slot;
        private readonly Walker walker = new();
        private NPC npc;
        private Point planned = new(-1, -1);
        private int phase, planFails, pressMisses, lastPlan = -100, bestDist = int.MaxValue, bestTick;

        public NpcTask(string name, string who, string item, int? slot)
        {
            Name = name; this.who = who; this.item = item; this.slot = slot;
            Desc = item != null || slot != null ? $"把 {item ?? "第 " + slot + " 格"} 送给 {who}" : $"和 {who} 说话";
        }

        public override bool MenuMeansDone => phase >= 2;

        public static NPC FindNpc(GameLocation loc, string who)
            => loc.characters.FirstOrDefault(c => string.Equals(c.Name, who, StringComparison.OrdinalIgnoreCase) || string.Equals(c.displayName, who, StringComparison.OrdinalIgnoreCase));

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            if (phase == 0)
            {
                if (!Idle) return Step.Running;
                npc = FindNpc(loc, who);
                if (npc == null)
                {
                    NPC far = Game1.getCharacterFromName(who) ?? Utility.getAllCharacters().FirstOrDefault(c => string.Equals(c.displayName, who, StringComparison.OrdinalIgnoreCase));
                    return Fail(far?.currentLocation != null ? $"{who} 不在这里，在 {far.currentLocation.DisplayName}（{far.currentLocation.NameOrUniqueName}）" : $"找不到 {who}");
                }
                if (item != null || slot != null)
                {
                    int s = FindSlot(item, slot);
                    if (s < 0) return Fail($"背包里没有 {item ?? "第 " + slot + " 格"}");
                    Select(s);
                }
                phase = 1;
            }
            if (phase == 1)
            {
                // the NPC walked through a door while we were following
                if (npc.currentLocation != loc)
                    return Fail($"{npc.displayName} 走到 {npc.currentLocation?.DisplayName}（{npc.currentLocation?.NameOrUniqueName}）去了");
                Point at = npc.TilePoint;
                int dx = Math.Abs(P.TilePoint.X - at.X), dy = Math.Abs(P.TilePoint.Y - at.Y);
                // give up only when the gap has not shrunk for 10 s (a far NPC can take a while to reach)
                if (dx + dy < bestDist) { bestDist = dx + dy; bestTick = Ticks; }
                else if (Ticks - bestTick > 600) return Fail($"一直没追上 {npc.displayName}（还差 {dx + dy} 格）");
                // next to the NPC (diagonal counts: the game checks within one tile): talk / give
                if (dx <= 1 && dy <= 1 && dx + dy > 0)
                {
                    StopWalking();
                    if (!Idle) return Step.Running;
                    if (PressAction(at)) { phase = 2; return Step.Running; }
                    // a walking NPC can be just past the tile: keep following and try again
                    if (++pressMisses > 20) return Fail($"{npc.displayName} 就在旁边，但按了没反应（今天可能已经聊过）");
                }
                // re-plan when the NPC has moved (at most every 10 ticks) and every 30 ticks anyway
                int since = Ticks - lastPlan;
                if (since >= 30 || (planned != at && since >= 10))
                {
                    lastPlan = Ticks;
                    var stands = Walk.StandTilesFor(loc, at);
                    if (stands.Count == 0 || !walker.Plan(stands))
                    {
                        // no path (e.g. a room behind a door that stays locked): give a walking NPC a few chances, then say so
                        walker.Error = null;
                        if (++planFails >= 4) return Fail($"走不到 {npc.displayName} 旁边：{npc.displayName} 在 ({at.X},{at.Y})，从这里没有路（可能在进不去的房间里）");
                        return Step.Running;
                    }
                    planFails = 0;
                    planned = at;
                }
                if (walker.Tick() == Step.Failed) walker.Error = null;
                return Step.Running;
            }
            // pressed: wait a moment for the dialogue (MenuMeansDone finishes the task when it opens)
            if (Ticks > 0 && ++phase > 40) return Ok(item != null ? "送了，但没弹出对话" : "说了话，没弹出对话（可能今天已经聊过）");
            return Step.Running;
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>ship: walk to the shipping bin on the farm and put items into it.</summary>
    internal class ShipTask : AgentTask
    {
        private readonly List<(string item, int? slot, int? qty)> items;
        private GoToTask go;
        private readonly Walker walker = new();
        private int phase;

        public ShipTask(List<(string, int?, int?)> items)
        {
            Name = "ship"; this.items = items;
            Desc = "出货：" + string.Join("、", this.items.Select(i => (i.item ?? "第 " + i.slot + " 格") + (i.qty is int q ? $"×{q}" : "")));
        }

        private static Building Bin(Farm farm) => farm.buildings.FirstOrDefault(b => b.buildingType.Value == "Shipping Bin");

        public override Step Tick()
        {
            Farm farm = Game1.getFarm();
            Building bin = Bin(farm);
            if (bin == null) return Fail("农场上没有出货箱");
            var binTiles = Enumerable.Range(0, Math.Max(1, bin.tilesWide.Value)).Select(dx => new Point(bin.tileX.Value + dx, bin.tileY.Value)).ToList();
            switch (phase)
            {
                case 0:
                    if (P.currentLocation != farm) { go ??= new GoToTask("Farm", null); Step s = go.Tick(); if (s == Step.Failed) return Fail(go.Message); if (s == Step.Done) phase = 1; return Step.Running; }
                    phase = 1; return Step.Running;
                case 1:
                {
                    if (!Idle) return Step.Running;
                    if (binTiles.Any(t => Math.Abs(t.X - P.TilePoint.X) <= 1 && Math.Abs(t.Y - P.TilePoint.Y) <= 1)) { phase = 3; return Step.Running; }
                    var stands = binTiles.SelectMany(t => Walk.StandTilesFor(farm, t)).Distinct().ToList();
                    if (stands.Count == 0 || !walker.Plan(stands)) return Fail("走不到出货箱旁边");
                    phase = 2; return Step.Running;
                }
                case 2:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    if (s == Step.Done) phase = 3;
                    return Step.Running;
                }
                default:
                {
                    Face(binTiles[0]);
                    var shipped = new List<string>();
                    var binInv = farm.getShippingBin(P);
                    foreach (var (name, slot, qty) in items)
                    {
                        int s = FindSlot(name, slot);
                        if (s < 0) { shipped.Add($"没有 {name ?? "第 " + slot + " 格"}"); continue; }
                        Item it = P.Items[s];
                        if (it is Tool || !it.canBeShipped()) { shipped.Add($"{it.DisplayName} 不能出货"); continue; }
                        int n = Math.Min(qty ?? it.Stack, it.Stack);
                        if (n <= 0) continue;
                        Item part = it.getOne();
                        part.Stack = n;
                        binInv.Add(part);
                        farm.lastItemShipped = part;
                        it.Stack -= n;
                        if (it.Stack <= 0) P.Items[s] = null;
                        shipped.Add($"{part.DisplayName}×{n}");
                    }
                    Game1.playSound("Ship");
                    return Ok("放进出货箱：" + string.Join("、", shipped));
                }
            }
        }

        public override string MenuFailure => phase == 0 ? go?.MenuFailure : null;
        public override void Cancel() { go?.Cancel(); StopWalking(); }
    }

    /// <summary>sleep: go home, walk next to the bed and go to sleep (ends the day and saves).</summary>
    internal class SleepTask : AgentTask
    {
        private GoToTask go;
        private bool slept;

        public SleepTask() { Name = "sleep"; Desc = "回家睡觉"; }

        public override Step Tick()
        {
            if (slept) return Ok("睡下了");
            StardewValley.Locations.FarmHouse home = Utility.getHomeOfFarmer(P);
            if (go == null)
            {
                object spot = R.Get(home, "GetPlayerBedSpot", "getBedSpot");
                Point bed = spot is Point p ? p : new Point(9, 9);
                go = new GoToTask(home.NameOrUniqueName, bed);
            }
            Step s = go.Tick();
            if (s == Step.Failed && P.currentLocation != home) return Fail(go.Message);
            if (s == Step.Running) return Step.Running;
            if (!Idle) return Step.Running;
            P.currentLocation.answerDialogueAction("Sleep_Yes", null);
            slept = true;
            return Step.Running;
        }

        public override bool AllowMenus => slept;
        public override string MenuFailure => slept ? null : go?.MenuFailure;
        public override void Cancel() => go?.Cancel();
    }

    /// <summary>wait: let the clock run for some game minutes (the clock runs even in "auto" time mode while this is active).</summary>
    internal class WaitTask : AgentTask
    {
        private readonly int minutes;
        private int start = -1;

        public WaitTask(int minutes) { Name = "wait"; this.minutes = Math.Clamp(minutes, 10, 600); Desc = $"等 {this.minutes} 分钟（游戏时间）"; }

        private static int Mins(int t) => t / 100 * 60 + t % 100;

        public override Step Tick()
        {
            if (start < 0) start = Game1.timeOfDay;
            return Mins(Game1.timeOfDay) - Mins(start) >= minutes ? Ok($"现在 {Game1.timeOfDay / 100}:{Game1.timeOfDay % 100:00}") : Step.Running;
        }
    }

    /// <summary>
    /// fish (experimental): face a water tile, cast, hook when something bites, and keep the bar on the fish in the
    /// minigame. The cast and the minigame use the game's own fishing rod; the bar is steered by this mod.
    /// </summary>
    internal class FishTask : AgentTask
    {
        private readonly Point water;
        private readonly Walker walker = new();
        private int phase, wait, hooks;

        public FishTask(Point water) { Name = "fish"; this.water = water; Desc = $"在 ({water.X},{water.Y}) 钓鱼"; }

        public override bool AllowMenus => phase >= 3;

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            FishingRod rod = P.CurrentTool as FishingRod;
            switch (phase)
            {
                case 0:
                {
                    if (!Idle) return Step.Running;
                    int s = FindSlot("rod");
                    if (s < 0) return Fail("没有鱼竿");
                    Select(s);
                    if (!loc.isWaterTile(water.X, water.Y)) return Fail("那里不是水");
                    if (Math.Abs(P.TilePoint.X - water.X) + Math.Abs(P.TilePoint.Y - water.Y) > 1)
                    {
                        var stands = Walk.StandTilesFor(loc, water);
                        if (stands.Count == 0 || !walker.Plan(stands)) return Fail("走不到水边");
                        phase = 1;
                    }
                    else phase = 2;
                    return Step.Running;
                }
                case 1:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    if (s == Step.Done) phase = 2;
                    return Step.Running;
                }
                case 2:   // cast
                {
                    if (!Idle) return Step.Running;
                    if (P.Stamina < 4f) return Fail("体力不够了");
                    PressUseTool(water);
                    phase = 3; wait = 0;
                    return Step.Running;
                }
                case 3:   // waiting for a bite
                {
                    wait++;
                    if (Game1.activeClickableMenu != null && Game1.activeClickableMenu.GetType().Name == "BobberBar") { phase = 4; return Step.Running; }
                    if (rod != null && R.Get<bool>(rod, "isNibbling") && hooks++ < 3)
                    {
                        if (!PressUseTool(water)) R.Call(rod, "DoFunction", loc, water.X * 64, water.Y * 64, 1, P);
                        return Step.Running;
                    }
                    if (wait > 60 * 60) return Fail("等了一分钟没咬钩");
                    if (wait > 120 && rod != null && !R.Get<bool>(rod, "isFishing") && !R.Get<bool>(rod, "castedButBobberStillInAir") && Idle) return Fail("没甩出去");
                    return Step.Running;
                }
                case 4:   // minigame: keep the bar on the fish
                {
                    var bar = Game1.activeClickableMenu;
                    if (bar == null || bar.GetType().Name != "BobberBar") { phase = 5; wait = 0; return Step.Running; }
                    float fish = R.Get<float>(bar, "bobberPosition");
                    int height = R.Get<int>(bar, "bobberBarHeight");
                    float pos = Math.Clamp(fish + 16 - height / 2f, 0, 568 - height);
                    R.Set(bar, "bobberBarPos", pos);
                    R.Set(bar, "bobberBarSpeed", 0f);
                    return Step.Running;
                }
                default:  // caught: dismiss the "holding the fish" pose / treasure
                {
                    wait++;
                    if (rod != null && R.Get<bool>(rod, "fishCaught") && wait % 20 == 0) PressUseTool(water);
                    if (Game1.activeClickableMenu == null && Idle && wait > 30) return Ok(R.Get<bool>(rod, "fishCaught") ? "钓到了" : "钓完了");
                    if (Game1.activeClickableMenu != null && Game1.activeClickableMenu.GetType().Name != "BobberBar" && wait > 30) return Ok("钓完了，有东西要看（" + Game1.activeClickableMenu.GetType().Name + "）");
                    if (wait > 600) return Ok("钓完了");
                    return Step.Running;
                }
            }
        }

        public override void Cancel() => StopWalking();
    }

    /// <summary>Runs a function once on the game thread (instant actions: select, eat, buy, craft, menu clicks...).</summary>
    internal class InstantTask : AgentTask
    {
        private readonly Func<string> fn;
        private readonly bool allowMenus;
        public InstantTask(string name, string desc, Func<string> fn, bool allowMenus = false) { Name = name; Desc = desc; this.fn = fn; this.allowMenus = allowMenus; }
        public override bool AllowMenus => allowMenus;

        public override Step Tick()
        {
            if (!allowMenus && !Idle) return Ticks > 300 ? Fail("一直腾不出手") : Step.Running;
            try { return Ok(fn()); }
            catch (ActionError e) { return Fail(e.Message); }
        }
    }

    /// <summary>Waits a few ticks, then runs a check (used after menu clicks that need the UI to settle).</summary>
    internal class DelayTask : AgentTask
    {
        private readonly int ticks;
        public DelayTask(int ticks) { Name = "delay"; Desc = "等一下"; this.ticks = ticks; }
        public override bool AllowMenus => true;
        public override Step Tick() => Ticks >= ticks ? Ok("") : Step.Running;
    }

    internal class ActionError : Exception { public ActionError(string m) : base(m) { } }
}
