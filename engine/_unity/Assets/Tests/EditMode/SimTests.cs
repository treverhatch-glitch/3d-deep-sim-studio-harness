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
            Assert.AreEqual(a.State.Credits, b.State.Credits);
        }

        [Test]
        public void RngMatchesTheWebGame()
        {
            // nextMulberry32(1337) in cartridges/example-sim/index.mjs, bit for bit.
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
            var s1 = Sim.Step(s0, new[] { SimAction.Spawn("vehicle", "v-1") });
            Assert.AreEqual(0, s0.Tick);
            Assert.AreEqual(2, s0.Entities.Count);
            Assert.AreEqual(3, s1.Entities.Count);
        }

        [Test]
        public void BuyingAUnitSpendsCredits()
        {
            var s0 = Sim.CreateInitialState(7);
            var cost = Sim.NextUnitCost(s0);
            var s1 = Sim.Step(s0, new[] { SimAction.Spawn("vehicle", "v-1") });
            var idle = Sim.Step(s0);
            // The new unit also earns its net income on the same tick.
            Assert.AreEqual(idle.Credits - cost + (s0.Tuning.UnitIncome - s0.Tuning.UnitUpkeep), s1.Credits);
        }

        [Test]
        public void InvariantsHoldAndTheSliceIsWon()
        {
            var r = Sim.RunScenario(1337);
            CollectionAssert.IsEmpty(r.Findings);
            Assert.AreEqual("won", r.Outcome);
        }

        [Test]
        public void IdleRunsOutOfPower()
        {
            var s = Sim.CreateInitialState(1337);
            for (int t = 0; t < 600 && Sim.Outcome(s) == ""; t++) s = Sim.Step(s);
            Assert.AreEqual("lost", Sim.Outcome(s));
        }

        [Test]
        public void StepWithStateHashIsDeterministicAcrossRuns()
        {
            var a = Sim.Step(1, null, 30, Sim.ExpandPolicy);
            var b = Sim.Step(1, null, 30, Sim.ExpandPolicy);
            Assert.AreEqual(64, a.StateHash.Length);
            Assert.AreEqual(a.StateHash, b.StateHash);
            Assert.AreEqual(0, a.State.UnknownActionCount);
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
        public void UnknownActionThrowsAndIncrementsCounter()
        {
            Sim.ResetTelemetry();
            var s0 = Sim.CreateInitialState(1);
            Assert.Throws<UnknownActionException>(() => Sim.Step(s0, new[] { new SimAction { Type = "BOGUS_ACTION" } }));
            Assert.GreaterOrEqual(Sim.UnknownActionCount, 1);
            Sim.ResetTelemetry();
        }

        [Test]
        public void SaveSchemaMigrationRoundTripAndMissingMigrationFails()
        {
            var env = Sim.CreateCheckpoint(1, 7, "test-rules");
            env.SchemaVersion = 1;
            env.State.SchemaVersion = 1;
            var migrated = SimMigrations.Migrate(env, Sim.CurrentSchemaVersion);
            Assert.AreEqual(Sim.CurrentSchemaVersion, migrated.SchemaVersion);
            Assert.AreEqual(Sim.ComputeStateHash(migrated.State), migrated.StateHash);

            var missing = Sim.CreateCheckpoint(1, 7, "test-rules");
            missing.SchemaVersion = 1;
            Assert.Throws<MissingMigrationException>(() => SimMigrations.Migrate(missing, 3));
        }

        [Test]
        public void MidgameStartFromCheckpointMatchesTick0ColdRun()
        {
            var cp = Sim.CreateCheckpoint(1, 14, "test-rules");
            var mid = Sim.StartMidgame(cp, 25);
            var cold = Sim.RunTick0ColdStart(1, cp.Tick + 25);
            Assert.AreEqual(cold.StateHash, mid.StateHash);
            Assert.AreEqual(cold.State.Credits, mid.State.Credits);
            Assert.AreEqual(0, mid.State.UnknownActionCount);
        }
    }
}
