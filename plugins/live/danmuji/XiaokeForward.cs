// 弹幕姬（B站弹幕姬 bililive_dm）的外挂程式：把收到的弹幕、礼物、SC、上舰转发给桌宠的「直播」插件。
// 只做一件事：POST 到直播控制台给的地址（只允许本机 127.0.0.1 / localhost）。不发弹幕、不改弹幕姬的任何设置。
// 地址写在「我的文档\弹幕姬\Plugins\XiaokeForward.txt」第一行；在外挂程式页点「管理」会打开这个文件。填了地址，弹幕姬一打开就自动开始转发。
// 编译见同目录 build.bat（用 Windows 自带的 .NET Framework csc，C# 5 语法）。
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using BilibiliDM_PluginFramework;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace XiaokeForward
{
    public class Main : DMPlugin
    {
        private readonly Queue<string> queue = new Queue<string>();
        private readonly object gate = new object();
        private readonly AutoResetEvent signal = new AutoResetEvent(false);
        private Thread worker;
        private volatile bool running;
        private string url = "";
        private DateTime urlRead = DateTime.MinValue;
        private int failures;

        public Main()
        {
            PluginName = "小克直播转发";
            PluginAuth = "影舞君";
            PluginCont = "github.com/YingWuJUn/Fantastic_Journey";
            PluginVer = "0.1.0";
            PluginDesc = "把弹幕、礼物、SC、上舰转发给桌宠的「直播」插件（只发到本机）";
            ReceivedDanmaku += OnDanmaku;
            Connected += (s, e) => Log("连上直播间 " + e.roomid + "，开始转发");
        }

        private static string ConfigPath
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "弹幕姬", "Plugins", "XiaokeForward.txt"); }
        }

        private string Url()
        {
            if ((DateTime.Now - urlRead).TotalSeconds < 5) return url;
            urlRead = DateTime.Now;
            try
            {
                var line = File.Exists(ConfigPath) ? (File.ReadAllLines(ConfigPath, Encoding.UTF8).Length > 0 ? File.ReadAllLines(ConfigPath, Encoding.UTF8)[0].Trim() : "") : "";
                Uri u;
                if (Uri.TryCreate(line, UriKind.Absolute, out u) && u.Scheme == "http" && (u.Host == "127.0.0.1" || u.Host == "localhost")) url = line;
                else url = "";
            }
            catch { url = ""; }
            return url;
        }

        // 弹幕姬加载完插件后调用：填好地址的话就自己开始转发，不用每次去外挂程式页点「启用」
        public override void Inited()
        {
            base.Inited();
            if (Url() != "") Start();
        }

        public override void Admin()
        {
            base.Admin();
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath));
                if (!File.Exists(ConfigPath)) File.WriteAllText(ConfigPath, "（把桌宠直播控制台「设置 → 弹幕姬 / OBS 插件转发」里的 POST 地址贴在这一行）\r\n", new UTF8Encoding(false));
                System.Diagnostics.Process.Start("notepad.exe", "\"" + ConfigPath + "\"");
            }
            catch (Exception ex) { Log("打不开设置文件：" + ex.Message); }
        }

        public override void Start()
        {
            base.Start();
            if (Url() == "") { Log("还没填转发地址：点「管理」，把直播控制台里的 POST 地址贴进去"); }
            running = true;
            if (worker == null || !worker.IsAlive)
            {
                worker = new Thread(Loop) { IsBackground = true, Name = "XiaokeForward" };
                worker.Start();
            }
            Log("开始转发" + (url != "" ? "到 " + url : ""));
        }

        public override void Stop()
        {
            base.Stop();
            running = false;
            signal.Set();
            Log("停止转发");
        }

        private static string Str(JToken t, string path)
        {
            if (t == null) return null;
            var v = t.SelectToken(path);
            return v == null ? null : v.ToString();
        }

        private void OnDanmaku(object sender, ReceivedDanmakuArgs e)
        {
            if (!Status || e == null || e.Danmaku == null) return;
            var d = e.Danmaku;
            JObject o = null;
            var user = new JObject();
            user["id"] = d.UserID_str ?? d.UserID_long.ToString();
            user["name"] = d.UserName ?? "";
            user["guard"] = d.UserGuardLevel;
            JToken raw = null;
            try { raw = d.RawDataJToken; } catch { }
            switch (d.MsgType)
            {
                case MsgTypeEnum.Comment:
                    o = new JObject(); o["kind"] = "dm"; o["text"] = d.CommentText ?? "";
                    break;
                case MsgTypeEnum.SuperChat:
                    o = new JObject(); o["kind"] = "sc"; o["text"] = d.CommentText ?? ""; o["yuan"] = d.Price;
                    break;
                case MsgTypeEnum.GiftSend:
                {
                    o = new JObject(); o["kind"] = "gift"; o["gift"] = d.GiftName ?? "礼物"; o["num"] = d.GiftCount;
                    // 网页版：coin_type gold 是付费，price 是金瓜子（1000 = 1 元）；开放平台：paid、price（1000 = 1 元）
                    var coin = Str(raw, "data.coin_type");
                    var paidOp = Str(raw, "data.paid");
                    bool paid = coin != null ? coin == "gold" : (paidOp != null && paidOp.ToLower() == "true");
                    decimal price = 0; decimal.TryParse(Str(raw, "data.price") ?? "0", out price);
                    o["paid"] = paid; o["yuan"] = paid ? price * d.GiftCount / 1000m : 0m;
                    break;
                }
                case MsgTypeEnum.GuardBuy:
                    o = new JObject(); o["kind"] = "guard"; o["gift"] = d.GiftName ?? "舰长"; o["num"] = d.GiftCount;
                    break;
                case MsgTypeEnum.Interact:
                    if (d.InteractType == InteractTypeEnum.Enter) { o = new JObject(); o["kind"] = "enter"; }
                    else if (d.InteractType == InteractTypeEnum.Like) { o = new JObject(); o["kind"] = "like"; o["num"] = 1; }
                    break;
                case MsgTypeEnum.LiveStart:
                    o = new JObject(); o["kind"] = "live"; o["on"] = true; break;
                case MsgTypeEnum.LiveEnd:
                    o = new JObject(); o["kind"] = "live"; o["on"] = false; break;
            }
            if (o == null) return;
            o["user"] = user;
            o["id"] = Str(raw, "data.msg_id") ?? "";
            lock (gate)
            {
                queue.Enqueue(o.ToString(Formatting.None));
                while (queue.Count > 200) queue.Dequeue();   // 桌宠没开时别越攒越多
            }
            signal.Set();
        }

        private void Loop()
        {
            while (true)
            {
                signal.WaitOne(2000);
                if (!running) { lock (gate) queue.Clear(); continue; }
                var target = Url();
                if (target == "") continue;
                List<string> batch = new List<string>();
                lock (gate) { while (queue.Count > 0 && batch.Count < 50) batch.Add(queue.Dequeue()); }
                if (batch.Count == 0) continue;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(target);
                    req.Method = "POST"; req.ContentType = "application/json; charset=utf-8"; req.Timeout = 5000; req.Proxy = null;
                    var body = Encoding.UTF8.GetBytes("[" + string.Join(",", batch.ToArray()) + "]");
                    req.ContentLength = body.Length;
                    using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                    using (var r = (HttpWebResponse)req.GetResponse()) { }
                    if (failures > 0) Log("又连上桌宠了");
                    failures = 0;
                }
                catch (Exception ex)
                {
                    failures++;
                    if (failures == 1 || failures % 30 == 0) Log("转发失败（桌宠开着吗？直播控制台点了「开始」吗？）：" + ex.Message);
                }
            }
        }
    }
}
