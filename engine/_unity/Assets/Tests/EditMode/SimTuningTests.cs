using System;
using System.Linq;
using NUnit.Framework;
using Studio.Sim;

namespace Studio.Sim.Tests
{
    public class SimTuningTests
    {
        [Test]
        public void EveryNumberOfTuningHasAKnobItsDefaultFits()
        {
            var knobs = SimTuning.Knobs().ToList();
            Assert.AreEqual(typeof(Tuning).GetFields().Length, knobs.Count, "a field of Tuning has no [Knob]");
            foreach (var k in knobs) Assert.That(SimTuning.Get(new Tuning(), k.Key), Is.InRange(k.Value.Min, k.Value.Max), k.Key.Name);
        }

        [Test]
        public void TheFileChangesWhatItNamesAndNothingElse()
        {
            var t = SimTuning.Read("\uFEFF{\r\n  \"camera.fov\": 40,\r\n  \"sim.SpawnCost\": 250\r\n}\r\n");
            Assert.AreEqual(250, t.SpawnCost);
            Assert.AreEqual(new Tuning().BaseIncome, t.BaseIncome);
            Assert.AreEqual(400, SimTuning.Read("{}").SpawnCost);
            Assert.AreEqual(400, SimTuning.Read("").SpawnCost);
        }

        [TestCase("{ \"sim.SpwnCost\": 1 }", "no number called SpwnCost")]
        [TestCase("{ \"sim.SpawnCost\": -5 }", "goes from 0 to 5000")]
        [TestCase("{ \"sim.SpawnCost\": \"cheap\" }", "not a \"name\": number pair")]
        [TestCase("[1]", "not one JSON object")]
        public void AFileThatMeansNothingIsRefusedByName(string json, string says)
        {
            StringAssert.Contains(says, Assert.Throws<FormatException>(() => SimTuning.Read(json)).Message);
        }

        [Test]
        public void ATunedNumberChangesTheGame()
        {
            Assert.Less(TicksToWin(SimTuning.Read("{ \"sim.SpawnCost\": 200 }")), TicksToWin(new Tuning()));
        }

        static int TicksToWin(Tuning tuning)
        {
            var state = Sim.CreateInitialState(1, tuning);
            for (int t = 1; t <= 600; t++)
            {
                Sim.Advance(state, Sim.ExpandPolicy(state, t));
                if (Sim.Outcome(state) != "") return t;
            }
            return 601;
        }
    }
}
