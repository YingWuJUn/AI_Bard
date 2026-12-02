using System.Collections.Generic;
using System.Linq;
using StardewValley;

namespace StardewAgentBridge.Tasks
{
    internal enum Step { Running, Done, Failed }

    /// <summary>
    /// One action from /api/act. Tick() is called once per game tick on the game thread until it returns Done or Failed.
    /// Long actions (walking, watering many tiles) are state machines over several ticks.
    /// </summary>
    internal abstract class AgentTask
    {
        public string Name;           // action name as sent by the client
        public string Desc;           // short human-readable description
        public string Message = "";   // result or failure reason
        public string Status = "queued";
        public long Id;
        public int Ticks;             // ticks since start
        public readonly List<string> Notes = new();   // info pop-ups closed along the way ("You found a Geode!")

        /// <summary>
        /// World tasks stop when a menu, dialogue or cutscene pops up (the client decides what to do with it).
        /// Menu tasks (answer dialogue, buy...) set this to true.
        /// </summary>
        public virtual bool AllowMenus => false;

        /// <summary>Some tasks open a menu on purpose (talk, open shop); for them a new menu means success.</summary>
        public virtual bool MenuMeansDone => false;

        /// <summary>
        /// Non-null when a menu opening right now means the task failed (a locked door answers with a message box):
        /// the task fails with this reason plus the message, instead of being reported as "interrupted".
        /// </summary>
        public virtual string MenuFailure => null;

        /// <summary>The task keeps running when the day ends (new game: creating the save ends "day 0").</summary>
        public virtual bool KeepOnDayEnd => false;

        public abstract Step Tick();

        public virtual void Cancel() { }

        protected Step Fail(string why) { Message = why; return Step.Failed; }
        protected Step Ok(string what) { Message = what; return Step.Done; }
    }

    /// <summary>Runs queued tasks one after another and remembers recent results.</summary>
    internal class TaskRunner
    {
        private readonly Queue<AgentTask> queue = new();
        private readonly List<object> history = new();
        private long nextId = 1;
        private int blockedTicks, staleDialogue, warpWait;
        public AgentTask Current { get; private set; }
        public bool Busy => Current != null || queue.Count > 0;
        public int Pending => queue.Count;

        public long Enqueue(AgentTask t)
        {
            t.Id = nextId++;
            queue.Enqueue(t);
            return t.Id;
        }

        public void CancelAll(string why, bool dayEnding = false)
        {
            if (Current != null && !(dayEnding && Current.KeepOnDayEnd)) { Current.Cancel(); Finish(Current, "cancelled", why); Current = null; }
            while (queue.Count > 0) Finish(queue.Dequeue(), "cancelled", why);
        }

        public void Tick()
        {
            if (Current == null)
            {
                if (queue.Count == 0) return;
                Current = queue.Dequeue();
                Current.Status = "running";
                blockedTicks = 0;
            }

            AgentTask t = Current;
            // a dialogue box closed from code can leave the "dialogue up" flag behind with nothing on screen
            if (Game1.dialogueUp && Game1.activeClickableMenu == null && !Game1.eventUp && ++staleDialogue > 30) { Game1.dialogueUp = false; staleDialogue = 0; }
            else if (!Game1.dialogueUp) staleDialogue = 0;
            if (!t.AllowMenus && Blocked)
            {
                // a menu, dialogue or event appeared in the middle of the action
                if (t.MenuMeansDone && (Game1.activeClickableMenu != null || Game1.dialogueUp)) { Finish(t, "done", t.Message == "" ? "打开了：" + MenuName() + QuestionText() : t.Message); Current = null; return; }
                if (t.MenuFailure is string why)
                {
                    t.Cancel();
                    string text = Game1.activeClickableMenu is StardewValley.Menus.DialogueBox db ? db.getCurrentString() : MenuName();
                    Finish(t, "failed", $"{why}：{text}");
                    Current = null;
                    CancelAll("前一个动作没做成");
                    return;
                }
                // a plain info pop-up (no speaker, no choices, e.g. "You found a Geode!"): show it briefly, note it, go on
                if (Game1.activeClickableMenu is StardewValley.Menus.DialogueBox info && !info.isQuestion && info.characterDialogue == null && !Game1.eventUp)
                {
                    if (++blockedTicks < 45) return;
                    string text = info.getCurrentString();
                    if (!string.IsNullOrWhiteSpace(text) && !t.Notes.Contains(text)) t.Notes.Add(text);
                    info.exitThisMenu(false);
                    Game1.dialogueUp = false;
                    Game1.player.CanMove = true;
                    blockedTicks = 0;
                    return;
                }
                if (++blockedTicks > 90)   // ~1.5s: give control back to the client
                {
                    t.Cancel();
                    Finish(t, "interrupted", "被打断了：" + MenuName());
                    Current = null;
                    CancelAll("前一个动作被打断");
                }
                return;
            }
            blockedTicks = 0;

            // the previous action may have started a warp (leaving the mine, a door): wait until the new map is in place,
            // or the next action plans its route from the old map ("no way from UndergroundMine6 to FarmHouse")
            if (t.Ticks == 0 && (Game1.isWarping || Game1.locationRequest != null || Game1.globalFade) && ++warpWait < 600) return;
            warpWait = 0;

            Step r;
            try { t.Ticks++; r = t.Tick(); }
            catch (System.Exception e) { r = Step.Failed; t.Message = "出错：" + e.GetBaseException().Message; ModEntry.Instance?.Monitor.Log(e.ToString(), StardewModdingAPI.LogLevel.Trace); }
            if (r == Step.Running) return;
            Finish(t, r == Step.Done ? "done" : "failed", t.Message);
            Current = null;
            if (r == Step.Failed) CancelAll("前一个动作没做成");
        }

