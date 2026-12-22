// The playthrough bridge's world commands (docs/WORLD.md): nav writes the scene's walk map for the harness's walkable
// gate (StudioNavExport.cs; the harness sends it itself at a run's start, never a player), and preset puts the scene
// into a mood and a camera the harness sends as data (StudioPresets.cs), answering what it applied and what it could not.
using System.Collections.Generic;
using UnityEngine.SceneManagement;

namespace Studio.Game
{
    public sealed partial class StudioBridge
    {
        void Nav(Dictionary<string, object> req, Reply r)
        {
            var file = InBox(Str(req, "file") ?? "nav.json");
            var level = SceneManager.GetActiveScene().name;
            var error = StudioNavExport.Write(file, level);
            if (error != null) { r.Fail(error); return; }
            r.W.Field("file", file).Field("level", level);
        }

        void Preset(Dictionary<string, object> req, Reply r)
        {
            var applied = new List<string>();
            var skipped = new List<string>();
            bool any = false;
            if (req.TryGetValue("moodData", out var m) && m is Dictionary<string, object> mood) { any = true; StudioPresets.ApplyMood(mood, applied, skipped); }
            if (req.TryGetValue("cameraData", out var c) && c is Dictionary<string, object> cam) { any = true; StudioPresets.ApplyCamera(cam, applied, skipped); }
            if (!any) { r.Fail("preset needs moodData or cameraData"); return; }
            r.W.Name("applied").BeginArray();
            foreach (var a in applied) r.W.Value(a);
            r.W.EndArray();
            r.W.Name("skipped").BeginArray();
            foreach (var s in skipped) r.W.Value(s);
            r.W.EndArray();
        }
    }
}
