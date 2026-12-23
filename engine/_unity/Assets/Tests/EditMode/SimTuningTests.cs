// The numbers a slider moves: each has a range its default fits, a file sets what it names, and a tuned number is another game.
using System;
using System.Globalization;
using System.Linq;
using System.Reflection;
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

        /// <summary>The first number of Tuning, whatever this game calls it, and its default.</summary>
        static (FieldInfo field, KnobAttribute knob, double usual) First()
        {
            var k = SimTuning.Knobs().First();
            return (k.Key, k.Value, SimTuning.Get(new Tuning(), k.Key));
        }

        static string File(string name, double value) => "{ \"sim." + name + "\": " + value.ToString(CultureInfo.InvariantCulture) + " }";

        [Test]
        public void TheFileChangesWhatItNamesAndNothingElse()
        {
            var (field, knob, usual) = First();
            var t = SimTuning.Read("\uFEFF{\r\n  \"camera.fov\": 40,\r\n  \"sim." + field.Name + "\": " + knob.Min.ToString(CultureInfo.InvariantCulture) + "\r\n}\r\n");
            Assert.AreEqual(knob.Min, SimTuning.Get(t, field));
            foreach (var k in SimTuning.Knobs().Skip(1)) Assert.AreEqual(SimTuning.Get(new Tuning(), k.Key), SimTuning.Get(t, k.Key), k.Key.Name);
            Assert.AreEqual(usual, SimTuning.Get(SimTuning.Read("{}"), field));
            Assert.AreEqual(usual, SimTuning.Get(SimTuning.Read(""), field));
        }

        [Test]
        public void AFileThatMeansNothingIsRefusedByName()
        {
            var (field, knob, _) = First();
            void Refused(string json, string says) => StringAssert.Contains(says, Assert.Throws<FormatException>(() => SimTuning.Read(json)).Message);
            Refused(File("NoSuchNumber", 1), "no number called NoSuchNumber");
            Refused(File(field.Name, knob.Max + 1), $"goes from {knob.Min} to {knob.Max}");
            Refused("{ \"sim." + field.Name + "\": \"cheap\" }", "not a \"name\": number pair");
            Refused("[1]", "not one JSON object");
        }

        [Test]
        public void ATunedNumberChangesTheGame()
        {
            var (field, knob, _) = First();
            Assert.AreNotEqual(Sim.RunScenario(1).Tick, Sim.RunScenario(1, Sim.ScenarioTicks, SimTuning.Read(File(field.Name, knob.Min))).Tick);
        }
    }
}
