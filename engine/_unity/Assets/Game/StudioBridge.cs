// The playthrough bridge (docs/UNITY.md "The playthrough bridge"): the harness's playtesters drive the running game
// through a file mailbox. Off unless the player or the editor is started with -studioBridge <folder>
// (-studioBridgeMode blue|red, blue by default; -studioBridgeStart <mode> is kept for the game in StartMode;
// -studioBridgeSave <file> is loaded through the game's save hooks before the first command is answered, and ping says so).
// It polls <folder>/in/*.json on the main thread, oldest first, answers <folder>/out/<id>.json (written as .tmp, then
// renamed) and deletes the request. A bad request answers { ok: false, error }; nothing throws out of Update.
// Blue mode refuses state and act here, in the game's own code. It knows no game: games give it what it reads through
// the interfaces in StudioBridgeHooks.cs. The screen commands (ui, shot, burst, press, click, key) are in
// StudioBridge.Screen.cs. Coordinates on the wire are screen pixels from the top-left corner, as in a shot.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.InputSystem;

namespace Studio.Game
{
    [DefaultExecutionOrder(10000)]
    public sealed partial class StudioBridge : MonoBehaviour
    {
        // The two lists below are the wire's (harness/playthrough-wire.json: unity, red); scripts/unity-bridge-check.mjs compares them.
        /// <summary>The wire's commands the template answers in both modes; caps drops what this run cannot do.</summary>
        public static readonly string[] Commands = { "ping", "ui", "shot", "burst", "press", "click", "key", "wait", "dump", "save", "load", "speed", "resize", "quit", "perf", "nav", "preset", "tune" };

        /// <summary>Red mode only. Blue answers them { ok: false, error: "blue mode" }.</summary>
        public static readonly string[] RedCommands = { "state", "act" };

        const float PollSeconds = 0.05f;
        const float SaveHooksWaitSeconds = 30f;
        const int MovedTicks = 60;
        const int MovedEvery = 10;

        public static StudioBridge Current { get; private set; }

        /// <summary>The -studioBridgeStart value (null when not given): how the game should start (a new game, a save...).</summary>
        public static string StartMode { get; private set; }

        static IStudioClock clock;
        static IStudioStateSource source;
        static IStudioSaveHooks saves;
        static IStudioActions actions;
        static IStudioPauseSource pauser;
        static IStudioTunables tunables;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        public static void ResetStatics()
        {
            Current = null;
            StartMode = null;
            clock = null;
            source = null;
            saves = null;
            actions = null;
            pauser = null;
            tunables = null;
        }

        string box;
        string pendingSave;
        string saveAsked;
        bool saveLoaded;
        string saveError;
        float startedAt;
        string inDir;
        string outDir;
        bool busy;
        bool quitAfter;
        float nextPoll;
        long ownTicks;
        float frameTime;
        readonly HashSet<string> handled = new HashSet<string>();

        public string Mode { get; private set; } = "blue";
        bool Red => Mode == "red";

        /// <summary>The sim tick: the game's clock when one is registered, else the bridge's own count of fixed steps.</summary>
        public static long Tick => clock != null ? clock.Tick : Current != null ? Current.ownTicks : 0;

        /// <summary>A game registers itself (any of the interfaces it implements) once it exists.</summary>
        public static void Register(object game)
        {
            if (game is IStudioClock c) clock = c;
            if (game is IStudioStateSource s) source = s;
            if (game is IStudioSaveHooks h) saves = h;
            if (game is IStudioActions a) actions = a;
            if (game is IStudioPauseSource p) pauser = p;
            if (game is IStudioTunables t) tunables = t;
        }

        public static void Unregister(object game)
        {
            if (ReferenceEquals(clock, game)) clock = null;
            if (ReferenceEquals(source, game)) source = null;
            if (ReferenceEquals(saves, game)) saves = null;
            if (ReferenceEquals(actions, game)) actions = null;
            if (ReferenceEquals(pauser, game)) pauser = null;
            if (ReferenceEquals(tunables, game)) tunables = null;
        }

