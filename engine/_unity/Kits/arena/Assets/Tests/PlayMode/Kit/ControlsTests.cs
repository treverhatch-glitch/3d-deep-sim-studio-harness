// Moving, dashing and the upgrades, pressed the way a player presses it: each control of this game as the Game Bible names it (studio/bible/controls.json).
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
            Press(keyboard.wKey);
            yield return Ticks(20);
            int x = game.State.X, z = game.State.Z;
            Release(keyboard.wKey);
            Report("walk", x > 0 && z > 0, $"W goes away from the camera, which stands at a corner: {x}, {z}");
        }

        [UnityTest]
        public IEnumerator WalkWithAStick()
        {
            yield return Begin();
            Set(pad.leftStick, new Vector2(0, -1));
            yield return Ticks(20);
            Report("walk-stick", game.State.X < 0 && game.State.Z < 0, $"the stick down comes to the camera: {game.State.X}, {game.State.Z}");
        }

        [UnityTest]
        public IEnumerator Dash()
        {
            yield return Begin();
            Press(keyboard.spaceKey);
            yield return Ticks(8);
            Release(keyboard.spaceKey);
            int far = Mathf.Abs(game.State.X) + Mathf.Abs(game.State.Z);
            Report("dash", game.State.Dashes == 1 && far > 256, $"{game.State.Dashes} dash, {far / 256f:0.0} metres");
        }

        [UnityTest]
        public IEnumerator TakeAnUpgrade()
        {
            yield return Begin();
            game.State.Choosing = true;
            game.State.Offer1 = "faster";
            game.State.Offer2 = "harder";
            game.State.Offer3 = "heal";
            yield return null;
            yield return null;
            bool shown = game.Hud.MenuOpen && game.Hud.Buttons.Count == 3;
            Press(keyboard.digit2Key);
            yield return null;
            Release(keyboard.digit2Key);
            yield return Ticks(3);
            yield return null;
            Report("upgrade", shown && game.State.Harder == 1 && !game.Hud.MenuOpen, $"menu shown: {shown}; harder {game.State.Harder} after pressing 2");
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
