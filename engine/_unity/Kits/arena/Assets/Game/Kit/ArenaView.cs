// The arena, drawn from its state: seen from above and aslant, a round floor in the dark, the hero in the middle of the picture, foes that
// flash when they are hit and burst when they fall. The upgrades are a menu of three.
using System;
using System.Collections.Generic;
using Studio.Sim;
using UnityEngine;

namespace Studio.Game
{
    using Sim = global::Studio.Sim.Sim;
    using Grid = global::Studio.Sim.Grid;

    public sealed partial class GameDriver
    {
        const float U = Grid.One;
        static readonly string[] FoeKinds = { "grunt", "runner", "brute", "splitter" };

        /// <summary>Where a thing was at the last tick and where it is at this one.</summary>
        struct Way
        {
            public Vector3 From, To;
            public bool On;
            public void Next(bool on, int x, int z)
            {
                var here = new Vector3(x / U, 0, z / U);
                From = on && On && (here - To).sqrMagnitude < 9f ? To : here;
                To = here;
                On = on;
            }
            public Vector3 At(float alpha) => Vector3.Lerp(From, To, alpha);
        }

        sealed class FoeView
        {
            public Transform At, Body;
            public MeshRenderer Skin;
            public Material Own;
        }

        StudioWalker hero;
        Way heroWay;
        Way[] foeWay, shotWay, shardWay;
        string[] foeKind; // what stood in each slot at the last tick: a splitter's slot can hold a runner at once
        FoeView[,] foes;
        Transform[] shots, shards;
        readonly List<Transform> pillars = new List<Transform>();
        Transform aim, ring;
        Vector3 look;
        Vector2Int held;
        Material hitGlow;
        bool offering;
        int drawnTick, seenFired, seenDowned, seenHurts, seenDashes, seenWave, seenCollected;

        void KitSetup()
        {
            cameraHeight = 7f; // half the height of the picture, in metres
            cameraDistance = 30f;
            Controls.Direction("move", "WASD, arrows or left stick: move", true, "<Gamepad>/leftStick");
            Controls.Press("dash", "Space or A: dash through them", () => Ask(SimAction.Of("dash")), null, "<Keyboard>/space", "<Keyboard>/leftShift", "<Gamepad>/buttonSouth", "<Gamepad>/rightTrigger");
            Controls.Always("first", "", () => Choose("1"), "<Keyboard>/1");
            Controls.Always("second", "", () => Choose("2"), "<Keyboard>/2");
            Controls.Always("third", "", () => Choose("3"), "<Keyboard>/3");
            Hud.Bar("health", new Vector2(0, 1), new Vector2(40, -40), new Vector2(420, 34), "danger");
            Hud.Bar("level", new Vector2(0, 1), new Vector2(40, -84), new Vector2(420, 20), "shard");
            Hud.Figure("wave", new Vector2(0.5f, 1), new Vector2(0, -32), 48);
            Hud.Figure("score", new Vector2(1, 1), new Vector2(-40, -32), 40);
            Sound.Teach("shot", new StudioTone(900, 420, 0.07f, 0.16f, 0.1f, true));
            Sound.Teach("down", new StudioTone(260, 60, 0.18f, 0.4f, 0.45f));
            Sound.Teach("shard", new StudioTone(700, 1250, 0.1f, 0.22f));
            Sound.Teach("dash", new StudioTone(200, 900, 0.18f, 0.35f, 0.6f));
            Sound.Teach("hurt", new StudioTone(220, 50, 0.4f, 0.6f, 0.4f, true));
            Sound.Teach("wave", new StudioTone(196, 392, 0.6f, 0.4f, 0f, true, 3));
            Sound.Teach("choose", new StudioTone(440, 1320, 0.4f, 0.35f, 0f, false, 4));
            Sound.Teach("win", new StudioTone(392, 1568, 1f, 0.4f, 0f, true, 5));
            Sound.Teach("lose", new StudioTone(260, 40, 1.1f, 0.5f, 0.15f, true, 4));
            Sound.Music(110f, 126, true, (int)Seed);
        }

        // ---------- the world ----------

