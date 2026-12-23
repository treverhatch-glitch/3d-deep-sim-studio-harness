// Walking, looking, running and jumping, pressed the way a player presses it: each control of this game as the Game Bible names it (studio/bible/controls.json).
using System.Collections;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.TestTools;

namespace Studio.Game.Tests
{
    public class ControlsTests : ControlsFixture
    {
        [UnityTest]
        public IEnumerator Walk()
        {
            yield return Begin();
            int x = game.State.X, z = game.State.Z;
            Press(keyboard.wKey);
            yield return Ticks(20);
            Release(keyboard.wKey);
            // It looks at the middle of the island: forward is towards it.
            long before = (long)x * x + (long)z * z, after = (long)game.State.X * game.State.X + (long)game.State.Z * game.State.Z;
            Report("walk", after < before, $"from {x}, {z} to {game.State.X}, {game.State.Z}");
        }

        [UnityTest]
        public IEnumerator Look()
        {
            yield return Begin();
            var turn = Camera.main.transform.eulerAngles.y;
            Set(pad.rightStick, new Vector2(1, 0));
            for (int i = 0; i < 20; i++) yield return null;
            Report("look", Mathf.Abs(Mathf.DeltaAngle(turn, Camera.main.transform.eulerAngles.y)) > 0.5f, "the right stick turns the camera");
        }

        [UnityTest]
        public IEnumerator Run()
        {
            yield return Begin();
            int breath = game.State.Breath;
            Press(keyboard.leftShiftKey);
            Press(keyboard.wKey);
            yield return Ticks(25);
            Release(keyboard.wKey);
            Release(keyboard.leftShiftKey);
            Report("run", game.State.Running && game.State.Breath < breath, $"breath {breath} -> {game.State.Breath}");
        }

        [UnityTest]
        public IEnumerator Jump()
        {
            yield return Begin();
            yield return Ticks(3);
            Press(pad.buttonSouth);
            yield return Ticks(4);
            Release(pad.buttonSouth);
            Report("jump", game.State.Jumps == 1 && !game.State.Grounded, $"{game.State.Jumps} jump, on the ground: {game.State.Grounded}");
        }

        [UnityTest]
        public IEnumerator Pause()
        {
            yield return Begin();
            Press(keyboard.escapeKey);
            yield return null;
            Release(keyboard.escapeKey);
            yield return Ticks(3);
            bool stood = game.State.Paused && game.Hud.MenuOpen;
            Press(pad.startButton);
            yield return null;
            Release(pad.startButton);
            yield return Ticks(3);
            Report("pause", stood && !game.State.Paused && !game.Hud.MenuOpen, "Esc stops the game with a menu, Start goes on");
        }
    }
}
