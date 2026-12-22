// A number of the running game that a slider may move (docs/TUNING.md). The game lists its knobs (IStudioTunables), the
// bridge's tune command reads and moves them, and the harness writes the values that were kept into
// Assets/Game/Resources/StudioTuning.json, which the game reads when it starts.
using System;
using System.Collections.Generic;

namespace Studio.Game
{
    public sealed class StudioKnob
    {
        /// <summary>The name in StudioTuning.json: "sim.SpawnCost", "camera.fov".</summary>
        public string Id;
        public string Label;
        public double Min, Max, Step, Default;
        /// <summary>It only counts when a new game starts.</summary>
        public bool AtStart;
        public Func<double> Get;
        public Action<double> Set;

        /// <summary>Moves it, on its step and in its range; "" or why not.</summary>
        public string Move(double value)
        {
            if (double.IsNaN(value) || value < Min || value > Max) return $"{Id} goes from {Min} to {Max}, not {value}";
            Set(Step > 0 ? Math.Min(Max, Min + Math.Round((value - Min) / Step) * Step) : value);
            return "";
        }
    }

    /// <summary>A game with numbers to tune. The list is asked for again with every tune request.</summary>
    public interface IStudioTunables
    {
        IEnumerable<StudioKnob> Knobs();
    }
}
