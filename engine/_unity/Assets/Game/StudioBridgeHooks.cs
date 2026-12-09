// What a game gives the playthrough bridge (StudioBridge.cs; docs/UNITY-TRACK.md "The playthrough bridge"). The bridge
// knows no game: a game implements the interfaces it can and calls StudioBridge.Register(this) once it exists (and
// Unregister when it goes). Every interface is optional. Without IStudioClock the bridge counts its own fixed ticks;
// without IStudioStateSource the dump holds tick, clock, seed and fps only; without IStudioSaveHooks there is no save
// or load in caps; without IStudioActions there is no act. docs/UNITY-TRACK.md shows the template's.
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    /// <summary>The game's sim clock: its tick (one per fixed step), its seed and whether the sim is paused.</summary>
    public interface IStudioClock
    {
        long Tick { get; }
        long Seed { get; }
        bool Paused { get; }
    }

    /// <summary>The game's state for the dump and for red's state: fill the frame, never keep it.</summary>
    public interface IStudioStateSource
    {
        void Fill(StudioStateFrame frame);
    }

    /// <summary>Save and load a named slot. Each returns null when it worked, else what went wrong in plain words.</summary>
    public interface IStudioSaveHooks
    {
        /// <param name="file">The save file's full path, which the harness copies into the playthrough's record.</param>
        string Save(string slot, out string file);
        string Load(string slot);
        /// <summary>Load a save file by its path (-studioBridgeSave, or a save the harness kept): what Save answered for a slot.</summary>
        string LoadFile(string file);
    }

    /// <summary>Red mode's act: one named game action. Returns null when it was taken, else why not.</summary>
    public interface IStudioActions
    {
        string Act(string action);
    }

    /// <summary>The name of the modal that has stopped the clock (a popup waiting for the player), or null.</summary>
    public interface IStudioPauseSource
    {
        string PausedBy { get; }
    }

    /// <summary>One thing in the world. Pos is required; Vel, Min/Max (its bounds) and StuckFor may stay null.</summary>
    public sealed class StudioEntity
    {
        public string Id = "";
        public string Kind = "";
        public string State = "";
        public double[] Pos = new double[3];
        public double[] Vel;
        public double[] Min;
        public double[] Max;
        public int? StuckFor;
        /// <summary>What draws it: its screenRect comes from the first Renderer under it. Null gives a null screenRect.</summary>
        public GameObject View;
    }

    /// <summary>What a state source fills. Counters are the game's own HUD figures (money, when it has money).</summary>
    public sealed class StudioStateFrame
    {
        public readonly List<StudioEntity> Entities = new List<StudioEntity>();
        public readonly Dictionary<string, double> Counters = new Dictionary<string, double>();
        public readonly Dictionary<string, bool> Milestones = new Dictionary<string, bool>();
        public readonly List<string[]> Overlaps = new List<string[]>();
        public double? Money;
    }
}