        void KitWorld()
        {
            offering = false;
            hitGlow = StudioLook.Glow("hit", 1.4f);
            held = Vector2Int.zero;
            seenFired = State.Fired; seenDowned = State.Downed; seenHurts = State.Hurts; seenDashes = State.Dashes; seenWave = State.Wave; seenCollected = State.Collected;
            foeWay = new Way[State.Foes.Count];
            foeKind = new string[State.Foes.Count];
            shotWay = new Way[State.Shots.Count];
            shardWay = new Way[State.Shards.Count];
            foes = new FoeView[State.Foes.Count, FoeKinds.Length];
            shots = new Transform[State.Shots.Count];
            shards = new Transform[State.Shards.Count];
            heroWay = default;
            Follow();
            DrawFloor();
            hero = new StudioWalker(props, "hero", "hero", StudioLook.Surface("hero"), StudioLook.Surface("skin"), StudioLook.Surface("dark"), StudioLook.Surface("hat"), false);
            ring = props.Part(props.Root, "HeroRing", StudioShapes.Ring(0.05f), StudioLook.Glow("hero", 1.4f), Vector3.zero, Vector3.one * 1.3f, default, false);
            aim = props.Node("Aim");
            props.Part(aim, "barrel", StudioShapes.Box(0.03f), StudioLook.Surface("dark"), new Vector3(0, 0.95f, 0.45f), new Vector3(0.13f, 0.13f, 0.7f));
            props.Part(aim, "muzzle", StudioShapes.Box(0.03f), StudioLook.Glow("shot", 2f), new Vector3(0, 0.95f, 0.82f), Vector3.one * 0.12f, default, false);
            look = heroWay.To;
        }

        void DrawFloor()
        {
            var home = props.Node("Floor");
            float r = State.Radius / U;
            props.Part(home, "slab", StudioShapes.Cone(56, 0.985f), StudioLook.Surface("floor"), new Vector3(0, -1.2f, 0), new Vector3(r * 2f + 1f, 1.2f, r * 2f + 1f));
            for (int k = 1; k <= 3; k++) props.Part(home, "rune", StudioShapes.Ring(k == 3 ? 0.008f : 0.012f, 56), StudioLook.Glow("rune", 0.7f), new Vector3(0, 0.005f, 0), new Vector3(r * 0.64f * k, 0.1f, r * 0.64f * k), default, false);
            var chance = new System.Random((int)Seed);
            for (int i = 0; i < 70; i++)
            {
                float a = (float)chance.NextDouble() * Mathf.PI * 2f, d = Mathf.Sqrt((float)chance.NextDouble()) * (r - 0.8f), s = 0.7f + (float)chance.NextDouble() * 1.3f;
                props.Part(home, "tile", StudioShapes.Box(0.02f), StudioLook.Surface("floorDark", 0.9f + (float)chance.NextDouble() * 0.25f), new Vector3(Mathf.Cos(a) * d, -0.02f, Mathf.Sin(a) * d), new Vector3(s, 0.06f, s), Quaternion.Euler(0, chance.Next(4) * 22.5f, 0), false);
            }
            int posts = Mathf.RoundToInt(r * 2.2f);
            for (int k = 0; k < posts; k++)
            {
                float a = k * 2f * Mathf.PI / posts;
                var at = new Vector3(Mathf.Cos(a) * (r + 0.25f), 0, Mathf.Sin(a) * (r + 0.25f));
                props.Part(home, "post", StudioShapes.Cone(6, 0.7f), StudioLook.Surface("wall", 0.8f + k % 3 * 0.1f), at, new Vector3(0.6f, 0.7f + k % 4 * 0.12f, 0.6f));
                if (k % 4 == 0) props.Part(home, "lamp", StudioShapes.Gem(), StudioLook.Glow("rune", 2.4f), at + Vector3.up * 1.35f, Vector3.one * 0.5f, default, false);
            }
            props.Settle(home);
            pillars.Clear();
            foreach (var p in State.Pillars)
            {
                var stands = props.Node("pillar" + pillars.Count);
                stands.position = new Vector3(p.X / U, 0, p.Z / U);
                pillars.Add(stands);
                float w = p.R / U * 2f;
                props.Part(stands, "foot", StudioShapes.Cone(9, 0.9f), StudioLook.Surface("stone", 0.75f), Vector3.zero, new Vector3(w * 1.05f, 0.3f, w * 1.05f));
                props.Part(stands, "shaft", StudioShapes.Cone(9, 0.86f), StudioLook.Surface("stone"), Vector3.zero, new Vector3(w * 0.92f, 1.5f, w * 0.92f));
                props.Part(stands, "band", StudioShapes.Ring(0.06f, 18), StudioLook.Glow("rune", 1.4f), Vector3.up * 1.1f, new Vector3(w * 0.96f, 1f, w * 0.96f), default, false);
                props.Settle(stands);
            }
        }

