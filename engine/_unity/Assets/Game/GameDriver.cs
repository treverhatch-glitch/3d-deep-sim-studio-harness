// The playable game: the rules on a fixed tick, and a scene built in code so that every change is a readable diff (no scene or prefab
// YAML for agents to break). It starts itself in any scene (RuntimeInitializeOnLoadMethod).
//
// The rules own the game: FixedUpdate calls Sim.Advance once a tick with what the player asked for since the last one. The rest turns input
// into SimActions and draws the state; nothing here changes the state. What one kind of game does is in Kit/, on this same class:
//   KitSetup()            once: controls, figures on the screen, sounds, where the camera stands
//   KitWorld()            draws the level the state holds; again after a load or a new game
//   KitInput()            every frame: what the player holds, as actions
//   KitTicked()           after a tick: what happened, heard and felt (a counter of the state went up)
//   KitDraw(alpha, dt)    every frame: everything that moves, alpha of the way from the last tick to the next, and the camera
//   KitFill(frame), KitAct(action)   what a playtester sees and may ask for (GameDriver.Bridge.cs)
using System;
using System.Collections.Generic;
using Studio.Sim;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Studio.Game
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public sealed partial class GameDriver : MonoBehaviour
    {
        public const float TickSeconds = 1f / Sim.TicksPerSecond;
        public static GameDriver Instance { get; private set; }

        public SimState State { get; private set; }
        public uint Seed = 1337;
        public string Title { get; private set; }
        public StudioControls Controls { get; private set; }
        public StudioHud Hud { get; private set; }
        public StudioSound Sound { get; private set; }
        /// <summary>The policy that wins plays instead of a person (-studioAutoplay): for clips, comparisons and checks of a build.</summary>
        public bool Autoplay;

        readonly List<SimAction> pending = new List<SimAction>();
        readonly List<GameObject> owned = new List<GameObject>();
        StudioProps props;
        StudioJuice juice;
        int asked;
        bool over;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void ResetStatics() => Instance = null;

        public static bool ShouldAutoBoot()
        {
            var scene = SceneManager.GetActiveScene().name;
            if (string.Equals(scene, "StudioTestWorld", StringComparison.OrdinalIgnoreCase)
                || string.Equals(scene, "GoldenLookDev", StringComparison.OrdinalIgnoreCase)
                || string.Equals(scene, "GoldenLookDev2D", StringComparison.OrdinalIgnoreCase))
                return false;
            foreach (var arg in Environment.GetCommandLineArgs())
            {
                if (string.Equals(arg, "-runTests", StringComparison.OrdinalIgnoreCase))
                    return false;
            }
            return true;
        }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            if (Instance != null || !ShouldAutoBoot()) return;
            var game = new GameObject("Game").AddComponent<GameDriver>();
            if (PlayerStartedIt(Environment.GetCommandLineArgs())) game.ContinueLastGame(); // GameDriver.Save.cs
        }

        /// <summary>False when a tool started the game for a picture, a playthrough or a comparison: it wants the same new game each time.</summary>
        static bool PlayerStartedIt(string[] args)
        {
#if SHIP_BUILD
            return true;
#else
            foreach (var arg in args)
                if (arg.StartsWith("-studio", StringComparison.OrdinalIgnoreCase) || arg.StartsWith("-slice", StringComparison.OrdinalIgnoreCase)
                    || arg == "-batchmode") return false;
            return !Application.isEditor;
#endif
        }

        void Awake()
        {
            Instance = this;
            DontDestroyOnLoad(gameObject);
            Time.fixedDeltaTime = TickSeconds;
            StudioDevSpeed.Apply(); // the harness's dev speed, when a train's batch run is told one
            Title = Direction(ref Seed);
            ReadArguments();
            State = Sim.CreateInitialState(Seed, ChosenTuning(), ChosenLevel()); // GameDriver.Tuning.cs
            BuildScene();
            Controls.Asleep = () => Hud.MenuOpen;
            KitSetup();
            Controls.Always("pause", "Esc or Start: pause", TogglePause, "<Keyboard>/escape", "<Gamepad>/start");
            // One family: when the game goes, all of it goes in the same frame.
            foreach (var go in owned) go.transform.SetParent(transform, true);
            KitWorld();
            ApplyViewTuning();
            Hud.Announce(Title, 4f);
            Hud.Tip(Controls.Words, 9f);
            StudioBridge.Register(this); // the playthrough bridge reads the rules through GameDriver.Bridge.cs
        }

        /// <summary>The game's name and its first level's seed, as the person who directs it said (Resources/StudioDirection.json).</summary>
        static string Direction(ref uint seed)
        {
            var text = StudioData.Text("StudioDirection", "{}");
            try
            {
                if (!(StudioJson.Parse(text) is Dictionary<string, object> d)) return "";
                if (d.TryGetValue("seed", out var s) && s is double n && n >= 0 && n <= uint.MaxValue) seed = (uint)n;
                return d.TryGetValue("title", out var t) && t is string title ? title : "";
            }
            catch (FormatException e) { Debug.LogError("[game] StudioDirection.json: " + e.Message); return ""; }
        }

        /// <summary>-studioSeed: two builds can be shown playing the same game; -studioAutoplay: the policy plays. Not in the store build.</summary>
        void ReadArguments()
        {
#if !SHIP_BUILD
            var args = Environment.GetCommandLineArgs();
            int i = Array.IndexOf(args, "-studioSeed");
            if (i >= 0 && i + 1 < args.Length && uint.TryParse(args[i + 1], out var seed)) Seed = seed;
            Autoplay |= Array.IndexOf(args, "-studioAutoplay") >= 0;
#endif
        }

        void OnDestroy()
        {
            Controls?.Dispose();
            StudioBridge.Unregister(this);
            if (Instance == this) Instance = null;
        }

        /// <summary>The player asks; the rules decide on the next tick.</summary>
        public void Ask(SimAction action)
        {
            asked += 1;
            pending.Add(action);
        }

        /// <summary>The policy plays up to a tick in one go, unseen; then the world is drawn as it is.</summary>
        public void SkipTo(int tick)
        {
            while (State.Tick < tick && Sim.Outcome(State) == "") Sim.Advance(State, Sim.ExpandPolicy(State, State.Tick + 1));
            Show(State, asked);
        }

        void FixedUpdate()
        {
            if (Sim.Outcome(State) != "")
            {
                if (!over) End();
                return;
            }
            if (Autoplay) pending.AddRange(Sim.ExpandPolicy(State, State.Tick + 1));
            bool ticked = Sim.Advance(State, pending);
            pending.Clear();
            if (ticked) KitTicked();
        }

        void Update()
        {
            AutosaveWhenDue();
            if (!Autoplay && !Hud.MenuOpen) KitInput();
            float dt = Time.deltaTime;
            KitDraw(State.Paused || over ? 1f : Mathf.Clamp01((Time.time - Time.fixedTime) / Time.fixedDeltaTime), dt);
            var aside = juice.Move(dt);
            if (view != null && OwnCamera) view.transform.position += view.transform.rotation * aside;
            Hud.Move(Time.unscaledDeltaTime);
        }

        bool OwnCamera => view != null && owned.Contains(view.gameObject);

        // ---------- pause and end ----------

        public void TogglePause()
        {
            if (over) return;
            bool on = !(Hud.MenuOpen && State.Paused);
            Ask(SimAction.Of(on ? "PAUSE" : "RESUME"));
            if (on) Hud.Menu("Paused", Controls.Words, ("Go on", TogglePause), ("New game", Again), ("Quit", Quit));
            else Hud.CloseMenu();
        }

        void End()
        {
            over = true;
            bool won = State.Won;
            Sound.Play(won ? "win" : "lose");
            if (won) juice.Shake(0.2f); else juice.Shake(0.7f);
            Hud.Menu(won ? "You made it" : "Not this time", KitVerdict(), ("Play again", () => NewGame(Seed)), ("Another one", Again), ("Quit", Quit));
        }

        void Again() => NewGame(Seed + 1);

        static void Quit()
        {
#if UNITY_EDITOR
            UnityEditor.EditorApplication.isPlaying = false;
#else
            Application.Quit();
#endif
        }

        // ---------- the scene ----------

        void BuildScene()
        {
            if (Camera.main == null)
            {
                var cam = new GameObject("Main Camera").AddComponent<Camera>();
                cam.tag = "MainCamera";
                owned.Add(cam.gameObject);
            }
            view = Camera.main;
            view.clearFlags = CameraClearFlags.SolidColor;
            view.backgroundColor = StudioLook.Of("sky");
            sun = new GameObject("Sun").AddComponent<Light>();
            sun.type = LightType.Directional;
            owned.Add(sun.gameObject);
            StudioLook.Light(sun);
            lightPitch = 50f;
            PlaceSun();
            props = new StudioProps("World");
            owned.Add(props.Root.gameObject);
            var bits = new StudioProps("Juice");
            owned.Add(bits.Root.gameObject);
            juice = new StudioJuice(bits);
            Controls = new StudioControls();
            Hud = new StudioHud(owned, TogglePause);
            Sound = new StudioSound(gameObject);
        }
    }
}
