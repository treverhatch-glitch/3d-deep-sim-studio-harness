// Every control the Game Bible lists (studio/bible/controls.json), pressed the way a player presses it: a key
// or a mouse click through the Input System's own event path (InputTestFixture), never a direct method call.
// Each result goes to $STUDIO_CONTROLS_OUT as { "controls": [{ "id", "ok", "why" }] }, which the harness's
// controls check (qa/controls-check.mjs, track "unity") compares with the Bible: a listed control with no
// passing result here fails the build. The game's own ControlsTests (Tests/PlayMode/Kit) has one [UnityTest] per control.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public abstract class ControlsFixture : InputTestFixture
    {
        static readonly List<(string id, bool ok, string why)> Results = new List<(string, bool, string)>();

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void ResetStatics() => Results.Clear();
        protected Keyboard keyboard;
        protected Mouse mouse;
        protected Gamepad pad;
        protected GameDriver game;

        public override void Setup()
        {
            base.Setup(); // resets the input system to a known state with no devices
            keyboard = InputSystem.AddDevice<Keyboard>();
            mouse = InputSystem.AddDevice<Mouse>();
            pad = InputSystem.AddDevice<Gamepad>();
        }

        // The game booted before the fixture reset the input system: each test starts a new one, after the
        // reset, so its input actions bind to the test's keyboard and mouse.
        protected IEnumerator Begin()
        {
            if (GameDriver.Instance != null) UnityEngine.Object.Destroy(GameDriver.Instance.gameObject);
            yield return null;
            game = new GameObject("Game").AddComponent<GameDriver>();
            yield return null;
        }

        [UnityTearDown]
        public IEnumerator Stop()
        {
            if (game != null) UnityEngine.Object.Destroy(game.gameObject);
            yield return null;
        }

        protected static IEnumerator Ticks(int n)
        {
            for (int i = 0; i < n; i++) yield return new WaitForFixedUpdate();
            yield return null; // within a fixed update the Input System looks at other state than the test's devices have
        }

        protected void Report(string id, bool ok, string why)
        {
            Results.Add((id, ok, why));
            Assert.IsTrue(ok, $"{id}: {why}");
        }

        [OneTimeTearDown]
        public void WriteResults()
        {
            var file = Environment.GetEnvironmentVariable("STUDIO_CONTROLS_OUT");
            if (string.IsNullOrEmpty(file)) return;
            var sb = new StringBuilder("{\"controls\":[");
            for (int i = 0; i < Results.Count; i++)
            {
                var r = Results[i];
                if (i > 0) sb.Append(',');
                sb.Append("{\"id\":\"").Append(r.id).Append("\",\"ok\":").Append(r.ok ? "true" : "false")
                  .Append(",\"why\":\"").Append((r.why ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"")).Append("\"}");
            }
            sb.Append("]}");
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
            File.WriteAllText(file, sb.ToString());
        }
    }
}