        FoeView DrawFoe(int slot, string kind)
        {
            float w = Sim.RadiusOf(kind) / U * 2f;
            var v = new FoeView { Own = StudioLook.Surface(kind) };
            v.At = props.Thing(kind, kind + slot, at =>
            {
                v.Body = props.Node("body", at);
                var dark = StudioLook.Surface("foeDark");
                var eye = StudioLook.Glow("hit", 1.5f);
                Transform skin;
                if (kind == "runner")
                {
                    skin = props.Part(v.Body, "skin", StudioShapes.Gem(5), v.Own, new Vector3(0, 0.55f, 0), new Vector3(w * 1.4f, 1.1f, w * 1.4f), Quaternion.Euler(70, 0, 0));
                    for (int k = -1; k <= 1; k += 2) props.Part(v.Body, "fin", StudioShapes.Cone(4), dark, new Vector3(k * 0.25f, 0.55f, -0.2f), new Vector3(0.18f, 0.5f, 0.18f), Quaternion.Euler(-70, k * 25, 0));
                }
                else if (kind == "brute")
                {
                    skin = props.Part(v.Body, "skin", StudioShapes.Box(0.16f), v.Own, new Vector3(0, 0.95f, 0), new Vector3(w * 0.95f, 1.3f, w * 0.7f));
                    props.Part(v.Body, "head", StudioShapes.Box(0.1f), dark, new Vector3(0, 1.65f, 0.2f), new Vector3(0.6f, 0.45f, 0.5f));
                    for (int k = -1; k <= 1; k += 2)
                    {
                        props.Part(v.Body, "fist", StudioShapes.Ball(1, 0.1f), v.Own, new Vector3(k * w * 0.62f, 0.55f, 0.25f), Vector3.one * 0.7f);
                        props.Part(v.Body, "horn", StudioShapes.Cone(5), StudioLook.Surface("hit"), new Vector3(k * 0.28f, 1.8f, 0.2f), new Vector3(0.18f, 0.4f, 0.18f), Quaternion.Euler(0, 0, -k * 30));
                    }
                }
                else if (kind == "splitter")
                {
                    // A grunt's size, with the two it will become showing as humps.
                    skin = props.Part(v.Body, "skin", StudioShapes.Ball(1, 0.08f), v.Own, new Vector3(0, 0.5f, 0), new Vector3(w * 1.05f, w * 0.95f, w * 1.05f));
                    for (int k = -1; k <= 1; k += 2) props.Part(v.Body, "hump", StudioShapes.Gem(5), dark, new Vector3(k * 0.24f, 0.95f, -0.05f), new Vector3(0.34f, 0.45f, 0.34f), Quaternion.Euler(0, 0, -k * 25));
                }
                else
                {
                    skin = props.Part(v.Body, "skin", StudioShapes.Ball(1, 0.08f), v.Own, new Vector3(0, 0.5f, 0), new Vector3(w * 1.05f, w * 0.95f, w * 1.05f));
                    for (int k = 0; k < 5; k++) props.Part(v.Body, "spike", StudioShapes.Cone(4), dark, new Vector3(Mathf.Sin(k * 1.26f) * 0.24f, 0.86f, Mathf.Cos(k * 1.26f) * 0.24f), new Vector3(0.14f, 0.3f, 0.14f), Quaternion.Euler(Mathf.Cos(k * 1.26f) * 30f, 0, -Mathf.Sin(k * 1.26f) * 30f));
                }
                float high = kind == "brute" ? 1.68f : 0.62f, front = kind == "brute" ? 0.46f : kind == "runner" ? 0.38f : w * 0.5f;
                for (int k = -1; k <= 1; k += 2) props.Part(v.Body, "eye", StudioShapes.Box(0.02f), eye, new Vector3(k * 0.13f, high, front), new Vector3(0.11f, 0.09f, 0.06f), default, false);
                v.Skin = skin.GetComponent<MeshRenderer>();
            });
            return v;
        }