        /// <summary>Reads -studioBridge, -studioBridgeMode, -studioBridgeStart and -studioBridgeSave. False with no -studioBridge or on an error.</summary>
        public static bool TryParseArgs(string[] args, out string folder, out string mode, out string start, out string save, out string error)
        {
            folder = null; mode = "blue"; start = null; save = null; error = null;
#if SHIP_BUILD // the store build (StudioReleaseBuild.cs): no flag opens the bridge, and none of its flags is in the assembly
            return false;
#else
            for (int i = 0; i < args.Length; i++)
            {
                string next = i + 1 < args.Length ? args[i + 1] : null;
                if (args[i] == "-studioBridge") folder = next;
                else if (args[i] == "-studioBridgeMode") mode = next;
                else if (args[i] == "-studioBridgeStart") start = next;
                else if (args[i] == "-studioBridgeSave") save = next;
            }
            if (folder == null) return false;
            if (folder.Length == 0 || folder.StartsWith("-")) error = "-studioBridge needs a folder";
            else if (mode != "blue" && mode != "red") error = $"-studioBridgeMode is blue or red, not {mode ?? "nothing"}";
            else if (save != null && (save.Length == 0 || save.StartsWith("-"))) error = "-studioBridgeSave needs a file";
            return error == null;
#endif
        }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            if (Current != null) return;
            if (TryParseArgs(Environment.GetCommandLineArgs(), out var folder, out var mode, out var start, out var save, out var error)) StartBridge(folder, mode, start, save);
            else if (error != null) Debug.LogError("[studio-bridge] not started: " + error);
        }

        /// <summary>Starts the bridge on a folder (what -studioBridge does; tests call it directly). Replaces a running one.
        /// A save file is loaded through the game's save hooks before the first command is answered.</summary>
        public static StudioBridge StartBridge(string folder, string mode, string startMode, string saveFile = null)
        {
            if (mode != "blue" && mode != "red") throw new ArgumentException("mode is blue or red");
            if (Current != null) Destroy(Current.gameObject);
            var go = new GameObject("StudioBridge");
            DontDestroyOnLoad(go);
            var b = go.AddComponent<StudioBridge>();
            b.Mode = mode;
            b.box = Path.GetFullPath(folder);
            b.inDir = Path.Combine(b.box, "in");
            b.outDir = Path.Combine(b.box, "out");
            Directory.CreateDirectory(b.inDir);
            Directory.CreateDirectory(b.outDir);
            StartMode = startMode;
            // A playtester's game is played from another program: keys count without the window's focus.
            Application.runInBackground = true;
            InputSystem.settings.backgroundBehavior = InputSettings.BackgroundBehavior.IgnoreFocus;
            b.pendingSave = saveFile;
            b.saveAsked = saveFile;
            b.startedAt = Time.realtimeSinceStartup;
            Current = b;
            Debug.Log($"[studio-bridge] {mode} on {b.box}");
            return b;
        }

        void OnDestroy()
        {
            if (Current == this) Current = null;
        }

        /// <summary>The commands this run answers: Commands, less what it cannot do here, plus state and act in red.</summary>
        public List<string> Caps()
        {
            var caps = new List<string>();
            foreach (var c in Commands)
            {
                if ((c == "save" || c == "load") && saves == null) continue;
                if (c == "tune" && tunables == null) continue;
                if (c == "resize" && Application.isEditor) continue; // the editor's game view keeps its own size
                caps.Add(c);
            }
            if (Red)
            {
                caps.Add("state");
                if (actions != null) caps.Add("act");
            }
            return caps;
        }

        static bool IsRedOnly(string cmd) => Array.IndexOf(RedCommands, cmd) >= 0;

        void FixedUpdate()
        {
            ownTicks += 1;
            try { SampleMoves(); }
            catch (Exception e) { Debug.LogWarning("[studio-bridge] " + e.Message); }
        }

        void Update()
        {
            try
            {
                float dt = Time.unscaledDeltaTime;
                frameTime = frameTime <= 0f ? dt : frameTime * 0.9f + dt * 0.1f;
                if (pendingSave != null && !LoadStartSave()) return; // no command is answered before the save is in
                if (busy || Time.unscaledTime < nextPoll) return;
                nextPoll = Time.unscaledTime + PollSeconds;
                var next = NextRequest();
                if (next == null) return;
                busy = true;
                StartCoroutine(Handle(next));
            }
            catch (Exception e)
            {
                busy = false;
                Debug.LogWarning("[studio-bridge] " + e.Message);
            }
        }

        /// <summary>Loads the -studioBridgeSave file once the game has registered its save hooks. False while it still waits for them.</summary>
        bool LoadStartSave()
        {
            if (saves == null)
            {
                if (Time.realtimeSinceStartup - startedAt < SaveHooksWaitSeconds) return false;
                saveError = "the game registered no save hooks";
            }
            else if (!File.Exists(pendingSave)) saveError = $"no save file {pendingSave}";
            else
            {
                saveError = saves.LoadFile(pendingSave);
                if (saveError == null) { saveLoaded = true; samples.Clear(); }
            }
            if (saveError != null) Debug.LogError("[studio-bridge] the save did not load: " + saveError);
            pendingSave = null;
            return true;
        }

