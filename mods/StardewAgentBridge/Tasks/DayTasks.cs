using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewAgentBridge.Game;
using StardewValley;
using StardewValley.Locations;
using StardewValley.Menus;
using StardewValley.Monsters;
using StardewValley.Tools;
using static StardewAgentBridge.Game.Control;

namespace StardewAgentBridge.Tasks
{
    /// <summary>
    /// visit: go to a named spot (shop counter, calendar, help-wanted board, mailbox, mine ladder / elevator), possibly
    /// in another location, and press the action button on it. Done when it opens something or takes you somewhere.
    /// </summary>
    internal class SpotTask : AgentTask
    {
        protected readonly string query;
        protected Spots.Spot spot;
        private GoToTask go;
        private readonly Walker walker = new();
        private readonly ClearWay clearing = new();
        private List<Point> clearGoals = new();
        private bool clearedAround;
        private bool clearMode;
        protected int phase, wait;
        private string startLoc;

        public SpotTask(string name, string query) { Name = name; this.query = query; Desc = $"去用 {query}"; }

        protected virtual string NotFound => Spots.CcRoomOf(query) >= 0
            ? $"社区中心的「{Spots.CcRooms[Spots.CcRoomOf(query)]}」还没开或者已经完成了（开着的房间看社区中心里 bundle 的 rooms；交满收集包会开新房间）"
            : $"找不到「{query}」（能用的：calendar、help_wanted、mailbox、各家店主名字 pierre/marnie/robin/clint/willy/gus/harvey，矿里 ladder/elevator）";

        public override bool MenuMeansDone => phase >= 3;
        public override string MenuFailure => phase == 0 ? go?.MenuFailure : null;

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            switch (phase)
            {
                case 0:   // find, and go to its location
                {
                    if (spot == null)
                    {
                        if (!Idle) return Step.Running;
                        spot = Find(loc);
                        if (spot == null) return Fail(NotFound);
                        Desc = $"去用 {Label(spot)}";
                    }
                    if (!string.Equals(loc.NameOrUniqueName, spot.Location, StringComparison.OrdinalIgnoreCase))
                    {
                        go ??= new GoToTask(spot.Location, null);
                        go.Ticks++;
                        Step s = go.Tick();
                        if (s == Step.Failed) return Fail(go.Message);
                        return Step.Running;
                    }
                    phase = 1;
                    return Step.Running;
                }
                case 1:   // walk to the right side (clearing stones / weeds in the way, e.g. around a mine ladder)
                {
                    var stands = Spots.StandTiles(loc, spot);
                    if (clearMode)
                    {
                        Step c = clearing.Tick(stands.Count > 0 ? stands : clearGoals);
                        if (c == Step.Running) return c;
                        clearMode = false;
                        if (c == Step.Failed) return Fail($"走不到 {Label(spot)} 前面" + (clearing.Error != null ? "：" + clearing.Error : ""));
                        return Step.Running;
                    }
                    if (!Idle) return Step.Running;
                    if (stands.Contains(P.TilePoint)) { phase = 3; return Step.Running; }
                    if (stands.Count == 0)
                    {
                        // e.g. a mine ladder walled in by stones: break the stones next to it, then stand there
                        clearGoals = Walk.Dirs.Select(d => new Point(spot.Tile.X + d.X, spot.Tile.Y + d.Y)).Where(p => Planners.HasDebris(loc, p, false)).ToList();
                        if (clearGoals.Count == 0 || clearedAround) return Fail($"{Label(spot)} 前面站不了人");
                        clearedAround = true; clearMode = true;
                        return Step.Running;
                    }
                    if (!walker.Plan(stands)) { clearMode = true; return Step.Running; }
                    phase = 2;
                    return Step.Running;
                }
                case 2:
                {
                    Step s = walker.Tick();
                    if (s == Step.Failed) return Fail(walker.Error);
                    if (s == Step.Done) phase = 3;
                    return Step.Running;
                }
                case 3:   // press
                {
                    if (!Idle) return Step.Running;
                    startLoc = loc.NameOrUniqueName;
                    PressAction(spot.Tile);
                    phase = 4; wait = 0;
                    return Step.Running;
                }
                default:
                {
                    if (loc.NameOrUniqueName != startLoc && !Game1.isWarping) return Arrived(loc);
                    if (++wait > 90 && Idle) return Fail(NoReaction());
                    return Step.Running;
                }
            }
        }

        protected virtual Spots.Spot Find(GameLocation here) => Spots.Find(query, here);

        protected virtual Step Arrived(GameLocation loc) => Ok($"到了 {loc.DisplayName}" + (loc is MineShaft ms ? $"（矿井第 {ms.mineLevel} 层）" : ""));

        protected virtual string NoReaction() => spot.Name.StartsWith("shop:")
            ? $"按了 {Label(spot)} 没反应：店主不在柜台，或者现在不营业"
            : $"按了 {Label(spot)} 没反应";

