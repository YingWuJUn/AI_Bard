using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using StardewAgentBridge.Api;
using StardewAgentBridge.Game;
using StardewAgentBridge.Tasks;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;

namespace StardewAgentBridge
{
    /// <summary>
    /// Stardew Agent Bridge: lets an AI agent (for example the AI Bard desktop pet) read the game and play it
    /// through a local HTTP API. The agent decides; this mod carries out whole actions (walk somewhere and water
    /// these tiles, go talk to someone, buy seeds) and can stop the clock while the agent is thinking.
    /// </summary>
    public class ModEntry : Mod
    {
        internal static ModEntry Instance;
        internal ModConfig Config;
        private Server server;
        private readonly TaskRunner runner = new();
        private string timeMode = "run";
        internal int MenuAgeTicks;
        internal bool ClockFrozen;
        private int heldInterval = -1;   // gameTimeInterval when the clock was stopped (kept, so time runs at normal pace overall)
        private int lastHudCount;

        public override void Entry(IModHelper helper)
        {
            Instance = this;
            Config = helper.ReadConfig<ModConfig>();
            timeMode = NormalizeMode(Config.TimeMode) ?? "run";

            helper.Events.GameLoop.GameLaunched += (_, _) => StartServer();
            helper.Events.GameLoop.UpdateTicking += OnUpdateTicking;
            helper.Events.GameLoop.UpdateTicked += OnUpdateTicked;
            helper.Events.GameLoop.SaveLoaded += (_, _) => { Walk.Invalidate(); Spots.Invalidate(); heldInterval = -1; EventLog.Add("save", $"读档完成：{Game1.player.Name} 的 {Game1.player.farmName.Value} 农场"); ApplyFocusOption(); };
            helper.Events.GameLoop.DayStarted += (_, _) => { Walk.Invalidate(); Spots.Invalidate(); heldInterval = -1; EventLog.Add("day", $"新的一天：{Game1.currentSeason} {Game1.dayOfMonth} 日（第 {Game1.year} 年）"); };
            helper.Events.GameLoop.DayEnding += (_, _) => { runner.CancelAll("一天结束了", dayEnding: true); EventLog.Add("day_end", "这一天结束了"); };
            helper.Events.GameLoop.ReturnedToTitle += (_, _) => { runner.CancelAll("回到标题画面"); EventLog.Add("title", "回到标题画面"); };
            helper.Events.Player.Warped += (_, e) => { if (e.IsLocalPlayer) EventLog.Add("warp", $"进入 {e.NewLocation.DisplayName}（{e.NewLocation.NameOrUniqueName}）", new Dictionary<string, object> { ["location"] = e.NewLocation.NameOrUniqueName }); };
            helper.Events.Player.LevelChanged += (_, e) => { if (e.IsLocalPlayer) EventLog.Add("level", $"{e.Skill} 升到 {e.NewLevel} 级"); };
            helper.Events.Player.InventoryChanged += (_, e) =>
            {
                if (!e.IsLocalPlayer) return;
                foreach (Item it in e.Added) EventLog.Add("item", $"得到 {it.DisplayName}×{it.Stack}");
                foreach (var it in e.QuantityChanged.Where(q => q.NewSize > q.OldSize)) EventLog.Add("item", $"得到 {it.Item.DisplayName}×{it.NewSize - it.OldSize}");
            };
            helper.Events.Display.MenuChanged += (_, e) =>
            {
                MenuAgeTicks = 0;
                if (e.NewMenu != null) EventLog.Add("menu", "打开了 " + e.NewMenu.GetType().Name, new Dictionary<string, object> { ["menu"] = e.NewMenu.GetType().Name });
            };

            helper.ConsoleCommands.Add("agent_status", "Show the Stardew Agent Bridge status.", (_, _) =>
                Monitor.Log($"API http://127.0.0.1:{Config.Port}/api  time mode {timeMode}  busy {runner.Busy}  current {runner.Current?.Desc}", LogLevel.Info));
        }

        private void StartServer()
        {
            try
            {
                server = new Server(Config.Port, Monitor, Handle);
                server.Start();
                Monitor.Log($"Agent API listening on http://127.0.0.1:{Config.Port}/api", LogLevel.Info);
            }
            catch (Exception e)
            {
                Monitor.Log($"Could not start the agent API on port {Config.Port}: {e.Message}. Change Port in config.json.", LogLevel.Error);
            }
            ApplyFocusOption();
        }

