using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Objects;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Game
{
    /// <summary>Reads the open menu (dialogue, shop, chest, letter, level up, title...) and lists its clickable parts.</summary>
    internal static class Menus
    {
        /// <summary>The menu that receives input: the title screen's sub menu, or the deepest child menu.</summary>
        public static IClickableMenu Active()
        {
            IClickableMenu m = Game1.activeClickableMenu;
            if (m is TitleMenu && TitleMenu.subMenu != null) m = TitleMenu.subMenu;
            for (int i = 0; i < 4 && m != null; i++)
            {
                IClickableMenu child = null;
                try { child = m.GetChildMenu(); } catch { }
                if (child == null) break;
                m = child;
            }
            return m;
        }

        public static object Describe()
        {
            IClickableMenu m = Active();
            if (m == null) return null;
            var d = new Dictionary<string, object> { ["type"] = m.GetType().Name };
            try { Fill(m, d); } catch (Exception e) { d["error"] = e.GetBaseException().Message; }
            var clickables = Clickables(m);
            // the calendar's 28 day buttons only show hover text: list just the useful one
            if (m is Billboard) clickables = clickables.Where(c => c.field == "acceptQuestButton").ToList();
            d["buttons"] = clickables.Select((c, i) => new Dictionary<string, object> { ["i"] = i, ["field"] = c.field, ["name"] = c.comp.name, ["label"] = c.comp.label, ["hover"] = Hover(c.comp) }.Where(kv => kv.Value is not null and not "").ToDictionary(kv => kv.Key, kv => kv.Value)).Take(60).ToList();
            d["age"] = ModEntry.Instance.MenuAgeTicks;
            return d;
        }

        private static string Hover(ClickableComponent c) => c is ClickableTextureComponent t ? t.hoverText : null;

        private static void Fill(IClickableMenu m, Dictionary<string, object> d)
        {
            switch (m)
            {
                case DialogueBox db:
                {
                    d["text"] = db.getCurrentString();
                    d["speaker"] = db.characterDialogue?.speaker?.displayName;
                    d["question"] = R.Get<bool>(db, "isQuestion");
                    if (R.Get(db, "responses") is IEnumerable rs)
                        d["responses"] = rs.Cast<Response>().Select((r, i) => new { index = i, key = r.responseKey, text = r.responseText }).ToList();
                    // more pages after this one (dialogue_next shows the next page instead of closing the box)
                    d["more"] = db.characterDialogue != null ? !db.characterDialogue.isOnFinalDialogue() : db.dialogues.Count > 1;
                    break;
                }
                case ShopMenu sm:
                {
                    d["shop"] = R.Get<string>(sm, "ShopId");
                    d["currency"] = sm.currency;
                    d["stock"] = sm.forSale.Select((s, i) =>
                    {
                        object info = sm.itemPriceAndStock.TryGetValue(s, out var v) ? v : null;
                        int stock = R.Get<int>(info, "Stock");
                        var e = new Dictionary<string, object> { ["index"] = i, ["name"] = s.DisplayName, ["price"] = R.Get<int>(info, "Price") };
                        if (stock != int.MaxValue) e["stock"] = stock;
                        string trade = R.Get<string>(info, "TradeItem");
                        if (!string.IsNullOrEmpty(trade)) { e["trade"] = ItemRegistry.GetDataOrErrorItem(trade).DisplayName; e["tradeCount"] = R.Get<int>(info, "TradeItemCount"); }
                        if (s is Item it && it.IsRecipe) e["recipe"] = true;
                        if (s is SObject o && o.Category == SObject.SeedsCategory) e["seed"] = true;
                        return e;
                    }).ToList();
                    var sellable = new List<object>();
                    for (int i = 0; i < Game1.player.Items.Count; i++)
                    {
                        Item it = Game1.player.Items[i];
                        if (it != null && CanSell(sm, it)) sellable.Add(new { slot = i, name = it.DisplayName, stack = it.Stack, price = SellPrice(it) });
                    }
                    d["sellable"] = sellable;
                    d["money"] = Game1.player.Money;
                    break;
                }
                case LetterViewerMenu lv:
                    d["text"] = R.Get(lv, "mailMessage") is IEnumerable<string> pages ? string.Join("\n", pages) : null;
                    if (lv.questID != null || lv.specialOrderId != null) d["acceptQuest"] = true;
                    break;
                case ItemGrabMenu ig:
                {
                    d["shippingBin"] = ig.shippingBin;
                    d["source"] = ig.context?.GetType().Name;
                    IList<Item> inv = ig.ItemsToGrabMenu?.actualInventory;
                    if (inv != null) d["items"] = inv.Select((it, i) => it == null ? null : State.ItemInfo(it, i)).Where(x => x != null).ToList();
                    d["canPut"] = ig.context is Chest;
                    break;
                }
                case LevelUpMenu lu:
                {
                    d["skill"] = R.Get<int>(lu, "currentSkill");
                    d["level"] = R.Get<int>(lu, "currentLevel");
                    d["chooseProfession"] = lu.isProfessionChooser;
                    if (lu.isProfessionChooser)
                    {
                        d["left"] = R.Get(lu, "leftProfessionDescription") is IEnumerable<string> l ? string.Join(" ", l) : null;
                        d["right"] = R.Get(lu, "rightProfessionDescription") is IEnumerable<string> r ? string.Join(" ", r) : null;
                    }
                    break;
                }
                case Billboard bb:
                {
                    if (R.Get<bool>(bb, "dailyQuestBoard"))
                    {
                        d["board"] = "help_wanted";
                        var q = Game1.questOfTheDay;
                        d["quest"] = q == null ? null : new Dictionary<string, object> { ["title"] = q.GetName(), ["text"] = q.GetDescription(), ["accepted"] = q.accepted.Value };
                        d["hint"] = q != null && !q.accepted.Value ? "menu_click acceptQuestButton 接这个任务" : "今天没有任务或已经接了";
                    }
                    else
                    {
                        d["board"] = "calendar";
                        d["season"] = Game1.currentSeason;
                        d["today"] = Game1.dayOfMonth;
                        d["days"] = bb.calendarDayData.Where(kv => kv.Value?.Events != null && kv.Value.Events.Length > 0)
                            .OrderBy(kv => kv.Key)
                            .Select(kv => new Dictionary<string, object> { ["day"] = kv.Key, ["events"] = kv.Value.Events.Select(e => e.DisplayName).Where(x => !string.IsNullOrEmpty(x)).ToList() })
                            .ToList();
                    }
                    break;
                }
                case CarpenterMenu cm:
                {
                    // Robin's (or the wizard's) build menu: list every blueprint with its cost, so she can pick one with buy
                    d["carpenter"] = cm.Builder;
                    d["onFarm"] = cm.onFarm;
                    d["money"] = Game1.player.Money;
                    d["blueprints"] = cm.Blueprints.Select(b => new Dictionary<string, object>
                    {
                        ["index"] = b.Index,
                        ["name"] = b.DisplayName,
                        ["size"] = $"{b.TilesWide}×{b.TilesHigh}",
                        ["cost"] = b.BuildCost,
                        ["materials"] = (b.BuildMaterials ?? new()).Select(x => { string id = R.Get<string>(x, "ItemId"); int n = R.Get<int>(x, "Amount"); return $"{ItemRegistry.GetDataOrErrorItem(id).DisplayName}×{n}（有 {CarpenterHave(id)}）"; }).ToList(),
                        ["days"] = b.BuildDays,
                        ["upgrade"] = b.IsUpgrade ? (b.UpgradeFrom ?? "") : null,
                        ["current"] = cm.Blueprint == b,
                    }.Where(kv => kv.Value is not null).ToDictionary(kv => kv.Key, kv => kv.Value)).ToList();
                    d["hint"] = "buy item=建筑名（或 index）直接下单：x, y 写农场上放的位置（建筑左上角那格），不写就自动找一块空地；钱和材料够才行，建好要等几天";
                    break;
                }
                case GeodeMenu gm:
                    d["hint"] = "menu_click geodeSpot 砸一颗（可写晶球名），每颗 25g，背包要留一个空格；砸完一颗等 3 秒再砸下一颗";
                    d["cracking"] = gm.geodeAnimationTimer > 0;
                    d["geodes"] = Game1.player.Items.Where(x => x != null && Utility.IsGeode(x)).Select(x => $"{x.DisplayName}×{x.Stack}").ToList();
                    break;
                case MuseumMenu mm:
                    d["donatable"] = Game1.player.Items.Where(x => x != null && mm.Museum.isItemSuitableForDonation(x)).Select(x => x.DisplayName).Distinct().ToList();
                    d["donated"] = mm.Museum.museumPieces.Length;
                    d["hint"] = "donate item 捐一件（每样只收一次）；捐完 menu_close";
                    break;
                case JunimoNoteMenu jm:
                {
                    string[] rooms = { "茶水间", "工艺室", "鱼缸", "锅炉房", "金库", "布告栏", "废弃乔家" };
                    d["room"] = jm.whichArea >= 0 && jm.whichArea < rooms.Length ? rooms[jm.whichArea] : jm.whichArea.ToString();
                    d["bundles"] = jm.bundles.Select(b => new Dictionary<string, object>
                    {
                        ["index"] = b.bundleIndex,
                        ["name"] = b.label,
                        ["done"] = b.complete,
                        ["slots"] = b.numberOfIngredientSlots,
                        ["needs"] = b.ingredients.Select(g => new Dictionary<string, object>
                        {
                            ["item"] = IngredientName(g),
                            ["qty"] = g.stack,
                            ["quality"] = g.quality,
                            ["given"] = g.completed,
                        }).ToList(),
                    }).ToList();
                    if (jm.specificBundlePage && jm.currentPageBundle != null) d["open"] = jm.currentPageBundle.label;
                    d["hint"] = jm.whichArea == 4 ? "金库交钱：点开收集包后 menu_click purchaseButton" : "donate item 把背包里的东西放进需要它的收集包；每个包放满 slots 样就完成。这里只有这间房的包，别的房间的包：menu_close 后 visit 房间名（茶水间/工艺室/鱼缸/锅炉房/金库/布告栏）";
                    break;
                }
                case MineElevatorMenu em:
                    d["levels"] = em.elevators.Select(e => e.name).ToList();
                    break;
                case GameMenu gm:
                    d["tab"] = gm.currentTab;
                    break;
                case CharacterCustomization cc:
                    d["textFields"] = TextBoxes(cc).Select(t => t.Name).ToList();
                    break;
                case ConfirmationDialog:
                    d["text"] = R.Get<string>(m, "message");
                    break;
                case NumberSelectionMenu:
                    d["text"] = R.Get<string>(m, "message");
                    d["value"] = R.Get<int>(m, "currentValue");
                    break;
                default:
                    if (m.GetType().Name == "BobberBar") d["fishing"] = true;
                    break;
            }
        }

        public static int CarpenterHave(string id)
        {
            string q = ItemRegistry.QualifyItemId(id) ?? id;
            return Game1.player.Items.Where(x => x != null && x.QualifiedItemId == q).Sum(x => x.Stack);
        }

        public static bool CanSell(ShopMenu sm, Item it)
        {
            try { return sm.inventory.highlightMethod(it); } catch { return false; }
        }

        public static int SellPrice(Item it) => it is SObject o ? o.sellToStorePrice() : it.salePrice() / 2;

        // ── clickable components, found by reflection over the menu's fields ──────────────

        public static List<(string field, ClickableComponent comp)> Clickables(IClickableMenu m)
        {
            var list = new List<(string, ClickableComponent)>();
            var seen = new HashSet<ClickableComponent>();
            for (Type t = m.GetType(); t != null && t != typeof(object); t = t.BaseType)
            {
                foreach (FieldInfo f in t.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                {
                    if (f.Name == "allClickableComponents") continue;
                    object v;
                    try { v = f.GetValue(m); } catch { continue; }
                    if (v is ClickableComponent c) { if (Visible(c) && seen.Add(c)) list.Add((f.Name, c)); }
                    else if (v is IEnumerable e && v is not string && typeof(ClickableComponent).IsAssignableFrom(ElementType(f.FieldType)))
                    {
                        int i = 0;
                        foreach (object o in e) { if (o is ClickableComponent cc && Visible(cc) && seen.Add(cc)) list.Add(($"{f.Name}[{i}]", cc)); i++; }
                    }
                }
            }
            return list;
        }

        private static bool Visible(ClickableComponent c) => c.visible && c.bounds.Width > 0 && c.bounds.Height > 0;

        private static Type ElementType(Type t)
        {
            if (t.IsArray) return t.GetElementType();
            if (t.IsGenericType) return t.GetGenericArguments().LastOrDefault() ?? typeof(object);
            return typeof(object);
        }

        public static string FieldOf(IClickableMenu m, ClickableComponent c) => Clickables(m).FirstOrDefault(x => x.comp == c).field ?? "";

        /// <summary>Find a component by list index, field name, component name or label (case-insensitive).</summary>
        public static ClickableComponent FindClickable(IClickableMenu m, string target)
        {
            var all = Clickables(m);
            if (int.TryParse(target, out int i) && i >= 0 && i < all.Count) return all[i].comp;
            string t = target.Trim().ToLowerInvariant();
            return all.FirstOrDefault(c => c.field.ToLowerInvariant() == t).comp
                ?? all.FirstOrDefault(c => (c.comp.name ?? "").ToLowerInvariant() == t).comp
                ?? all.FirstOrDefault(c => (c.comp.label ?? "").ToLowerInvariant() == t).comp
                ?? all.FirstOrDefault(c => (Hover(c.comp) ?? "").ToLowerInvariant() == t).comp
                ?? all.FirstOrDefault(c => (c.comp.name ?? "").ToLowerInvariant().Contains(t) || (c.comp.label ?? "").ToLowerInvariant().Contains(t)).comp;
        }

        public static IEnumerable<(string Name, TextBox Box)> TextBoxes(IClickableMenu m)
        {
            for (Type t = m.GetType(); t != null && t != typeof(object); t = t.BaseType)
                foreach (FieldInfo f in t.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly))
                    if (typeof(TextBox).IsAssignableFrom(f.FieldType) && f.GetValue(m) is TextBox box) yield return (f.Name, box);
        }
        private static string IngredientName(BundleIngredientDescription g)
        {
            if (g.category is int c) return c switch { -4 => "任意鱼", -5 => "任意蛋", -6 => "任意奶", -75 => "任意蔬菜", -79 => "任意水果", _ => "某类东西 " + c };
            try { return ItemRegistry.GetDataOrErrorItem(JunimoNoteMenu.GetRepresentativeItemId(g)).DisplayName; } catch { return g.id; }
        }
    }
}
