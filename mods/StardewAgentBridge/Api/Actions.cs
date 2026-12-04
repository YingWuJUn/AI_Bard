using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using Microsoft.Xna.Framework;
using StardewAgentBridge.Game;
using StardewAgentBridge.Tasks;
using StardewValley;
using StardewValley.Inventories;
using StardewValley.Locations;
using StardewValley.Menus;
using StardewValley.Objects;
using StardewValley.Tools;
using static StardewAgentBridge.Game.Control;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Api
{
    /// <summary>Turns one JSON action into a task. Unknown or malformed actions throw ActionError before anything is queued.</summary>
    internal static class Actions
    {
        public static readonly Dictionary<string, string> Help = new()
        {
            ["move_to"] = "x, y：走到这个地图的某一格（那格站不了就停在旁边）",
            ["go_to"] = "location[, x, y]：去别的地方（自动穿过门和地图出口），可以再走到那里的某一格",
            ["face"] = "dir：转向 up/right/down/left 或 0~3",
            ["use_tool"] = "item?, x, y 或 tiles:[[x,y],...]：走到旁边、用工具（锄地、浇水、砍树、敲石头、割草）。item 写工具名，不写用手上的",
            ["interact"] = "x, y 或 tiles, item?：走到旁边按动作键（收菜、捡东西、开箱子、进门、跟柜台说话、播种、放进机器、放置物品）。item 是要拿在手上的东西",
            ["talk"] = "npc：走到 NPC 旁边和他说话",
            ["gift"] = "npc, item：把背包里的东西送给 NPC",
            ["animal"] = "name, item?：走到动物旁边，抚摸（不写 item）或用挤奶桶 / 剪刀",
            ["select"] = "item 或 slot：把这件东西拿在手上",
            ["eat"] = "item 或 slot：吃掉（恢复体力和血量）",
            ["ship"] = "items:[{item,qty}] 或 item, qty：走到出货箱，把东西放进去（第二天早上结算）",
            ["sleep"] = "回家上床睡觉（结束这一天并存档）",
            ["wait"] = "minutes：原地等一会儿（游戏时间，10 分钟一档）",
            ["fish"] = "x, y, qty?：在这片水边钓鱼（自己找岸边站好、甩竿、咬钩、小游戏都由模组做），qty 是甩几竿",
            ["swing"] = "dir?：挥一下武器",
            ["craft"] = "recipe, qty?：用背包里的材料做东西",
            ["cook"] = "recipe, qty?：在有厨房的家里做菜（会用冰箱里的材料）",
            ["equip"] = "item 或 slot：戴上戒指、穿上鞋子、帽子；鱼饵、浮标等渔具装到鱼竿上",
            ["swap"] = "from, to：交换背包里两格",
            ["trash"] = "item 或 slot, qty?：扔掉",
            ["dialogue_next"] = "翻到下一句对话 / 关掉信 / 确认出货单和升级",
            ["dialogue_answer"] = "index：选对话框里的一个选项",
            ["menu_click"] = "target（menu.buttons 里的 i、field、name 或 label）, right?：点菜单上的按钮",
            ["menu_text"] = "text, field?：在菜单的输入框里填字",
            ["menu_close"] = "关掉现在的菜单",
            ["buy"] = "item 或 index, qty：在开着的商店买东西；罗宾的建造菜单开着时 item=建筑名（x, y 是放在农场的左上角格子，可不写）就是下单盖房子",
            ["sell"] = "item 或 slot, qty?：在开着的商店卖东西",
            ["chest_take"] = "index 或 item, qty?：从开着的箱子 / 冰箱 / 钓鱼的宝箱拿东西",
            ["chest_put"] = "item 或 slot, qty?：放进开着的箱子 / 冰箱",
            ["donate"] = "item 或 slot, index?：社区中心的收集包开着时，把背包里的东西放进需要它的收集包（index 指定第几个包）",
            ["open_menu"] = "tab：打开 inventory/skills/social/map/crafting/collections/journal",
            ["skip_event"] = "跳过能跳过的剧情",
            ["harvest"] = "tiles? 或 area?：收菜（熟了的作物，小麦这类会自动用镰刀）、收机器里做好的东西、捡野生作物；不写格子就收这张地图上所有能收的",
            ["water"] = "tiles? 或 area?：浇水；不写格子就浇这张地图上所有没浇的作物。水壶空了会自己去最近的水边装满再接着浇",
            ["refill"] = "去最近的水边（河、池塘、井）把水壶装满",
            ["clear"] = "tiles 或 area 或 radius, trees?：清掉杂草、石头、树枝、草（自动换镰刀 / 镐 / 斧头，敲到碎为止）；trees:true 时连树和树桩一起砍。矿井里敲石头也用它",
            ["forage"] = "radius?：捡这张地图上的野生作物、贝壳等，再把地上掉的东西（木头、石头…）走过去捡起来",
            ["pickup"] = "radius?：把附近地上掉的东西走过去捡起来",
            ["mail"] = "去农场信箱看信（state.player.mail 是信的数量）",
            ["visit"] = "spot：去用某个地方——calendar（日历）、help_wanted（任务板）、mailbox、店主名字 pierre/marnie/robin/clint/willy/gus/harvey（走到柜台开店），矿里 ladder/elevator，社区中心 bundle（最近的金色卷轴）或房间名 茶水间/工艺室/鱼缸/锅炉房/金库/布告栏（那间房的卷轴）。会自己走过去",
            ["attack"] = "npc?, qty?：拿武器打最近的怪（或名字里带 npc 的怪），qty 是要打几只",
            ["ladder"] = "在矿井里走到最近的梯子（没有就找竖井）往下一层",
            ["elevator"] = "level：在矿洞里坐电梯去某一层（5 的倍数，去过的才行；0 是入口）",
            ["load_save"] = "save：在标题画面读档",
            ["new_game"] = "name, farm, favorite, farmType?(0 标准), gender?：在标题画面开新档",
        };

        private static int Dir(string s, int def)
        {
            if (string.IsNullOrEmpty(s)) return def;
            return s.ToLowerInvariant() switch { "up" or "0" or "上" or "north" => 0, "right" or "1" or "右" or "east" => 1, "down" or "2" or "下" or "south" => 2, "left" or "3" or "左" or "west" => 3, _ => def };
        }

        private static string ItemArg(Args a) => a.Str("item") ?? a.Str("name");
        private static string Need(string v, string what) => string.IsNullOrWhiteSpace(v) ? throw new ActionError("缺少 " + what) : v;

        public static AgentTask Make(Args a)
        {
            string action = (a.Str("action") ?? "").Trim().ToLowerInvariant();
            AgentTask t = action switch
            {
                "move_to" or "move" or "walk" => a.Int("x") is int x && a.Int("y") is int y ? new MoveTask(new Point(x, y)) : throw new ActionError("move_to 要 x, y"),
                "go_to" or "goto" => new GoToTask(Need(a.Str("location"), "location"), a.Int("x") is int gx && a.Int("y") is int gy ? new Point(gx, gy) : null),
                "face" => new InstantTask("face", "转身", () => { P.faceDirection(Dir(a.Str("dir"), P.FacingDirection)); return "转向 " + P.FacingDirection; }),
                "use_tool" or "tool" => TileWork("use_tool", a, false),
                "interact" or "action" or "check" or "place" or "plant" => TileWork("interact", a, true),
                "harvest" => Area("harvest", "收获", a, Planners.HarvestTiles, Planners.Harvest, "现在没有能收的东西"),
                "water" => Area("water", "浇水", a, Planners.DryCropTiles, Planners.Tool("watering can", null), "作物都浇过了（或者在下雨）"),
                "refill" => new RefillTask(),
                "clear" => Clear(a),
                "forage" => Forage(a),
                "pickup" => new CollectDebrisTask(a.Int("radius", 30)),
                "mail" => new MailTask(),
                "visit" or "use_spot" or "open_shop" or "shop" => new SpotTask("visit", Need(a.Str("spot") ?? a.Str("target") ?? a.Str("npc") ?? a.Str("location"), "spot")),
                "attack" or "fight" => new AttackTask(a.Str("npc") ?? a.Str("target") ?? a.Str("name"), a.Int("qty", 1)),
                "ladder" or "down" => new LadderTask(),
                "elevator" => new ElevatorTask(a.Int("level") ?? a.Int("qty") ?? throw new ActionError("elevator 要 level")),
                "talk" => new NpcTask("talk", Need(a.Str("npc") ?? a.Str("target"), "npc"), null, null),
                "gift" => new NpcTask("gift", Need(a.Str("npc") ?? a.Str("target"), "npc"), ItemArg(a) ?? (a.Int("slot") is null ? throw new ActionError("gift 要 item") : null), a.Int("slot")),
                "animal" or "pet" => new AnimalTask(Need(a.Str("name") ?? a.Str("target") ?? a.Str("npc"), "name"), a.Str("item"), a.Int("slot")),
                "select" => Instant("select", "换手上的东西", () => { int s = FindSlot(ItemArg(a), a.Int("slot")); if (s < 0 || !Select(s)) throw new ActionError("背包里没有这个"); return "拿起 " + ItemName(P.CurrentItem); }, true),
                "eat" => Instant("eat", "吃东西", () => Eat(ItemArg(a), a.Int("slot"))),
                "ship" => new ShipTask(ShipList(a)),
                "sleep" => new SleepTask(),
                "wait" => new WaitTask(a.Int("minutes", 30)),
                "fish" => a.Int("x") is int fx && a.Int("y") is int fy ? new FishTask(new Point(fx, fy), a.Int("qty", 1)) : throw new ActionError("fish 要水面的 x, y"),
                "swing" or "attack" => Swing(a),
                "craft" => Instant("craft", "做东西", () => Craft(Need(a.Str("recipe") ?? ItemArg(a), "recipe"), a.Int("qty", 1), false)),
                "cook" => Instant("cook", "做菜", () => Craft(Need(a.Str("recipe") ?? ItemArg(a), "recipe"), a.Int("qty", 1), true)),
                "equip" => Instant("equip", "穿戴", () => Equip(ItemArg(a), a.Int("slot")), true),
                "swap" => Instant("swap", "整理背包", () => Swap(a.Int("from") ?? throw new ActionError("swap 要 from"), a.Int("to") ?? throw new ActionError("swap 要 to")), true),
                "trash" => Instant("trash", "扔东西", () => Trash(ItemArg(a), a.Int("slot"), a.Int("qty")), true),
                "dialogue_next" or "next" => new MenuTask("dialogue_next", "下一句", MenuActions.Next),
                "dialogue_answer" or "answer" => new MenuTask("dialogue_answer", "选对话选项", m => MenuActions.Answer(m, a.Int("index") ?? throw new ActionError("要 index"))),
                "menu_click" or "click" => new MenuTask("menu_click", "点菜单", m => MenuActions.Click(m, Need(a.Str("target") ?? a.Str("button") ?? a.Str("index"), "target"), a.Bool("right"))),
                "menu_text" => new MenuTask("menu_text", "填字", m => MenuActions.Text(m, a.Str("field"), a.Str("text") ?? "")),
                "menu_close" or "close" => new MenuTask("menu_close", "关菜单", MenuActions.Close),
                "buy" or "build" => new MenuTask("buy", "买东西", m => m is CarpenterMenu cm ? MenuActions.Build(cm, ItemArg(a) ?? a.Str("target"), a.Int("index"), a.Int("x"), a.Int("y")) : MenuActions.Buy(m, ItemArg(a), a.Int("index"), a.Int("qty", 1))),
                "sell" => new MenuTask("sell", "卖东西", m => MenuActions.Sell(m, ItemArg(a), a.Int("slot"), a.Int("qty"))),
                "chest_take" or "take" => new MenuTask("chest_take", "从箱子拿", m => MenuActions.ChestTake(m, a.Int("index"), ItemArg(a), a.Int("qty"))),
                "chest_put" or "put" => new MenuTask("chest_put", "放进箱子", m => MenuActions.ChestPut(m, ItemArg(a), a.Int("slot"), a.Int("qty"))),
                "donate" or "bundle_put" => new MenuTask("donate", "捐东西", m => MenuActions.Donate(m, ItemArg(a), a.Int("slot"), a.Int("index"))),
                "open_menu" => Instant("open_menu", "打开菜单", () => OpenMenu(a.Str("tab") ?? "inventory")),
                "skip_event" or "skip" => new MenuTask("skip_event", "跳过剧情", _ => MenuActions.Skip(), needsMenu: false),
                "load_save" => new InstantTask("load_save", "读档", () => MenuActions.LoadSave(Need(a.Str("save") ?? a.Str("name"), "save")), allowMenus: true),
                "new_game" => new NewGameTask(Need(a.Str("name"), "name"), a.Str("farm") ?? "Bard", a.Str("favorite") ?? "Stories", a.Int("farmType", 0), a.Str("gender")),
                _ => throw new ActionError($"不认识的动作 {action}（能用：{string.Join(", ", Help.Keys)}）"),
            };
            t.Name ??= action;
            return t;
        }

        private static AgentTask Instant(string name, string desc, Func<string> fn, bool allowMenus = false) => new InstantTask(name, desc, fn, allowMenus);

        private static AgentTask TileWork(string name, Args a, bool action)
        {
            List<Point> tiles = GivenTiles(a) ?? new List<Point>();
            if (tiles.Count == 0)
            {
                // no tile: the tile the farmer is facing
                Point d = Walk.Dirs[Dir(a.Str("dir"), P.FacingDirection)];
                tiles.Add(new Point(P.TilePoint.X + d.X, P.TilePoint.Y + d.Y));
            }
            if (tiles.Count > 400) throw new ActionError("一次最多 400 格");
            return new TileWorkTask(name, tiles, ItemArg(a), a.Int("slot"), action);
        }

        /// <summary>Tiles from tiles / area / x,y; null when none were given (the task then works them out itself).</summary>
        private static List<Point> GivenTiles(Args a)
        {
            List<Point> tiles = a.Tiles();
            if (a.Area() is Rectangle r)
            {
                if (r.Width * r.Height > 1600) throw new ActionError("area 太大了（最多 40×40）");
                for (int x = r.Left; x < r.Right; x++) for (int y = r.Top; y < r.Bottom; y++) tiles.Add(new Point(x, y));
            }
            if (tiles.Count > 1600) throw new ActionError("一次最多 1600 格");
            return tiles.Count == 0 ? null : tiles;
        }

        private static AgentTask Area(string name, string desc, Args a, Func<GameLocation, IEnumerable<Point>> all, Func<GameLocation, Point, TilePlan> plan, string empty)
        {
            List<Point> tiles = GivenTiles(a);
            HashSet<Point> given = tiles?.ToHashSet();
            Func<GameLocation, IEnumerable<Point>> source = given == null ? all : loc => given;
            // no tiles given: this location's, or the farm's when there is nothing here (asked from inside the house)
            return new TileWorkTask(name, null, source, plan, empty) { Desc = desc + (given == null ? "（整张地图）" : $"（{given.Count} 格里要做的）"), Fallback = given == null ? "Farm" : null };
        }

        /// <summary>clear, then pick up what fell (wood from a felled tree lands a few tiles away).</summary>
        private static AgentTask Clear(Args a)
        {
            AgentTask work = ClearWork(a);
            return new SequenceTask("clear", work.Desc, work, new CollectDebrisTask(10));
        }

        private static AgentTask ClearWork(Args a)
        {
            List<Point> tiles = GivenTiles(a);
            bool trees = a.Bool("trees");
            if (tiles == null)
            {
                int r = Math.Clamp(a.Int("radius", 3), 1, 12);
                // around where the farmer is when the task starts (not when it was queued)
                return new TileWorkTask("clear", null, loc => Planners.DebrisTiles(loc, new Rectangle(P.TilePoint.X - r, P.TilePoint.Y - r, 2 * r + 1, 2 * r + 1), trees), (loc, t) => Planners.Clear(loc, t, trees), "附近没有要清的东西") { Desc = $"清掉身边 {r} 格内的杂物" };
            }
            var set = tiles.ToHashSet();
            return new TileWorkTask("clear", null, loc => set.Where(t => Planners.HasDebris(loc, t, trees)), (loc, t) => Planners.Clear(loc, t, trees), "这些格子上没有要清的东西") { Desc = $"清理 {set.Count} 格" + (trees ? "（连树一起）" : "") };
        }

        private static AgentTask Forage(Args a)
        {
            int r = Math.Clamp(a.Int("radius", 200), 1, 200);
            var pick = new TileWorkTask("forage", null, loc => Planners.ForageTiles(loc).Where(t => Math.Abs(t.X - P.TilePoint.X) + Math.Abs(t.Y - P.TilePoint.Y) <= r), Planners.Harvest, "这里没有能捡的野生作物") { Desc = "捡野生作物" };
            return new SequenceTask("forage", "捡野生作物和地上的东西", pick, new CollectDebrisTask(Math.Min(r, 40)));
        }

        private static List<(string, int?, int?)> ShipList(Args a)
        {
            var list = new List<(string, int?, int?)>();
            if (a.Has("items"))
            {
                using var doc = JsonDocument.Parse(a.ToString());
                foreach (JsonElement e in doc.RootElement.GetProperty("items").EnumerateArray())
                {
                    var x = new Args(e.Clone());
                    list.Add((x.Str("item") ?? x.Str("name"), x.Int("slot"), x.Int("qty")));
                }
            }
            else list.Add((ItemArg(a), a.Int("slot"), a.Int("qty")));
            if (list.Count == 0 || list.All(i => i.Item1 == null && i.Item2 == null)) throw new ActionError("ship 要 item 或 items");
            return list;
        }

        private static AgentTask Swing(Args a)
        {
            int dir = Dir(a.Str("dir"), P.FacingDirection);
            Point d = Walk.Dirs[dir];
            var tiles = new List<Point> { new(P.TilePoint.X + d.X, P.TilePoint.Y + d.Y) };
            return new TileWorkTask("swing", tiles, ItemArg(a) ?? "weapon", a.Int("slot"), false) { Desc = "挥武器" };
        }

        private static string Eat(string item, int? slot)
        {
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError("背包里没有这个");
            if (P.Items[s] is not SObject o || o.Edibility == -300) throw new ActionError($"{ItemName(P.Items[s])} 不能吃");
            if (P.isEating) throw new ActionError("正在吃别的东西");
            Select(s);
            string name = o.DisplayName;
            int before = (int)P.Stamina;
            // what "Eat_Yes" does after the game's "Eat this?" question. eatHeldObject eats mostRecentlyGrabbedItem,
            // so point it at the held item first (otherwise it swaps in whatever was grabbed last).
            P.mostRecentlyGrabbedItem = P.ActiveObject;
            P.eatHeldObject();
            return $"吃了 {name}（体力 {before}，吃完 +{o.staminaRecoveredOnConsumption()}）";
        }

        private static string Craft(string recipe, int qty, bool cooking)
        {
            if (cooking && !(P.currentLocation is FarmHouse fh && fh.upgradeLevel >= 1) && P.currentLocation is not IslandFarmHouse)
                throw new ActionError("要在有厨房的家里才能做菜（房子升级一次以后）");
            var known = (cooking ? P.cookingRecipes.Keys : P.craftingRecipes.Keys).ToList();
            string key = known.FirstOrDefault(k => k.Equals(recipe, StringComparison.OrdinalIgnoreCase))
                ?? known.FirstOrDefault(k => new CraftingRecipe(k, cooking).DisplayName.Equals(recipe, StringComparison.OrdinalIgnoreCase))
                ?? throw new ActionError($"还不会做 {recipe}");
            var r = new CraftingRecipe(key, cooking);
            List<IInventory> extra = null;
            IList<Item> extraItems = null;
            if (cooking && Utility.getHomeOfFarmer(P).fridge.Value is Chest fridge)
            {
                extra = new List<IInventory> { fridge.Items };
                extraItems = fridge.Items;
            }
            int made = 0;
            for (int i = 0; i < Math.Clamp(qty, 1, 99); i++)
            {
                if (!r.doesFarmerHaveIngredientsInInventory(extraItems)) break;
                Item item = r.createItem();
                if (!P.couldInventoryAcceptThisItem(item)) { if (made == 0) throw new ActionError("背包满了"); break; }
                r.consumeIngredients(extra);
                P.addItemToInventoryBool(item);
                if (cooking) R.Call(P, "cookedRecipe", item.ItemId);
                else if (P.craftingRecipes.ContainsKey(key)) P.craftingRecipes[key] += 1;
                made++;
            }
            if (made == 0) throw new ActionError($"材料不够：{r.description}");
            Game1.playSound(cooking ? "smallSelect" : "coin");
            return $"做了 {r.DisplayName}×{made}";
        }

        private static string Equip(string item, int? slot)
        {
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError("背包里没有这个");
            Item it = P.Items[s];
            switch (it)
            {
                case Ring ring:
                    if (P.leftRing.Value == null) P.leftRing.Value = ring;
                    else if (P.rightRing.Value == null) P.rightRing.Value = ring;
                    else throw new ActionError("两只手都戴着戒指了");
                    if (!R.TryCall(ring, "onEquip", out _, P)) R.TryCall(ring, "onEquip", out _, P, P.currentLocation);
                    break;
                case Boots boots:
                    Item oldBoots = P.boots.Value;
                    P.boots.Value = boots;
                    if (!R.TryCall(boots, "onEquip", out _, P)) R.TryCall(boots, "onEquip", out _);
                    P.Items[s] = oldBoots;
                    return "穿上 " + boots.DisplayName;
                case Hat hat:
                    Item oldHat = P.hat.Value;
                    P.hat.Value = hat;
                    P.Items[s] = oldHat;
                    return "戴上 " + hat.DisplayName;
                case SObject o when o.Category == SObject.baitCategory || o.Category == SObject.tackleCategory:
                    return AttachToRod(s, o);
                default:
                    throw new ActionError($"{it.DisplayName} 不能穿戴");
            }
            P.Items[s] = null;
            return "戴上 " + it.DisplayName;
        }

        /// <summary>Bait or tackle: put it on a fishing rod in the backpack (the one in hand first, then the best), like right-clicking it onto the rod.</summary>
        private static string AttachToRod(int s, SObject o)
        {
            var rods = P.Items.OfType<FishingRod>().OrderByDescending(r => r == P.CurrentTool).ThenByDescending(r => r.UpgradeLevel).ToList();
            if (rods.Count == 0) throw new ActionError("背包里没有鱼竿");
            FishingRod rod = rods.FirstOrDefault(r => r.canThisBeAttached(o));
            if (rod == null)
                throw new ActionError($"{o.DisplayName} 装不到你的鱼竿上（竹竿、训练竿没有槽；玻璃纤维竿只能装鱼饵；铱金竿才能装浮标这类渔具）");
            SObject old = rod.attach(o);
            if (ReferenceEquals(old, o)) throw new ActionError($"{o.DisplayName} 没装上 {rod.DisplayName}");
            P.Items[s] = old;
            Game1.playSound("button1");
            return $"把 {o.DisplayName} 装到 {rod.DisplayName} 上" + (old != null ? $"（换下来的 {old.DisplayName}×{old.Stack} 放回背包）" : "");
        }

        private static string Swap(int from, int to)
        {
            int n = P.Items.Count;
            if (from < 0 || to < 0 || from >= n || to >= n) throw new ActionError($"格子编号 0~{n - 1}");
            (P.Items[from], P.Items[to]) = (P.Items[to], P.Items[from]);
            return $"交换了 {from} 和 {to}";
        }

        private static string Trash(string item, int? slot, int? qty)
        {
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError("背包里没有这个");
            Item it = P.Items[s];
            if (it is Tool t && !t.canBeTrashed()) throw new ActionError($"{it.DisplayName} 不能扔");
            int q = Math.Min(qty ?? it.Stack, it.Stack);
            it.Stack -= q;
            if (it.Stack <= 0) P.Items[s] = null;
            Game1.playSound("trashcan");
            return $"扔了 {it.DisplayName}×{q}";
        }

        private static string OpenMenu(string tab)
        {
            int i = tab.ToLowerInvariant() switch { "inventory" or "背包" => GameMenu.inventoryTab, "skills" or "技能" => GameMenu.skillsTab, "social" or "社交" => GameMenu.socialTab, "map" or "地图" => GameMenu.mapTab, "crafting" or "制造" => GameMenu.craftingTab, "collections" or "收藏" => GameMenu.collectionsTab, "journal" or "quests" or "任务" => -1, _ => GameMenu.inventoryTab };
            Game1.activeClickableMenu = i < 0 ? new QuestLog() : new GameMenu(i);
            return "打开了 " + tab;
        }
    }

    /// <summary>
    /// animal: walk to a farm animal (or the pet) and pet it, or use the milk pail / shears on it. Animals wander, so
    /// this chases like talking to a walking villager: re-plan when it moves, give up only when the gap stops shrinking.
    /// </summary>
    internal class AnimalTask : AgentTask
    {
        private readonly string who, item;
        private readonly int? slot;
        private readonly Walker walker = new();
        private Point planned = new(-1, -1);
        private int phase, wait, planFails, pressMisses, lastPlan = -100, bestDist = int.MaxValue, bestTick;

        public AnimalTask(string who, string item, int? slot)
        {
            Name = "animal"; this.who = who; this.item = item; this.slot = slot;
            Desc = item == null ? $"摸摸 {who}" : $"对 {who} 用 {item}";
        }

        private Character Find(GameLocation loc)
        {
            bool Is(string a) => string.Equals(a, who, StringComparison.OrdinalIgnoreCase);
            Character a = loc.animals.Values.FirstOrDefault(x => Is(x.displayName) || Is(x.Name))
                ?? loc.animals.Values.FirstOrDefault(x => Is(x.type.Value) && (item != null || !x.wasPet.Value))
                ?? loc.animals.Values.FirstOrDefault(x => Is(x.type.Value));
            if (a != null) return a;
            bool pet = who is "pet" or "cat" or "dog" or "宠物" or "猫" or "狗";
            return loc.characters.FirstOrDefault(c => c is StardewValley.Characters.Pet && (pet || Is(c.Name) || Is(c.displayName)));
        }

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            Character a = Find(loc);
            if (a == null)
            {
                if (phase >= 2) return Ok(item == null ? $"摸了 {who}" : $"对 {who} 用了 {item}");
                return Fail($"这里没有 {who}（动物在农场或者畜棚 / 鸡舍里，宠物一般在农场或家里）");
            }
            if (phase == 0)
            {
                if (!Idle) return Step.Running;
                if (item != null || slot != null)
                {
                    int s = FindSlot(item, slot);
                    if (s < 0) return Fail($"背包里没有 {item}");
                    Select(s);
                }
                phase = 1;
            }
            if (phase == 1)
            {
                Point at = a.TilePoint;
                int dx = Math.Abs(P.TilePoint.X - at.X), dy = Math.Abs(P.TilePoint.Y - at.Y);
                if (dx + dy < bestDist) { bestDist = dx + dy; bestTick = Ticks; }
                else if (Ticks - bestTick > 600) return Fail($"一直没追上 {who}（还差 {dx + dy} 格）");
                if (dx <= 1 && dy <= 1 && dx + dy > 0)
                {
                    StopWalking();
                    if (!Idle) return Step.Running;
                    bool ok = item == null && slot == null ? PressAction(at) : PressUseTool(at);
                    if (ok || item != null || slot != null) { phase = 2; return Step.Running; }
                    if (++pressMisses > 20) return Fail($"{who} 就在旁边，但按了没反应（今天可能已经摸过）");
                }
                int since = Ticks - lastPlan;
                if (since >= 30 || (planned != at && since >= 10))
                {
                    lastPlan = Ticks;
                    var stands = Walk.StandTilesFor(loc, at);
                    if (stands.Count == 0 || !walker.Plan(stands))
                    {
                        walker.Error = null;
                        if (++planFails >= 4) return Fail($"走不到 {who} 旁边：它在 ({at.X},{at.Y})");
                        return Step.Running;
                    }
                    planFails = 0;
                    planned = at;
                }
                if (walker.Tick() == Step.Failed) walker.Error = null;
                return Step.Running;
            }
            if (++wait <= 30 || !Idle) return Step.Running;
            if (a is FarmAnimal fa && item == null) return fa.wasPet.Value ? Ok($"摸了 {fa.displayName}") : Fail($"按了 {fa.displayName} 但没摸上");
            return Ok(item == null ? $"摸了 {who}" : $"对 {who} 用了 {item}");
        }

        public override bool MenuMeansDone => phase >= 2;
        public override void Cancel() => StopWalking();
    }
}
