// A tick in which nobody asks for anything costs no garbage, however big the game gets: the worst tick is judged, not the usual one. A hitch in a shipped
// game is one bad tick. Also: the tick in place and the tick on a copy give the same game.
using System;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class SimAllocationTests
    {
        static SimState Crowd(int entities)
        {
            var s = Sim.CreateInitialState(7);
            for (int i = 0; i < entities; i++) s.Entities.Add(new Entity { Id = "crowd-" + i, Kind = "vehicle", X = i, Speed = 1 });
            return s;
        }

        [TestCase(1000)]
        [TestCase(5000)]
        public void TheWorstTickAllocatesNothing(int entities)
        {
            long probe = GC.GetAllocatedBytesForCurrentThread();
            var kept = new byte[4096];
            if (GC.GetAllocatedBytesForCurrentThread() - probe < kept.Length) Assert.Ignore("this runtime does not count allocations");

            var s = Crowd(entities);
            for (int i = 0; i < 50; i++) Sim.Advance(s);
            long worst = 0;
            for (int i = 0; i < 400; i++)
            {
                long before = GC.GetAllocatedBytesForCurrentThread();
                Sim.Advance(s);
                worst = Math.Max(worst, GC.GetAllocatedBytesForCurrentThread() - before);
            }
            Assert.AreEqual(0, worst, $"bytes in the worst of 400 ticks with {entities} entities");
        }

        [Test]
        public void InPlaceAndOnACopyAreTheSameGame()
        {
            var inPlace = Sim.CreateInitialState(3);
            var copied = Sim.CreateInitialState(3);
            for (int t = 1; t <= 600 && Sim.Outcome(copied) == ""; t++)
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
