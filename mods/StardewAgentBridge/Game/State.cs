using StardewValley.Constants;
using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using StardewModdingAPI;
using StardewValley;
using StardewValley.Buildings;
using StardewValley.Characters;
using StardewValley.Monsters;
using StardewValley.TerrainFeatures;
using StardewValley.Tools;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Game
{
    /// <summary>Builds the /api/state snapshot. Everything here is what the player could see or know in game.</summary>
    internal static class State
    {
        private static Farmer P => Game1.player;
        private static readonly string[] Weekdays = { "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun" };

        public static Dictionary<string, object> Build(int radius, string timeMode, Tasks.TaskRunner runner)
        {
            var s = new Dictionary<string, object>
            {
                ["ok"] = true,
                ["ready"] = Context.IsWorldReady,
                ["timeMode"] = timeMode,
                ["frozen"] = ModEntry.Instance.ClockFrozen,
                ["action"] = runner.View(),
                ["events"] = EventLog.Last,
            };
            s["menu"] = Menus.Describe();
            if (!Context.IsWorldReady)
            {
                s["screen"] = "title";
                s["saves"] = Saves.List();
                return s;
            }
            s["screen"] = Game1.eventUp && Game1.CurrentEvent != null && !Game1.isFestival() ? "event" : Game1.activeClickableMenu != null || Game1.dialogueUp ? "menu" : "world";
            s["time"] = Time();
            s["player"] = Player();
            s["inventory"] = Inventory();
            s["location"] = Location(P.currentLocation, radius);
            s["event"] = Event();
            if (SquidFest() is { } squid) s["squidFest"] = squid;
            s["hud"] = Game1.hudMessages.Select(m => R.Get<string>(m, "message")).Where(m => !string.IsNullOrEmpty(m)).TakeLast(5).ToList();
            return s;
        }

        private static string boothDay;
        private static Point? booth;

        /// <summary>SquidFest (winter 12–13, a festival on the beach with no event map): today's squid count and Willy's booth, where the rewards are claimed.</summary>
        private static Dictionary<string, object> SquidFest()
        {
            int day = Utility.GetDayOfPassiveFestival("SquidFest");
            if (day <= 0) return null;
            string key = $"{Game1.year}-{Game1.currentSeason}-{Game1.dayOfMonth}";
            if (boothDay != key && Game1.getLocationFromName("Beach") is GameLocation beach)
            {
                boothDay = key; booth = null;
                for (int x = 0; x < Walk.Width(beach) && booth == null; x++)
                    for (int y = 0; y < Walk.Height(beach); y++)
                        if (beach.doesTileHaveProperty(x, y, "Action", "Buildings") is string a && a.StartsWith("SquidFestBooth")) { booth = new Point(x, y); break; }
            }
            var d = new Dictionary<string, object>
            {
                ["day"] = day,
                ["caught"] = (int)Game1.stats.Get(StatKeys.SquidFestScore(Game1.dayOfMonth, Game1.year)),
            };
            if (booth is Point b) d["booth"] = new[] { b.X, b.Y };
            return d;
        }

        private static object Time() => new Dictionary<string, object>
        {
            ["time"] = Game1.timeOfDay,
            ["text"] = $"{Game1.timeOfDay / 100}:{Game1.timeOfDay % 100:00}",
            ["day"] = Game1.dayOfMonth,
            ["season"] = Game1.currentSeason,
            ["year"] = Game1.year,
            ["weekday"] = Weekdays[(Game1.dayOfMonth - 1) % 7],
            ["totalDays"] = Game1.Date.TotalDays,
            ["weather"] = Game1.isLightning ? "storm" : Game1.isRaining ? "rain" : Game1.isSnowing ? "snow" : Game1.isDebrisWeather ? "windy" : "sunny",
            ["isNight"] = R.TryCallStatic(typeof(Game1), "getTrulyDarkTime", out object dark, P.currentLocation) && dark is int d ? Game1.timeOfDay >= d : Game1.timeOfDay >= 2000,
        };

        private static object Player()
        {
            var p = new Dictionary<string, object>
            {
                ["name"] = P.Name,
                ["farm"] = P.farmName.Value,
                ["location"] = P.currentLocation?.NameOrUniqueName,
                ["tile"] = new[] { P.TilePoint.X, P.TilePoint.Y },
                ["facing"] = P.FacingDirection,
                ["stamina"] = (int)P.Stamina,
                ["maxStamina"] = P.MaxStamina,
                ["health"] = P.health,
                ["maxHealth"] = P.maxHealth,
                ["money"] = P.Money,
                ["activeSlot"] = P.CurrentToolIndex,
                ["active"] = P.CurrentItem?.DisplayName,
                ["canMove"] = Control.Idle,
                ["skills"] = new Dictionary<string, int> { ["farming"] = P.FarmingLevel, ["mining"] = P.MiningLevel, ["foraging"] = P.ForagingLevel, ["fishing"] = P.FishingLevel, ["combat"] = P.CombatLevel },
                ["mail"] = P.mailbox.Count,
                ["exhausted"] = P.exhausted.Value,
                ["eating"] = P.isEating,
                ["houseUpgrade"] = P.HouseUpgradeLevel,
                ["maxItems"] = P.MaxItems,
            };
            try { p["quests"] = P.questLog.Select(q => new Dictionary<string, object> { ["title"] = R.Get<string>(q, "GetName", "questTitle"), ["text"] = R.Get<string>(q, "GetDescription", "questDescription"), ["objective"] = Objective(q), ["daysLeft"] = R.Get<int>(q, "daysLeft") }).ToList(); } catch { }
            try
            {
                p["friends"] = P.friendshipData.Keys.Select(name =>
                {
                    Friendship f = P.friendshipData[name];
                    return new Dictionary<string, object> { ["name"] = name, ["display"] = Game1.getCharacterFromName(name)?.displayName ?? name, ["hearts"] = f.Points / 250, ["points"] = f.Points, ["talkedToday"] = f.TalkedToToday, ["giftsToday"] = f.GiftsToday, ["giftsThisWeek"] = f.GiftsThisWeek, ["status"] = f.Status.ToString() };
                }).ToList();
            }
            catch { }
            try { p["recipes"] = new { crafting = P.craftingRecipes.Keys.ToList(), cooking = P.cookingRecipes.Keys.ToList() }; } catch { }
            return p;
        }

        private static string Objective(object quest)
        {
            object list = R.Get(quest, "GetObjectiveDescriptions");
            if (list is IEnumerable<string> l) return string.Join("；", l);
            return R.Get<string>(quest, "currentObjective") ?? "";
        }

        /// <summary>Characters in a location; at a festival the villagers are the event's actors, not the map's.</summary>
        public static IEnumerable<NPC> People(GameLocation loc)
        {
            IEnumerable<NPC> list = loc.characters;
            if (Game1.CurrentEvent is Event ev && ev.isFestival && loc == Game1.currentLocation)
                list = list.Concat(ev.actors.Where(a => a != null && !a.IsInvisible));
            return list;
        }

        public static Dictionary<string, object> ItemInfo(Item it, int slot)
        {
            if (it == null) return null;
            var d = new Dictionary<string, object> { ["slot"] = slot, ["name"] = it.DisplayName, ["id"] = it.QualifiedItemId, ["stack"] = it.Stack, ["category"] = it.getCategoryName() };
            if (it is Tool t)
            {
                d["tool"] = t.GetType().Name;
                d["level"] = t.UpgradeLevel;
                if (t is WateringCan can) { d["water"] = can.WaterLeft; d["waterMax"] = can.waterCanMax; }
                if (t is MeleeWeapon w && w.isScythe()) d["tool"] = "Scythe";
                if (t is FishingRod rod && rod.AttachmentSlotsCount > 0)
                    d["attached"] = rod.attachments.Select(a => a == null ? "空" : a.Stack > 1 ? $"{a.DisplayName}×{a.Stack}" : a.DisplayName).ToList();
            }
            if (it is SObject o)
            {
                if (o.Quality > 0) d["quality"] = o.Quality;
                d["price"] = o.sellToStorePrice();
                if (o.Edibility != -300) { d["edible"] = true; d["energy"] = o.staminaRecoveredOnConsumption(); d["hp"] = o.healthRecoveredOnConsumption(); }
                if (o.Category == SObject.SeedsCategory) d["seed"] = true;
                if (o.bigCraftable.Value || o.isPlaceable()) d["placeable"] = true;
            }
            return d;
        }

        private static object Inventory()
        {
            var list = new List<object>();
            for (int i = 0; i < P.Items.Count; i++) if (P.Items[i] != null) list.Add(ItemInfo(P.Items[i], i));
            return list;
        }

        private static string Name(string qualifiedId)
        {
            try { return ItemRegistry.GetDataOrErrorItem(qualifiedId).DisplayName; } catch { return qualifiedId; }
        }

        private static bool Near(Vector2 t, Point c, int r) => Math.Abs(t.X - c.X) <= r && Math.Abs(t.Y - c.Y) <= r;

        public static object Location(GameLocation loc, int radius)
        {
            Point c = P.TilePoint;
            var d = new Dictionary<string, object>
            {
                ["name"] = loc.NameOrUniqueName,
                ["display"] = loc.DisplayName,
                ["outdoors"] = loc.IsOutdoors,
                ["farm"] = loc.IsFarm,
                ["size"] = new[] { Walk.Width(loc), Walk.Height(loc) },
                ["radius"] = radius,
            };
            try { d["exits"] = Walk.ExitsOf(loc).GroupBy(e => e.Target).Select(g => new { to = g.Key, kind = g.First().Kind.ToString().ToLower(), tile = new[] { g.First().Tile.X, g.First().Tile.Y } }).ToList(); } catch { }

            // crops / tilled soil: whole location (the farm can have many, the client summarises)
            var dirt = new List<object>();
            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                if (pair.Value is not HoeDirt hd) continue;
                var e = new Dictionary<string, object> { ["x"] = (int)pair.Key.X, ["y"] = (int)pair.Key.Y, ["watered"] = hd.state.Value == HoeDirt.watered };
                if (hd.fertilizer.Value != null) e["fertilizer"] = Name(hd.fertilizer.Value);
                Crop crop = hd.crop;
                if (crop != null)
                {
                    e["crop"] = Name(crop.indexOfHarvest.Value);
                    e["phase"] = crop.currentPhase.Value;
                    e["phases"] = crop.phaseDays.Count - 1;
                    e["ready"] = crop.currentPhase.Value >= crop.phaseDays.Count - 1 && (!crop.fullyGrown.Value || crop.dayOfCurrentPhase.Value <= 0) && !crop.dead.Value;
                    e["dead"] = crop.dead.Value;
                    e["needsWater"] = hd.needsWatering() && hd.state.Value != HoeDirt.watered;
                    try { e["daysLeft"] = Math.Max(0, crop.phaseDays.Take(crop.phaseDays.Count - 1).Skip(crop.currentPhase.Value).Sum() - crop.dayOfCurrentPhase.Value); } catch { }
                }
                dirt.Add(e);
            }
            d["soil"] = dirt;

            var objs = new List<object>();
            foreach (var pair in loc.objects.Pairs)
            {
                if (!Near(pair.Key, c, radius)) continue;
                SObject o = pair.Value;
                var e = new Dictionary<string, object> { ["x"] = (int)pair.Key.X, ["y"] = (int)pair.Key.Y, ["name"] = o.DisplayName, ["id"] = o.QualifiedItemId };
                if (o.bigCraftable.Value) e["big"] = true;
                if (o.IsSpawnedObject) e["forage"] = true;
                if (o.heldObject.Value != null) { e["holding"] = o.heldObject.Value.DisplayName; e["ready"] = o.readyForHarvest.Value; if (!o.readyForHarvest.Value) e["minutesLeft"] = o.MinutesUntilReady; }
                if (o is StardewValley.Objects.Chest ch && o.bigCraftable.Value) e["chest"] = ch.Items.Count(i => i != null);
                if (o is StardewValley.Objects.Chest gift && gift.giftbox.Value) { e["name"] = "Gift Box"; e["giftbox"] = true; e["contents"] = gift.Items.Where(i => i != null).Select(i => $"{i.DisplayName}×{i.Stack}").ToList(); }
                objs.Add(e);
            }
            d["objects"] = objs;

            // furniture (beds, TVs, tables...): interact with any of its tiles
            var furniture = new List<object>();
            foreach (StardewValley.Objects.Furniture f in loc.furniture)
            {
                if (!Near(f.TileLocation, c, radius)) continue;
                Rectangle box = f.GetBoundingBox();
                var e = new Dictionary<string, object> { ["x"] = box.X / 64, ["y"] = box.Y / 64, ["w"] = Math.Max(1, box.Width / 64), ["h"] = Math.Max(1, box.Height / 64), ["name"] = f.DisplayName, ["id"] = f.QualifiedItemId };
                if (f is StardewValley.Objects.BedFurniture) e["bed"] = true;
                if (f is StardewValley.Objects.TV) e["tv"] = true;
                if (f.heldObject.Value != null) e["holding"] = f.heldObject.Value.DisplayName;
                furniture.Add(e);
            }
            d["furniture"] = furniture;

            var features = new List<object>();
            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                if (pair.Value is HoeDirt || pair.Value is Flooring || !Near(pair.Key, c, radius)) continue;
                var e = new Dictionary<string, object> { ["x"] = (int)pair.Key.X, ["y"] = (int)pair.Key.Y, ["type"] = pair.Value.GetType().Name };
                if (pair.Value is Tree tree) { e["stage"] = tree.growthStage.Value; e["stump"] = tree.stump.Value; e["tapped"] = tree.tapped.Value; e["seed"] = tree.hasSeed.Value; }
                if (pair.Value is FruitTree ft) { e["fruit"] = ft.fruit.Count; e["stage"] = ft.growthStage.Value; }
                if (pair.Value is Grass) e["type"] = "Grass";
                features.Add(e);
            }
            foreach (var lf in loc.largeTerrainFeatures)
            {
                if (!Near(lf.Tile, c, radius)) continue;
                var e = new Dictionary<string, object> { ["x"] = (int)lf.Tile.X, ["y"] = (int)lf.Tile.Y, ["type"] = lf.GetType().Name };
                if (lf is Bush b) e["berries"] = b.tileSheetOffset.Value == 1;
                features.Add(e);
            }
            foreach (var rc in loc.resourceClumps)
            {
                if (!Near(rc.Tile, c, radius)) continue;
                features.Add(new Dictionary<string, object> { ["x"] = (int)rc.Tile.X, ["y"] = (int)rc.Tile.Y, ["type"] = ClumpName(rc.parentSheetIndex.Value), ["w"] = rc.width.Value, ["h"] = rc.height.Value, ["hp"] = rc.health.Value });
            }
            d["features"] = features;

            var people = new List<object>();
            foreach (NPC n in People(loc))
            {
                if (!Near(n.Tile, c, n is Monster ? 60 : radius * 2)) continue;
                var e = new Dictionary<string, object> { ["name"] = n.Name, ["display"] = n.displayName, ["x"] = n.TilePoint.X, ["y"] = n.TilePoint.Y };
                if (n is Monster m) { e["monster"] = true; e["hp"] = m.Health; e["maxHp"] = m.MaxHealth; }
                else if (n is Horse) e["horse"] = true;
                else if (n is Pet) e["pet"] = true;
                else if (P.friendshipData.TryGetValue(n.Name, out Friendship f)) { e["hearts"] = f.Points / 250; e["talkedToday"] = f.TalkedToToday; e["giftsToday"] = f.GiftsToday; }
                if (n.IsVillager && n.Birthday_Season == Game1.currentSeason && n.Birthday_Day == Game1.dayOfMonth) e["birthday"] = true;
                people.Add(e);
            }
            d["npcs"] = people;

            try
            {
                d["animals"] = loc.animals.Values.Select(a => new Dictionary<string, object> { ["name"] = a.displayName, ["type"] = a.type.Value, ["x"] = a.TilePoint.X, ["y"] = a.TilePoint.Y, ["petToday"] = a.wasPet.Value, ["produce"] = a.currentProduce.Value != null ? Name(a.currentProduce.Value) : null, ["happiness"] = a.happiness.Value }).ToList();
            }
            catch { }

            d["buildings"] = loc.buildings.Select(b => new Dictionary<string, object>
            {
                ["type"] = b.buildingType.Value,
                ["x"] = b.tileX.Value, ["y"] = b.tileY.Value, ["w"] = b.tilesWide.Value, ["h"] = b.tilesHigh.Value,
                ["inside"] = b.GetIndoorsName(),
                ["door"] = b.humanDoor.X >= 0 && b.GetIndoorsName() != null ? new[] { b.tileX.Value + b.humanDoor.X, b.tileY.Value + b.humanDoor.Y } : null,
            }).ToList();

            // items lying on the ground (dropped wood, stone...): walk over them or use pickup
            try
            {
                d["ground"] = Tasks.CollectDebrisTask.Items(loc).Where(i => Near(new Vector2(i.tile.X, i.tile.Y), c, radius))
                    .GroupBy(i => i.name).Select(g => new Dictionary<string, object> { ["name"] = g.Key, ["count"] = g.Count(), ["tiles"] = g.Select(i => new[] { i.tile.X, i.tile.Y }).Distinct().Take(8).ToList() }).ToList();
            }
            catch { }
            // named spots to use with "visit" (shop counters, calendar, help-wanted board, mailbox, mine ladders, elevator)
            d["spots"] = Spots.Describe(loc);
            if (loc is StardewValley.Locations.MineShaft ms)
            {
                d["mine"] = new Dictionary<string, object>
                {
                    ["level"] = ms.mineLevel,
                    ["lowestReached"] = StardewValley.Locations.MineShaft.lowestLevelReached,
                    ["monsters"] = loc.characters.Count(n => n is Monster),
                    ["stonesLeft"] = ms.stonesLeftOnThisLevel,
                    ["mustKillAll"] = ms.mustKillAllMonstersToAdvance(),
                };
            }
            else if (loc.Name == "Mine") d["mine"] = new Dictionary<string, object> { ["level"] = 0, ["lowestReached"] = StardewValley.Locations.MineShaft.lowestLevelReached };
            return d;
        }

        private static string ClumpName(int id) => id switch
        {
            600 => "Stump",
            602 => "Hollow Log",
            622 => "Meteorite",
            672 => "Boulder",
            752 or 754 or 756 or 758 => "Mine Rock",
            _ => "Clump " + id,
        };

        private static object Event()
        {
            Event e = Game1.CurrentEvent;
            if (e == null || !Game1.eventUp) return null;
            return new Dictionary<string, object> { ["id"] = R.Get<string>(e, "id"), ["festival"] = Game1.isFestival(), ["skippable"] = R.Get<bool>(e, "skippable") };
        }
    }

    /// <summary>Save slots for the title screen.</summary>
    internal static class Saves
    {
        public static List<object> List()
        {
            var list = new List<object>();
            try
            {
                foreach (string dir in System.IO.Directory.GetDirectories(Constants.SavesPath))
                {
                    string name = System.IO.Path.GetFileName(dir);
                    if (!System.IO.File.Exists(System.IO.Path.Combine(dir, name))) continue;
                    list.Add(new { save = name, farmer = name.Split('_')[0], modified = System.IO.File.GetLastWriteTime(System.IO.Path.Combine(dir, name)).ToString("yyyy-MM-dd HH:mm") });
                }
            }
            catch { }
            return list;
        }
    }
}
