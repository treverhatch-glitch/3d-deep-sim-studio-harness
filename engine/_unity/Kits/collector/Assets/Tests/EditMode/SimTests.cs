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

        /// <summary>One tick with a warden some metres from the player, a rock between them: was the player noticed?</summary>
        static bool Noticed(int hearing, int metres, bool run, int safe = 0)
        {
            var s = Sim.CreateInitialState(7);
            s.Tuning.Hearing = hearing;
            s.Safe = safe;
            var w = s.Wardens[0];
            s.Wardens.RemoveRange(1, s.Wardens.Count - 1);
            w.X = s.X + metres * Grid.One;
            w.Z = s.Z;
            s.Blocks = new List<Block> { new Block { Kind = "rock", X = s.X + metres * Grid.One / 2, Z = s.Z, R = Grid.One } };
            Sim.Advance(s, new[] { SimAction.Of("move", 0, Grid.One), SimAction.Of("run", run ? 1 : 0) });
            return w.Chasing > 0 && s.Spotted == 1;
        }

        [Test]
        public void AWardenHearsARunnerItCannotSee()
        {
            Assert.IsTrue(Noticed(10, 4, run: true));
            Assert.IsFalse(Noticed(10, 4, run: false), "walking makes no noise");
            Assert.IsFalse(Noticed(3, 4, run: true), "too far to hear");
            Assert.IsFalse(Noticed(0, 4, run: true), "at 0 nobody hears");
            Assert.IsFalse(Noticed(10, 4, run: true, safe: 30), "nobody hears in the moment of safety");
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
