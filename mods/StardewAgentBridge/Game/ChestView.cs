using System.Collections.Generic;
using System.Linq;
using StardewValley;
using StardewValley.Menus;

namespace StardewAgentBridge.Game
{
    /// <summary>
    /// Stable slot numbers for an open box (chest, fridge, fishing treasure). The game packs the item list after every
    /// take, so "take 0, take 1, take 2" planned from one look would skip items; here a number keeps meaning the item
    /// that was listed under it for as long as the box stays open. Items added later get new numbers at the end.
    /// </summary>
    internal static class ChestView
    {
        private static ItemGrabMenu menu;
        private static readonly List<Item> slots = new();

        /// <summary>Start a new numbering when a different box is open; append items that appeared since.</summary>
        public static void Sync(ItemGrabMenu ig)
        {
            IList<Item> live = ig.ItemsToGrabMenu?.actualInventory ?? new List<Item>();
            if (!ReferenceEquals(menu, ig)) { menu = ig; slots.Clear(); }
            foreach (Item it in live)
                if (it != null && !slots.Any(s => ReferenceEquals(s, it))) slots.Add(it);
        }

        private static bool Present(ItemGrabMenu ig, Item it) => it != null && (ig.ItemsToGrabMenu?.actualInventory?.Any(x => ReferenceEquals(x, it)) ?? false);

        /// <summary>The items still in the box with their stable numbers.</summary>
        public static List<(int index, Item item)> Listed(ItemGrabMenu ig)
        {
            Sync(ig);
            return slots.Select((it, i) => (i, it)).Where(x => Present(ig, x.it)).ToList();
        }

        /// <summary>The item listed under <paramref name="index"/>, or null when it is gone or the number is unknown.</summary>
        public static Item At(ItemGrabMenu ig, int index)
        {
            Sync(ig);
            return index >= 0 && index < slots.Count && Present(ig, slots[index]) ? slots[index] : null;
        }

        public static bool WasTaken(ItemGrabMenu ig, int index) => ReferenceEquals(menu, ig) && index >= 0 && index < slots.Count && !Present(ig, slots[index]);
    }
}
