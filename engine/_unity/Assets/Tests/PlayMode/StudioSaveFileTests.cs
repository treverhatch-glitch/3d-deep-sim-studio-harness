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
            Assert.IsNull(StudioSaveFile.Write(file, "{\"n\":\"old\"}", 3));
            Assert.IsNull(StudioSaveFile.Write(file, "{\"n\":\"new\"}", 3));
        }

        [TearDown]
        public void End() => Directory.Delete(folder, true);

        static string Parse(string text) => (string)((System.Collections.Generic.Dictionary<string, object>)StudioJson.Parse(text))["n"];

        [Test]
        public void AGoodSaveIsReadAndTheOneBeforeItIsKept()
        {
            Assert.AreEqual("new", StudioSaveFile.Read(file, Parse, out var why));
            Assert.IsNull(why);
            StringAssert.StartsWith("{\"n\":\"old\"}\n#studio-save 3 ", File.ReadAllText(StudioSaveFile.BackupOf(file)));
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

        [Test]
        public void OneChangedLetterIsSeen()
        {
            File.WriteAllText(file, File.ReadAllText(file).Replace("new", "nay"));
            Assert.AreEqual("old", StudioSaveFile.Read(file, Parse, out var why));
            StringAssert.Contains("checksum", why);
        }

        [Test]
        public void ADamagedSaveNeverTakesTheBackupsPlace()
        {
            File.WriteAllText(file, "{\"n\":\"ne");
            Assert.IsNull(StudioSaveFile.Write(file, "{\"n\":\"third\"}", 3));
            Assert.AreEqual("third", StudioSaveFile.Read(file, Parse, out _));
            StringAssert.StartsWith("{\"n\":\"old\"}", File.ReadAllText(StudioSaveFile.BackupOf(file)));
        }

        [Test]
        public void AnOlderBuildNeverWritesOverALaterSave()
        {
            Assert.IsNull(StudioSaveFile.Write(file, "{\"n\":\"later\"}", 4));
            for (int i = 0; i < 3; i++) StringAssert.Contains("later version", StudioSaveFile.Write(file, "{\"n\":\"older build\"}", 3));
            Assert.AreEqual("later", StudioSaveFile.Read(file, Parse, out _));
        }

        [Test]
        public void AFileFromBeforeTheSealIsReadAndKeptAsTheBackup()
        {
            File.WriteAllText(file, "{\"n\":\"first\"}");
            Assert.AreEqual("first", StudioSaveFile.Read(file, Parse, out var why));
            Assert.IsNull(why);
            Assert.IsNull(StudioSaveFile.Write(file, "{\"n\":\"next\"}", 3));
            Assert.AreEqual("{\"n\":\"first\"}", File.ReadAllText(StudioSaveFile.BackupOf(file)));
        }

        [Test]
        public void ManyWritesAtOnceAllSucceedAndLeaveOneWholeSave()
        {
            var failed = new System.Collections.Concurrent.ConcurrentQueue<string>();
            System.Threading.Tasks.Parallel.For(0, 200, i =>
            {
                try { var why = StudioSaveFile.Write(file, "{\"n\":\"" + i + "\"}", 3); if (why != null) failed.Enqueue(why); }
                catch (Exception e) { failed.Enqueue(e.GetType().Name); }
            });
            CollectionAssert.IsEmpty(failed);
            Assert.IsNotNull(StudioSaveFile.Read(file, Parse, out var said));
            Assert.IsNull(said);
            Assert.AreEqual(2, Directory.GetFiles(folder).Length, "the save and its backup, and no next file left behind");
        }

        [Test]
        public void AnOlderGameSavesBesideALaterSaveAndComesBackToItsOwn()
        {
            var slots = new StudioSaveSlots(folder);
            var auto = slots.FileOf("auto");
            Assert.IsNull(StudioSaveFile.Write(auto, "{\"SchemaVersion\":99}", 99));
            Assert.IsNull(slots.Load("auto", out var why));
            StringAssert.Contains("newer game", why);
            Assert.AreEqual("", slots.SetAside("auto"));
            var state = Studio.Sim.Sim.CreateInitialState(8);
            Assert.IsNull(slots.Save("auto", state, 2, out var where));
            Assert.AreNotEqual(auto, where);
            Assert.AreEqual(8, slots.Load("auto", out _).State.Seed);
            Assert.AreEqual(99, StudioSaveFile.VersionIn(auto));
        }

        [Test]
        public void ASaveNobodyCanReadIsSetAsideAndNotLost()
        {
            var slots = new StudioSaveSlots(folder);
            File.WriteAllText(slots.FileOf("auto"), "{\"SchemaVersion\":" + Studio.Sim.Sim.CurrentSchemaVersion + ",\"State\":{}}");
            Assert.IsNull(slots.Load("auto", out var why));
            StringAssert.Contains("the save has no", why);
            var kept = slots.SetAside("auto");
            Assert.IsTrue(File.Exists(slots.FileOf(kept)));
            Assert.IsFalse(File.Exists(slots.FileOf("auto")));
        }

        [TestCase("../out")]
        [TestCase("a/b")]
        [TestCase("")]
        public void ASlotIsANameAndNotAPath(string slot) => Assert.Throws<ArgumentException>(() => new StudioSaveSlots(folder).FileOf(slot));
    }
}
