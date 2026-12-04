using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Microsoft.Xna.Framework;
using StardewValley;
using StardewValley.Characters;
using StardewValley.Monsters;
using StardewValley.TerrainFeatures;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Game
{
    /// <summary>
    /// ASCII map around a tile, one character per tile, for the agent to plan with.
    /// Legend is returned with the map. Row 0 of "rows" is the top (smallest y).
    /// </summary>
    internal static class MapView
    {
        public static readonly Dictionary<string, string> Legend = new()
        {
            ["@"] = "你",
            ["."] = "能走",
            [":"] = "能走，但锄不了（路面、硬地；只在农场、温室里标）",
            ["#"] = "走不了（墙、建筑、家具、悬崖）",
            ["~"] = "水",
            ["="] = "耕过的地（干）",
            ["≈"] = "耕过的地（浇过水）",
            ["c"] = "作物（没熟）",
            ["C"] = "作物（能收）",
            ["x"] = "枯死的作物",
            ["T"] = "树",
            ["t"] = "树苗 / 树桩",
            ["F"] = "果树",
            ["B"] = "灌木",
            ["s"] = "石头",
            ["w"] = "杂草 / 树枝",
            ["\""] = "草",
            ["o"] = "可捡的东西（野生作物、贝壳等）",
            ["O"] = "放置的物品 / 机器 / 箱子",
            ["!"] = "机器做好了，可以收",
            ["R"] = "大块资源（大树桩、大石头、陨石）",
            ["N"] = "村民",
            ["M"] = "怪物",
            ["A"] = "动物（也包括你的宠物、马）",
            ["D"] = "门 / 出口",
        };

        public static object Render(GameLocation loc, int? cx, int? cy, int radius)
        {
            Point center = new(cx ?? Game1.player.TilePoint.X, cy ?? Game1.player.TilePoint.Y);
            int x0 = Math.Max(0, center.X - radius), y0 = Math.Max(0, center.Y - radius);
            int x1 = Math.Min(Walk.Width(loc) - 1, center.X + radius), y1 = Math.Min(Walk.Height(loc) - 1, center.Y + radius);

            var marks = new Dictionary<Point, char>();
            void Mark(int x, int y, char ch) { if (x >= x0 && x <= x1 && y >= y0 && y <= y1) marks[new Point(x, y)] = ch; }

            foreach (var pair in loc.terrainFeatures.Pairs)
            {
                int x = (int)pair.Key.X, y = (int)pair.Key.Y;
                switch (pair.Value)
                {
                    case HoeDirt hd:
                        if (hd.crop == null) Mark(x, y, hd.state.Value == HoeDirt.watered ? '≈' : '=');
                        else if (hd.crop.dead.Value) Mark(x, y, 'x');
                        else Mark(x, y, hd.readyForHarvest() ? 'C' : 'c');
                        break;
                    case Tree tree: Mark(x, y, tree.growthStage.Value >= 5 && !tree.stump.Value ? 'T' : 't'); break;
                    case FruitTree: Mark(x, y, 'F'); break;
                    case Grass: Mark(x, y, '"'); break;
                }
            }
            foreach (var lf in loc.largeTerrainFeatures) if (lf is Bush) Mark((int)lf.Tile.X, (int)lf.Tile.Y, 'B');
            foreach (var rc in loc.resourceClumps)
                for (int dx = 0; dx < rc.width.Value; dx++) for (int dy = 0; dy < rc.height.Value; dy++) Mark((int)rc.Tile.X + dx, (int)rc.Tile.Y + dy, 'R');
            foreach (var pair in loc.objects.Pairs)
            {
                SObject o = pair.Value;
                char ch = o.IsSpawnedObject ? 'o'
                    : o.Name is "Stone" || o.Name.Contains("Stone") && !o.bigCraftable.Value ? 's'
                    : o.Name is "Weeds" or "Twig" || o.Name.Contains("Weeds") ? 'w'
                    : o.readyForHarvest.Value ? '!' : 'O';
                Mark((int)pair.Key.X, (int)pair.Key.Y, ch);
            }
            try { foreach (var e in Walk.ExitsOf(loc)) Mark(e.Tile.X, e.Tile.Y, 'D'); } catch { }
            try { foreach (var a in loc.animals.Values) Mark(a.TilePoint.X, a.TilePoint.Y, 'A'); } catch { }
            foreach (NPC n in loc.characters) Mark(n.TilePoint.X, n.TilePoint.Y, n is Monster ? 'M' : n is Pet or Horse ? 'A' : 'N');
            Mark(Game1.player.TilePoint.X, Game1.player.TilePoint.Y, '@');

            // on the farm / greenhouse, mark ground the hoe cannot dig so she does not plan fields on paths
            bool farmland = loc.IsOutdoors && loc.IsFarm || loc.IsGreenhouse;   // not the farmhouse or cabins (IsFarm is true there too)
            var rows = new List<string>();
            for (int y = y0; y <= y1; y++)
            {
                var sb = new StringBuilder();
                for (int x = x0; x <= x1; x++)
                {
                    if (marks.TryGetValue(new Point(x, y), out char ch)) sb.Append(ch);
                    else if (loc.isWaterTile(x, y)) sb.Append('~');
                    else if (!Walk.Passable(loc, x, y)) sb.Append('#');
                    else sb.Append(farmland && loc.doesTileHaveProperty(x, y, "Diggable", "Back") == null ? ':' : '.');
                }
                rows.Add(sb.ToString());
            }
            return new { ok = true, location = loc.NameOrUniqueName, x0, y0, x1, y1, player = new[] { Game1.player.TilePoint.X, Game1.player.TilePoint.Y }, rows, legend = Legend };
        }
    }
}