        public static string Label(Spots.Spot s) => s.Name switch
        {
            "calendar" => "日历",
            "help_wanted" => "任务板",
            "mailbox" => "信箱",
            "elevator" => "电梯",
            "ladder" => "梯子",
            "shaft" => "竖井",
            "bundle" when s.Room != null => $"{s.Room}的金色卷轴",
            _ => s.Name.StartsWith("shop:") ? $"{s.Name[5..]} 的柜台（{s.Location}）" : s.Name,
        } + $"({s.Tile.X},{s.Tile.Y})";

        public override void Cancel() { go?.Cancel(); clearing.Cancel(); StopWalking(); }
    }

    /// <summary>mail: go to the mailbox on the farm and open the letters.</summary>
    internal class MailTask : SpotTask
    {
        public MailTask() : base("mail", "mailbox") { Desc = "去信箱看信"; }

        public override Step Tick()
        {
            if (phase == 0 && spot == null && Game1.player.mailbox.Count == 0) return Fail("信箱是空的（state.player.mail 为 0）");
            return base.Tick();
        }
    }

    /// <summary>ladder: on a mine level, walk to the ladder (or a shaft) and go down.</summary>
    internal class LadderTask : SpotTask
    {
        public LadderTask() : base("ladder", "ladder") { Desc = "下梯子"; }

        protected override Spots.Spot Find(GameLocation here)
        {
            Point me = P.TilePoint;
            var spots = Spots.Of(here);
            return spots.Where(s => s.Name == "ladder").OrderBy(s => Math.Abs(s.Tile.X - me.X) + Math.Abs(s.Tile.Y - me.Y)).FirstOrDefault()
                ?? spots.Where(s => s.Name == "shaft").OrderBy(s => Math.Abs(s.Tile.X - me.X) + Math.Abs(s.Tile.Y - me.Y)).FirstOrDefault();
        }

        protected override string NotFound => P.currentLocation is MineShaft
            ? "这一层还没有往下的梯子：用 clear 敲石头（敲开的石头有机会出梯子），有的层要把怪打完"
            : "这里没有往下的梯子（先 go_to Mine 进矿洞）";
    }

    /// <summary>elevator: use the mine elevator to go to a level (multiples of 5 you have reached).</summary>
    internal class ElevatorTask : SpotTask
    {
        private readonly int level;
        private bool clicked;

        public ElevatorTask(int level) : base("elevator", "elevator") { this.level = level; Desc = $"坐电梯去第 {level} 层"; }

        protected override Spots.Spot Find(GameLocation here)
        {
            Spots.Spot s = Spots.Of(here).FirstOrDefault(x => x.Name == "elevator");
            return s ?? (here is MineShaft || here.Name == "Mine" ? null : Spots.Of(Walk.Find("Mine")).FirstOrDefault(x => x.Name == "elevator"));
        }

        protected override string NotFound => "这一层没有电梯（矿洞入口和每 5 层才有）";

        public override bool MenuMeansDone => false;
        public override bool AllowMenus => phase >= 4;

        public override Step Tick()
        {
            if (phase == 0 && spot == null)
            {
                if (level % 5 != 0) return Fail("电梯只停 5 的倍数层（0 是矿洞入口）");
                if (level > MineShaft.lowestLevelReached) return Fail($"还没下到过第 {level} 层（最深到过第 {MineShaft.lowestLevelReached} 层）");
            }
            if (phase >= 4 && !clicked && Game1.activeClickableMenu is MineElevatorMenu menu)
            {
                if (ModEntry.Instance.MenuAgeTicks < 20) return Step.Running;
                ClickableComponent c = menu.elevators.FirstOrDefault(e => e.name == level.ToString());
                if (c == null) { menu.exitThisMenu(); return Fail($"电梯里没有第 {level} 层"); }
                menu.receiveLeftClick(c.bounds.Center.X, c.bounds.Center.Y, true);
                clicked = true; wait = 0;
                return Step.Running;
            }
            if (phase >= 4 && Game1.activeClickableMenu is DialogueBox db)
            {
                string text = db.getCurrentString();
                return Fail("电梯：" + text);
            }
            return base.Tick();
        }

        protected override Step Arrived(GameLocation loc) => Ok(loc is MineShaft ms ? $"到了第 {ms.mineLevel} 层" : $"到了 {loc.DisplayName}");
        protected override string NoReaction() => clicked ? "点了电梯，但没动" : "电梯没反应";
    }

    /// <summary>attack: fight the nearest monster (or one by name) with the sword until it dies; qty = how many.</summary>
    internal class AttackTask : AgentTask
    {
        private readonly string who;
        private readonly int count;
        private readonly Walker walker = new();
        private Monster target;
        private int kills, targetTicks, lastPlan = -100, swings, planFails;
        private bool selected;
        private readonly HashSet<Monster> unreachable = new();   // walled in (stones, cliffs): no path from here

        public AttackTask(string who, int count)
        {
            Name = "attack"; this.who = who; this.count = Math.Clamp(count, 1, 50);
            Desc = (who != null ? $"打 {who}" : "打最近的怪") + (this.count > 1 ? $"（{this.count} 只）" : "");
        }

        private static bool Alive(Monster m, GameLocation loc) => m != null && m.Health > 0 && loc.characters.Contains(m);

        private Monster Pick(GameLocation loc)
        {
            Vector2 me = P.getStandingPosition();
            return loc.characters.OfType<Monster>()
                .Where(m => m.Health > 0 && !m.IsInvisible && !unreachable.Contains(m) && (who == null || m.Name.Contains(who, StringComparison.OrdinalIgnoreCase) || (m.displayName ?? "").Contains(who, StringComparison.OrdinalIgnoreCase)))
                .Where(m => Vector2.Distance(m.getStandingPosition(), me) < 64 * 40)
                .OrderBy(m => Vector2.Distance(m.getStandingPosition(), me))
                .FirstOrDefault();
        }

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            if (!selected)
            {
                if (!Idle) return Step.Running;
                int s = FindSlot("sword");
                if (s < 0) s = FindSlot("scythe");
                if (s < 0) return Fail("没有武器");
                Select(s);
                selected = true;
            }
            if (P.health < Math.Max(15, P.maxHealth / 4)) return Fail($"血只剩 {P.health}/{P.maxHealth}，先吃东西或者撤（打倒了 {kills} 只）");
            if (!Alive(target, loc))
            {
                if (target != null) { kills++; target = null; }
                if (kills >= count) return Ok($"打倒了 {kills} 只");
                target = Pick(loc);
                targetTicks = 0; lastPlan = -100; planFails = 0;
                if (target == null)
                {
                    if (unreachable.Count > 0)
                    {
                        string walled = string.Join("、", unreachable.Where(m => Alive(m, loc)).Select(m => $"{m.displayName}({m.TilePoint.X},{m.TilePoint.Y})").Distinct().Take(4));
                        string msg = $"够不着：{walled} 被石头或墙围住了，走不过去（先 clear 敲开挡路的石头，或者不管它）";
                        return kills > 0 ? Ok($"打倒了 {kills} 只；" + msg) : Fail(msg);
                    }
                    return kills > 0 ? Ok($"打倒了 {kills} 只，附近没有别的怪了") : Fail(who != null ? $"附近没有 {who}" : "附近没有怪物");
                }
            }
            if (++targetTicks > 60 * 25) return Fail($"打了 25 秒还没打倒 {target.displayName}（打倒了 {kills} 只）");

            Vector2 me = P.getStandingPosition(), it = target.getStandingPosition();
            float dist = Vector2.Distance(me, it);
            if (dist < 96)
            {
                StopWalking();
                if (!Idle) return Step.Running;
                Point tt = target.TilePoint;
                if (tt == P.TilePoint) tt = new Point(tt.X + Walk.Dirs[P.FacingDirection].X, tt.Y + Walk.Dirs[P.FacingDirection].Y);
                // face by pixels (monsters stand between tiles)
                Vector2 d = it - me;
                int dir = Math.Abs(d.X) > Math.Abs(d.Y) ? (d.X > 0 ? 1 : 3) : (d.Y > 0 ? 2 : 0);
                P.faceDirection(dir);
                P.FacingDirection = dir;
                P.lastClick = it;
                bool mouse = Game1.wasMouseVisibleThisFrame;
                Game1.wasMouseVisibleThisFrame = false;
                try { WithButton(false, Game1.pressUseToolButton); } finally { Game1.wasMouseVisibleThisFrame = mouse; }
                swings++;
                return Step.Running;
            }
            if (Ticks - lastPlan >= 15)
            {
                lastPlan = Ticks;
                Point at = target.TilePoint;
                var goals = new List<Point>();
                for (int r = 1; r <= 2 && goals.Count == 0; r++)
                    for (int dx = -r; dx <= r; dx++)
                        for (int dy = -r; dy <= r; dy++)
                            if ((dx != 0 || dy != 0) && Walk.Passable(loc, at.X + dx, at.Y + dy)) goals.Add(new Point(at.X + dx, at.Y + dy));
                if (goals.Count == 0 || !walker.Plan(goals))
                {
                    walker.Error = null;
                    // no path for a few tries in a row (monsters drift, so not on the first miss): try another one
                    if (++planFails >= 4) { unreachable.Add(target); target = null; }
                    return Step.Running;
                }
                planFails = 0;
            }
            if (walker.Tick() == Step.Failed) walker.Error = null;
            return Step.Running;
        }

        public override void Cancel() => StopWalking();
    }
}
