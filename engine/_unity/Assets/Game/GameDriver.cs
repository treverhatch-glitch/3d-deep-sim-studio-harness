// The playable build: the sim on a fixed tick, the scene built in code so every change is a readable diff
// (no scene or prefab YAML for agents to break). It starts itself in any scene (RuntimeInitializeOnLoadMethod).
//
// The sim owns the rules: FixedUpdate calls Sim.Advance once per tick with what the player asked for since the
// last tick. This file only turns input into SimActions and draws the state. Nothing here changes the state.
using System;
using System.Collections.Generic;
using Studio.Sim;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.UI;
using UnityEngine.SceneManagement;
using UnityEngine.UI;

namespace Studio.Game
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public sealed partial class GameDriver : MonoBehaviour
    {
        public const float TickSeconds = 0.05f; // 20 ticks a second
        public static GameDriver Instance { get; private set; }

        public SimState State { get; private set; }
        public Button BuyButton { get; private set; }
        public uint Seed = 1337;

        readonly List<SimAction> pending = new List<SimAction>();
        readonly Dictionary<string, GameObject> views = new Dictionary<string, GameObject>();
        readonly List<GameObject> owned = new List<GameObject>();
        InputAction buyKey;
        Text hud;
        Material surface;
        int hudTick = -1;
        int asked;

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
            ReadSeed();
            State = Sim.CreateInitialState(Seed, ChosenTuning()); // GameDriver.Tuning.cs
            buyKey = new InputAction("buy", InputActionType.Button, "<Keyboard>/b");
            buyKey.performed += _ => Buy();
            buyKey.Enable();
            BuildScene();
            ApplyViewTuning();
            StudioBridge.Register(this); // the playthrough bridge reads the sim through GameDriver.Bridge.cs
        }

        /// <summary>-studioSeed on the command line: two builds can be shown playing the same game. Not in the store build.</summary>
        void ReadSeed()
        {
#if !SHIP_BUILD
            var args = System.Environment.GetCommandLineArgs();
            int i = System.Array.IndexOf(args, "-studioSeed");
            if (i >= 0 && i + 1 < args.Length && uint.TryParse(args[i + 1], out var seed)) Seed = seed;
#endif
        }

        void OnDestroy()
        {
            buyKey?.Disable();
            buyKey?.Dispose();
            foreach (var go in owned) if (go != null) Destroy(go);
            foreach (var go in views.Values) if (go != null) Destroy(go);
            StudioBridge.Unregister(this);
            if (Instance == this) Instance = null;
        }

        /// <summary>The player asks to buy a unit; the sim decides on the next tick whether it can be paid for.</summary>
        public void Buy()
        {
            asked += 1;
            pending.Add(SimAction.Spawn("vehicle", $"bought-{State.Tick}-{asked}", 0, asked % 7));
        }

        void FixedUpdate()
        {
            if (Sim.Outcome(State) != "") return;
            Sim.Advance(State, pending);
            pending.Clear();
        }

        void Update()
        {
            AutosaveWhenDue();
            foreach (var e in State.Entities)
            {
                if (!views.TryGetValue(e.Id, out var go))
                {
                    go = GameObject.CreatePrimitive(e.Kind == "crate" ? PrimitiveType.Cube : PrimitiveType.Capsule);
                    go.name = e.Id;
                    // A built player has no default material for a primitive under URP: without one of its own it is pink.
                    if (surface != null) go.GetComponent<Renderer>().sharedMaterial = surface;
                    go.transform.position = new Vector3((float)e.X, (float)e.Y + 0.5f, (float)e.Z);
                    views[e.Id] = go;
                }
                go.transform.position = Eased(go.transform.position, new Vector3((float)e.X, (float)e.Y + 0.5f, (float)e.Z));
            }
            if (hud == null || hudTick == State.Tick) return;
            hudTick = State.Tick;
            hud.text = $"Credits {State.Credits}   Energy {State.Energy}   Units {Sim.UnitCount(State)}   Next unit {Sim.NextUnitCost(State)}   {Sim.Outcome(State)}";
        }

        void BuildScene()
        {
            surface = Resources.Load<Material>("StudioLookDev/EntitySurface");
            if (Camera.main == null)
            {
                var cam = new GameObject("Main Camera").AddComponent<Camera>();
                cam.tag = "MainCamera";
                owned.Add(cam.gameObject);
            }
            view = Camera.main;
            PlaceCamera();
            sun = new GameObject("Sun").AddComponent<Light>();
            sun.type = LightType.Directional;
            PlaceSun();
            owned.Add(sun.gameObject);

            if (FindAnyObjectByType<EventSystem>() == null)
            {
                var es = new GameObject("EventSystem");
                es.AddComponent<EventSystem>();
                es.AddComponent<InputSystemUIInputModule>();
                DontDestroyOnLoad(es);
                owned.Add(es);
            }
            var canvasGo = new GameObject("HUD");
            DontDestroyOnLoad(canvasGo);
            owned.Add(canvasGo);
            var canvas = canvasGo.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            var scaler = canvasGo.AddComponent<CanvasScaler>();
            // The same figures StudioUiScaleGuard asks of every canvas.
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920, 1080);
            scaler.matchWidthOrHeight = 0.5f;
            canvasGo.AddComponent<GraphicRaycaster>();
            var font = Resources.GetBuiltinResource<Font>("LegacyRuntime.ttf");

            hud = NewText(canvasGo.transform, font, new Vector2(16, -16), new Vector2(900, 32));

            var buttonGo = new GameObject("Buy", typeof(RectTransform), typeof(Image), typeof(Button), typeof(StudioPlainImage));
            buttonGo.transform.SetParent(canvasGo.transform, false);
            var rt = (RectTransform)buttonGo.transform;
            rt.anchorMin = rt.anchorMax = rt.pivot = new Vector2(0, 1);
            rt.anchoredPosition = new Vector2(16, -56);
            rt.sizeDelta = new Vector2(200, 40);
            BuyButton = buttonGo.GetComponent<Button>();
            BuyButton.onClick.AddListener(Buy);
            var label = NewText(buttonGo.transform, font, Vector2.zero, rt.sizeDelta);
            label.text = "Buy unit (B)";
            label.alignment = TextAnchor.MiddleCenter;
            label.color = Color.black;
        }

        static Text NewText(Transform parent, Font font, Vector2 at, Vector2 size)
        {
            var go = new GameObject("Text", typeof(RectTransform), typeof(Text));
            go.transform.SetParent(parent, false);
            var rt = (RectTransform)go.transform;
            rt.anchorMin = rt.anchorMax = rt.pivot = new Vector2(0, 1);
            rt.anchoredPosition = at;
            rt.sizeDelta = size;
            var t = go.GetComponent<Text>();
            t.font = font;
            t.fontSize = 20;
            t.color = Color.white;
            return t;
        }
    }
}
