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
            if (path == null) { Error = "走不过去（没找到路：可能被杂草、石头、树围住了，先 clear 开一条路）"; return false; }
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
        private readonly ClearWay clearing = new();
        private List<Point> goals;
        private bool planned, clearMode;

        public MoveTask(Point dest) { this.dest = dest; Desc = $"走到 ({dest.X},{dest.Y})"; }

        public override Step Tick()
        {
            if (clearMode)
            {
                Step c = clearing.Tick(goals);
                if (c == Step.Running) return c;
                clearMode = false;
                if (c == Step.Failed) return Fail(clearing.Error ?? walker.Error);
                planned = false;
                return Step.Running;
            }
            if (!Idle) return Step.Running;
            if (!planned)
            {
                planned = true;
                var loc = P.currentLocation;
                if (!Walk.OnMap(loc, dest.X, dest.Y)) return Fail("这个位置不在地图上");
                goals = Walk.Passable(loc, dest.X, dest.Y) ? new List<Point> { dest } : Walk.StandTilesFor(loc, dest);
                if (goals.Count == 0) return Fail("那里和周围都站不了人");
                if (!walker.Plan(goals)) { clearMode = true; return Step.Running; }   // boxed in by weeds / stones: clear a way
            }
            Step s = walker.Tick();
            if (s == Step.Failed) return Fail(walker.Error);
            if (s == Step.Done) return Ok(P.TilePoint == dest ? "到了" : $"那格站不了，停在旁边 ({P.TilePoint.X},{P.TilePoint.Y})");
            return Step.Running;
        }

        public override void Cancel() { clearing.Cancel(); StopWalking(); }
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
        private readonly List<(string, string)> blocked = new();   // exits that could not be reached: route around them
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
            if (route == null && Game1.CurrentEvent is Event fest && fest.isFestival && Game1.activeClickableMenu == null)
            {
                // a festival map has no ordinary exits: walking off it asks whether to leave the festival
                fest.TryStartEndFestivalDialogue(P);
                return Game1.activeClickableMenu != null
                    ? Ok("在节日里，弹出了「要离开节日吗」：menu_click okButton 离开（时间跳到节日结束，回家），cancelButton 留下")
                    : Fail("节日里现在离开不了");
            }
            if (route == null)
            {
                GameLocation goal = Walk.Find(target);
                if (goal == null) return Fail($"没有叫 {target} 的地方");
                route = Walk.Route(loc.NameOrUniqueName, goal.NameOrUniqueName, blocked);
                if (route == null) return Fail(blocked.Count > 0 ? $"去 {goal.NameOrUniqueName} 的路都走不通（{string.Join("、", blocked.Select(b => b.Item1 + "→" + b.Item2))} 的出口走不到，可能被杂物挡住）" : $"找不到从 {loc.NameOrUniqueName} 去 {goal.NameOrUniqueName} 的路");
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
                    if (exitAt.Count == 0 || !walker.Plan(exitAt.Keys))
                    {
                        // this exit is out of reach (debris on a new farm, a locked gate): try another way round
                        blocked.Add((loc.NameOrUniqueName, nextLoc));
                        if (blocked.Count <= 4) { route = null; return Step.Running; }
                        return Fail(exitAt.Count == 0 ? $"在 {loc.DisplayName} 找不到去 {nextLoc} 的出口" : $"走不到去 {nextLoc} 的出口：{walker.Error}");
                    }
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
            => State.People(loc).FirstOrDefault(c => string.Equals(c.Name, who, StringComparison.OrdinalIgnoreCase) || string.Equals(c.displayName, who, StringComparison.OrdinalIgnoreCase));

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

        // stepping onto the bed asks "Go to sleep for the night?" by itself
        private static bool BedQuestion => Game1.activeClickableMenu is StardewValley.Menus.DialogueBox && P.currentLocation?.lastQuestionKey == "Sleep";

        public override Step Tick()
        {
            if (slept) return Ok("睡下了");
            if (BedQuestion)
            {
                if (ModEntry.Instance.MenuAgeTicks < 20) return Step.Running;
                Game1.activeClickableMenu.exitThisMenu(false);
                Game1.dialogueUp = false;
                P.currentLocation.answerDialogueAction("Sleep_Yes", null);
                slept = true;
                return Step.Running;
            }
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

        public override bool AllowMenus => slept || BedQuestion;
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
    /// fish: pick a spot on the shore facing open water, cast with enough power to land in it, hook when something
    /// bites, keep the bar on the fish in the minigame, then put the catch away. The rod, the bite and the minigame
    /// are the game's own; this mod only aims the cast, presses "hook" and steers the bar.
    /// </summary>
    internal class FishTask : AgentTask
    {
        private readonly Point water;
        private readonly int casts;
        private readonly Walker walker = new();
        private Point aim;           // the water tile to face from the stand tile
        private int phase, wait, cast, caught, lost, frozen;
        private float power;
        private readonly List<string> got = new();
        private string lastCatch, noPath;
        private readonly ClearWay clearing = new();
        private List<Point> shore;

        public FishTask(Point water, int casts)
        {
            Name = "fish"; this.water = water; this.casts = Math.Clamp(casts, 1, 20);
            Desc = $"在 ({water.X},{water.Y}) 钓鱼" + (this.casts > 1 ? $"（甩 {this.casts} 竿）" : "");
        }

        public override bool AllowMenus => phase >= 3;

        /// <summary>
        /// Casting from <paramref name="stand"/> facing <paramref name="d"/>: distances (in tiles) where the bobber can
        /// land in fishable water, with all water in between (the cast lands 2 to maxDist tiles out).
        /// </summary>
        private static List<int> Landings(GameLocation loc, Point stand, Point d, int maxDist)
        {
            var list = new List<int>();
            for (int k = 1; k <= maxDist; k++)
            {
                var p = new Point(stand.X + d.X * k, stand.Y + d.Y * k);
                if (!loc.isWaterTile(p.X, p.Y)) break;
                if (k >= 2 && loc.isTileFishable(p.X, p.Y)) list.Add(k);
            }
            return list;
        }

        private FishingRod Rod => P.CurrentTool as FishingRod;

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            FishingRod rod = Rod;
            // a catch that was left in a closed "did not fit" menu can leave the farmer frozen with the rod out
            if ((phase <= 2) && rod != null && !Idle && Game1.activeClickableMenu == null && !Game1.isWarping
                && !rod.isFishing && !rod.isCasting && !rod.isTimingCast && !rod.castedButBobberStillInAir && !rod.pullingOutOfWater && !rod.fishCaught && !rod.showingTreasure && !P.isEating)
            {
                if (++frozen > 60) { Reel(rod); frozen = 0; }
            }
            else frozen = 0;
            switch (phase)
            {
                case -1:
                {
                    Step c = clearing.Tick(shore);
                    if (c == Step.Running) return c;
                    if (c == Step.Failed) return Fail(clearing.Error != null ? noPath + "；" + clearing.Error : noPath);
                    phase = 0;
                    return Step.Running;
                }
                case 0:   // choose where to stand: a shore tile next to the given water with the longest stretch of water ahead
                {
                    if (!Idle) return Step.Running;
                    int s = FindSlot("rod");
                    if (s < 0) return Fail("没有鱼竿（海边威利的店里买）");
                    Select(s);
                    if (!loc.isWaterTile(water.X, water.Y)) return Fail("那里不是水");
                    int maxDist = 4;
                    try { maxDist = 4 + Convert.ToInt32(R.Call(P.CurrentTool, "getAddedDistance", P) ?? 0); } catch { }
                    // shore tiles from which a cast lands in fishable water near the given tile (within 4 tiles of it)
                    var options = new Dictionary<Point, (Point stand, Point first, List<int> land)>();
                    for (int wx = water.X - 4; wx <= water.X + 4; wx++)
                    {
                        for (int wy = water.Y - 4; wy <= water.Y + 4; wy++)
                        {
                            foreach (Point d in Walk.Dirs)
                            {
                                var stand = new Point(wx - d.X, wy - d.Y);
                                var first = new Point(wx, wy);
                                if (options.ContainsKey(stand) && options[stand].land.Count >= maxDist - 1) continue;
                                if (!loc.isWaterTile(wx, wy) || loc.isWaterTile(stand.X, stand.Y) || !Walk.Passable(loc, stand.X, stand.Y)) continue;
                                var land = Landings(loc, stand, d, maxDist);
                                if (land.Count > 0 && (!options.TryGetValue(stand, out var old) || old.land.Count < land.Count)) options[stand] = (stand, first, land);
                            }
                        }
                    }
                    var best = options.Values.OrderByDescending(o => Math.Min(o.land.Count, 2)).ThenBy(o => Math.Abs(o.stand.X - P.TilePoint.X) + Math.Abs(o.stand.Y - P.TilePoint.Y)).Take(40).ToList();
                    if (best.Count == 0) return Fail("这里甩竿落不进能钓的水（要站在岸边，前面 2~4 格是开阔的水），换个地方");
                    var pick = best.FirstOrDefault(o => walker.Plan(new List<Point> { o.stand }));
                    if (pick.land == null)
                    {
                        // the shore is behind weeds / stones: clear a way to the nearest good stand, then choose again
                        shore = best.Take(10).Select(o => o.stand).ToList();
                        noPath = $"走不到能甩竿的岸边（{string.Join("、", best.Take(3).Select(o => $"({o.stand.X},{o.stand.Y})"))}：{walker.Error}）";
                        walker.Error = null;
                        phase = -1;
                        return Step.Running;
                    }
                    aim = pick.first;
                    // the bobber lands castingPower × maxDist tiles out (at least 2): aim at the middle fishable distance
                    int want = pick.land[pick.land.Count / 2];
                    power = Math.Clamp((want * 64f + 16f) / (maxDist * 64f), 0.05f, 1f);
                    phase = P.TilePoint == pick.stand ? 2 : 1;
                    return Step.Running;
                }
                case 1:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    if (s == Step.Done) phase = 2;
                    return Step.Running;
                }
                case 2:   // cast: start "timing", set the power; the game releases the cast on the next frame (button not held)
                {
                    if (!Idle) return Step.Running;
                    if (P.Stamina < 8f) return Done($"体力不够了（{(int)P.Stamina}）");
                    if (Game1.timeOfDay >= 2530) return Done("太晚了");
                    PressUseTool(aim);
                    if (rod != null) { R.Set(rod, "castingPower", power); }
                    cast++;
                    phase = 3; wait = 0;
                    return Step.Running;
                }
                case 3:   // waiting for a bite, then hook it
                {
                    wait++;
                    if (Game1.activeClickableMenu?.GetType().Name == "BobberBar") { phase = 4; wait = 0; return Step.Running; }
                    if (rod == null) return Fail("鱼竿不在手上了");
                    if (wait < 20 && rod.isTimingCast) { R.Set(rod, "castingPower", power); return Step.Running; }
                    // junk and some catches come straight out of the water without the minigame
                    if (rod.fishCaught || rod.pullingOutOfWater) { phase = 5; wait = 0; return Step.Running; }
                    if (wait > 60 * 45) { Reel(rod); return Next("等了 45 秒没咬钩"); }
                    if (rod.isNibbling && !rod.hit && !rod.isReeling && rod.isFishing && (wait % 10 == 0))
                    {
                        // what releasing the button does while a fish nibbles
                        rod.DoFunction(loc, (int)P.lastClick.X, (int)P.lastClick.Y, 1, P);
                        return Step.Running;
                    }
                    if (wait > 90 && !rod.isFishing && !rod.castedButBobberStillInAir && !rod.isTimingCast && !rod.isCasting && !rod.pullingOutOfWater && Idle)
                        return cast >= 2 && caught == 0 && lost == 0 ? Fail("甩了竿但没落进能钓的水里，换个地方") : Next("这竿没甩好");
                    return Step.Running;
                }
                case 4:   // minigame: keep the bar on the fish
                {
                    var bar = Game1.activeClickableMenu;
                    if (bar == null || bar.GetType().Name != "BobberBar")
                    {
                        phase = 5; wait = 0;
                        return Step.Running;
                    }
                    float fish = R.Get<float>(bar, "bobberPosition");
                    int height = R.Get<int>(bar, "bobberBarHeight");
                    float pos = Math.Clamp(fish + 30 - height / 2f, 0, 568 - height);
                    R.Set(bar, "bobberBarPos", pos);
                    R.Set(bar, "bobberBarSpeed", 0f);
                    return Step.Running;
                }
                default:  // pulled out: hold up the catch, then put it away (treasure chests stay open for chest_take)
                {
                    wait++;
                    if (rod == null) return Next("钓完了");
                    if (rod.fishCaught)
                    {
                        if (lastCatch == null) { try { lastCatch = ItemRegistry.GetDataOrErrorItem(rod.whichFish?.QualifiedItemId ?? "").DisplayName; } catch { lastCatch = null; } }
                        if (wait > 50) { rod.doneHoldingFish(P); }
                        return Step.Running;
                    }
                    if (rod.showingTreasure || rod.treasureCaught) return wait > 600 ? Done("有宝箱") : Step.Running;
                    if (Game1.activeClickableMenu is StardewValley.Menus.ItemGrabMenu) { Count(); return Ok(Summary() + (P.Items.Any(i => i == null) ? "；钓到了宝箱，箱子开着（chest_take 拿东西，或 menu_close）" : "；背包满了，钓上来的东西在打开的箱子里（先 trash 或 sell 腾格子再 chest_take，不要的 menu_close）")); }
                    if (Game1.activeClickableMenu != null && wait > 30) { Count(); return Ok(Summary() + $"；有东西要看（{Game1.activeClickableMenu.GetType().Name}）"); }
                    if (!Idle || wait < 30) return wait > 900 ? Done("等太久了") : Step.Running;
                    Count();
                    return cast < casts ? Again() : Ok(Summary());
                }
            }
        }

        private void Count()
        {
            if (lastCatch != null) { caught++; got.Add(lastCatch); lastCatch = null; }
            else lost++;
        }

        private Step Again() { phase = 2; wait = 0; return Step.Running; }

        private Step Next(string why)
        {
            if (cast < casts) { phase = 2; wait = 0; return Step.Running; }
            return caught > 0 ? Ok(Summary() + "；" + why) : Fail(why);
        }

        private Step Done(string why) => caught > 0 ? Ok(Summary() + "；" + why) : Fail(why);

        private string Summary() => (caught > 0
            ? $"甩了 {cast} 竿，钓上来 {caught} 样：{string.Join("、", got)}" + (lost > 0 ? $"，跑了 {lost} 条" : "")
            : $"甩了 {cast} 竿，没钓到" + (lost > 0 ? $"（跑了 {lost} 条）" : "")) + LegendNote();

        // the five legendary fish bite only once per save: say so when she fishes where one lives and already has it
        // location → (legendary, the season it bites in; null = any)
        private static readonly Dictionary<string, (string id, string season)> Legends = new()
        {
            ["Forest"] = ("(O)775", "winter"), ["Mountain"] = ("(O)163", "spring"), ["Beach"] = ("(O)159", "summer"), ["Town"] = ("(O)160", "fall"), ["Sewer"] = ("(O)682", null),
        };

        private static string LegendNote()
        {
            if (P.currentLocation == null || !Legends.TryGetValue(P.currentLocation.Name, out var legend)) return "";
            (string id, string season) = legend;
            if (season != null && Game1.currentSeason != season) return "";   // out of season it wouldn't bite anyway: no need to say
            if (!P.fishCaught.ContainsKey(id)) return "";
            return $"（这里的传说鱼 {ItemRegistry.GetDataOrErrorItem(id).DisplayName} 你已经钓到过了，传说鱼每种只能钓一条，不会再上钩）";
        }

        private static void Reel(FishingRod rod)
        {
            try { rod.resetState(); } catch { }
            P.UsingTool = false;
            P.CanMove = true;
            try { P.completelyStopAnimatingOrDoingAction(); } catch { }
        }

        public override void Cancel()
        {
            clearing.Cancel();
            StopWalking();
            if (Rod is FishingRod rod && (rod.isFishing || rod.isTimingCast) && Game1.activeClickableMenu == null) Reel(rod);
        }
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