        /// <summary>Frames a second, 0 when the frame time is 0.</summary>
        public float Fps => frameTime > 0f ? 1f / frameTime : 0f;

        string NextRequest()
        {
            string best = null;
            DateTime bestAt = DateTime.MaxValue;
            foreach (var f in Directory.GetFiles(inDir, "*.json"))
            {
                if (handled.Contains(f)) continue;
                var at = File.GetLastWriteTimeUtc(f);
                if (at < bestAt || (at == bestAt && string.CompareOrdinal(f, best) < 0)) { best = f; bestAt = at; }
            }
            return best;
        }

        sealed class Reply
        {
            public readonly StudioJsonWriter W = new StudioJsonWriter().BeginObject();
            public string Error;
            public void Fail(string why) { if (Error == null) Error = why; }

            public string Text()
            {
                var body = W.EndObject().ToString();
                var head = "{\"ok\":" + (Error == null ? "true" : "false") + (Error == null ? "" : ",\"error\":" + StudioJson.Quote(Error));
                return body.Length > 2 ? head + "," + body.Substring(1) : head + "}";
            }
        }

        IEnumerator Handle(string file)
        {
            try
            {
                var id = Path.GetFileNameWithoutExtension(file);
                var r = new Reply();
                IEnumerator work = null;
                try { work = Begin(File.ReadAllText(file), r); }
                catch (Exception e) { r.Fail((e is FormatException ? "bad request: " : e.GetType().Name + ": ") + e.Message); }
                while (work != null)
                {
                    object step;
                    try
                    {
                        if (!work.MoveNext()) break;
                        step = work.Current;
                    }
                    catch (Exception e) { r.Fail(e.GetType().Name + ": " + e.Message); break; }
                    yield return step;
                }
                Answer(id, r.Text());
                try { File.Delete(file); }
                catch (Exception) { handled.Add(file); } // never answered twice, even when the request cannot be deleted
                if (quitAfter) Quit();
            }
            finally { busy = false; }
        }

        void Answer(string id, string text)
        {
            var tmp = Path.Combine(outDir, id + ".tmp");
            var dest = Path.Combine(outDir, id + ".json");
            try
            {
                File.WriteAllText(tmp, text);
                if (File.Exists(dest)) File.Delete(dest);
                File.Move(tmp, dest);
            }
            catch (Exception e) { Debug.LogWarning($"[studio-bridge] could not answer {id}: {e.Message}"); }
        }

        /// <summary>Checks the request and runs it: null when it is answered at once, else the coroutine that answers it.</summary>
        IEnumerator Begin(string text, Reply r)
        {
            var req = StudioJson.Parse(text) as Dictionary<string, object>;
            if (req == null) { r.Fail("bad request: not a JSON object"); return null; }
            var cmd = Str(req, "cmd");
            if (string.IsNullOrEmpty(cmd)) { r.Fail("bad request: no cmd"); return null; }
            if (IsRedOnly(cmd) && !Red) { r.Fail("blue mode"); return null; }
            if (Array.IndexOf(Commands, cmd) < 0 && !IsRedOnly(cmd)) { r.Fail($"unknown command {cmd}"); return null; }
            if (!Caps().Contains(cmd)) { r.Fail($"{cmd} is not in this build's caps"); return null; }
            switch (cmd)
            {
                case "ping": Ping(r); return null;
                case "ui": WriteUi(r.W); return null;
                case "shot": return Shot(req, r);
                case "burst": return Burst(req, r);
                case "press": return Press(req, r);
                case "click": Click(req, r); return null;
                case "key": return KeyPress(req, r);
                case "wait": return Wait(req, r);
                case "dump": Dump(req, r); return null;
                case "save": Save(req, r); return null;
                case "load": Load(req, r); return null;
                case "speed": SetSpeed(req, r); return null;
                case "resize": return Resize(req, r);
                case "quit": quitAfter = true; return null;
                case "perf": Perf(req, r); return null; // StudioBridge.Perf.cs
                case "state": WriteState(r.W, false); return null;
                case "act": Act(req, r); return null;
                case "nav": Nav(req, r); return null; // StudioBridge.World.cs
                case "preset": Preset(req, r); return null;
                case "tune": Tune(req, r); return null; // StudioBridge.Tune.cs
            }
            r.Fail($"unknown command {cmd}");
            return null;
        }

        static string Str(Dictionary<string, object> req, string key) => req.TryGetValue(key, out var v) ? v as string : null;