        // ---------- input and events ----------

        /// <summary>The camera stands at a corner: up on the stick is away from the camera, not along the grid.</summary>
        void KitInput()
        {
            var v = Vector2.ClampMagnitude(Controls.Read("move"), 1f);
            var world = Quaternion.Euler(0, 45f, 0) * new Vector3(v.x, 0, v.y);
            // In steps, so a trembling stick is not an action every frame.
            var want = new Vector2Int(Mathf.RoundToInt(world.x * 16) * 16, Mathf.RoundToInt(world.z * 16) * 16);
            if (want == held) return;
            held = want;
            Ask(SimAction.Of("move", want.x, want.y));
        }

        void Choose(string which)
        {
            if (State.Choosing) Ask(SimAction.Of("choose", 0, 0, which));
        }

        void Follow()
        {
            heroWay.Next(true, State.X, State.Z);
            for (int i = 0; i < foeWay.Length; i++) { foeWay[i].Next(State.Foes[i].On, State.Foes[i].X, State.Foes[i].Z); foeKind[i] = State.Foes[i].Kind; }
            for (int i = 0; i < shotWay.Length; i++) shotWay[i].Next(State.Shots[i].On, State.Shots[i].X, State.Shots[i].Z);
            for (int i = 0; i < shardWay.Length; i++) shardWay[i].Next(State.Shards[i].On, State.Shards[i].X, State.Shards[i].Z);
            drawnTick = State.Tick;
        }

        void KitTicked()
        {
            for (int i = 0; i < foeWay.Length; i++)
                if (foeWay[i].On && (!State.Foes[i].On || State.Foes[i].Kind != foeKind[i]))
                {
                    bool big = foeKind[i] == "brute";
                    juice.Burst(foeWay[i].To + Vector3.up * 0.6f, StudioLook.Glow(foeKind[i], 1.2f), big ? 26 : 11, big ? 9f : 6.5f, big ? 0.26f : 0.18f);
                    juice.Shake(big ? 0.5f : 0.16f);
                }
            Follow();
            if (State.Fired > seenFired) { Sound.Play("shot", 1f, 0.95f + State.Fired % 5 * 0.03f); juice.Punched(aim, new Vector3(1.2f, 1.2f, 0.7f), 0.08f); }
            if (State.Downed > seenDowned) Sound.Play("down", 1f, 0.9f + State.Downed % 6 * 0.05f);
            if (State.Collected > seenCollected) Sound.Play("shard", 1f, 1f + State.Collected % 7 * 0.06f);
            if (State.Dashes > seenDashes) { Sound.Play("dash"); juice.Burst(heroWay.To + Vector3.up * 0.5f, StudioLook.Glow("hero", 1.5f), 14, 4f, 0.16f, 0.4f, 0.1f, 1f); }
            if (State.Hurts > seenHurts) { Sound.Play("hurt"); juice.Shake(0.9f); juice.Burst(heroWay.To + Vector3.up, StudioLook.Glow("danger", 2f), 20, 7f, 0.17f); }
            if (State.Wave > seenWave) { Sound.Play("wave"); Hud.Tip(State.Wave == State.Tuning.Waves ? "The last wave" : $"Wave {State.Wave}", 2f); }
            seenFired = State.Fired; seenDowned = State.Downed; seenCollected = State.Collected; seenDashes = State.Dashes; seenHurts = State.Hurts; seenWave = State.Wave;
        }

        string KitVerdict() => $"{State.Downed} foes down, {State.Wave} of {State.Tuning.Waves} waves, level {State.Level}, in {State.Tick / Sim.TicksPerSecond} seconds";

        static string Says(string kind) => kind switch
        {
            "harder" => "Harder shots",
            "faster" => "Faster fire",
            "wider" => "Two more shots",
            "swifter" => "Quicker feet",
            "magnet" => "Longer reach",
            _ => "Health, and one more heart",
        };

