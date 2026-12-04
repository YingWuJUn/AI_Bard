using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Microsoft.Xna.Framework;
using StardewAgentBridge.Game;
using StardewValley;
using StardewValley.Menus;
using StardewValley.Buildings;
using StardewValley.Objects;
using static StardewAgentBridge.Game.Control;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Tasks
{
    /// <summary>
    /// Does something to the open menu once it has been open long enough to accept input
    /// (many menus ignore clicks for the first few hundred milliseconds).
    /// </summary>
    internal class MenuTask : AgentTask
    {
        private readonly Func<IClickableMenu, string> fn;
        private readonly bool needsMenu;
        private string result;
        private int after = -1;

        public MenuTask(string name, string desc, Func<IClickableMenu, string> fn, bool needsMenu = true) { Name = name; Desc = desc; this.fn = fn; this.needsMenu = needsMenu; }

        public override bool AllowMenus => true;

        public override Step Tick()
        {
            // after the click, give the UI ~1/3 s to react before the next action (dialogue pages animate in)
            if (after >= 0) return ++after >= 20 ? Ok(result) : Step.Running;
            IClickableMenu m = Menus.Active();
            if (m == null && needsMenu) return Ticks > 60 ? Fail("现在没有打开的菜单或对话框") : Step.Running;
            if (m != null && ModEntry.Instance.MenuAgeTicks < 30) return Step.Running;
            try { result = fn(m); after = 0; return Step.Running; }
            catch (ActionError e) { return Fail(e.Message); }
        }
    }

    internal static class MenuActions
    {
        private static Farmer P => Game1.player;

        private static void FinishTyping(DialogueBox db)
        {
            string text = db.getCurrentString() ?? "";
            R.Set(db, "characterIndexInDialogue", Math.Max(0, text.Length));
            R.Set(db, "safetyTimer", 0);
        }

        public static string Next(IClickableMenu m)
        {
            if (m is DialogueBox db)
            {
                if (R.Get<bool>(db, "isQuestion")) throw new ActionError("这是选择题，要用 dialogue_answer 选一个");
                FinishTyping(db);
                db.receiveLeftClick(0, 0, true);
                return "翻到下一句";
            }
            if (m is LetterViewerMenu lv) { lv.receiveLeftClick(0, 0, true); if (Game1.activeClickableMenu == lv && lv.readyToClose()) lv.exitThisMenu(); return "看完信了"; }
            if (m is ShippingMenu sm) { ClickComponent(sm, R.Get(sm, "okButton") as ClickableComponent); return "看完出货单"; }
            if (m is LevelUpMenu lu) return LevelUp(lu, null);
            m.receiveLeftClick(Game1.uiViewport.Width / 2, Game1.uiViewport.Height / 2, true);
            return "点了一下";
        }

        public static string Answer(IClickableMenu m, int index)
        {
            if (m is not DialogueBox db) throw new ActionError("现在不是对话框");
            var rs = (R.Get(db, "responses") as System.Collections.IEnumerable)?.Cast<Response>().ToList();
            if (rs == null || rs.Count == 0) throw new ActionError("这个对话框没有选项");
            if (index < 0 || index >= rs.Count) throw new ActionError($"选项编号 0~{rs.Count - 1}");
            FinishTyping(db);
            R.Set(db, "selectedResponse", index);
            db.receiveLeftClick(0, 0, true);
            return "选了：" + rs[index].responseText;
        }

        public static string Close(IClickableMenu m)
        {
            if (m is DialogueBox db && R.Get<bool>(db, "isQuestion")) throw new ActionError("选择题要先选一个（通常有「离开/不要」选项）");
            if (!m.readyToClose()) throw new ActionError("这个菜单现在关不掉");
            if (Game1.activeClickableMenu is TitleMenu && TitleMenu.subMenu == m) { TitleMenu.subMenu = null; return "回到标题画面"; }
            m.exitThisMenu();
            if (Game1.activeClickableMenu == m) Game1.exitActiveMenu();
            if (m is DialogueBox && Game1.activeClickableMenu == null) { Game1.dialogueUp = false; if (!Game1.eventUp) Game1.player.CanMove = true; }
            return "关掉了 " + m.GetType().Name;
        }

        public static void ClickComponent(IClickableMenu m, ClickableComponent c, bool right = false)
        {
            if (c == null) throw new ActionError("找不到要点的按钮");
            Point p = c.bounds.Center;
            if (right) m.receiveRightClick(p.X, p.Y, true);
            else m.receiveLeftClick(p.X, p.Y, true);
        }

        /// <summary>
        /// The level-up screen reads the real mouse in update() (its receiveLeftClick does nothing), so clicks are
        /// done here the way update() does them: OK, or pick the left / right profession.
        /// </summary>
        public static string LevelUp(LevelUpMenu lu, string target)
        {
            if (!lu.isProfessionChooser) { lu.okButtonClicked(); return "确认升级"; }
            string t = (target ?? "").ToLowerInvariant();
            int pick = t.Contains("left") || t == "0" || t.Contains("左") ? 0 : t.Contains("right") || t == "1" || t.Contains("右") ? 1 : -1;
            if (pick < 0) throw new ActionError("升级要选职业：menu_click leftProfession 或 rightProfession");
            var list = R.Get<List<int>>(lu, "professionsToChoose");
            if (list == null || list.Count < 2) throw new ActionError("职业还没准备好，等一下再点");
            Game1.player.professions.Add(list[pick]);
            lu.getImmediateProfessionPerk(list[pick]);
            lu.isActive = false;
            lu.informationUp = false;
            lu.isProfessionChooser = false;
            lu.RemoveLevelFromLevelList();
            return pick == 0 ? "选了左边的职业" : "选了右边的职业";
        }

        public static string Click(IClickableMenu m, string target, bool right)
        {
            if (m is LevelUpMenu lu) return LevelUp(lu, target ?? "");
            if (m is LetterViewerMenu lv && (target ?? "").ToLowerInvariant().Contains("accept"))
            {
                // the accept button only works on the letter's last page
                if (lv.questID == null && lv.specialOrderId == null) throw new ActionError("这封信没有任务可接（或已经接了）");
                lv.page = Math.Max(0, lv.mailMessage.Count - 1); lv.OnPageChange();
                lv.AcceptQuest();
                return "接下了信里的任务";
            }
            if (m is GeodeMenu gm && (Menus.FindClickable(m, target) is not ClickableComponent gc || gc == gm.geodeSpot)) return CrackGeode(gm, target);
            ClickableComponent c = Menus.FindClickable(m, target) ?? throw new ActionError($"找不到按钮「{target}」，看 menu.buttons 里的 i / field / name");
            string id = $"{c.name} {c.label} {Menus.FieldOf(m, c)}".ToLowerInvariant();
            if ((m is GameMenu && c.name == "exit") || id.Contains("exittotitle") || id.Contains("exittodesktop") || id.Contains("exit game"))
                throw new ActionError("不能退出游戏");
            ClickComponent(m, c, right);
            return $"点了 {c.name ?? c.label ?? target}";
        }

        /// <summary>Clint's geode menu only reacts to a geode held on the mouse: take one from the backpack and drop it on the anvil.</summary>
        public static string CrackGeode(GeodeMenu gm, string item)
        {
            if (gm.geodeAnimationTimer > 0) throw new ActionError("上一颗还在砸，等两三秒再点");
            if (P.Money < 25) throw new ActionError($"砸一颗要 25g，现在只有 {P.Money}g");
            int s = -1;
            string want = item ?? "";
            if (!new[] { "geodespot", "geode", "晶球", "spot" }.Contains(want.Trim().ToLowerInvariant())) { s = FindSlot(want); if (s >= 0 && !Utility.IsGeode(P.Items[s])) s = -1; }
            if (s < 0) s = P.Items.ToList().FindIndex(x => x != null && Utility.IsGeode(x));
            if (s < 0) throw new ActionError("背包里没有能砸的晶球");
            if (gm.heldItem != null) { if (!P.addItemToInventoryBool(gm.heldItem)) throw new ActionError("手上拿着东西放不回背包"); gm.heldItem = null; }
            Item geode = P.Items[s];
            gm.heldItem = geode;
            P.Items[s] = null;
            string name = geode.DisplayName;
            int money = P.Money;
            Rectangle b = gm.geodeSpot.bounds;
            gm.receiveLeftClick(b.Center.X, b.Center.Y, true);
            bool cracked = gm.geodeAnimationTimer > 0;
            if (gm.heldItem != null) { Item rest = gm.heldItem; gm.heldItem = null; if (P.Items[s] == null) P.Items[s] = rest; else if (!P.addItemToInventoryBool(rest)) Game1.createItemDebris(rest, P.getStandingPosition(), P.FacingDirection); }
            if (!cracked) throw new ActionError("没砸成（背包要留一个空格）");
            return $"砸开一颗 {name}，花了 {money - P.Money}g，约 3 秒后东西进背包";
        }

        /// <summary>Community Center: put an item from the backpack into a bundle that still needs it.</summary>
        public static string Donate(IClickableMenu m, string item, int? slot, int? bundle)
        {
            if (m is MuseumMenu mm) return DonateToMuseum(mm, item, slot);
            if (m is not JunimoNoteMenu jm) throw new ActionError("现在没开社区中心的收集包或博物馆的捐赠界面（先 visit bundle / visit museum）");
            if (jm.whichArea == 4) throw new ActionError("金库的收集包是交钱的，点开以后 menu_click purchaseButton");
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError($"背包里没有 {item ?? "第 " + slot + " 格"}");
            Item it = P.Items[s];
            Bundle b = jm.bundles.FirstOrDefault(x => !x.complete && x.depositsAllowed && (bundle == null || x.bundleIndex == bundle) && x.ingredients.Any(g => !g.completed && x.IsValidItemForThisIngredientDescription(it, g)));
            if (b == null)
            {
                var close = jm.bundles.Where(x => !x.complete && (bundle == null || x.bundleIndex == bundle)).SelectMany(x => x.ingredients.Where(g => !g.completed && x.IsValidItemForThisIngredientDescription(it, g) == false && JunimoNoteMenu.GetRepresentativeItemId(g) == it.QualifiedItemId)).ToList();
                throw new ActionError(close.Count > 0 ? $"{it.DisplayName} 数量或品质不够：要 {close[0].stack} 个、品质≥{close[0].quality}" : $"这里的收集包不收 {it.DisplayName}");
            }
            if (jm.specificBundlePage && jm.currentPageBundle != b) jm.takeDownBundleSpecificPage();
            if (!jm.specificBundlePage) R.Call(jm, "setUpBundleSpecificPage", b);
            var slots = jm.ingredientSlots;
            var target = slots.FirstOrDefault(x => x.item == null && b.canAcceptThisItem(it, x));
            if (target == null) throw new ActionError($"{it.DisplayName} 数量或品质不够这个收集包要的");
            int before = it.Stack;
            Item rest = b.tryToDepositThisItem(it, target, @"LooseSprites\JunimoNote", jm);
            P.Items[s] = rest;
            R.Call(jm, "checkIfBundleIsComplete");
            int used = before - (rest?.Stack ?? 0);
            if (used <= 0) throw new ActionError($"没放进去 {it.DisplayName}");
            int left = b.ingredients.Count(g => !g.completed);
            return $"往「{b.label}」放了 {it.DisplayName}×{used}" + (b.complete || left == 0 ? "，这个收集包完成了" : "");
        }

        /// <summary>Museum: the menu wants the item dragged onto an empty pedestal; put it on the first free one.</summary>
        private static string DonateToMuseum(MuseumMenu mm, string item, int? slot)
        {
            var museum = mm.Museum;
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError($"背包里没有 {item ?? "第 " + slot + " 格"}");
            Item it = P.Items[s];
            if (!museum.isItemSuitableForDonation(it)) throw new ActionError($"博物馆不收 {it.DisplayName}（不是文物 / 矿物，或者已经捐过了）");
            Vector2 spot = museum.getFreeDonationSpot();
            if (spot == Vector2.Zero && !museum.isTileSuitableForMuseumPiece(0, 0)) throw new ActionError("博物馆没有空位了");
            int rewards = museum.getRewardsForPlayer(P).Count;
            museum.museumPieces.Add(spot, it.ItemId);
            Game1.playSound("newArtifact");
            P.completeQuest("24");
            P.Items[s] = it.ConsumeStack(1);
            Game1.stats.checkForArchaeologyAchievements();
            bool reward = museum.getRewardsForPlayer(P).Count > rewards;
            return $"把 {it.DisplayName} 捐给了博物馆（第 {museum.museumPieces.Length} 件）" + (reward ? "，有新奖励可以领（关掉后再找冈特选领奖励）" : "");
        }

        public static string Text(IClickableMenu m, string field, string text)
        {
            var boxes = Menus.TextBoxes(m).ToList();
            if (boxes.Count == 0) throw new ActionError("这个菜单没有输入框");
            var box = field == null ? boxes[0] : boxes.FirstOrDefault(b => b.Name.Equals(field, StringComparison.OrdinalIgnoreCase));
            if (box.Box == null) throw new ActionError($"没有叫 {field} 的输入框（有：{string.Join("、", boxes.Select(b => b.Name))}）");
            box.Box.Text = text ?? "";
            return $"{box.Name} 填了「{text}」";
        }

        // ── shop ──────────────────────────────────────────

        /// <summary>
        /// Robin's build menu: pick the blueprint by name or index and put it on the farm directly
        /// (her mouse placement view is not usable from here). The game's own checks decide whether the spot is free.
        /// </summary>
        public static string Build(CarpenterMenu cm, string item, int? index, int? x, int? y)
        {
            if (cm.onFarm) throw new ActionError("现在是摆放画面，先 menu_click cancelButton 回到图纸，再 buy 建筑名");
            var bps = cm.Blueprints;
            var bp = index is int i && bps.FirstOrDefault(b => b.Index == i) is { } bi ? bi
                : bps.FirstOrDefault(b => string.Equals(b.DisplayName, item, StringComparison.OrdinalIgnoreCase) || string.Equals(b.Id, item, StringComparison.OrdinalIgnoreCase))
                  ?? bps.FirstOrDefault(b => item != null && ((b.DisplayName ?? "").Contains(item, StringComparison.OrdinalIgnoreCase) || (b.Id ?? "").Contains(item, StringComparison.OrdinalIgnoreCase)));
            if (bp == null) throw new ActionError($"图纸里没有 {item ?? "第 " + index + " 个"}（有：{string.Join("、", bps.Select(b => b.DisplayName))}）");
            if (bp.IsUpgrade) throw new ActionError($"{bp.DisplayName} 是升级现有建筑，现在还不支持");
            cm.SetNewActiveBlueprint(bp);
            if (!cm.DoesFarmerHaveEnoughResourcesToBuild())
            {
                var need = (bp.BuildMaterials ?? new()).Select(m => { string id = R.Get<string>(m, "ItemId"); return $"{ItemRegistry.GetDataOrErrorItem(id).DisplayName} {Menus.CarpenterHave(id)}/{R.Get<int>(m, "Amount")}"; });
                throw new ActionError($"钱或材料不够：{bp.DisplayName} 要 {bp.BuildCost}g（有 {P.Money}g）" + (need.Any() ? "，" + string.Join("，", need) : ""));
            }
            if (!cm.CanBuildCurrentBlueprint()) throw new ActionError($"现在建不了 {bp.DisplayName}（{cm.Builder} 可能正在忙别的工程）");
            GameLocation where = cm.TargetLocation ?? Game1.getFarm();
            // isBuildable reads the "Buildable" tile property from Game1.currentLocation (the game moves you to the farm
            // view for placement); she is standing in Robin's house, so point the current location at the farm while checking
            return AtLocation(where, () => Place(cm, bp, where, x, y));
        }

        private static T AtLocation<T>(GameLocation loc, Func<T> fn)
        {
            const BindingFlags F = BindingFlags.Public | BindingFlags.NonPublic;
            object game = typeof(Game1).GetField("game1", F | BindingFlags.Static)?.GetValue(null);
            FieldInfo fld = typeof(Game1).GetField("instanceGameLocation", F | BindingFlags.Instance);
            if (game == null || fld == null) return fn();
            object old = fld.GetValue(game);
            fld.SetValue(game, loc);
            try { return fn(); }
            finally { fld.SetValue(game, old); }
        }

        private static string Place(CarpenterMenu cm, CarpenterMenu.BlueprintEntry bp, GameLocation where, int? x, int? y)
        {
            Building built = null;
            Vector2 at = Vector2.Zero;
            if (x is int bx && y is int by)
            {
                at = new Vector2(bx, by);
                if (!where.buildStructure(bp.Id, at, P, out built, bp.MagicalConstruction, false))
                {
                    var blocked = new List<string>();
                    for (int yy = 0; yy < bp.TilesHigh; yy++)
                        for (int xx = 0; xx < bp.TilesWide; xx++)
                            if (!where.isBuildable(new Vector2(bx + xx, by + yy), false)) blocked.Add($"({bx + xx},{by + yy})");
                    throw new ActionError($"({bx},{by}) 放不下 {bp.DisplayName}（{bp.TilesWide}×{bp.TilesHigh}，从这格往右往下都要是空地：没有作物、耕过的土、树、石头、建筑）" + (blocked.Count > 0 ? $"，挡着的格子：{string.Join(" ", blocked.Take(10))}{(blocked.Count > 10 ? $" 等 {blocked.Count} 格" : "")}" : "") + "；换个位置或不写 x,y 让模组自己找");
                }
            }
            else
            {
                // nearest free area to the farmhouse door; buildStructure does the real check, so just try candidates in order
                Point door = where is Farm f ? f.GetMainFarmHouseEntry() : new Point(where.Map.Layers[0].LayerWidth / 2, where.Map.Layers[0].LayerHeight / 2);
                int w = where.Map.Layers[0].LayerWidth, h = where.Map.Layers[0].LayerHeight, tries = 0;
                var cands = new List<Vector2>();
                for (int ty = 1; ty < h - bp.TilesHigh; ty++)
                    for (int tx = 1; tx < w - bp.TilesWide; tx++)
                    {
                        bool ok = true;
                        for (int yy = 0; yy < bp.TilesHigh && ok; yy++)
                            for (int xx = 0; xx < bp.TilesWide && ok; xx++)
                                ok = where.isBuildable(new Vector2(tx + xx, ty + yy), false);
                        if (ok) cands.Add(new Vector2(tx, ty));
                    }
                foreach (var c in cands.OrderBy(c => Vector2.DistanceSquared(c + new Vector2(bp.TilesWide / 2f, bp.TilesHigh / 2f), new Vector2(door.X, door.Y + 4))))
                {
                    if (++tries > 300) break;
                    if (where.buildStructure(bp.Id, c, P, out built, bp.MagicalConstruction, false)) { at = c; break; }
                }
                if (built == null) throw new ActionError($"农场上找不到能放 {bp.DisplayName}（{bp.TilesWide}×{bp.TilesHigh}）的空地，先清出一块再来");
            }
            try { if (built.skinId.Value == null && cm.currentBuilding != null) built.skinId.Value = cm.currentBuilding.skinId.Value; } catch { }
            if (built.isUnderConstruction(false)) Game1.netWorldState.Value.MarkUnderConstruction(cm.Builder, built);
            int money = P.Money;
            cm.ConsumeResources();
            int days = built.daysOfConstructionLeft.Value;
            Game1.delayedActions.Add(new DelayedAction(1, () => { try { cm.robinConstructionMessage(); } catch { cm.exitThisMenu(); } }));
            return $"下单建 {bp.DisplayName}：放在农场 ({(int)at.X},{(int)at.Y})，{bp.TilesWide}×{bp.TilesHigh}，花了 {money - P.Money}g 和材料" + (days > 0 ? $"，{days} 天后建好" : "，已经建好");
        }

        public static string Buy(IClickableMenu m, string item, int? index, int qty)
        {
            if (m is not ShopMenu sm) throw new ActionError("现在没开商店");
            ISalable s = index is int i && i >= 0 && i < sm.forSale.Count ? sm.forSale[i]
                : sm.forSale.FirstOrDefault(x => string.Equals(x.DisplayName, item, StringComparison.OrdinalIgnoreCase) || string.Equals(x.Name, item, StringComparison.OrdinalIgnoreCase) || (x is Item xi && string.Equals(xi.QualifiedItemId, item, StringComparison.OrdinalIgnoreCase)))
                  ?? sm.forSale.FirstOrDefault(x => item != null && ((x.DisplayName ?? "").Contains(item, StringComparison.OrdinalIgnoreCase) || (x.Name ?? "").Contains(item, StringComparison.OrdinalIgnoreCase)));
            if (s == null) throw new ActionError($"店里没有 {item ?? "第 " + index + " 个"}");
            object info = sm.itemPriceAndStock.TryGetValue(s, out var v) ? v : null;
            int price = R.Get<int>(info, "Price"), stock = R.Get<int>(info, "Stock");
            qty = Math.Max(1, Math.Min(qty, stock <= 0 ? qty : stock));
            if (s.maximumStackSize() < qty) qty = Math.Max(1, s.maximumStackSize());
            if (sm.currency == 0 && price * qty > P.Money) throw new ActionError($"钱不够：{s.DisplayName} {price}g × {qty} = {price * qty}g，现在有 {P.Money}g");
            int money = P.Money;
            int before = P.Items.Where(x => x != null).Sum(x => x.Stack);
            if (!R.TryCall(sm, "tryToPurchaseItem", out _, s, null, qty, 0, 0)) throw new ActionError("这个游戏版本的商店接口对不上（tryToPurchaseItem）");
            if (R.Get(sm, "heldItem") is Item held)
            {
                if (P.addItemToInventoryBool(held)) R.Set(sm, "heldItem", null);
                else { Game1.createItemDebris(held, P.getStandingPosition(), P.FacingDirection); R.Set(sm, "heldItem", null); }
            }
            int after = P.Items.Where(x => x != null).Sum(x => x.Stack);
            if (P.Money == money && after == before && !(s is Item it2 && it2.IsRecipe)) throw new ActionError("没买成（背包满了或者不能买）");
            return $"买了 {s.DisplayName}×{qty}，花了 {money - P.Money}g，还剩 {P.Money}g";
        }

        public static string Sell(IClickableMenu m, string item, int? slot, int? qty)
        {
            if (m is not ShopMenu sm) throw new ActionError("现在没开商店");
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError($"背包里没有 {item ?? "第 " + slot + " 格"}");
            Item it = P.Items[s];
            if (!Menus.CanSell(sm, it)) throw new ActionError($"这家店不收 {it.DisplayName}");
            int n = Math.Min(qty ?? it.Stack, it.Stack);
            int unit = Menus.SellPrice(it);
            P.Money += unit * n;
            Item sold = it.getOne(); sold.Stack = n;
            try { sm.buyBackItems.Add(sold); } catch { }
            it.Stack -= n;
            if (it.Stack <= 0) P.Items[s] = null;
            Game1.playSound("purchaseClick");
            return $"卖了 {sold.DisplayName}×{n}，得 {unit * n}g，现在有 {P.Money}g";
        }

        // ── chests / fridge ──────────────────────────────────────────

        public static string ChestTake(IClickableMenu m, int? at, string item, int? qty)
        {
            if (m is not ItemGrabMenu ig) throw new ActionError("现在没开箱子");
            IList<Item> inv = ig.ItemsToGrabMenu.actualInventory;
            int index = -1;
            if (at != null)
            {
                // the game packs the list after every take, so the index means the slot as listed when the box opened
                Item want = ChestView.At(ig, at.Value);
                if (want == null) throw new ActionError(ChestView.WasTaken(ig, at.Value) ? $"第 {at} 格的东西已经拿走了" : "箱子里这一格是空的");
                index = inv.IndexOf(want);
            }
            else
            {
                var filled = Enumerable.Range(0, inv.Count).Where(i => inv[i] != null).ToList();
                if (item != null)
                    index = filled.FirstOrDefault(i => string.Equals(inv[i].Name, item, StringComparison.OrdinalIgnoreCase) || string.Equals(inv[i].DisplayName, item, StringComparison.OrdinalIgnoreCase), -1);
                if (index < 0 && item != null)
                    index = filled.FirstOrDefault(i => inv[i].Name.Contains(item, StringComparison.OrdinalIgnoreCase) || inv[i].DisplayName.Contains(item, StringComparison.OrdinalIgnoreCase), -1);
                if (index < 0 && item == null && filled.Count == 1) index = filled[0];
                if (index < 0) throw new ActionError(item != null ? $"箱子里没有 {item}" : "要 index 或 item（箱子里不止一样东西）");
            }
            if (index < 0 || index >= inv.Count || inv[index] == null) throw new ActionError("箱子里这一格是空的");
            ChestView.Sync(ig);
            Item it = inv[index];
            int n = Math.Min(qty ?? it.Stack, it.Stack);
            Item part = n < it.Stack ? it.getOne() : it;
            if (n < it.Stack) part.Stack = n;
            Item left = P.addItemToInventory(part);
            int got = n - (left?.Stack ?? 0);
            if (got <= 0) throw new ActionError("背包满了");
            if (part == it) inv[index] = left;
            else it.Stack -= got;
            if (ig.context is Chest c) c.clearNulls();
            Game1.playSound("dwop");
            // a fishing treasure / catch that did not fit: close it once it is empty, like the game does
            if (ig.context is not Chest && inv.All(i => i == null)) { ig.exitThisMenu(); return $"拿了 {it.DisplayName}×{got}，箱子空了已关上"; }
            return $"拿了 {it.DisplayName}×{got}";
        }

        public static string ChestPut(IClickableMenu m, string item, int? slot, int? qty)
        {
            if (m is not ItemGrabMenu ig || ig.context is not Chest chest) throw new ActionError("现在没开能放东西的箱子（出货用 ship）");
            int s = FindSlot(item, slot);
            if (s < 0) throw new ActionError($"背包里没有 {item ?? "第 " + slot + " 格"}");
            Item it = P.Items[s];
            int n = Math.Min(qty ?? it.Stack, it.Stack);
            Item part = n < it.Stack ? it.getOne() : it;
            if (n < it.Stack) part.Stack = n;
            Item left = chest.addItem(part);
            int put = n - (left?.Stack ?? 0);
            if (put <= 0) throw new ActionError("箱子满了");
            if (part == it) P.Items[s] = left;
            else it.Stack -= put;
            Game1.playSound("Ship");
            return $"放进去 {it.DisplayName}×{put}";
        }

        // ── title screen ──────────────────────────────────────────

        public static string LoadSave(string save)
        {
            if (StardewModdingAPI.Context.IsWorldReady) throw new ActionError("已经在游戏里了");
            var saves = Saves.List().Select(x => (string)x.GetType().GetProperty("save").GetValue(x)).ToList();
            string name = saves.FirstOrDefault(x => x.Equals(save, StringComparison.OrdinalIgnoreCase))
                ?? saves.FirstOrDefault(x => save != null && x.StartsWith(save + "_", StringComparison.OrdinalIgnoreCase))
                ?? throw new ActionError($"没有存档 {save}（有：{string.Join("、", saves)}）");
            TitleMenu.subMenu = null;
            SaveGame.Load(name);
            Game1.exitActiveMenu();
            return "读档：" + name;
        }

        public static string Skip()
        {
            Event e = Game1.CurrentEvent;
            if (e == null) throw new ActionError("现在没有剧情");
            if (!R.Get<bool>(e, "skippable")) throw new ActionError("这段剧情不能跳过");
            e.skipEvent();
            return "跳过剧情";
        }
    }

    /// <summary>new_game: on the title screen press New, fill the character form and start.</summary>
    internal class NewGameTask : AgentTask
    {
        private readonly string name, farm, favorite, gender;
        private readonly int farmType;
        private int phase, wait;
        private bool skippedIntro;

        public NewGameTask(string name, string farm, string favorite, int farmType, string gender)
        {
            Name = "new_game"; this.name = name; this.farm = farm; this.favorite = favorite; this.farmType = farmType; this.gender = gender;
            Desc = $"开新档：{name} 的 {farm} 农场";
        }

        public override bool AllowMenus => true;

        // creating the save ends "day 0", which must not cancel this task
        public override bool KeepOnDayEnd => true;

        public override Step Tick()
        {
            wait++;
            if (phase == 0)
            {
                if (StardewModdingAPI.Context.IsWorldReady) return Fail("已经在游戏里了");
                if (Game1.activeClickableMenu is not TitleMenu tm) return wait > 300 ? Fail("不在标题画面") : Step.Running;
                if (TitleMenu.subMenu is CharacterCustomization) { phase = 2; wait = 0; return Step.Running; }
                // The title screen ignores "New" until its intro (logo, camera pan) has finished: skip the intro once,
                // then wait for the buttons to be in place.
                if (!R.Get<bool>(tm, "titleInPosition"))
                {
                    if (!skippedIntro) { tm.skipToTitleButtons(); skippedIntro = true; }
                    return wait > 1200 ? Fail("标题画面一直没准备好") : Step.Running;
                }
                if (wait < 30 || tm.isTransitioningButtons || TitleMenu.subMenu != null) return wait > 1200 ? Fail("标题画面一直没准备好") : Step.Running;
                tm.performButtonAction("New");
                phase = 1; wait = 0;
                return Step.Running;
            }
            if (phase == 1)
            {
                if (TitleMenu.subMenu is CharacterCustomization) { phase = 2; wait = 0; }
                else if (wait > 1800) return Fail("等了 30 秒没出现建角色画面");
                return Step.Running;
            }
            if (phase == 2)
            {
                if (wait < 40) return Step.Running;
                var cc = (CharacterCustomization)TitleMenu.subMenu;
                Game1.player.Name = name;
                Game1.player.displayName = name;
                Game1.player.farmName.Value = farm;
                Game1.player.favoriteThing.Value = favorite;
                foreach (var (field, box) in Menus.TextBoxes(cc))
                {
                    if (field.Contains("farm", StringComparison.OrdinalIgnoreCase)) box.Text = farm;
                    else if (field.Contains("fav", StringComparison.OrdinalIgnoreCase)) box.Text = favorite;
                    else if (field.Contains("name", StringComparison.OrdinalIgnoreCase)) box.Text = name;
                }
                if (gender is "female" or "male" or "女" or "男") R.TryCall(cc, "optionButtonClick", out _, gender is "female" or "女" ? "Female" : "Male");
                Game1.whichFarm = Math.Clamp(farmType, 0, 7);
                R.Set(cc, "skipIntro", true);
                if (!R.TryCall(cc, "optionButtonClick", out _, "OK")) return Fail("点不了「确定」");
                phase = 3; wait = 0;
                return Step.Running;
            }
            if (StardewModdingAPI.Context.IsWorldReady) return Ok("新游戏开始了");
            return wait > 60 * 60 ? Fail("一分钟了还没进游戏") : Step.Running;
        }
    }
}
