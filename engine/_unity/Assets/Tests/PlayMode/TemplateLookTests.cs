// What the template draws, where a mistake shows only in a built player: every shape wears a material that ships with the game
// (a primitive's own default is pink in a player under URP), and the HUD grows with the screen.
using System.Collections;
using System.Linq;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;
using UnityEngine.UI;

namespace Studio.Game.Tests
{
    public class TemplateLookTests
    {
        GameDriver game;

        [UnitySetUp]
        public IEnumerator Begin()
        {
            if (GameDriver.Instance != null) Object.Destroy(GameDriver.Instance.gameObject);
            yield return null;
            game = new GameObject("Game").AddComponent<GameDriver>();
            yield return null;
            yield return null;
        }

        [UnityTearDown]
        public IEnumerator End()
        {
            Object.Destroy(game.gameObject);
            yield return null;
        }

        [Test]
        public void EveryShapeWearsAMaterialThatShips()
        {
            var shaders = Resources.LoadAll<Material>("").Select(m => m.shader).ToList();
            var shapes = StudioFind.All<MeshRenderer>().ToList();
            Assert.Greater(shapes.Count, 20, "the world is drawn");
            foreach (var r in shapes)
            {
                Assert.IsNotNull(r.sharedMaterial, r.name + " wears nothing");
                CollectionAssert.Contains(shaders, r.sharedMaterial.shader, r.name + " wears " + r.sharedMaterial);
            }
        }

        [Test]
        public void TheHudGrowsWithTheScreen()
        {
            var scaler = GameObject.Find("HUD").GetComponent<CanvasScaler>();
            Assert.AreEqual(CanvasScaler.ScaleMode.ScaleWithScreenSize, scaler.uiScaleMode);
            Assert.AreEqual(new Vector2(1920, 1080), scaler.referenceResolution);
        }
    }
}