        /// <summary>A menu, dialogue box or cutscene (not a festival) is in the way.</summary>
        public static bool Blocked => Game1.activeClickableMenu != null || Game1.dialogueUp || (Game1.eventUp && Game1.CurrentEvent != null && !Game1.isFestival());

        /// <summary>For a question box: the question and its numbered answers (for dialogue_answer).</summary>
        private static string QuestionText()
        {
            if (Game1.activeClickableMenu is not StardewValley.Menus.DialogueBox db || !db.isQuestion || db.responses == null) return "";
            string q = db.getCurrentString();
            return $"（{(string.IsNullOrWhiteSpace(q) ? "要选一个" : q)}：{string.Join(" / ", db.responses.Select((r, i) => $"{i} {r.responseText}"))}，用 dialogue_answer index 选）";
        }

        private static string MenuName()
        {
            if (Game1.CurrentEvent != null && Game1.eventUp) return "剧情事件";
            if (Game1.activeClickableMenu != null) return Game1.activeClickableMenu.GetType().Name;
            if (Game1.dialogueUp) return "对话框";
            return "游戏状态（玩家暂时不能动）";
        }

        private void Finish(AgentTask t, string status, string message)
        {
            t.Status = status;
            t.Message = (message ?? "") + (t.Notes.Count > 0 ? $"（途中弹出：{string.Join(" / ", t.Notes)}）" : "");
            var rec = new Dictionary<string, object> { ["id"] = t.Id, ["action"] = t.Name, ["desc"] = t.Desc, ["status"] = status, ["message"] = t.Message, ["time"] = Game1.timeOfDay };
            history.Add(rec);
            if (history.Count > 30) history.RemoveAt(0);
            Game.EventLog.Add("action", $"{t.Desc}：{(status == "done" ? "完成" : status == "failed" ? "没做成" : status == "interrupted" ? "被打断" : "取消")}{(string.IsNullOrEmpty(t.Message) ? "" : "（" + t.Message + "）")}", new Dictionary<string, object> { ["action"] = t.Name, ["status"] = status, ["actionId"] = t.Id });
            if (ModEntry.Instance?.Config.LogActions == true) ModEntry.Instance.Monitor.Log($"[{status}] {t.Desc} {t.Message}", StardewModdingAPI.LogLevel.Debug);
        }

        public object View() => new Dictionary<string, object>
        {
            ["busy"] = Busy,
            ["current"] = Current == null ? null : new Dictionary<string, object> { ["id"] = Current.Id, ["action"] = Current.Name, ["desc"] = Current.Desc, ["message"] = Current.Message },
            ["queued"] = queue.Select(q => q.Desc).ToList(),
            ["recent"] = history.TakeLast(8).ToList(),
            ["lastId"] = nextId - 1,
        };
    }
}