        static double Num(Dictionary<string, object> req, string key, double fallback) =>
            req.TryGetValue(key, out var v) && v is double d ? d : fallback;

        static bool Flag(Dictionary<string, object> req, string key, bool fallback) =>
            req.TryGetValue(key, out var v) && v is bool b ? b : fallback;

        /// <summary>A path from a request: relative paths are inside the mailbox folder.</summary>
        string InBox(string p) => Path.IsPathRooted(p) ? p : Path.Combine(box, p);

        void Ping(Reply r)
        {
            var w = r.W;
            w.Field("proto", 1).Field("game", Application.productName).Field("build", Application.version).Field("mode", Mode);
            w.Field("tick", Tick).Field("clock", Time.time).Field("speed", Time.timeScale);
            w.Field("paused", Time.timeScale == 0f || (clock != null && clock.Paused) || (pauser != null && pauser.PausedBy != null));
            if (saveAsked != null)
            {
                w.Field("save", saveAsked).Field("saveLoaded", saveLoaded);
                if (saveError != null) w.Field("saveError", saveError);
            }
            w.Name("caps").BeginArray();
            foreach (var c in Caps()) w.Value(c);
            w.EndArray();
        }

        IEnumerator Wait(Dictionary<string, object> req, Reply r)
        {
            double ticks = Num(req, "ticks", -1), seconds = Num(req, "seconds", -1);
            float stall = (float)Num(req, "stallSeconds", 5);
            if (ticks < 0 && seconds < 0) { r.Fail("wait needs ticks or seconds"); yield break; }
            bool byTicks = ticks >= 0;
            long target = Tick + (long)Math.Ceiling(Math.Max(0, ticks));
            float until = Time.time + (float)Math.Max(0, seconds);
            double seen = byTicks ? Tick : Time.time;
            float movedAt = Time.realtimeSinceStartup;
            while (byTicks ? Tick < target : Time.time < until)
            {
                yield return null;
                double now = byTicks ? Tick : Time.time;
                if (now != seen) { seen = now; movedAt = Time.realtimeSinceStartup; continue; }
                if (Time.realtimeSinceStartup - movedAt < stall) continue;
                r.Fail($"the clock did not move for {stall} s");
                break;
            }
            r.W.Field("tick", Tick);
        }

        void Dump(Dictionary<string, object> req, Reply r)
        {
            var file = InBox(Str(req, "file") ?? $"dump-{Tick}.json");
            var dir = Path.GetDirectoryName(file);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(file + ".tmp", DumpJson());
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".tmp", file);
            r.W.Field("file", file);
        }

        static bool GoodSlot(string slot)
        {
            if (string.IsNullOrEmpty(slot) || slot.Length > 64) return false;
            foreach (char c in slot) if (!(char.IsLetterOrDigit(c) || c == '-' || c == '_')) return false;
            return true;
        }

        void Save(Dictionary<string, object> req, Reply r)
        {
            var slot = Str(req, "slot") ?? "playthrough";
            if (!GoodSlot(slot)) { r.Fail("a slot is 1 to 64 letters, digits, - or _"); return; }
            var error = saves.Save(slot, out var file);
            if (error != null) { r.Fail(error); return; }
            r.W.Field("slot", slot).Field("file", file ?? "").Field("tick", Tick);
        }

        void Load(Dictionary<string, object> req, Reply r)
        {
            var slot = Str(req, "slot") ?? "playthrough";
            if (!GoodSlot(slot)) { r.Fail("a slot is 1 to 64 letters, digits, - or _"); return; }
            var error = saves.Load(slot);
            if (error != null) { r.Fail(error); return; }
            samples.Clear(); // the world jumped by design: no move is measured across a load
            r.W.Field("slot", slot).Field("tick", Tick);
        }

        void SetSpeed(Dictionary<string, object> req, Reply r)
        {
            double x = Num(req, "x", double.NaN);
            if (double.IsNaN(x) || x < 0 || x > 100) { r.Fail("speed x is a number from 0 (stopped) to 100"); return; }
            r.W.Field("speed", StudioDevSpeed.Set((float)x));
        }

        void Act(Dictionary<string, object> req, Reply r)
        {
            var action = Str(req, "action");
            if (string.IsNullOrEmpty(action)) { r.Fail("act needs an action"); return; }
            var error = actions.Act(action);
            if (error != null) r.Fail(error);
            r.W.Field("tick", Tick);
        }

        void Quit()
        {
#if UNITY_EDITOR
            UnityEditor.EditorApplication.isPlaying = false;
#else
            Application.Quit();
#endif
        }
    }
}