        private void ApplyFocusOption()
        {
            if (Config.KeepRunningWhenUnfocused && Game1.options != null) Game1.options.pauseWhenOutOfFocus = false;
        }

        private static string NormalizeMode(string m) => (m ?? "").ToLowerInvariant() switch { "run" => "run", "freeze" => "freeze", "auto" => "auto", _ => null };

        // ── game loop ──────────────────────────────────────────

        private void OnUpdateTicking(object sender, UpdateTickingEventArgs e)
        {
            // Clock: the game advances 10 minutes whenever gameTimeInterval passes ~7s; holding it at 0 stops the clock
            // while the world keeps running (animations, NPCs already walking).
            bool freeze = Context.IsWorldReady && (timeMode == "freeze" || (timeMode == "auto" && !runner.Busy));
            ClockFrozen = freeze;
            if (!freeze) { heldInterval = -1; return; }
            // Stop the clock by holding the 10-minute timer where it was. Resetting it to 0 would throw away the part of
            // the 10 minutes that had already passed every time an action ends, so time would run slower than normal.
            int limit = Math.Max(1000, Game1.realMilliSecondsPerGameTenMinutes - 200);
            if (heldInterval < 0) heldInterval = Math.Clamp(Game1.gameTimeInterval, 0, limit);
            Game1.gameTimeInterval = heldInterval;
        }

        private void OnUpdateTicked(object sender, UpdateTickedEventArgs e)
        {
            MenuAgeTicks++;
            MainThread.Pump();
            runner.Tick();
            if (Context.IsWorldReady)
            {
                int n = Game1.hudMessages.Count;
                if (n > lastHudCount)
                    foreach (var m in Game1.hudMessages.Skip(lastHudCount)) { string text = R.Get<string>(m, "message"); if (!string.IsNullOrEmpty(text)) EventLog.Add("hud", text); }
                lastHudCount = n;
            }
        }

        // ── HTTP routes (called on a thread-pool thread) ──────────────────────────────

        private async Task<(int, object)> Handle(string method, string path, string queryAndBody)
        {
            int nl = queryAndBody.IndexOf('\n');
            string query = nl >= 0 ? queryAndBody[..nl] : queryAndBody;
            string body = nl >= 0 ? queryAndBody[(nl + 1)..] : "";
            var q = System.Web.HttpUtility.ParseQueryString(query);

            switch ((method, path))
            {
                case ("GET", "/api/health"):
                case ("GET", "/api"):
                    return (200, new
                    {
                        ok = true,
                        mod = ModManifest.Version.ToString(),
                        game = Game1.version,
                        smapi = Constants.ApiVersion.ToString(),
                        ready = Context.IsWorldReady,
                        timeMode,
                        actions = Actions.Help,
                    });

                case ("GET", "/api/state"):
                {
                    int radius = int.TryParse(q["r"], out int r) ? Math.Clamp(r, 3, 80) : Config.StateRadius;
                    return (200, await MainThread.Run(() => State.Build(radius, timeMode, runner)));
                }

                case ("GET", "/api/map"):
                {
                    int radius = int.TryParse(q["r"], out int r) ? Math.Clamp(r, 3, 60) : 12;
                    int? cx = int.TryParse(q["x"], out int x) ? x : null, cy = int.TryParse(q["y"], out int y) ? y : null;
                    return (200, await MainThread.Run(() => Context.IsWorldReady ? (object)MapView.Render(Game1.player.currentLocation, cx, cy, radius) : new { ok = false, error = "not in game" }));
                }

                case ("GET", "/api/events"):
                    return (200, EventLog.Since(long.TryParse(q["since"], out long since) ? since : 0));

                case ("POST", "/api/time"):
                {
                    var args = new Args(JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body).RootElement.Clone());
                    string mode = NormalizeMode(args.Str("mode"));
                    if (mode == null) return (400, new { ok = false, error = "mode must be run / freeze / auto" });
                    timeMode = mode;
                    return (200, new { ok = true, timeMode });
                }

                case ("GET", "/api/options"):
                    return (200, await MainThread.Run(() => GameOptions()));

                case ("POST", "/api/options"):
                {
                    var args = new Args(JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body).RootElement.Clone());
                    return await MainThread.Run<(int, object)>(() =>
                    {
                        string lang = args.Str("language");
                        if (lang != null)
                        {
                            if (!Enum.TryParse(lang.Replace("-", "").Replace("_", "").ToLowerInvariant() is "zhcn" or "chinese" or "中文" ? "zh" : lang, true, out LocalizedContentManager.LanguageCode code) || code == LocalizedContentManager.LanguageCode.mod)
                                return (400, new { ok = false, error = "language: en / zh / ja / ko / de / fr / es / pt / ru / it / tr / hu" });
                            if (LocalizedContentManager.CurrentLanguageCode != code)
                            {
                                LocalizedContentManager.CurrentLanguageCode = code;
                                // only the title screen saves the language; do the same so it sticks after a restart
                                var prefs = new StartupPreferences();
                                prefs.loadPreferences(async: false, applyLanguage: false);
                                prefs.savePreferences(async: false, update_language_from_ingame_language: true);
                            }
                        }
                        if (Game1.options != null)
                        {
                            if (args.Bool("mute", false)) foreach (int w in new[] { Options.musicVolume, Options.soundVolume, Options.ambientVolume, Options.footstepVolume }) Game1.options.changeSliderOption(w, 0);
                            foreach (var (key, which) in new[] { ("music", Options.musicVolume), ("sound", Options.soundVolume), ("ambient", Options.ambientVolume), ("footsteps", Options.footstepVolume) })
                                if (args.Int(key) is int v) Game1.options.changeSliderOption(which, Math.Clamp(v, 0, 100));
                        }
                        return (200, GameOptions());
                    });
                }

