using System;
using System.Collections.Generic;
using System.Linq;
using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Input;
using StardewValley;
using StardewValley.Tools;
using SObject = StardewValley.Object;

namespace StardewAgentBridge.Game
{
    /// <summary>Low-level player control: pick an item, face a tile, press the tool / action button, step along a path.</summary>
    internal static class Control
    {
        public static Farmer P => Game1.player;

        // ── items ──────────────────────────────────────────

        /// <summary>
        /// Find an inventory slot by slot number or name. Names match the display name or internal name exactly first,
        /// then generic tool words (hoe / watering can / axe / pickaxe / scythe / sword / rod, also in Chinese), then substrings.
        /// </summary>
        public static int FindSlot(string name, int? slot = null)
        {
            var items = P.Items;
            if (slot is int s && s >= 0 && s < items.Count && items[s] != null) return s;
            if (string.IsNullOrWhiteSpace(name)) return -1;
            string n = name.Trim().ToLowerInvariant();
            for (int i = 0; i < items.Count; i++)
            {
                Item it = items[i];
                if (it == null) continue;
                if (it.DisplayName?.ToLowerInvariant() == n || it.Name?.ToLowerInvariant() == n || it.QualifiedItemId?.ToLowerInvariant() == n || it.ItemId?.ToLowerInvariant() == n) return i;
            }
            Func<Item, bool> kind = ToolKind(n);
            if (kind != null)
            {
                for (int i = 0; i < items.Count; i++) if (items[i] != null && kind(items[i])) return i;
            }
            for (int i = 0; i < items.Count; i++)
            {
                Item it = items[i];
                if (it == null) continue;
                if ((it.DisplayName ?? "").ToLowerInvariant().Contains(n) || (it.Name ?? "").ToLowerInvariant().Contains(n)) return i;
            }
            return -1;
        }

        private static Func<Item, bool> ToolKind(string n)
        {
            if (n is "hoe" or "锄头" or "锄") return i => i is Hoe;
            if (n is "watering can" or "wateringcan" or "can" or "水壶" or "洒水壶" or "喷壶") return i => i is WateringCan;
            if (n is "axe" or "斧头" or "斧") return i => i is Axe;
            if (n is "pickaxe" or "pick" or "镐子" or "镐" or "十字镐") return i => i is Pickaxe;
            if (n is "scythe" or "镰刀") return i => i is MeleeWeapon w && w.isScythe();
            if (n is "sword" or "weapon" or "剑" or "武器") return i => i is MeleeWeapon w && !w.isScythe();
            if (n is "rod" or "fishing rod" or "鱼竿" or "钓竿") return i => i is FishingRod;
            if (n is "pan" or "淘盘" or "铜盘") return i => i is Pan;
            if (n is "milk pail" or "挤奶桶" or "奶桶") return i => i is MilkPail;
            if (n is "shears" or "剪刀" or "大剪刀") return i => i is Shears;
            return null;
        }

        /// <summary>Make the slot the active item. Items outside the toolbar row are swapped into the current row first.</summary>
        public static bool Select(int slot)
        {
            if (slot < 0 || slot >= P.Items.Count || P.Items[slot] == null) return false;
            int row = P.CurrentToolIndex / 12 * 12;
            if (slot < row || slot >= row + 12)
            {
                // swap into the active toolbar row: an empty spot if there is one, otherwise the last slot of the row
                int dest = Enumerable.Range(row, 12).FirstOrDefault(i => i < P.Items.Count && P.Items[i] == null, row + 11);
                Item a = P.Items[slot];
                P.Items[slot] = P.Items[dest];
                P.Items[dest] = a;
                slot = dest;
            }
            P.CurrentToolIndex = slot;
            return true;
        }

        public static string ItemName(Item it) => it == null ? "空" : it.DisplayName ?? it.Name;

        // ── facing and buttons ──────────────────────────────────────────

        public static void Face(Point target)
        {
            int dir = Walk.DirTo(P.TilePoint, target);
            P.faceDirection(dir);
            P.FacingDirection = dir;
        }

        /// <summary>
        /// Press the "use tool" button on the faced tile. The mouse is marked invisible for this call so the game
        /// targets the faced tile, not the tile under the real cursor, and the game sees the use-tool button go down
        /// this frame (weapons and the scythe only swing on a fresh press).
        /// </summary>
        public static bool PressUseTool(Point target)
        {
            Face(target);
            P.lastClick = new Vector2(target.X * 64 + 32, target.Y * 64 + 32);
            bool mouse = Game1.wasMouseVisibleThisFrame;
            Game1.wasMouseVisibleThisFrame = false;
            try { return WithButton(false, Game1.pressUseToolButton); }
            finally { Game1.wasMouseVisibleThisFrame = mouse; }
        }

