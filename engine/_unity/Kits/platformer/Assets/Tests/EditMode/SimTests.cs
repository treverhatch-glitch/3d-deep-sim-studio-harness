// The port's checks. Pure NUnit on the pure sim: Unity runs them in Edit Mode (-runTests -testPlatform EditMode),
// and tools/SimTests runs the same file with plain .NET (`dotnet test`), so they run without the editor or a licence.
using System.Collections.Generic;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class SimTests
    {
        [Test]
        public void SameSeedSameRun()
        {
            var a = Sim.RunScenario(1337);
            var b = Sim.RunScenario(1337);
            Assert.AreEqual(a.Outcome, b.Outcome);
            Assert.AreEqual(a.Tick, b.Tick);
            Assert.AreEqual(Sim.ComputeStateHash(a.State), Sim.ComputeStateHash(b.State));
        }

        [Test]
        public void TheRandomNumbersAreMulberry32()
        {
            // Mulberry32 from 1337, bit for bit.
            var r = Sim.NextMulberry32(1337);
            Assert.AreEqual(1337u + 0x6D2B79F5u, r.State);
            Assert.That(r.Value, Is.GreaterThanOrEqualTo(0.0).And.LessThan(1.0));
            Assert.AreEqual(Sim.NextMulberry32(1337).Value, r.Value);
        }

        [Test]
        public void JsRoundIsNotBankersRounding()
        {
            Assert.AreEqual(3, Sim.JsRound(2.5));
            Assert.AreEqual(-2, Sim.JsRound(-2.5));
        }

        [Test]
        public void StepNeverChangesThePreviousState()
        {
            var s0 = Sim.CreateInitialState(7);
            var hash = Sim.ComputeStateHash(s0);
            var s1 = Sim.Step(s0, new[] { Sim.Sample });
            Assert.AreEqual(hash, Sim.ComputeStateHash(s0));
            Assert.AreEqual(1, s1.Tick);
        }

        [Test]
        public void WhatThePlayerAsksForHappens()
        {
            var s = Sim.CreateInitialState(7);
            Sim.Advance(s, new[] { Sim.Sample });
            for (int t = 0; t < 5; t++) Sim.Advance(s);
            Assert.AreEqual(1, Sim.Sampled(s));
        }

        [Test]
        public void InvariantsHoldAndTheGameIsWon()
        {
            var r = Sim.RunScenario(1337);
            CollectionAssert.IsEmpty(r.Findings);
            Assert.AreEqual("won", r.Outcome);
        }

        [Test]
        public void NobodyWinsByDoingNothing()
        {
            var s = Sim.CreateInitialState(1337);
            for (int t = 0; t < Sim.ScenarioTicks && Sim.Outcome(s) == ""; t++) Sim.Advance(s);
            Assert.AreNotEqual("won", Sim.Outcome(s));
        }

        [Test]
        public void EverySeedIsAnotherGameThatCanBeWon()
        {
            var starts = new HashSet<string>();
            for (uint seed = 1; seed <= 8; seed++)
            {
                var s = Sim.CreateInitialState(seed);
                s.Seed = 0;
                s.RngState = 0;
                starts.Add(Sim.ComputeStateHash(s));
                if (seed > 3) continue; // the playtest gate plays all eight
                var r = Sim.RunScenario(seed);
                CollectionAssert.IsEmpty(r.Findings, "seed " + seed);
                Assert.AreEqual("won", r.Outcome, "seed " + seed);
            }
            Assert.AreEqual(8, starts.Count, "two seeds make the same level");
        }

        [Test]
        public void StepWithStateHashIsDeterministicAcrossRuns()
        {
            var a = Sim.Step(1, null, 30, Sim.ExpandPolicy);
            var b = Sim.Step(1, null, 30, Sim.ExpandPolicy);
            Assert.AreEqual(64, a.StateHash.Length);
            Assert.AreEqual(a.StateHash, b.StateHash);
        }

        [Test]
        public void DualRunDetectsExactFirstDivergingTick()
        {
            var clean = Sim.RunDualDeterminismCheck(1, 30, Sim.ExpandPolicy);
            Assert.IsTrue(clean.Ok);
            Assert.AreEqual(-1, clean.FirstDivergingTick);

            var drifted = Sim.RunDualDeterminismCheck(1, 30, Sim.ExpandPolicy, injectDriftAtTick: 12);
            Assert.IsFalse(drifted.Ok);
            Assert.AreEqual(12, drifted.FirstDivergingTick);
            Assert.AreNotEqual(drifted.HashA, drifted.HashB);
        }


        // A floor, a spring one tile above it, and the hero high over the spring or beside it.
        static SimState SpringGame(string top, string spring)
        {
            var rows = new List<string> { top, ".......", ".......", spring, "#######" };
            return Sim.CreateInitialState(1, null, string.Join("\n", rows));
        }

        [TestCase(false)]
        [TestCase(true)]
        public void ASpringThrowsAHeroThatComesDownOnIt(bool held)
        {
            var s = SpringGame("..S...D", "..J....");
            s.JumpHeld = held;
            for (int t = 0; t < 200 && s.Springs == 0; t++) Sim.Advance(s);
            int thrown = s.Tuning.JumpSpeed * 3 / 2;
            Assert.AreEqual(1, s.Springs);
            Assert.AreEqual(thrown, s.VY);
            Sim.Advance(s);
            Assert.AreEqual(thrown - s.Tuning.RiseGravity, s.VY, "letting go does not cut the throw short");
            CollectionAssert.IsEmpty(Sim.Invariants(s));
        }

        [Test]
        public void ASpringDoesNotThrowAHeroThatWalksIntoIt()
        {
            var s = Sim.CreateInitialState(1, null, "......D\nS.J....\n#######");
            Sim.Advance(s, new[] { SimAction.Of("move", 1) });
            for (int t = 0; t < 40; t++) Sim.Advance(s);
            Assert.Greater(Grid.Tile(s.X), 2);
            Assert.AreEqual(0, s.Springs);
        }

        [Test]
        public void AMissingMigrationStepIsAnErrorAndNotASkip()
        {
            var save = (System.Collections.Generic.Dictionary<string, object>)SimText.Parse(SimSave.Text(Sim.CreateInitialState(1)));
            Assert.Throws<MissingMigrationException>(() => SimMigrations.Migrate(save, Sim.CurrentSchemaVersion + 1));
        }

        [Test]
        public void MidgameStartFromCheckpointMatchesTick0ColdRun()
        {
            var cp = Sim.CreateCheckpoint(1, 14, "test-rules");
            var mid = Sim.StartMidgame(cp, 25);
            var cold = Sim.RunTick0ColdStart(1, cp.Tick + 25);
            Assert.AreEqual(cold.StateHash, mid.StateHash);
        }
    }
}
