// The playthrough bridge's tune command (docs/TUNING.md): { "cmd": "tune" } lists the game's knobs with their values, and
// { "cmd": "tune", "set": { "camera.fov": 40 } } moves some first. A knob that is not there or a value out of its range is
// answered by name and nothing else is held back. The harness sends it for the person at the sliders, never a player.
using System.Collections.Generic;

namespace Studio.Game
{
    public sealed partial class StudioBridge
    {
        void Tune(Dictionary<string, object> req, Reply r)
        {
            var knobs = new List<StudioKnob>(tunables.Knobs());
            var refused = new List<string>();
            if (req.TryGetValue("set", out var v) && v is Dictionary<string, object> set)
                foreach (var want in set)
                {
                    var knob = knobs.Find(k => k.Id == want.Key);
                    var why = knob == null ? $"no knob {want.Key}" : want.Value is double d ? knob.Move(d) : $"{want.Key} needs a number";
                    if (why != "") refused.Add(why);
                }
            r.W.Name("knobs").BeginArray();
            foreach (var k in knobs)
                r.W.BeginObject().Field("id", k.Id).Field("label", k.Label).Field("value", k.Get()).Field("min", k.Min).Field("max", k.Max)
                    .Field("step", k.Step).Field("default", k.Default).Field("atStart", k.AtStart).EndObject();
            r.W.EndArray();
            r.W.Name("refused").BeginArray();
            foreach (var why in refused) r.W.Value(why);
            r.W.EndArray();
        }
    }
}
