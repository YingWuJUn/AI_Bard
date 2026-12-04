using System;
using System.IO;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using StardewModdingAPI;

namespace StardewAgentBridge.Api
{
    /// <summary>
    /// Local HTTP API, bound to 127.0.0.1 only.
    ///   GET  /api/health           mod/game version, ready flags
    ///   GET  /api/state            full state (time, player, inventory, location, nearby things, menu, running action)
    ///   GET  /api/map?r=12         ASCII map around the player (or ?x=&y=&r= around a tile)
    ///   GET  /api/events?since=N   recent game events (warps, menus, HUD messages, action results)
    ///   POST /api/act              {action,...} or {actions:[...], replace?:bool}
    ///   POST /api/time             {mode:"run"|"freeze"|"auto"}
    ///   GET|POST /api/options      {language?:"zh"|"en"|..., mute?:true, music?/sound?/ambient?/footsteps?: 0-100}
    ///   POST /api/stop             cancel running and queued actions
    /// Requests carrying an Origin header are refused, so web pages in a browser cannot drive the game.
    /// </summary>
    internal class Server : IDisposable
    {
        private readonly HttpListener listener = new();
        private readonly IMonitor monitor;
        private readonly Func<string, string, string, Task<(int status, object body)>> handle;
        private CancellationTokenSource cts;

        public Server(int port, IMonitor monitor, Func<string, string, string, Task<(int, object)>> handle)
        {
            this.monitor = monitor;
            this.handle = handle;
            listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        }

        public void Start()
        {
            cts = new CancellationTokenSource();
            listener.Start();
            Task.Run(() => Loop(cts.Token));
        }

        private async Task Loop(CancellationToken token)
        {
            while (!token.IsCancellationRequested && listener.IsListening)
            {
                HttpListenerContext ctx;
                try { ctx = await listener.GetContextAsync(); }
                catch (Exception) when (token.IsCancellationRequested || !listener.IsListening) { return; }
                catch (Exception e) { monitor.Log($"HTTP accept failed: {e.Message}", LogLevel.Trace); continue; }
                _ = Task.Run(() => Serve(ctx));
            }
        }

        private async Task Serve(HttpListenerContext ctx)
        {
            int status = 200;
            object body;
            try
            {
                if (!string.IsNullOrEmpty(ctx.Request.Headers["Origin"]))
                {
                    status = 403;
                    body = new { ok = false, error = "browser requests are not allowed" };
                }
                else
                {
                    string payload = "";
                    if (ctx.Request.HasEntityBody)
                    {
                        using var reader = new StreamReader(ctx.Request.InputStream, Encoding.UTF8);
                        payload = await reader.ReadToEndAsync();
                    }
                    var task = handle(ctx.Request.HttpMethod, ctx.Request.Url.AbsolutePath.TrimEnd('/'), ctx.Request.Url.Query + "\n" + payload);
                    var finished = await Task.WhenAny(task, Task.Delay(10000));
                    if (finished != task) { status = 504; body = new { ok = false, error = "game did not respond in 10s (is it frozen or loading?)" }; }
                    else (status, body) = await task;
                }
            }
            catch (JsonException e) { status = 400; body = new { ok = false, error = "bad JSON: " + e.Message }; }
            catch (Exception e) { status = 500; body = new { ok = false, error = e.GetBaseException().Message }; monitor.Log(e.ToString(), LogLevel.Trace); }

            try
            {
                byte[] bytes = Encoding.UTF8.GetBytes(JsonOut.Write(body));
                ctx.Response.StatusCode = status;
                ctx.Response.ContentType = "application/json; charset=utf-8";
                ctx.Response.ContentLength64 = bytes.Length;
                await ctx.Response.OutputStream.WriteAsync(bytes);
                ctx.Response.Close();
            }
            catch { /* client went away */ }
        }

        public void Dispose()
        {
            try { cts?.Cancel(); listener.Stop(); listener.Close(); } catch { }
        }
    }
}
