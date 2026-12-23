using System.Linq;
using NUnit.Framework;
using Studio.Editor;

namespace Studio.Sim.Tests
{
    public class ModelImportTests
    {
        [TestCase(true, true, true)]
        [TestCase(true, false, false, Description = "a rig or a readable mesh that somebody chose is kept")]
        [TestCase(false, true, false, Description = "a bought pack keeps the settings it came with")]
        [TestCase(false, false, false)]
        public void OnlyTheFirstImportOfTheStudiosArtTakesThePresets(bool studioArt, bool first, bool expected) =>
            Assert.AreEqual(expected, StudioModelImport.TakesPresets(studioArt, first));

        [Test]
        public void AGlbHasClipsOnlyInAFolderForRiggedModels()
        {
            int Clips(bool rigged) => StudioModelImport.GltfPresets(rigged).Single(p => p.Key == "importSettings.animationMethod").Value;
            Assert.AreEqual(2, Clips(true));
            Assert.AreEqual(0, Clips(false));
        }

        static string Said(bool studioArt, float scale, bool readable, bool rig, bool folder) =>
            string.Join(",", StudioModelImport.Kept(studioArt, scale, readable, rig, folder).Select(k => k.Key));

        [Test]
        public void WhatIsKeptIsWarnedAboutAndAPackIsNot()
        {
            Assert.AreEqual("", Said(true, 1f, false, true, true), "a rigged model in its folder is as it should be");
            Assert.AreEqual("model-scale,readable-mesh,rig-type", Said(true, 0.01f, true, false, true));
            Assert.AreEqual("", Said(false, 0.01f, true, false, true));
        }
    }

    public class TestVerdictTests
    {
        [TestCase(3, 0, 0, "Passed", null)]
        [TestCase(0, 0, 0, "Passed", "no test ran (0 skipped): the filter matches nothing")]
        [TestCase(0, 0, 4, "Skipped", "no test ran (4 skipped): the filter matches nothing")]
        [TestCase(3, 1, 0, "Failed", "1 test(s) failed")]
        [TestCase(3, 0, 0, "Failed", "0 test(s) failed")]
        [TestCase(3, 0, 1, "Inconclusive", "the run ended Inconclusive")]
        public void OnlyTestsThatRanAndPassedAreAPass(int passed, int failed, int skipped, string status, string why) =>
            Assert.AreEqual(why, StudioTestVerdict.Why(passed, failed, skipped, status));
    }
}
