using System;
using System.Collections.Concurrent;
using System.Threading.Tasks;

namespace StardewAgentBridge.Api
{
    /// <summary>
    /// Runs work on the game thread. HTTP requests arrive on thread-pool threads, but the game state
    /// may only be touched from the game loop, so they enqueue a job and wait for UpdateTicked to run it.
    /// </summary>
    internal static class MainThread
    {
        private static readonly ConcurrentQueue<(Func<object> fn, TaskCompletionSource<object> done)> Jobs = new();

        public static async Task<T> Run<T>(Func<T> fn) => (T)await Run(() => (object)fn());

        public static Task<object> Run(Func<object> fn)
        {
            var done = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
            Jobs.Enqueue((fn, done));
            return done.Task;
        }

        /// <summary>Called from the game loop every tick.</summary>
        public static void Pump(int max = 16)
        {
            for (int i = 0; i < max && Jobs.TryDequeue(out var job); i++)
            {
                try { job.done.TrySetResult(job.fn()); }
                catch (Exception e) { job.done.TrySetException(e); }
            }
        }
    }
}
