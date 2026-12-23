// Every save of an older version loads in today's game with nothing lost. The saves are v<N>.json, and v<N>-<name>.json for
// another shape that version wrote, in Assets/Tests/EditMode/Saves/, or in studio/fixtures/saves/ for what is not there. They
// go through SimSave.Load, as a player's own save does. Pure NUnit, no engine: Edit Mode and `dotnet test` run the same file.
// The text twin (which fields a golden must hold) is unity-saves.mjs. A new golden: tools/SimCli save.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class SaveMigrationTests
    {
        static readonly string[] Folders = { "Assets/Tests/EditMode/Saves", "studio/fixtures/saves" };

        /// <summary>The golden saves by name, from the folders above the working folder and above the test assembly.</summary>
        static SortedDictionary<string, string> Goldens()
        {
            var found = new SortedDictionary<string, string>(StringComparer.Ordinal);
            foreach (var folder in Folders)
                foreach (var start in new[] { Directory.GetCurrentDirectory(), AppDomain.CurrentDomain.BaseDirectory })
                    for (var d = new DirectoryInfo(start); d != null; d = d.Parent)
                    {
                        var at = Path.Combine(d.FullName, folder);
                        if (!Directory.Exists(at)) continue;
                        foreach (var file in Directory.GetFiles(at, "v*.json"))
                            if (!found.ContainsKey(Path.GetFileName(file))) found.Add(Path.GetFileName(file), File.ReadAllText(file));
                    }
            if (found.Count == 0) Assert.Ignore($"no golden save in {string.Join(" or ", Folders)}");
            return found;
        }

        static string Today => $"v{Sim.CurrentSchemaVersion}.json";

        [Test]
        public void EveryOlderSaveIsTheSameGameToday()
        {
            var goldens = Goldens();
            Assert.IsTrue(goldens.ContainsKey(Today), $"{Today} is missing: record it with tools/SimCli save");
            var today = SimSave.Load(goldens[Today]);
            for (int v = 1; v < Sim.CurrentSchemaVersion; v++) Assert.IsTrue(goldens.ContainsKey($"v{v}.json"), $"v{v}.json is missing");
            foreach (var golden in goldens)
            {
                var now = SimSave.Load(golden.Value);
                Assert.AreEqual(Sim.CurrentSchemaVersion, now.SchemaVersion, golden.Key);
                Assert.AreEqual(today.StateHash, now.StateHash, $"{golden.Key} is the same game as {Today}");
                Assert.AreEqual(today.Tick, now.Tick, golden.Key);
            }
        }

        [Test]
        public void AMigratedSavePlaysOnLikeTheCurrentOne()
        {
            var goldens = Goldens();
            var expected = Sim.StartMidgame(SimSave.Load(goldens[Today]), 25).StateHash;
            foreach (var golden in goldens) Assert.AreEqual(expected, Sim.StartMidgame(SimSave.Load(golden.Value), 25).StateHash, golden.Key);
        }

        [Test]
        public void ANewFieldGetsItsValueBeforeTodaysClassesReadTheSave()
        {
            var old = (Dictionary<string, object>)SimText.Parse(SimSave.Text(Sim.CreateInitialState(5)));
            old["SchemaVersion"] = (double)Sim.CurrentSchemaVersion - 1;
            SimMigrations.State(old).Remove("Energy"); // the field an older version did not have
            var untouched = (Dictionary<string, object>)SimText.Parse(SimText.Write(Sim.CreateInitialState(5)));
            untouched.Remove("Energy");
            var e = Assert.Throws<InvalidOperationException>(() => SimText.Read<SimState>(untouched));
            StringAssert.Contains("SimState.Energy", e.Message);
            var steps = new[] { new SimMigrationStep(Sim.CurrentSchemaVersion - 1, Sim.CurrentSchemaVersion, s => SimMigrations.State(s)["Energy"] = 50d) };
            var now = SimText.Read<SimSaveEnvelope>(SimMigrations.Migrate(old, Sim.CurrentSchemaVersion, steps));
            Assert.AreEqual(50, now.State.Energy);
        }

        [Test]
        public void AFieldNobodyKnowsIsSaidAndNotDropped()
        {
            var save = (Dictionary<string, object>)SimText.Parse(SimSave.Text(Sim.CreateInitialState(5)));
            SimMigrations.State(save)["NotAField"] = 7d;
            var e = Assert.Throws<InvalidOperationException>(() => SimText.Read<SimSaveEnvelope>(save));
            StringAssert.Contains("NotAField", e.Message);
        }

        [Test]
        public void ASaveOfALaterGameIsRefused()
        {
            var save = (Dictionary<string, object>)SimText.Parse(SimSave.Text(Sim.CreateInitialState(5)));
            save["SchemaVersion"] = (double)Sim.CurrentSchemaVersion + 1;
            Assert.Throws<InvalidOperationException>(() => SimMigrations.Migrate(save));
        }

        [Test]
        public void ACutOffSaveIsNeverReadAsAWholeOne()
        {
            var text = Goldens()[Today].TrimEnd();
            for (int n = 0; n < text.Length; n += 97) Assert.Throws<FormatException>(() => SimSave.Load(text.Substring(0, n)), $"cut at {n}");
        }

        [Test]
        public void AChangedNumberIsNotTheSaveThatWasMade()
        {
            var text = SimSave.Text(Sim.CreateInitialState(5));
            Assert.Throws<FormatException>(() => SimSave.Load(text.Replace("\"Credits\":", "\"Credits\":9")));
        }
    }
}
