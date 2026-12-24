// The platformer, drawn from its state: a side view of tiles in front of slow hills, a hero that stretches when it jumps and squashes
// when it lands, and a camera that looks ahead. One tile is one metre.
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

        Transform hero, body, eyes, scarf, sky, sunDisc, far, near, doorGlow;
        readonly Dictionary<string, Transform> things = new Dictionary<string, Transform>();
        readonly Dictionary<string, Vector2> before = new Dictionary<string, Vector2>();
        Vector2 heroBefore, look;
        int seenJumps, seenStomps, seenFalls, seenFlags, seenSprings, seenCoins, heldX;
        bool wasGrounded;
        float walked, landed;

        void KitSetup()
        {
            cameraDistance = 5.2f; // half the height of the picture, in tiles
            cameraHeight = 1.4f;
            view.backgroundColor = StudioLook.Of("skyTop");
            Controls.Direction("move", "A D, arrows or left stick: run", true, "<Gamepad>/leftStick", "<Gamepad>/dpad");
            Controls.Press("jump", "Space, W or A: jump (hold for higher)", () => Ask(SimAction.Of("jump")), () => Ask(SimAction.Of("release")),
                "<Keyboard>/space", "<Keyboard>/w", "<Keyboard>/upArrow", "<Gamepad>/buttonSouth");
            Hud.Figure("coins", new Vector2(0, 1), new Vector2(40, -32), 44);
            Hud.Figure("lives", new Vector2(0, 1), new Vector2(40, -90), 32);
            Hud.Figure("time", new Vector2(1, 1), new Vector2(-40, -32), 44);
            Sound.Teach("jump", new StudioTone(260, 620, 0.16f, 0.35f, 0f, true));
            Sound.Teach("land", new StudioTone(140, 70, 0.08f, 0.35f, 0.4f));
            Sound.Teach("coin", new StudioTone(880, 1320, 0.18f, 0.3f, 0f, true, 2));
            Sound.Teach("stomp", new StudioTone(320, 90, 0.16f, 0.5f, 0.25f, true));
            Sound.Teach("hurt", new StudioTone(400, 80, 0.35f, 0.5f, 0.35f, true));
            Sound.Teach("flag", new StudioTone(520, 1040, 0.35f, 0.35f, 0f, false, 3));
            Sound.Teach("win", new StudioTone(520, 1560, 0.9f, 0.4f, 0f, true, 5));
            Sound.Teach("lose", new StudioTone(300, 60, 0.9f, 0.4f, 0.1f, true, 4));
            Sound.Music(130.8f, 112, false, (int)Seed);
        }

        // ---------- the world ----------

        static Vector3 At(int x, int y, float z = 0) => new Vector3(x / U, y / U, z);

        void KitWorld()
        {
            things.Clear();
            before.Clear();
            seenJumps = State.Jumps; seenStomps = State.Stomps; seenFalls = State.Falls; seenFlags = State.Flags; seenSprings = State.Springs; seenCoins = State.Coins;
            heldX = 0;
            heroBefore = At(State.X, State.Y);
            look = heroBefore;
            wasGrounded = true;
            DrawSky();
            DrawGround();
            foreach (var t in State.Things) if (t.On) DrawThing(t);
            DrawHero();
        }

        void DrawSky()
        {
            var home = props.Node("Backdrop");
            sky = props.Part(home, "Sky", StudioShapes.Card(0.001f), StudioLook.Fade("sky", "skyTop"), new Vector3(0, 0, 40), new Vector3(60, 24, 1), default, false);
            sunDisc = props.Part(home, "SunDisc", StudioShapes.Disc(36), StudioLook.Surface("sun"), new Vector3(0, 0, 38), Vector3.one * 1.9f, default, false);
            far = Hills(home, "hillFar", 34, 3.4f, 2.2f, 5);
            near = Hills(home, "hillNear", 28, 1.9f, 1.6f, 9);
            var chance = new System.Random((int)Seed);
            for (int i = 0; i < State.Map[0].Length / 7 + 3; i++)
            {
                var c = props.Node("cloud", far);
                c.localPosition = new Vector3(i * 9f + (float)chance.NextDouble() * 5f - 12f, 4.6f + (float)chance.NextDouble() * 2.4f, 2f);
                for (int k = 0; k < 4; k++)
                    props.Part(c, "puff", StudioShapes.Disc(20), StudioLook.Surface("cloud"), new Vector3(k * 0.7f - 1f, k % 2 * 0.25f, k * 0.01f), Vector3.one * (1.1f + k % 3 * 0.35f), default, false);
            }
        }

        Transform Hills(Transform home, string colour, float z, float high, float rough, int seed)
        {
            var line = new List<float>();
            for (int k = 0; k < 160; k++) line.Add(high + (Mathf.PerlinNoise(k * 0.13f, seed + Seed % 50) - 0.4f) * rough * 2f + Mathf.Sin(k * 0.5f + seed) * 0.2f);
            var t = props.Node(colour, home);
            t.position = new Vector3(0, 0, z);
            props.Part(t, "line", StudioShapes.Skyline($"{colour}-{Seed}", 1.2f, line, 12f), StudioLook.Surface(colour), new Vector3(-30, 0, 0), Vector3.one, default, false);
            return t;
        }

        void DrawGround()
        {
            var home = props.Node("Ground");
            int wide = State.Map[0].Length, high = State.Map.Count;
            for (int x = -12; x < wide + 12; x++)
            {
                // One piece from the lowest tile up to the surface, and the grass on it.
                int top = -1;
                int col = Mathf.Clamp(x, 0, wide - 1);
                for (int y = 0; y < high; y++) if (Level.At(State, col, y) == Level.Ground) top = y;
                if (top >= 0)
                {
                    float h = top + 1f + 8f;
                    float deep = 1.15f + Mathf.PerlinNoise(x * 0.45f, 3f) * 0.7f;
                    void Earth(string colour, float from, float z) =>
                        props.Part(home, "earth", StudioShapes.Card(0.001f), StudioLook.Surface(colour), new Vector3(x + 0.5f, top + 1 - from - (h - from) / 2f, z), new Vector3(1.01f, h - from, 1), default, false);
                    Earth("ground", 0f, 1f);
                    Earth("groundDark", deep, 0.9f);
                    Earth("groundDeep", deep + 1.6f, 0.8f);
                    int spot = (x * 37 + (int)Seed * 11) & 15;
                    if (spot < 6) props.Part(home, "stone", StudioShapes.Card(0.4f), StudioLook.Surface(spot < 3 ? "ground" : "groundDeep", spot < 3 ? 1.15f : 1.1f), new Vector3(x + 0.3f + spot * 0.07f, top + 0.2f - spot * 0.35f, 0.7f), new Vector3(0.34f + spot * 0.03f, 0.2f, 1), default, false);
                    props.Part(home, "lip", StudioShapes.Card(0.35f), StudioLook.Surface("grassDark"), new Vector3(x + 0.5f, top + 0.78f, 0.6f), new Vector3(1.1f, 0.36f, 1), default, false);
                    props.Part(home, "grass", StudioShapes.Card(0.3f), StudioLook.Surface("groundTop"), new Vector3(x + 0.5f, top + 0.9f, 0.5f), new Vector3(1.12f, 0.3f, 1), default, false);
                    DrawGreen(home, x, top + 1, spot);
                    if ((x * 7 + (int)Seed) % 5 == 0)
                        props.Part(home, "blade", StudioShapes.Flat("blade", new[] { new Vector2(-0.12f, 0), new Vector2(0.12f, 0), new Vector2(0.05f, 0.45f) }), StudioLook.Surface("groundTop", 1.2f), new Vector3(x + 0.35f, top + 1f, 0.6f), Vector3.one, default, false);
                }
                if (x < 0 || x >= wide) continue;
                for (int y = 0; y < high; y++) DrawTile(home, Level.At(State, x, y), x, y);
            }
            props.Settle(home, false);
        }

        /// <summary>Now and then a bush or a tree behind the way.</summary>
        void DrawGreen(Transform home, int x, int y, int spot)
        {
            if (spot == 7 || spot == 12)
                for (int k = 0; k < 3; k++)
                    props.Part(home, "bush", StudioShapes.Disc(18), StudioLook.Surface(k == 1 ? "bush" : "bushDark"), new Vector3(x + 0.1f + k * 0.45f, y + (k == 1 ? 0.25f : 0.08f), 2f - k * 0.01f), Vector3.one * (k == 1 ? 1.15f : 0.85f), default, false);
            if (spot != 10) return;
            props.Part(home, "trunk", StudioShapes.Flat("trunk", new[] { new Vector2(-0.2f, 0), new Vector2(0.2f, 0), new Vector2(0.11f, 2f), new Vector2(-0.11f, 2f) }), StudioLook.Surface("trunk"), new Vector3(x + 0.5f, y, 2.4f), Vector3.one, default, false);
            var crown = new[] { new Vector3(-0.6f, 2f, 1.5f), new Vector3(0.62f, 2.1f, 1.45f), new Vector3(0, 2.75f, 1.75f) };
            for (int k = 0; k < 3; k++) props.Part(home, "crown", StudioShapes.Disc(22), StudioLook.Surface(k == 2 ? "bush" : "bushDark"), new Vector3(x + 0.5f + crown[k].x, y + crown[k].y, 2.3f - k * 0.02f), Vector3.one * crown[k].z, default, false);
        }

        void DrawTile(Transform home, char c, int x, int y)
        {
            var at = new Vector3(x + 0.5f, y, 0);
            if (c == Level.Shelf) props.Part(home, "shelf", StudioShapes.Card(0.2f), StudioLook.Surface("shelf"), at + new Vector3(0, 0.86f, 0.4f), new Vector3(1.04f, 0.3f, 1), default, false);
            else if (c == Level.Spike)
                for (int k = 0; k < 3; k++)
                    props.Part(home, "spike", StudioShapes.Flat("spike", new[] { new Vector2(-0.17f, 0), new Vector2(0.17f, 0), new Vector2(0, 0.6f) }), StudioLook.Surface("danger", 0.85f + k * 0.15f), at + new Vector3(k * 0.33f - 0.33f, 0, 0.3f), Vector3.one, default, false);
            else if (c == Level.Spring)
            {
                props.Part(home, "spring", StudioShapes.Card(0.1f), StudioLook.Surface("heroDark"), at + new Vector3(0, 0.15f, 0.3f), new Vector3(0.5f, 0.3f, 1), default, false);
                props.Part(home, "pad", StudioShapes.Card(0.2f), StudioLook.Surface("flag"), at + new Vector3(0, 0.36f, 0.28f), new Vector3(0.9f, 0.16f, 1), default, false);
            }
            else if (c == Level.Flag)
            {
                props.Part(home, "pole", StudioShapes.Card(0.1f), StudioLook.Surface("heroDark"), at + new Vector3(0, 1f, 0.4f), new Vector3(0.09f, 2f, 1), default, false);
                props.Part(home, "cloth", StudioShapes.Flat("cloth", new[] { new Vector2(0, 0), new Vector2(0.9f, 0.3f), new Vector2(0, 0.62f) }), StudioLook.Surface("flag"), at + new Vector3(0.04f, 1.35f, 0.35f), Vector3.one, default, false);
            }
            else if (c == Level.Door)
            {
                var gate = props.Node("door", props.Root);
                gate.position = at;
                props.Part(gate, "post", StudioShapes.Card(0.2f), StudioLook.Surface("heroDark"), new Vector3(0, 1.3f, 0.42f), new Vector3(1.7f, 2.7f, 1), default, false);
                doorGlow = props.Part(gate, "light", StudioShapes.Card(0.3f), StudioLook.Glow("door", 1.6f), new Vector3(0, 1.2f, 0.4f), new Vector3(1.2f, 2.3f, 1), default, false);
            }
        }

        void DrawThing(Thing o)
        {
            var t = props.Thing(o.Kind, o.Id, at =>
            {
                if (o.Kind == "coin")
                {
                    props.Part(at, "rim", StudioShapes.Disc(20), StudioLook.Surface("accent"), Vector3.zero, Vector3.one * 0.56f, default, false);
                    props.Part(at, "face", StudioShapes.Disc(20), StudioLook.Glow("reward", 1.2f), new Vector3(0, 0, -0.02f), Vector3.one * 0.42f, default, false);
                    return;
                }
                props.Part(at, "body", StudioShapes.Card(0.42f), StudioLook.Surface("foe"), new Vector3(0, 0.38f, 0), new Vector3(0.86f, 0.72f, 1), default, false);
                for (int k = -1; k <= 1; k++)
                    props.Part(at, "horn", StudioShapes.Flat("horn", new[] { new Vector2(-0.12f, 0), new Vector2(0.12f, 0), new Vector2(0, 0.26f) }), StudioLook.Surface("foeDark"), new Vector3(k * 0.26f, 0.68f - Mathf.Abs(k) * 0.08f, 0.02f), Vector3.one, default, false);
                for (int k = -1; k <= 1; k += 2)
                {
                    props.Part(at, "eye", StudioShapes.Disc(14), StudioLook.Surface("face"), new Vector3(k * 0.17f - 0.06f, 0.44f, -0.02f), Vector3.one * 0.24f, default, false);
                    props.Part(at, "pupil", StudioShapes.Disc(10), StudioLook.Surface("heroDark"), new Vector3(k * 0.17f - 0.1f, 0.43f, -0.04f), Vector3.one * 0.11f, default, false);
                }
            });
            things[o.Id] = t;
            before[o.Id] = At(o.X, o.Y);
            t.position = At(o.X, o.Y, -0.5f);
        }

        void DrawHero()
        {
            hero = props.Thing("hero", "hero", at =>
            {
                body = props.Node("body", at);
                props.Part(body, "suit", StudioShapes.Card(0.4f), StudioLook.Surface("hero"), new Vector3(0, 0.44f, 0), new Vector3(0.7f, 0.86f, 1), default, false);
                props.Part(body, "belly", StudioShapes.Card(0.45f), StudioLook.Surface("face"), new Vector3(0.05f, 0.3f, -0.01f), new Vector3(0.42f, 0.4f, 1), default, false);
                for (int k = -1; k <= 1; k += 2) props.Part(body, "foot", StudioShapes.Card(0.4f), StudioLook.Surface("heroDark"), new Vector3(k * 0.17f, 0.05f, 0.01f), new Vector3(0.26f, 0.16f, 1), default, false);
                scarf = props.Part(body, "scarf", StudioShapes.Flat("scarf", new[] { new Vector2(0, 0.12f), new Vector2(-0.75f, 0.2f), new Vector2(-0.6f, 0f), new Vector2(-0.75f, -0.14f), new Vector2(0, -0.1f) }), StudioLook.Surface("accent"), new Vector3(-0.18f, 0.5f, 0.02f), Vector3.one, default, false);
                eyes = props.Node("eyes", body);
                eyes.localPosition = new Vector3(0.1f, 0.62f, -0.03f);
                for (int k = 0; k < 2; k++)
                {
                    props.Part(eyes, "eye", StudioShapes.Disc(14), StudioLook.Surface("face"), new Vector3(k * 0.2f - 0.04f, 0, 0), new Vector3(0.2f, 0.24f, 1), default, false);
                    props.Part(eyes, "pupil", StudioShapes.Disc(10), StudioLook.Surface("heroDark"), new Vector3(k * 0.2f, 0, -0.02f), new Vector3(0.09f, 0.13f, 1), default, false);
                }
            });
            hero.position = At(State.X, State.Y, -1f);
        }

        // ---------- input and events ----------

        void KitInput()
        {
            float x = Controls.Read("move").x;
            int want = x > 0.35f ? 1 : x < -0.35f ? -1 : 0;
            if (want == heldX) return;
            heldX = want;
            Ask(SimAction.Of("move", want));
        }

        void KitTicked()
        {
            foreach (var o in State.Things)
            {
                if (!things.TryGetValue(o.Id, out var t)) continue;
                if (o.On) continue;
                bool coin = o.Kind == "coin";
                juice.Burst(t.position + Vector3.up * 0.3f, coin ? StudioLook.Glow("reward", 1.2f) : StudioLook.Surface("foe"), coin ? 8 : 16, coin ? 4f : 6f, coin ? 0.13f : 0.2f);
                Destroy(t.gameObject);
                things.Remove(o.Id);
            }
            var feet = At(State.X, State.Y, -1f);
            if (State.Coins > seenCoins) Sound.Play("coin", 1f, 1f + (State.Coins % 8) * 0.03f);
            if (State.Jumps > seenJumps) { Sound.Play("jump"); juice.Burst(feet, StudioLook.Surface("cloud"), 6, 2.4f, 0.16f, 0.35f, 0.2f, 2f); }
            if (State.Springs > seenSprings) { Sound.Play("jump", 1f, 1.4f); juice.Burst(feet, StudioLook.Surface("flag"), 8, 3f, 0.16f); }
            if (State.Stomps > seenStomps) { Sound.Play("stomp"); juice.Shake(0.3f); }
            if (State.Falls > seenFalls)
            {
                Sound.Play("hurt");
                juice.Shake(0.8f);
                juice.Burst(heroBefore + Vector2.up * 0.4f, StudioLook.Surface("hero"), 22, 8f, 0.2f, 0.8f);
                heroBefore = feet;
            }
            if (State.Flags > seenFlags) { Sound.Play("flag"); Hud.Tip("From here you start again", 2.5f); juice.Burst(feet + Vector3.up * 1.6f, StudioLook.Surface("flag"), 18, 6f, 0.18f); }
            if (State.Grounded && !wasGrounded)
            {
                Sound.Play("land", 0.6f);
                landed = 0.14f;
                juice.Burst(feet, StudioLook.Surface("cloud"), 7, 2.6f, 0.15f, 0.35f, 0.1f, 2f);
            }
            wasGrounded = State.Grounded;
            seenCoins = State.Coins; seenJumps = State.Jumps; seenStomps = State.Stomps; seenFalls = State.Falls; seenFlags = State.Flags; seenSprings = State.Springs;
        }

        string KitVerdict() => $"{State.Coins} of {State.CoinsInLevel} coins, {State.Stomps} walkers, in {State.Tick / Sim.TicksPerSecond} seconds";

        // ---------- every frame ----------

        int drawnTick = -1;
        readonly Dictionary<string, Vector2> latest = new Dictionary<string, Vector2>();
        Vector2 heroLatest;

        void KitDraw(float alpha, float dt)
        {
            if (drawnTick != State.Tick)
            {
                bool next = State.Tick > drawnTick && State.Tick - drawnTick < 4;
                foreach (var o in State.Things)
                {
                    if (!o.On || o.Kind == "coin") continue;
                    before[o.Id] = next && latest.TryGetValue(o.Id, out var was) ? was : (Vector2)At(o.X, o.Y);
                    latest[o.Id] = At(o.X, o.Y);
                }
                var here = (Vector2)At(State.X, State.Y);
                heroBefore = next && (here - heroLatest).sqrMagnitude < 4f ? heroLatest : here;
                heroLatest = here;
                drawnTick = State.Tick;
            }
            float t = Time.time;
            foreach (var o in State.Things)
            {
                if (!o.On || !things.TryGetValue(o.Id, out var at)) continue;
                if (o.Kind == "coin")
                {
                    at.localScale = new Vector3(Mathf.Max(0.12f, Mathf.Abs(Mathf.Cos(t * 3f + o.X * 0.004f))), 1, 1);
                    at.position = At(o.X, o.Y, -0.5f) + Vector3.up * Mathf.Sin(t * 2.4f + o.X * 0.01f) * 0.07f;
                    continue;
                }
                var p = Vector2.Lerp(before[o.Id], latest[o.Id], alpha);
                at.position = new Vector3(p.x, p.y + Mathf.Abs(Mathf.Sin(t * 9f)) * 0.06f, -0.5f);
                at.localScale = new Vector3(o.VX > 0 ? -1 : 1, 1f + Mathf.Sin(t * 9f) * 0.05f, 1);
            }
            DrawHeroFrame(alpha, dt, t);
            DrawCamera(dt);
            if (doorGlow != null) doorGlow.localScale = new Vector3(1.2f + Mathf.Sin(t * 3f) * 0.05f, 2.3f, 1);
            Hud.Say("coins", $"{State.Coins} / {State.CoinsInLevel} coins");
            Hud.Say("lives", $"Lives {State.Lives}");
            Hud.Say("time", $"{Mathf.Max(0, State.Tuning.TimeLimit - State.Tick / Sim.TicksPerSecond)}");
        }

        void DrawHeroFrame(float alpha, float dt, float t)
        {
            var p = Vector2.Lerp(heroBefore, heroLatest, alpha);
            hero.position = new Vector3(p.x, p.y, -1f);
            hero.localScale = new Vector3(State.Facing, 1, 1);
            hero.gameObject.SetActive(State.Safe == 0 || State.Safe / 4 % 2 == 0);
            if (body == null) return; // a model of its own moves itself
            float run = Mathf.Abs(State.VX) / Mathf.Max(1f, State.Tuning.RunSpeed), rise = State.VY / U;
            walked += run * dt * 16f;
            landed = Mathf.Max(0f, landed - dt);
            float tall = State.Grounded ? 1f - landed * 2.4f + Mathf.Sin(walked * 2f) * 0.05f * run : Mathf.Clamp(1f + rise * 0.9f, 0.86f, 1.26f);
            body.localScale = Vector3.Lerp(body.localScale, new Vector3(2f - tall, tall, 1), 1f - Mathf.Exp(-24f * dt));
            body.localRotation = Quaternion.Euler(0, 0, -8f * run + Mathf.Sin(walked) * 4f * run);
            body.localPosition = new Vector3(0, State.Grounded ? Mathf.Abs(Mathf.Sin(walked)) * 0.08f * run : 0, 0);
            scarf.localRotation = Quaternion.Euler(0, 0, Mathf.Sin(t * 11f) * 9f - rise * 60f);
            eyes.localPosition = new Vector3(0.1f, 0.62f + Mathf.Clamp(rise * 0.4f, -0.06f, 0.06f), -0.03f);
            eyes.localScale = new Vector3(1, (Time.time + 1f) % 3.7f < 0.12f ? 0.1f : 1f, 1);
        }

        void DrawCamera(float dt)
        {
            float half = cameraDistance, wide = half * view.aspect;
            var want = new Vector2(hero.position.x + State.VX / U * 26f, hero.position.y + cameraHeight);
            want.x = Mathf.Clamp(want.x, wide - 3f, Mathf.Max(wide - 3f, State.Map[0].Length + 3f - wide));
            want.y = Mathf.Max(want.y, half - 2.5f);
            look.x = StudioJuice.Ease(look.x, want.x, 4.5f, dt);
            look.y = StudioJuice.Ease(look.y, want.y, State.Grounded ? 5f : 2f, dt);
            if (OwnCamera)
            {
                view.orthographic = true;
                view.orthographicSize = half;
                view.transform.SetPositionAndRotation(new Vector3(look.x, look.y, -10f), Quaternion.identity);
            }
            sky.position = new Vector3(look.x, look.y, 40);
            sunDisc.position = new Vector3(look.x + wide * 0.5f, look.y + half * 0.55f, 38);
            sky.localScale = new Vector3(wide * 2f + 2f, half * 2f + 2f, 1);
            far.position = new Vector3(look.x * 0.82f, look.y * 0.75f, 34);
            near.position = new Vector3(look.x * 0.6f, look.y * 0.5f - 0.3f, 28);
        }

        // ---------- for the playtester ----------

        void KitFill(StudioStateFrame frame)
        {
            frame.Entities.Add(new StudioEntity
            {
                Id = "hero", Kind = "hero", State = State.Grounded ? Mathf.Abs(State.VX) > 2 ? "running" : "standing" : "in-the-air",
                Pos = new double[] { State.X / U, State.Y / U, 0 }, Vel = new double[] { State.VX / U * Sim.TicksPerSecond, State.VY / U * Sim.TicksPerSecond, 0 },
                Min = new double[] { State.X / U - 0.32, State.Y / U, -0.5 }, Max = new double[] { State.X / U + 0.32, State.Y / U + 0.86, 0.5 }, View = hero.gameObject,
            });
            foreach (var o in State.Things)
            {
                if (!o.On) continue;
                things.TryGetValue(o.Id, out var t);
                float h = o.Kind == "coin" ? 0.25f : 0.4f, y = o.Kind == "coin" ? o.Y / U - 0.25f : o.Y / U;
                frame.Entities.Add(new StudioEntity
                {
                    Id = o.Id, Kind = o.Kind, State = "on", Pos = new double[] { o.X / U, o.Y / U, 0 },
                    Min = new double[] { o.X / U - h, y, -0.5 }, Max = new double[] { o.X / U + h, y + h * 2, 0.5 }, View = t != null ? t.gameObject : null,
                });
            }
            frame.Counters["coins"] = State.Coins;
            frame.Counters["lives"] = State.Lives;
            frame.Counters["jumps"] = State.Jumps;
            frame.Counters["way"] = Math.Round((double)State.X / U / State.Map[0].Length, 3);
            frame.Milestones["first-coin"] = State.Coins > 0;
            frame.Milestones["checkpoint"] = State.Flags > 0;
        }

        string KitAct(string action)
        {
            if (action == "right") Ask(SimAction.Of("move", 1));
            else if (action == "left") Ask(SimAction.Of("move", -1));
            else if (action == "stop") Ask(SimAction.Of("move", 0));
            else if (action == "jump") Ask(SimAction.Of("jump"));
            else return $"this game's actions are right, left, stop and jump (not {action})";
            return null;
        }
    }
}