        /// <summary>Run <paramref name="fn"/> while the game sees the action (or use-tool) button pressed this frame, then put the real input back.</summary>
        public static bool WithButton(bool action, Func<bool> fn)
        {
            InputState real = Game1.input;
            KeyboardState oldKb = Game1.oldKBState;
            MouseState oldMouse = Game1.oldMouseState;
            GamePadState oldPad = Game1.oldPadState;
            Game1.input = new ButtonPressInput(real, action);
            // "just pressed" = down now and up in the previous frame
            Game1.oldKBState = new KeyboardState(oldKb.GetPressedKeys().Where(k => k != ButtonPressInput.Key(action)).ToArray());
            Game1.oldMouseState = new MouseState(oldMouse.X, oldMouse.Y, oldMouse.ScrollWheelValue, action ? oldMouse.LeftButton : ButtonState.Released, oldMouse.MiddleButton, action ? ButtonState.Released : oldMouse.RightButton, oldMouse.XButton1, oldMouse.XButton2);
            try { return fn(); }
            finally
            {
                Game1.input = real;
                Game1.oldKBState = oldKb;
                Game1.oldMouseState = oldMouse;
                Game1.oldPadState = oldPad;
            }
        }

        /// <summary>
        /// Do what the "action / check" button does on <paramref name="target"/> (talk, gift, harvest, open, plant,
        /// drop into machine...). Returns true when something reacted.
        /// Game1.pressActionButton is not used: it checks Farmer.GetGrabTile(), which is the farmer's own tile when
        /// the farmer stands exactly on a tile centre facing right, down or left, and its return value does not say
        /// whether anything happened. tryToCheckAt is the check it runs, on the tile we choose.
        /// </summary>
        public static bool PressAction(Point target)
        {
            Face(target);
            P.lastClick = new Vector2(target.X * 64 + 32, target.Y * 64 + 32);
            // Furniture (TV, ...), player chests, fish ponds and some machines only react when
            // Game1.didPlayerJustRightClick() sees the action button go down this frame; otherwise furniture gets
            // "clicked" instead (which takes things off tables).
            return WithButton(true, () => Game1.tryToCheckAt(new Vector2(target.X, target.Y), P));
        }

        /// <summary>The real input plus one button held down: the action or use-tool key binding, or the right / left mouse button if unbound.</summary>
        private sealed class ButtonPressInput : InputState
        {
            private readonly InputState real;
            private readonly bool action;
            public ButtonPressInput(InputState real, bool action) { this.real = real; this.action = action; }

            public static Keys Key(bool action) => (action ? Game1.options?.actionButton : Game1.options?.useToolButton)?.FirstOrDefault(b => b.key != Keys.None).key ?? Keys.None;

            public override KeyboardState GetKeyboardState()
            {
                var keys = real.GetKeyboardState().GetPressedKeys().ToList();
                Keys k = Key(action);
                if (k != Keys.None && !keys.Contains(k)) keys.Add(k);
                return new KeyboardState(keys.ToArray());
            }

            public override MouseState GetMouseState()
            {
                MouseState m = real.GetMouseState();
                if (Key(action) != Keys.None) return m;
                return action
                    ? new MouseState(m.X, m.Y, m.ScrollWheelValue, m.LeftButton, m.MiddleButton, ButtonState.Pressed, m.XButton1, m.XButton2)
                    : new MouseState(m.X, m.Y, m.ScrollWheelValue, ButtonState.Pressed, m.MiddleButton, m.RightButton, m.XButton1, m.XButton2);
            }

            public override GamePadState GetGamePadState() => real.GetGamePadState();
            public override void UpdateStates() => real.UpdateStates();
            public override void Update() => real.Update();
            public override void IgnoreKeys(Keys[] keys) => real.IgnoreKeys(keys);
            public override void SetMousePosition(int x, int y) => real.SetMousePosition(x, y);
        }

        /// <summary>Is the farmer free to start the next step (no tool swing, no menu, no event)?</summary>
        public static bool Idle => StardewModdingAPI.Context.IsPlayerFree && !P.UsingTool && !P.isEating && P.CanMove && !Game1.isWarping;

        // ── walking ──────────────────────────────────────────

        // FarmerSprite animation indexes (walk / run, per facing direction 0 up 1 right 2 down 3 left)
        private static readonly int[] WalkAnim = { 16, 8, 0, 24 };
        private static readonly int[] RunAnim = { 48, 40, 32, 56 };

        /// <summary>
        /// Move the farmer one frame toward the centre of <paramref name="tile"/> and play the walk animation.
        /// Movement is applied directly to the position (the path was already checked for collisions), so it keeps
        /// working while the game window is not focused. Returns true when the tile is reached.
        /// </summary>
        public static bool StepToward(Point tile)
        {
            var target = new Vector2(tile.X * 64, tile.Y * 64);
            Vector2 pos = P.Position;
            Vector2 delta = target - pos;
            float dist = delta.Length();
            float speed = 5f;
            try { speed = Math.Max(2f, P.getMovementSpeed()); } catch { }
            int dir = Math.Abs(delta.X) > Math.Abs(delta.Y) ? (delta.X > 0 ? 1 : 3) : (delta.Y > 0 ? 2 : 0);
            if (dist <= speed)
            {
                P.Position = target;
                return true;
            }
            P.Position = pos + delta / dist * speed;
            P.FacingDirection = dir;
            bool running = R.Get<bool>(P, "running");
            try { P.FarmerSprite.animate((running ? RunAnim : WalkAnim)[dir], Game1.currentGameTime); } catch { }
            return false;
        }

        public static void StopWalking()
        {
            try { P.Halt(); } catch { }
            try { P.FarmerSprite.StopAnimation(); } catch { }
        }
    }
}
