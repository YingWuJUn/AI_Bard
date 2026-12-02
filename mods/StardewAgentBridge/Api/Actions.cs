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
            ["fish"] = "x, y：对着这格水钓鱼（实验性，小游戏由模组控制鱼竿）",
            ["swing"] = "dir?：挥一下武器",
            ["craft"] = "recipe, qty?：用背包里的材料做东西",
            ["cook"] = "recipe, qty?：在有厨房的家里做菜（会用冰箱里的材料）",
            ["equip"] = "item 或 slot：戴上戒指、穿上鞋子、帽子",
            ["swap"] = "from, to：交换背包里两格",
            ["trash"] = "item 或 slot, qty?：扔掉",
            ["dialogue_next"] = "翻到下一句对话 / 关掉信 / 确认出货单和升级",
            ["dialogue_answer"] = "index：选对话框里的一个选项",
            ["menu_click"] = "target（menu.buttons 里的 i、field、name 或 label）, right?：点菜单上的按钮",
            ["menu_text"] = "text, field?：在菜单的输入框里填字",
            ["menu_close"] = "关掉现在的菜单",
            ["buy"] = "item 或 index, qty：在开着的商店买东西",
            ["sell"] = "item 或 slot, qty?：在开着的商店卖东西",
            ["chest_take"] = "index, qty?：从开着的箱子 / 冰箱拿东西",
            ["chest_put"] = "item 或 slot, qty?：放进开着的箱子 / 冰箱",
            ["open_menu"] = "tab：打开 inventory/skills/social/map/crafting/collections/journal",
            ["skip_event"] = "跳过能跳过的剧情",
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
                "interact" or "action" or "check" or "harvest" or "place" or "plant" => TileWork("interact", a, true),
                "talk" => new NpcTask("talk", Need(a.Str("npc") ?? a.Str("target"), "npc"), null, null),
                "gift" => new NpcTask("gift", Need(a.Str("npc") ?? a.Str("target"), "npc"), ItemArg(a) ?? (a.Int("slot") is null ? throw new ActionError("gift 要 item") : null), a.Int("slot")),
                "animal" or "pet" => new AnimalTask(Need(a.Str("name") ?? a.Str("target") ?? a.Str("npc"), "name"), a.Str("item"), a.Int("slot")),
                "select" => Instant("select", "换手上的东西", () => { int s = FindSlot(ItemArg(a), a.Int("slot")); if (s < 0 || !Select(s)) throw new ActionError("背包里没有这个"); return "拿起 " + ItemName(P.CurrentItem); }, true),
                "eat" => Instant("eat", "吃东西", () => Eat(ItemArg(a), a.Int("slot"))),
                "ship" => new ShipTask(ShipList(a)),
                "sleep" => new SleepTask(),
                "wait" => new WaitTask(a.Int("minutes", 30)),
                "fish" => a.Int("x") is int fx && a.Int("y") is int fy ? new FishTask(new Point(fx, fy)) : throw new ActionError("fish 要水面的 x, y"),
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
                "buy" => new MenuTask("buy", "买东西", m => MenuActions.Buy(m, ItemArg(a), a.Int("index"), a.Int("qty", 1))),
                "sell" => new MenuTask("sell", "卖东西", m => MenuActions.Sell(m, ItemArg(a), a.Int("slot"), a.Int("qty"))),
                "chest_take" or "take" => new MenuTask("chest_take", "从箱子拿", m => MenuActions.ChestTake(m, a.Int("index") ?? throw new ActionError("要 index"), a.Int("qty"))),
                "chest_put" or "put" => new MenuTask("chest_put", "放进箱子", m => MenuActions.ChestPut(m, ItemArg(a), a.Int("slot"), a.Int("qty"))),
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
            List<Point> tiles = a.Tiles();
            if (tiles.Count == 0)
            {
                // no tile: the tile the farmer is facing
                Point d = Walk.Dirs[Dir(a.Str("dir"), P.FacingDirection)];
                tiles.Add(new Point(P.TilePoint.X + d.X, P.TilePoint.Y + d.Y));
            }
            if (tiles.Count > 200) throw new ActionError("一次最多 200 格");
            return new TileWorkTask(name, tiles, ItemArg(a), a.Int("slot"), action);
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
            Select(s);
            string name = o.DisplayName;
            if (!R.TryCall(P, "eatHeldObject", out _))
            {
                P.eatObject(o);
                P.reduceActiveItemByOne();
            }
            return "吃了 " + name;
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
                default:
                    throw new ActionError($"{it.DisplayName} 不能穿戴");
            }
            P.Items[s] = null;
            return "戴上 " + it.DisplayName;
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

    /// <summary>animal: walk to a farm animal (or pet) and pet it, or use the milk pail / shears on it.</summary>
    internal class AnimalTask : AgentTask
    {
        private readonly string who, item;
        private readonly int? slot;
        private readonly Walker walker = new();
        private Point planned = new(-1, -1);
        private int phase, wait;

        public AnimalTask(string who, string item, int? slot)
        {
            Name = "animal"; this.who = who; this.item = item; this.slot = slot;
            Desc = item == null ? $"摸摸 {who}" : $"对 {who} 用 {item}";
        }

        private Character Find(GameLocation loc)
        {
            Character a = loc.animals.Values.FirstOrDefault(x => string.Equals(x.displayName, who, StringComparison.OrdinalIgnoreCase) || string.Equals(x.Name, who, StringComparison.OrdinalIgnoreCase) || string.Equals(x.type.Value, who, StringComparison.OrdinalIgnoreCase));
            return a ?? loc.characters.FirstOrDefault(c => c is StardewValley.Characters.Pet && (string.Equals(c.Name, who, StringComparison.OrdinalIgnoreCase) || string.Equals(c.displayName, who, StringComparison.OrdinalIgnoreCase)));
        }

        public override Step Tick()
        {
            GameLocation loc = P.currentLocation;
            Character a = Find(loc);
            if (a == null) return Fail($"这里没有 {who}");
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
                if (Math.Abs(P.TilePoint.X - at.X) + Math.Abs(P.TilePoint.Y - at.Y) == 1)
                {
                    StopWalking();
                    if (!Idle) return Step.Running;
                    if (item == null && slot == null) PressAction(at); else PressUseTool(at);
                    phase = 2;
                    return Step.Running;
                }
                if (planned != at || Ticks % 30 == 0)
                {
                    var stands = Walk.StandTilesFor(loc, at);
                    if (stands.Count > 0 && walker.Plan(stands)) planned = at;
                    else if (Ticks > 900) return Fail($"走不到 {who} 旁边");
                }
                walker.Tick();
                if (Ticks > 1800) return Fail($"一直没追上 {who}");
                return Step.Running;
            }
            return ++wait > 30 && Idle ? Ok(item == null ? $"摸了 {who}" : $"对 {who} 用了 {item}") : Step.Running;
        }

        public override bool MenuMeansDone => phase >= 2;
        public override void Cancel() => StopWalking();
    }
}
