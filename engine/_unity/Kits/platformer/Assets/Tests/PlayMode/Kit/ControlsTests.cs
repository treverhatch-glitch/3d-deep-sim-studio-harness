// Running and jumping, pressed the way a player presses it: each control of this game as the Game Bible names it (studio/bible/controls.json).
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
        public IEnumerator Run()
        {
            yield return Begin();
            int at = game.State.X;
            Press(keyboard.dKey);
            yield return Ticks(30);
            int right = game.State.X;
            Release(keyboard.dKey);
            Press(keyboard.leftArrowKey);
            yield return Ticks(40);
            int left = game.State.X;
            Release(keyboard.leftArrowKey);
            Report("run", right > at && left < right, $"x {at}, after D {right}, after the left arrow {left}");
        }

        [UnityTest]
        public IEnumerator RunWithAStick()
        {
            yield return Begin();
            int at = game.State.X;
            Set(pad.leftStick, new Vector2(1, 0));
            yield return Ticks(30);
            Report("run-stick", game.State.X > at, $"x {at} -> {game.State.X} with the stick to the right");
        }

        [UnityTest]
        public IEnumerator Jump()
        {
            yield return Begin();
            yield return Ticks(5);
            int ground = game.State.Y;
            Press(keyboard.spaceKey);
            yield return Ticks(12);
            int held = game.State.Y;
            Release(keyboard.spaceKey);
            yield return Ticks(90);
            Press(pad.buttonSouth);
            yield return Ticks(4);
            int jumps = game.State.Jumps;
            Release(pad.buttonSouth);
            Report("jump", held > ground && jumps == 2, $"y {ground} -> {held} with space, {jumps} jumps after the gamepad's too");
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