        void OfferUpgrades()
        {
            if (State.Choosing == offering && (!offering || Hud.MenuOpen)) return;
            offering = State.Choosing;
            if (!offering) { Sound.Play("choose"); Hud.CloseMenu(); return; }
            Hud.Menu($"Level {State.Level}", "Take one: a click, 1 2 3, or the gamepad", ("1   " + Says(State.Offer1), () => Choose("1")), ("2   " + Says(State.Offer2), () => Choose("2")), ("3   " + Says(State.Offer3), () => Choose("3")));
        }

        // ---------- every frame ----------

        void KitDraw(float alpha, float dt)
        {
            if (!State.Paused && !over) OfferUpgrades();
            if (State.Choosing) alpha = 1f;
            float t = Time.time;
            for (int i = 0; i < foeWay.Length; i++) DrawFoeFrame(i, alpha, t, dt);
            for (int i = 0; i < shotWay.Length; i++)
            {
                if (!shotWay[i].On) { if (shots[i] != null && shots[i].gameObject.activeSelf) shots[i].gameObject.SetActive(false); continue; }
                if (shots[i] == null) shots[i] = props.Part(props.Root, "shot", StudioShapes.Box(0.03f), StudioLook.Glow("shot", 2.6f), Vector3.zero, new Vector3(0.13f, 0.13f, 0.6f), default, false);
                shots[i].gameObject.SetActive(true);
                shots[i].position = shotWay[i].At(alpha) + Vector3.up * 0.95f;
                shots[i].rotation = Quaternion.LookRotation(new Vector3(State.Shots[i].VX, 0, State.Shots[i].VZ));
            }
            for (int i = 0; i < shardWay.Length; i++)
            {
                if (!shardWay[i].On) { if (shards[i] != null && shards[i].gameObject.activeSelf) shards[i].gameObject.SetActive(false); continue; }
                if (shards[i] == null) shards[i] = props.Part(props.Root, "shard", StudioShapes.Gem(5), StudioLook.Glow("shard", 1.6f), Vector3.zero, Vector3.one * 0.5f, default, false);
                shards[i].gameObject.SetActive(true);
                shards[i].position = shardWay[i].At(alpha) + Vector3.up * (0.4f + Mathf.Sin(t * 3f + i) * 0.1f);
                shards[i].rotation = Quaternion.Euler(0, t * 120f + i * 40f, 0);
            }
            var at = heroWay.At(alpha);
            hero.At.position = at;
            var facing = new Vector3(State.FaceX, 0, State.FaceZ);
            if (facing.sqrMagnitude > 1f) hero.At.rotation = Quaternion.Slerp(hero.At.rotation, Quaternion.LookRotation(facing), 1f - Mathf.Exp(-16f * dt));
            hero.At.gameObject.SetActive(State.Safe == 0 || State.Choosing || State.Safe / 3 % 2 == 0);
            hero.Move(Mathf.Sqrt((float)State.VX * State.VX + (float)State.VZ * State.VZ) / U * Sim.TicksPerSecond, 0f, State.Dashing > 0, dt);
            aim.position = at;
            if (State.AimX != 0 || State.AimZ != 0) aim.rotation = Quaternion.Slerp(aim.rotation, Quaternion.LookRotation(new Vector3(State.AimX, 0, State.AimZ)), 1f - Mathf.Exp(-25f * dt));
            ring.position = at + Vector3.up * 0.03f;
            ring.localScale = Vector3.one * (State.DashWait == 0 ? 1.3f + Mathf.Sin(t * 5f) * 0.05f : 0.7f);
            look = StudioJuice.Ease(look, at + new Vector3(State.VX, 0, State.VZ) / U * 8f, 5f, dt);
            if (OwnCamera)
            {
                view.orthographic = true;
                view.orthographicSize = cameraHeight;
                view.farClipPlane = 120f;
                view.transform.rotation = Quaternion.Euler(30f, 45f, 0);
                view.transform.position = look - view.transform.forward * cameraDistance;
            }
            Hud.Fill("health", (float)State.Health / Mathf.Max(1, State.MaxHealth));
            Hud.Fill("level", 1f - (float)(State.Level * State.Tuning.ShardsToLevel - State.Collected) / Mathf.Max(1, State.Tuning.ShardsToLevel));
            Hud.Say("wave", $"Wave {Mathf.Max(1, State.Wave)} of {State.Tuning.Waves}");
            Hud.Say("score", $"{State.Downed} down");
        }

