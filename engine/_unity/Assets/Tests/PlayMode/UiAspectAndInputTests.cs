// The interface on the screens the game ships to, and without a mouse: at 16:9, 16:10 (a handheld) and 21:9 every button is
// inside the safe area and every text fits its place, also when a translation is 1.4 times as long; a gamepad reaches
// every button from the first one and presses it. The canvases are drawn into a texture of each size, so this runs in
// a batch run with no display too. The text twin is unity-l10n.mjs (string tables, fonts, measured widths).
using System.Collections;
using System.Collections.Generic;
using NUnit.Framework;
using Studio.Sim;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.TestTools;
using UnityEngine.UI;

namespace Studio.Game.Tests
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public class UiAspectAndInputTests : InputTestFixture
    {
        /// <summary>How much longer a translated text may be (studio/game.json l10n.pseudo).</summary>
        const float Longer = 1.4f;
        /// <summary>The share of the screen's edge that a television or a rounded corner may hide.</summary>
        const float EdgeShare = 0.005f;
        const float Slack = 0.5f;

        Gamepad pad;
        GameDriver game;
        readonly List<Object> made = new List<Object>();

        public override void Setup()
        {
            base.Setup(); // no devices, a known state
            InputSystem.AddDevice<Keyboard>();
            InputSystem.AddDevice<Mouse>();
            pad = InputSystem.AddDevice<Gamepad>();
        }

        IEnumerator Begin()
        {
            if (GameDriver.Instance != null) Object.Destroy(GameDriver.Instance.gameObject);
            yield return null;
            game = new GameObject("Game").AddComponent<GameDriver>();
            yield return null;
            yield return null;
        }

        [UnityTearDown]
        public IEnumerator Stop()
        {
            if (game != null) Object.Destroy(game.gameObject);
            foreach (var o in made) if (o != null) Object.Destroy(o);
            made.Clear();
            yield return null;
        }

        /// <summary>Every overlay canvas drawn by a camera whose picture is width x height.</summary>
        IEnumerator Show(int width, int height)
        {
            var picture = new RenderTexture(width, height, 24);
            var cam = new GameObject("UiSizeCamera").AddComponent<Camera>();
            cam.targetTexture = picture;
            made.Add(cam.gameObject);
            made.Add(picture);
            foreach (var c in StudioFind.All<Canvas>())
            {
                if (!c.isRootCanvas || c.renderMode == RenderMode.WorldSpace) continue;
                c.renderMode = RenderMode.ScreenSpaceCamera;
                c.worldCamera = cam;
            }
            yield return null;
            Canvas.ForceUpdateCanvases();
        }

        static Rect Inside(RectTransform item, RectTransform canvas)
        {
            var b = RectTransformUtility.CalculateRelativeRectTransformBounds(canvas, item);
            return Rect.MinMaxRect(b.min.x, b.min.y, b.max.x, b.max.y);
        }

        static void CheckScreen(string size, List<string> found)
        {
            foreach (var g in StudioFind.All<Graphic>())
            {
                var canvas = g.canvas != null ? g.canvas.rootCanvas : null;
                if (canvas == null || !g.isActiveAndEnabled || canvas.renderMode == RenderMode.WorldSpace) continue;
                var text = g as Text;
                if (text == null && g.GetComponentInParent<Selectable>() == null) continue; // a backdrop may leave the screen
                if (text != null && string.IsNullOrEmpty(text.text)) continue;
                var root = (RectTransform)canvas.transform;
                var screen = root.rect;
                float edge = screen.height * EdgeShare;
                var at = Inside(g.rectTransform, root);
                if (at.xMin < screen.xMin + edge - Slack || at.xMax > screen.xMax - edge + Slack
                    || at.yMin < screen.yMin + edge - Slack || at.yMax > screen.yMax - edge + Slack)
                    found.Add($"{size}: {g.name} leaves the safe area ({at} in {screen})");
                if (text != null) CheckText(size, text, found);
            }
        }

        static void CheckText(string size, Text text, List<string> found)
        {
            var place = text.rectTransform.rect.size;
            var settings = text.GetGenerationSettings(new Vector2(place.x, 0));
            float ppu = Mathf.Max(0.01f, text.pixelsPerUnit);
            bool wraps = text.horizontalOverflow == HorizontalWrapMode.Wrap;
            var longer = text.text + new string('e', Mathf.CeilToInt(text.text.Length * (Longer - 1f)));
            foreach (var (what, words) in new[] { ("", text.text), (" when it is 1.4 times as long", longer) })
            {
                float wide = text.cachedTextGeneratorForLayout.GetPreferredWidth(words, settings) / ppu;
                float high = text.cachedTextGeneratorForLayout.GetPreferredHeight(words, settings) / ppu;
                bool fits = wide <= place.x + Slack || (wraps && high <= place.y + Slack);
                if (!fits) found.Add($"{size}: the text \"{text.text}\" does not fit its place{what} ({wide:0} of {place.x:0} wide)");
            }
        }

        [UnityTest]
        public IEnumerator EveryScreenShapeShowsAllOfTheInterface()
        {
            yield return Begin();
            var found = new List<string>();
            foreach (var (w, h) in new[] { (1920, 1080), (1280, 800), (2560, 1080) })
            {
                yield return Show(w, h);
                CheckScreen($"{w}x{h}", found);
                game.TogglePause();
                yield return null;
                CheckScreen($"{w}x{h}, the menu", found);
                game.TogglePause();
            }
            CollectionAssert.IsEmpty(found, string.Join("; ", found));
        }

        [UnityTest]
        public IEnumerator AGamepadReachesEveryButtonAndPressesOne()
        {
            yield return Begin();
            game.TogglePause();
            for (int i = 0; i < 3; i++) yield return new WaitForFixedUpdate();
            yield return null;
            Assert.IsTrue(game.State.Paused);
            var all = new List<Selectable>();
            foreach (var s in StudioFind.All<Selectable>())
                if (s.IsActive() && s.IsInteractable()) all.Add(s);
            Assert.Greater(all.Count, 0, "the pause menu has buttons");
            Assert.IsNotNull(EventSystem.current, "an event system reads the gamepad");

            var reached = new HashSet<Selectable> { all[0] };
            var next = new Queue<Selectable>(reached);
            while (next.Count > 0)
            {
                var s = next.Dequeue();
                foreach (var to in new[] { s.FindSelectableOnUp(), s.FindSelectableOnDown(), s.FindSelectableOnLeft(), s.FindSelectableOnRight() })
                    if (to != null && reached.Add(to)) next.Enqueue(to);
            }
            foreach (var s in all) Assert.IsTrue(reached.Contains(s), $"{s.name} cannot be reached with a gamepad or the arrow keys");

            Assert.AreEqual(game.Hud.Buttons[0].gameObject, EventSystem.current.currentSelectedGameObject, "the menu's first button has the focus");
            Press(pad.buttonSouth);
            yield return null;
            Release(pad.buttonSouth);
            for (int i = 0; i < 3; i++) yield return new WaitForFixedUpdate();
            Assert.IsFalse(game.State.Paused, "the selected button answers the gamepad");
            Assert.AreEqual(0, Sim.Sampled(game.State), "a button pressed in a menu does nothing in the game");
        }
    }
}
