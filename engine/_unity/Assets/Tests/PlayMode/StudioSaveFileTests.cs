// A save that was cut off or damaged never stops the game: the backup beside it is loaded (Assets/Game/StudioSaveFile.cs).
using System;
using System.IO;
using NUnit.Framework;

namespace Studio.Game.Tests
{
    public class StudioSaveFileTests
    {
        string folder;
        string file;

        [SetUp]
        public void Begin()
        {
            folder = Path.Combine(Path.GetTempPath(), "studio-save-" + Guid.NewGuid().ToString("N"));
            file = Path.Combine(folder, "slot.json");
            StudioSaveFile.Write(file, "{\"n\":\"old\"}");
            StudioSaveFile.Write(file, "{\"n\":\"new\"}");
        }

        [TearDown]
        public void End() => Directory.Delete(folder, true);

        static string Parse(string text) => (string)((System.Collections.Generic.Dictionary<string, object>)StudioJson.Parse(text))["n"];

        [Test]
        public void AGoodSaveIsReadAndTheOneBeforeItIsKept()
        {
            Assert.AreEqual("new", StudioSaveFile.Read(file, Parse, out var why));
            Assert.IsNull(why);
            Assert.AreEqual("{\"n\":\"old\"}", File.ReadAllText(StudioSaveFile.BackupOf(file)));
        }

        [TestCase("")]
        [TestCase("{\"n\":\"ne")]
        [TestCase("not a save")]
        [TestCase("[1,2]")]
        [TestCase("{\"other\":1}")]
        public void ADamagedSaveFallsBackToTheBackup(string text)
        {
            File.WriteAllText(file, text);
            Assert.AreEqual("old", StudioSaveFile.Read(file, Parse, out var why));
            StringAssert.StartsWith("loaded the backup", why);
        }

        [Test]
        public void TwoDamagedFilesAreSaidAndNothingIsThrown()
        {
            File.WriteAllText(file, "{");
            File.WriteAllText(StudioSaveFile.BackupOf(file), "{");
            Assert.IsNull(StudioSaveFile.Read(file, Parse, out var why));
            StringAssert.Contains("slot.json.bak", why);
        }

        [Test]
        public void ASaveOfALaterGameIsNotReplacedByItsBackup()
        {
            string Later(string text) => text.Contains("new") ? throw new InvalidOperationException("newer") : Parse(text);
            Assert.IsNull(StudioSaveFile.Read(file, Later, out var why));
            Assert.AreEqual("newer", why);
        }
    }
}
