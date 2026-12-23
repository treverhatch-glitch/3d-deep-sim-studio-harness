// The collector, drawn from its state: a small island in the sea, a hero seen from behind with a camera the player turns, relics under a
// beam of light, wardens that turn red when they see somebody, and a sun that goes down as the time runs out.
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

        sealed class WardenView
        {
            public Transform At, Body, Mark;
            public MeshRenderer Robe;
            public Vector3 From, To;
        }

        StudioWalker hero;
        Vector3 heroFrom, heroTo, look;
        readonly List<WardenView> wardens = new List<WardenView>();
        readonly List<Transform> relics = new List<Transform>();
        readonly List<Transform> blocks = new List<Transform>();
        Transform portal, sea;
        Material calm, angry;
        float yaw, pitch = 27f;
        Vector2Int held;
        bool heldRun, wasGrounded, gateOpen;
        int drawnTick = -1, seenFound, seenJumps, seenHurts, seenSpotted;

        void KitSetup()
        {
            cameraDistance = 9.5f;
            cameraHeight = 1.7f;
            view.fieldOfView = 46f;
            Controls.Direction("move", "WASD or left stick: walk", true, "<Gamepad>/leftStick");
            Controls.Direction("look", "Mouse or right stick: look", false, "<Gamepad>/rightStick");
            Controls.Direction("mouse", "", false, "<Mouse>/delta");
            Controls.Press("run", "Shift or right trigger: run", null, null, "<Keyboard>/leftShift", "<Gamepad>/rightTrigger", "<Gamepad>/leftStickPress");
            Controls.Press("jump", "Space or A: jump", () => Ask(SimAction.Of("jump")), null, "<Keyboard>/space", "<Gamepad>/buttonSouth");
            Hud.Figure("relics", new Vector2(0, 1), new Vector2(40, -32), 44);
            Hud.Figure("hearts", new Vector2(0, 1), new Vector2(40, -90), 32);
            Hud.Bar("breath", new Vector2(0, 1), new Vector2(40, -140), new Vector2(320, 20), "portal");
            Hud.Figure("light", new Vector2(1, 1), new Vector2(-40, -32), 40);
            Sound.Teach("relic", new StudioTone(660, 1760, 0.55f, 0.4f, 0f, false, 5));
            Sound.Teach("jump", new StudioTone(220, 420, 0.14f, 0.3f, 0.1f));
            Sound.Teach("land", new StudioTone(120, 60, 0.1f, 0.4f, 0.5f));
            Sound.Teach("seen", new StudioTone(330, 660, 0.35f, 0.4f, 0f, true, 2));
            Sound.Teach("hurt", new StudioTone(300, 60, 0.4f, 0.55f, 0.35f, true));
            Sound.Teach("gate", new StudioTone(262, 1046, 1.2f, 0.4f, 0f, false, 6));
            Sound.Teach("win", new StudioTone(392, 1568, 1.1f, 0.4f, 0f, false, 6));
            Sound.Teach("lose", new StudioTone(260, 60, 1.2f, 0.45f, 0.1f, true, 4));
            Sound.Music(98f, 84, false, (int)Seed);
        }

        // ---------- the world ----------

        float Height(int x, int z) => Level.Height(State, x, z) / U;
        Vector3 On(int x, int z) => new Vector3(x / U, Height(x, z), z / U);

        void KitWorld()
        {
            wardens.Clear();
            relics.Clear();
            held = Vector2Int.zero;
            heldRun = gateOpen = false;
            wasGrounded = true;
            drawnTick = -1;
            seenFound = State.Found; seenJumps = State.Jumps; seenHurts = State.Hurts; seenSpotted = State.Spotted;
            calm = StudioLook.Surface("warden");
            angry = StudioLook.Glow("wardenAngry", 0.9f);
            DrawIsland();
            blocks.Clear();
            foreach (var b in State.Blocks) blocks.Add(DrawBlock(b));
            foreach (var r in State.Relics) DrawRelic(r);
            DrawGate();
            foreach (var w in State.Wardens) DrawWarden(w);
            hero = new StudioWalker(props, "hero", "hero", StudioLook.Surface("hero"), StudioLook.Surface("skin"), StudioLook.Surface("dark"), StudioLook.Surface("hat"), true);
            heroFrom = heroTo = new Vector3(State.X / U, State.Y / U, State.Z / U);
            look = heroTo;
            yaw = Mathf.Atan2(-State.X, -State.Z) * Mathf.Rad2Deg; // from behind, looking at the middle of the island
        }

        void DrawIsland()
        {
            var home = props.Node("Island");
            int size = State.Size, row = size + 1;
            float H(int x, int z) => State.Heights[z * row + x] / U;
            float Mean(int x, int z) => (H(x, z) + H(x + 1, z) + H(x, z + 1) + H(x + 1, z + 1)) / 4f;
            float Steep(int x, int z) => Mathf.Max(H(x, z), H(x + 1, z), H(x, z + 1), H(x + 1, z + 1)) - Mathf.Min(H(x, z), H(x + 1, z), H(x, z + 1), H(x + 1, z + 1));
            int Wears(int x, int z) => Steep(x, z) > 0.62f ? 3 : Mean(x, z) < 0.55f ? 0 : Mathf.PerlinNoise(x * 0.17f + Seed % 97, z * 0.17f) > 0.5f ? 1 : 2;
            string[] names = { "sand", "grass", "meadow", "rock" };
            for (int k = 0; k < 4; k++)
            {
                int kind = k;
                // The level is in the name: another island is another mesh.
                props.Part(home, names[k], StudioShapes.Ground($"{names[k]}-{Seed}-{State.Heights.Count}-{State.Blocks.Count}", size, H, (x, z) => Wears(x, z) == kind), StudioLook.Surface(names[k]), Vector3.zero, Vector3.one);
            }
            var tufts = props.Node("Tufts");
            var chance = new System.Random((int)Seed);
            for (int i = 0; i < size * 6; i++)
            {
                int x = chance.Next(size), z = chance.Next(size);
                if (Wears(x, z) != 1 && Wears(x, z) != 2) continue;
                var at = On((x - size / 2) * Grid.One + chance.Next(Grid.One), (z - size / 2) * Grid.One + chance.Next(Grid.One));
                bool flower = i % 5 == 0;
                props.Part(tufts, "tuft", StudioShapes.Cone(4), flower ? StudioLook.Surface(i % 2 == 0 ? "hat" : "hero") : StudioLook.Surface("leafLight"), at, flower ? new Vector3(0.12f, 0.22f, 0.12f) : new Vector3(0.14f, 0.3f, 0.14f), Quaternion.Euler(chance.Next(24) - 12, chance.Next(360), 0), false);
            }
            props.Settle(home);
            props.Settle(tufts, false);
            sea = props.Part(props.Root, "Sea", StudioShapes.Cone(40, 1f), StudioLook.Surface("sea", 1f, 0.85f), new Vector3(0, -1f, 0), new Vector3(420, 1f, 420), default, false);
        }

        Transform DrawBlock(Block b)
        {
            float w = b.R / U;
            int turn = (b.X * 7 + b.Z * 13) & 255;
            var stands = props.Thing(b.Kind, b.Kind, at =>
            {
                if (b.Kind == "rock")
                {
                    props.Part(at, "rock", StudioShapes.Ball(1, 0.3f, turn % 5), StudioLook.Surface("rock"), new Vector3(0, w * 0.5f, 0), new Vector3(w * 2.3f, w * 2f, w * 2.1f), Quaternion.Euler(0, turn, 0));
                    return;
                }
                float high = 1.6f + turn / 255f * 1.2f;
                string leaf = turn % 9 == 0 ? "leafWarm" : turn % 2 == 0 ? "leaf" : "leafLight";
                props.Part(at, "trunk", StudioShapes.Cone(6, 0.7f), StudioLook.Surface("trunk"), Vector3.zero, new Vector3(0.34f, high, 0.34f));
                if (turn % 3 == 0) // a round crown
                {
                    props.Part(at, "crown", StudioShapes.Ball(1, 0.18f, turn % 4), StudioLook.Surface(leaf), new Vector3(0, high + 0.55f, 0), new Vector3(2.1f, 1.8f, 2.1f), Quaternion.Euler(0, turn, 0));
                    props.Part(at, "crown", StudioShapes.Ball(1, 0.18f, turn % 3), StudioLook.Surface(leaf, 1.1f), new Vector3(0.5f, high + 1.2f, 0.2f), Vector3.one * 1.2f, Quaternion.Euler(0, turn * 2, 0));
                    return;
                }
                for (int k = 0; k < 3; k++) props.Part(at, "tier", StudioShapes.Cone(7), StudioLook.Surface(leaf, 0.92f + k * 0.09f), new Vector3(0, high * 0.55f + k * 0.75f, 0), new Vector3(2f - k * 0.5f, 1.35f, 2f - k * 0.5f), Quaternion.Euler(0, turn + k * 25, 0));
            });
            stands.position = On(b.X, b.Z);
            if (props.Drawn(b.Kind)) props.Settle(stands);
            return stands;
        }

        void DrawRelic(Relic r)
        {
            var t = props.Thing("relic", r.Id, at =>
            {
                props.Part(at, "stone", StudioShapes.Gem(), StudioLook.Glow("relic", 1.5f), new Vector3(0, 0.95f, 0), Vector3.one * 0.9f, default, false);
                props.Part(at, "ring", StudioShapes.Ring(0.05f), StudioLook.Glow("relic", 0.8f), new Vector3(0, 0.12f, 0), Vector3.one * 1.3f, default, false);
                props.Part(at, "beam", StudioShapes.Cone(6, 0.3f), StudioLook.Glow("relic", 1.1f), new Vector3(0, 2.2f, 0), new Vector3(0.09f, 9f, 0.09f), default, false);
            });
            t.position = On(r.X, r.Z);
            t.gameObject.SetActive(!r.Found);
            relics.Add(t);
        }

        void DrawGate()
        {
            var t = props.Thing("gate", "gate", at =>
            {
                props.Part(at, "step", StudioShapes.Cone(10, 0.9f), StudioLook.Surface("gate", 0.85f), new Vector3(0, -0.4f, 0), new Vector3(4.4f, 0.55f, 4.4f));
                for (int k = -1; k <= 1; k += 2)
                {
                    props.Part(at, "post", StudioShapes.Box(0.06f), StudioLook.Surface("gate"), new Vector3(k * 1.25f, 1.5f, 0), new Vector3(0.6f, 3f, 0.7f));
                    props.Part(at, "cap", StudioShapes.Box(0.05f), StudioLook.Surface("gate", 0.8f), new Vector3(k * 1.25f, 3.05f, 0), new Vector3(0.8f, 0.25f, 0.9f));
                }
                props.Part(at, "lintel", StudioShapes.Box(0.05f), StudioLook.Surface("gate", 0.92f), new Vector3(0, 3.4f, 0), new Vector3(3.6f, 0.5f, 0.75f));
            });
            t.position = On(State.GateX, State.GateZ);
            portal = props.Part(t, "portal", StudioShapes.Box(0.02f), StudioLook.Glow("portal", 1.8f), new Vector3(0, 1.55f, 0), new Vector3(1.9f, 2.9f, 0.08f), default, false);
            portal.gameObject.SetActive(false);
        }

        void DrawWarden(Warden w)
        {
            var v = new WardenView();
            v.At = props.Thing("warden", w.Id, at =>
            {
                v.Body = props.Node("body", at);
                v.Robe = props.Part(v.Body, "robe", StudioShapes.Cone(8, 0.42f), calm, new Vector3(0, 0.12f, 0), new Vector3(1.15f, 1.5f, 1.15f)).GetComponent<MeshRenderer>();
                props.Part(v.Body, "hood", StudioShapes.Cone(7, 0.1f), StudioLook.Surface("dark"), new Vector3(0, 1.4f, 0), new Vector3(0.78f, 0.95f, 0.78f));
                for (int k = -1; k <= 1; k += 2) props.Part(v.Body, "eye", StudioShapes.Box(0.02f), StudioLook.Glow("eye", 3f), new Vector3(k * 0.12f, 1.66f, 0.3f), new Vector3(0.1f, 0.07f, 0.08f), default, false);
                props.Part(v.Body, "staff", StudioShapes.Cone(5, 0.8f), StudioLook.Surface("trunk"), new Vector3(0.68f, 0, 0.1f), new Vector3(0.1f, 2.1f, 0.1f));
                props.Part(v.Body, "lamp", StudioShapes.Gem(), StudioLook.Glow("eye", 2f), new Vector3(0.68f, 2.3f, 0.1f), Vector3.one * 0.42f, default, false);
            });
            v.Mark = props.Node("mark", v.At);
            props.Part(v.Mark, "bar", StudioShapes.Box(0.02f), StudioLook.Glow("wardenAngry", 3f), new Vector3(0, 3.05f, 0), new Vector3(0.12f, 0.36f, 0.12f), default, false);
            props.Part(v.Mark, "dot", StudioShapes.Box(0.02f), StudioLook.Glow("wardenAngry", 3f), new Vector3(0, 2.74f, 0), Vector3.one * 0.12f, default, false);
            v.From = v.To = On(w.X, w.Z);
            v.At.position = v.To;
            wardens.Add(v);
        }

        // ---------- input and events ----------

        void KitInput()
        {
            var turn = Controls.Read("look") * 150f * Time.deltaTime + (Cursor.lockState == CursorLockMode.Locked ? Controls.Read("mouse") * 0.12f : Vector2.zero);
            yaw += turn.x;
            pitch = Mathf.Clamp(pitch - turn.y, 4f, 65f);
            var v = Vector2.ClampMagnitude(Controls.Read("move"), 1f);
            var world = Quaternion.Euler(0, yaw, 0) * new Vector3(v.x, 0, v.y);
            var want = new Vector2Int(Mathf.RoundToInt(world.x * 16) * 16, Mathf.RoundToInt(world.z * 16) * 16);
            if (want != held) { held = want; Ask(SimAction.Of("move", want.x, want.y)); }
            bool run = Controls.Held("run");
            if (run != heldRun) { heldRun = run; Ask(SimAction.Of("run", run ? 1 : 0)); }
        }

        void KitTicked()
        {
            for (int i = 0; i < State.Relics.Count; i++)
            {
                if (!State.Relics[i].Found || !relics[i].gameObject.activeSelf) continue;
                relics[i].gameObject.SetActive(false);
                juice.Burst(relics[i].position + Vector3.up, StudioLook.Glow("relic", 1.5f), 26, 6f, 0.18f, 0.9f);
                int left = State.Relics.Count - State.Found;
                Hud.Tip(left > 0 ? $"{left} more" : "The gate is open: back to it before dark", left > 0 ? 2f : 5f);
            }
            if (State.Found > seenFound) { Sound.Play("relic"); juice.Shake(0.15f); }
            if (State.Jumps > seenJumps) Sound.Play("jump");
            if (State.Spotted > seenSpotted) Sound.Play("seen");
            if (State.Hurts > seenHurts) { Sound.Play("hurt"); juice.Shake(0.9f); juice.Burst(heroTo + Vector3.up, StudioLook.Glow("danger", 1.5f), 18, 6f, 0.16f); }
            if (State.Grounded && !wasGrounded) { Sound.Play("land", 0.7f); juice.Burst(heroTo, StudioLook.Surface("sand"), 8, 2.5f, 0.14f, 0.4f, 0.2f, 4f); }
            wasGrounded = State.Grounded;
            seenFound = State.Found; seenJumps = State.Jumps; seenHurts = State.Hurts; seenSpotted = State.Spotted;
        }

        string KitVerdict() => $"{State.Found} of {State.Relics.Count} relics, {State.Hearts} hearts left, in {State.Tick / Sim.TicksPerSecond} seconds";

        // ---------- every frame ----------

        void KitDraw(float alpha, float dt)
        {
            Cursor.lockState = !Autoplay && !Hud.MenuOpen && Application.isFocused && !Application.isBatchMode ? CursorLockMode.Locked : CursorLockMode.None;
            if (drawnTick != State.Tick)
            {
                bool next = drawnTick >= 0 && State.Tick > drawnTick && State.Tick - drawnTick < 4;
                var here = new Vector3(State.X / U, State.Y / U, State.Z / U);
                heroFrom = next ? heroTo : here;
                heroTo = here;
                for (int i = 0; i < wardens.Count; i++)
                {
                    var to = On(State.Wardens[i].X, State.Wardens[i].Z);
                    wardens[i].From = next ? wardens[i].To : to;
                    wardens[i].To = to;
                }
                drawnTick = State.Tick;
            }
            float t = Time.time;
            var at = Vector3.Lerp(heroFrom, heroTo, alpha);
            hero.At.position = at;
            hero.At.rotation = Quaternion.Slerp(hero.At.rotation, Quaternion.LookRotation(new Vector3(State.FaceX, 0, State.FaceZ + 0.01f)), 1f - Mathf.Exp(-12f * dt));
            hero.At.gameObject.SetActive(State.Safe == 0 || State.Safe / 4 % 2 == 0);
            hero.Move(Mathf.Sqrt((float)State.VX * State.VX + (float)State.VZ * State.VZ) / U * Sim.TicksPerSecond, State.VY / U * Sim.TicksPerSecond, !State.Grounded, dt);
            for (int i = 0; i < wardens.Count; i++) DrawWardenFrame(wardens[i], State.Wardens[i], alpha, t + i, dt);
            for (int i = 0; i < relics.Count; i++) relics[i].rotation = Quaternion.Euler(0, t * 50f + i * 30f, 0);
            sea.position = new Vector3(0, -1f + Mathf.Sin(t * 0.8f) * 0.05f, 0);
            if (!gateOpen && State.Found == State.Relics.Count)
            {
                gateOpen = true;
                portal.gameObject.SetActive(true);
                if (State.Tick > 0) Sound.Play("gate");
            }
            if (gateOpen) portal.localScale = new Vector3(1.9f + Mathf.Sin(t * 4f) * 0.06f, 2.9f, 0.08f);
            DrawDay();
            DrawCamera(at, dt);
            Hud.Say("relics", $"Relics {State.Found} / {State.Relics.Count}");
            Hud.Say("hearts", $"Hearts {State.Hearts}");
            Hud.Fill("breath", (float)State.Breath / Mathf.Max(1, State.Tuning.Breath));
            Hud.Say("light", $"Dark in {Mathf.Max(0, State.Tuning.Daylight - State.Tick / Sim.TicksPerSecond)}");
        }

        void DrawWardenFrame(WardenView v, Warden w, float alpha, float t, float dt)
        {
            v.At.position = Vector3.Lerp(v.From, v.To, alpha);
            var way = new Vector3(w.VX, 0, w.VZ);
            if (way.sqrMagnitude > 4f) v.At.rotation = Quaternion.Slerp(v.At.rotation, Quaternion.LookRotation(way), 1f - Mathf.Exp(-6f * dt));
            bool hunts = w.Chasing > 0;
            if (v.Mark.gameObject.activeSelf != hunts) v.Mark.gameObject.SetActive(hunts);
            if (v.Body == null) return;
            v.Body.localPosition = new Vector3(0, 0.1f + Mathf.Sin(t * (hunts ? 8f : 2.5f)) * 0.07f, 0);
            v.Body.localRotation = Quaternion.Euler(hunts ? 14f : 3f, 0, Mathf.Sin(t * 2f) * 3f);
            var wears = hunts ? angry : calm;
            if (v.Robe.sharedMaterial != wears) v.Robe.sharedMaterial = wears;
        }

        /// <summary>The sun goes down with the time that is left, and the sky with it.</summary>
        void DrawDay()
        {
            float gone = Mathf.Clamp01((float)State.Tick / Mathf.Max(1, State.Tuning.Daylight * Sim.TicksPerSecond)), late = Mathf.SmoothStep(0, 1, (gone - 0.45f) / 0.55f);
            sun.transform.rotation = Quaternion.Euler(Mathf.Lerp(lightPitch, 7f, gone * gone), Mathf.Lerp(-35f, 40f, gone), 0f);
            sun.color = StudioLook.Between("sun", "sunLow", late);
            var sky = StudioLook.Between("sky", "dusk", late);
            view.backgroundColor = sky;
            RenderSettings.fogColor = Color.Lerp(StudioLook.Of("mist"), sky, 0.5f + late * 0.5f);
        }

        void DrawCamera(Vector3 at, float dt)
        {
            look = new Vector3(StudioJuice.Ease(look.x, at.x, 14f, dt), StudioJuice.Ease(look.y, at.y, 6f, dt), StudioJuice.Ease(look.z, at.z, 14f, dt));
            // Nobody at the stick: the camera comes round behind by itself.
            if (Autoplay && (State.MoveX != 0 || State.MoveZ != 0)) yaw = Mathf.LerpAngle(yaw, Mathf.Atan2(State.FaceX, State.FaceZ) * Mathf.Rad2Deg, 1f - Mathf.Exp(-1.6f * dt));
            if (!OwnCamera) return;
            var turn = Quaternion.Euler(pitch, yaw, 0);
            var eye = look + Vector3.up * cameraHeight;
            float far = cameraDistance;
            // Not into a hill: closer, until the way back is free.
            for (int k = 1; k <= 10; k++)
            {
                var p = eye - turn * Vector3.forward * (cameraDistance * k / 10f);
                if (Height((int)(p.x * U), (int)(p.z * U)) + 0.35f < p.y) continue;
                far = Mathf.Max(1.5f, cameraDistance * (k - 1) / 10f);
                break;
            }
            view.orthographic = false;
            view.farClipPlane = 260f;
            view.transform.SetPositionAndRotation(eye - turn * Vector3.forward * far, turn);
            ClearTheView(eye, eye - turn * Vector3.forward * far);
        }

        /// <summary>A tree between the camera and the hero is not drawn while it is there.</summary>
        void ClearTheView(Vector3 hero, Vector3 camera)
        {
            var way = new Vector2(camera.x - hero.x, camera.z - hero.z);
            float long2 = Mathf.Max(0.01f, way.sqrMagnitude);
            foreach (var b in blocks)
            {
                var to = new Vector2(b.position.x - hero.x, b.position.z - hero.z);
                float along = Vector2.Dot(to, way) / long2;
                bool hides = along > 0.12f && along < 1.15f && (to - way * along).sqrMagnitude < 1.9f;
                if (b.gameObject.activeSelf == hides) b.gameObject.SetActive(!hides);
            }
        }

        // ---------- for the playtester ----------

        void KitFill(StudioStateFrame frame)
        {
            void One(string id, string kind, string state, Vector3 at, float half, float high, GameObject seen) => frame.Entities.Add(new StudioEntity
            {
                Id = id, Kind = kind, State = state, Pos = new double[] { at.x, at.y, at.z },
                Min = new double[] { at.x - half, at.y, at.z - half }, Max = new double[] { at.x + half, at.y + high, at.z + half }, View = seen,
            });
            One("hero", "hero", !State.Grounded ? "in-the-air" : State.VX != 0 || State.VZ != 0 ? State.Running ? "running" : "walking" : "standing", new Vector3(State.X / U, State.Y / U, State.Z / U), 0.36f, 1.7f, hero.At.gameObject);
            for (int i = 0; i < State.Wardens.Count; i++) One(State.Wardens[i].Id, "warden", State.Wardens[i].Chasing > 0 ? "chasing" : "walking", On(State.Wardens[i].X, State.Wardens[i].Z), 0.5f, 2.3f, wardens[i].At.gameObject);
            for (int i = 0; i < State.Relics.Count; i++) if (!State.Relics[i].Found) One(State.Relics[i].Id, "relic", "there", On(State.Relics[i].X, State.Relics[i].Z), 0.4f, 1.5f, relics[i].gameObject);
            One("gate", "gate", gateOpen ? "open" : "shut", On(State.GateX, State.GateZ), 1.6f, 3.6f, portal.parent.gameObject);
            frame.Counters["relics"] = State.Found;
            frame.Counters["hearts"] = State.Hearts;
            frame.Counters["breath"] = State.Breath;
            frame.Counters["seen"] = State.Spotted;
            frame.Milestones["first-relic"] = State.Found > 0;
            frame.Milestones["all-relics"] = State.Found == State.Relics.Count;
        }

        string KitAct(string action)
        {
            if (action == "jump") Ask(SimAction.Of("jump"));
            else if (action == "run") Ask(SimAction.Of("run", 1));
            else if (action == "walk") Ask(SimAction.Of("run"));
            else if (action == "stop") Ask(SimAction.Of("move"));
            else if (action == "north") Ask(SimAction.Of("move", 0, 256));
            else if (action == "south") Ask(SimAction.Of("move", 0, -256));
            else if (action == "east") Ask(SimAction.Of("move", 256, 0));
            else if (action == "west") Ask(SimAction.Of("move", -256, 0));
            else return $"this game's actions are north, south, east, west, stop, run, walk and jump (not {action})";
            return null;
        }
    }
}
