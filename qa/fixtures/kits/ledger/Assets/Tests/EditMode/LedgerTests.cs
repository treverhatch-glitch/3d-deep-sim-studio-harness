// What only this game does.
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class LedgerTests
    {
        [Test]
        public void BuyingAUnitSpendsCredits()
        {
            var s0 = Sim.CreateInitialState(7);
            var cost = Sim.NextUnitCost(s0);
            var s1 = Sim.Step(s0, new[] { Sim.Sample });
            var idle = Sim.Step(s0);
            // The new unit also earns its net income on the same tick.
            Assert.AreEqual(idle.Credits - cost + (s0.Tuning.UnitIncome - s0.Tuning.UnitUpkeep), s1.Credits);
        }
    }
}