                case ("POST", "/api/stop"):
                    await MainThread.Run(() => { runner.CancelAll("被叫停"); Control.StopWalking(); return null; });
                    return (200, new { ok = true });

                case ("POST", "/api/act"):
                    return await Act(body);

                default:
                    return (404, new { ok = false, error = $"no route {method} {path}" });
            }
        }

        /// <summary>Language and volumes (0-100). Volumes live in Game1.options and are written with the save.</summary>
        private static object GameOptions()
        {
            var o = Game1.options;
            return new
            {
                ok = true,
                language = LocalizedContentManager.CurrentLanguageCode.ToString(),
                music = o == null ? (int?)null : (int)Math.Round(o.musicVolumeLevel * 100),
                sound = o == null ? (int?)null : (int)Math.Round(o.soundVolumeLevel * 100),
                ambient = o == null ? (int?)null : (int)Math.Round(o.ambientVolumeLevel * 100),
                footsteps = o == null ? (int?)null : (int)Math.Round(o.footstepVolumeLevel * 100),
            };
        }

        private async Task<(int, object)> Act(string body)
        {
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(body) ? "{}" : body);
            JsonElement root = doc.RootElement.Clone();
            var list = new List<JsonElement>();
            if (root.ValueKind == JsonValueKind.Array) list.AddRange(root.EnumerateArray());
            else if (root.TryGetProperty("actions", out JsonElement acts) && acts.ValueKind == JsonValueKind.Array) list.AddRange(acts.EnumerateArray());
            else list.Add(root);
            if (list.Count == 0) return (400, new { ok = false, error = "no actions" });
            if (list.Count > 20) return (400, new { ok = false, error = "at most 20 actions per request" });
            bool replace = root.ValueKind == JsonValueKind.Object && new Args(root).Bool("replace", true);

            return await MainThread.Run<(int, object)>(() =>
            {
                var tasks = new List<AgentTask>();
                for (int i = 0; i < list.Count; i++)
                {
                    try { tasks.Add(Actions.Make(new Args(list[i]))); }
                    catch (ActionError e) { return (400, new { ok = false, error = $"第 {i + 1} 个动作：{e.Message}", index = i }); }
                }
                if (replace) runner.CancelAll("换了新的动作");
                var ids = tasks.Select(t => runner.Enqueue(t)).ToList();
                if (Config.LogActions) Monitor.Log("act: " + string.Join(" → ", tasks.Select(t => t.Desc)), LogLevel.Debug);
                return (200, new { ok = true, ids, queued = tasks.Select(t => t.Desc).ToList() });
            });
        }
    }
}