        void DrawFoeFrame(int i, float alpha, float t, float dt)
        {
            var f = State.Foes[i];
            for (int k = 0; k < FoeKinds.Length; k++)
            {
                var v = foes[i, k];
                if (!f.On || FoeKinds[k] != f.Kind)
                {
                    if (v != null && v.At.gameObject.activeSelf) v.At.gameObject.SetActive(false);
                    continue;
                }
                if (v == null) foes[i, k] = v = DrawFoe(i, f.Kind);
                v.At.gameObject.SetActive(true);
                v.At.position = foeWay[i].At(alpha);
                var way = new Vector3(f.VX, 0, f.VZ);
                if (way.sqrMagnitude > 4f) v.At.rotation = Quaternion.Slerp(v.At.rotation, Quaternion.LookRotation(way), 1f - Mathf.Exp(-10f * dt));
                if (v.Body == null) continue;
                float hop = Mathf.Abs(Mathf.Sin(t * (k == 1 ? 14f : k == 2 ? 5f : 9f) + i));
                float hit = f.Struck < 4 ? 1.18f : 1f;
                v.Body.localPosition = new Vector3(0, hop * (k == 2 ? 0.08f : 0.18f), 0);
                v.Body.localScale = new Vector3(hit * (1.05f - hop * 0.08f), hit * (0.95f + hop * 0.1f), hit * (1.05f - hop * 0.08f));
                var wears = f.Struck < 3 ? hitGlow : v.Own;
                if (v.Skin.sharedMaterial != wears) v.Skin.sharedMaterial = wears;
            }
        }

        // ---------- for the playtester ----------

        void KitFill(StudioStateFrame frame)
        {
            void One(string id, string kind, string state, int x, int z, float half, float high, GameObject seen) => frame.Entities.Add(new StudioEntity
            {
                Id = id, Kind = kind, State = state, Pos = new double[] { x / U, 0, z / U },
                Min = new double[] { x / U - half, 0, z / U - half }, Max = new double[] { x / U + half, high, z / U + half }, View = seen,
            });
            One("hero", "hero", State.Dashing > 0 ? "dashing" : State.VX != 0 || State.VZ != 0 ? "running" : "standing", State.X, State.Z, 0.4f, 1.6f, hero.At.gameObject);
            for (int i = 0; i < State.Foes.Count; i++)
            {
                var f = State.Foes[i];
                if (!f.On) continue;
                int k = Array.IndexOf(FoeKinds, f.Kind);
                One("foe" + i, f.Kind, "coming", f.X, f.Z, Sim.RadiusOf(f.Kind) / U, k == 2 ? 1.9f : 1f, foes[i, k]?.At.gameObject);
            }
            for (int i = 0; i < pillars.Count; i++) One("pillar" + i, "pillar", "standing", State.Pillars[i].X, State.Pillars[i].Z, State.Pillars[i].R / U, 1.5f, pillars[i].gameObject);
            frame.Counters["health"] = State.Health;
            frame.Counters["wave"] = State.Wave;
            frame.Counters["down"] = State.Downed;
            frame.Counters["shards"] = State.Collected;
            frame.Counters["upgrades"] = State.Upgrades;
            frame.Milestones["first-down"] = State.Downed > 0;
            frame.Milestones["first-upgrade"] = State.Upgrades > 0;
        }

        string KitAct(string action)
        {
            if (action == "dash") Ask(SimAction.Of("dash"));
            else if (action == "choose") Choose("1");
            else if (action == "stop") Ask(SimAction.Of("move"));
            else if (action == "north") Ask(SimAction.Of("move", 0, 256));
            else if (action == "south") Ask(SimAction.Of("move", 0, -256));
            else if (action == "east") Ask(SimAction.Of("move", 256, 0));
            else if (action == "west") Ask(SimAction.Of("move", -256, 0));
            else return $"this game's actions are north, south, east, west, stop, dash and choose (not {action})";
            return null;
        }
    }
}
