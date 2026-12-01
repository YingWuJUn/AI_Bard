namespace StardewAgentBridge
{
    /// <summary>config.json in the mod folder.</summary>
    public class ModConfig
    {
        /// <summary>Port of the local HTTP API (always bound to 127.0.0.1).</summary>
        public int Port { get; set; } = 17850;

        /// <summary>Keep the game running when its window is not focused (the agent plays while the user is in other windows).</summary>
        public bool KeepRunningWhenUnfocused { get; set; } = true;

        /// <summary>Clock mode on load: "run" (normal), "freeze" (clock stopped), "auto" (clock stopped while no action is running).</summary>
        public string TimeMode { get; set; } = "run";

        /// <summary>Tiles around the player included in /api/state lists (objects, NPCs, terrain features).</summary>
        public int StateRadius { get; set; } = 20;

        /// <summary>Write every API action to the SMAPI console.</summary>
        public bool LogActions { get; set; } = true;
    }
}
