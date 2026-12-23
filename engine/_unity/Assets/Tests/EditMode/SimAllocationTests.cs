// A tick in which nobody asks for anything costs no garbage in the middle of a full game: the worst tick is judged, not the usual one. A hitch in a shipped
// game is one bad tick. Also: the tick in place and the tick on a copy give the same game.
using System;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class SimAllocationTests
    {
        [Test]
        public void TheWorstTickAllocatesNothing()
        {
            long probe = GC.GetAllocatedBytesForCurrentThread();
            var kept = new byte[4096];
            if (GC.GetAllocatedBytesForCurrentThread() - probe < kept.Length) Assert.Ignore("this runtime does not count allocations");

            // From the middle of a played game, where most is going on.
            var s = Sim.CreateInitialState(7);
            int middle = Sim.RunScenario(7).Tick / 2;
            for (int t = 1; t <= middle; t++) Sim.Advance(s, Sim.ExpandPolicy(s, t));
            for (int i = 0; i < 50; i++) Sim.Advance(s);
            long worst = 0;
            int ran = 0;
            for (int i = 0; i < 400; i++)
            {
                long before = GC.GetAllocatedBytesForCurrentThread();
                bool on = Sim.Advance(s);
                worst = Math.Max(worst, GC.GetAllocatedBytesForCurrentThread() - before);
                if (on) ran++;
            }
            Assert.Greater(ran, 20, "the game was over before anything was measured");
            Assert.AreEqual(0, worst, $"bytes in the worst of {ran} ticks");
        }

        [Test]
        public void InPlaceAndOnACopyAreTheSameGame()
        {
            var inPlace = Sim.CreateInitialState(3);
            var copied = Sim.CreateInitialState(3);
            for (int t = 1; t <= Sim.ScenarioTicks && Sim.Outcome(copied) == ""; t++)
            {
                var asked = Sim.ExpandPolicy(copied, t);
                var before = Sim.ComputeStateHash(copied);
                var next = Sim.Step(copied, asked);
                Assert.AreEqual(before, Sim.ComputeStateHash(copied), "Step changed the state it was given");
                copied = next;
                Assert.IsTrue(Sim.Advance(inPlace, asked));
                Assert.AreEqual(Sim.ComputeStateHash(copied), Sim.ComputeStateHash(inPlace), $"tick {t}");
            }
            Assert.AreEqual("won", Sim.Outcome(inPlace));
        }

        [Test]
        public void APausedGameStandsStill()
        {
            var s = Sim.CreateInitialState(1);
            Sim.Advance(s, new[] { new SimAction { Type = "PAUSE" } });
            var hash = Sim.ComputeStateHash(s);
            Assert.IsFalse(Sim.Advance(s));
            Assert.AreEqual(hash, Sim.ComputeStateHash(s));
            Assert.AreSame(s, Sim.Step(s));
            Assert.IsTrue(Sim.Advance(s, new[] { new SimAction { Type = "RESUME" } }));
        }
    }
}
