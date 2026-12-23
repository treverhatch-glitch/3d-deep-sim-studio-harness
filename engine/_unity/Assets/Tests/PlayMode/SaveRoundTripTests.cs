// What the player saves is what comes back. Every public field of the state, however deep, gets a value of its own; a
// field of a kind the save cannot hold fails here by name. Plain .NET runs this file too.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using NUnit.Framework;
using Studio.Sim;

namespace Studio.Game.Tests
{
    using Sim = global::Studio.Sim.Sim;

    public class SaveRoundTripTests
    {
        int next;

        object Fill(Type t)
        {
            next++;
            if (t == typeof(int)) return 1000 + next;
            if (t == typeof(uint)) return 4000000000u + (uint)next; // above int's range: a seed uses all 32 bits
            if (t == typeof(double)) return next + 0.125;
            if (t == typeof(bool)) return true;
            if (t == typeof(string)) return "text \"" + next + "\" \n é";
            var o = Activator.CreateInstance(t);
            if (o is IList list)
            {
                for (int i = 0; i < 3; i++) list.Add(Fill(t.GetGenericArguments()[0]));
                return o;
            }
            foreach (var f in t.GetFields(BindingFlags.Public | BindingFlags.Instance)) f.SetValue(o, Fill(f.FieldType));
            return o;
        }

        static void Same(object a, object b, string at, List<string> lost)
        {
            if (a == null || b == null || a is string || a.GetType().IsPrimitive)
            {
                if (!Equals(a, b)) lost.Add($"{at}: saved {a ?? "null"}, loaded {b ?? "null"}");
                return;
            }
            if (a is IList x)
            {
                var y = (IList)b;
                if (x.Count != y.Count) { lost.Add($"{at}: saved {x.Count}, loaded {y.Count}"); return; }
                for (int i = 0; i < x.Count; i++) Same(x[i], y[i], $"{at}[{i}]", lost);
                return;
            }
            foreach (var f in a.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
                Same(f.GetValue(a), f.GetValue(b), $"{at}.{f.Name}", lost);
        }

        static SimState ThroughAFile(SimState s)
        {
            var folder = Path.Combine(Path.GetTempPath(), "studio-round-" + Guid.NewGuid().ToString("N"));
            try
            {
                var slots = new StudioSaveSlots(folder);
                Assert.IsNull(slots.Save("slot", s, 5, out _));
                var back = slots.Load("slot", out var why);
                Assert.IsNull(why);
                Assert.AreEqual(5, back.Asked);
                return back.State;
            }
            finally { Directory.Delete(folder, true); }
        }

        [Test]
        public void EveryFieldOfTheStateComesBack()
        {
            var saved = (SimState)Fill(typeof(SimState));
            var lost = new List<string>();
            Same(saved, ThroughAFile(saved), "state", lost);
            CollectionAssert.IsEmpty(lost, string.Join("; ", lost));
        }

        [Test]
        public void ALoadedGameGoesOnLikeTheOneThatWasNeverSaved()
        {
            var game = Sim.CreateInitialState(11);
            for (int t = 1; t <= 200; t++) Sim.Advance(game, Sim.ExpandPolicy(game, t));
            Assert.Greater(game.Entities.Count, 10, "a game with things in it");
            var loaded = ThroughAFile(game);
            for (int t = 201; t <= 260; t++)
            {
                Assert.AreEqual(Sim.ComputeStateHash(game), Sim.ComputeStateHash(loaded), $"tick {t}");
                Sim.Advance(game, Sim.ExpandPolicy(game, t));
                Sim.Advance(loaded, Sim.ExpandPolicy(loaded, t));
            }
        }

        [Test]
        public void EveryFieldOfTheStateIsInItsHash()
        {
            var state = Sim.CreateInitialState(3);
            Sim.Advance(state, new[] { SimAction.Spawn("crate", "one", 1, 2) });
            var same = new List<string>();
            Touch(state, "state", state, same);
            CollectionAssert.IsEmpty(same, "changed, and the hash did not notice: " + string.Join("; ", same));
        }

        /// <summary>Changes each value in turn, however deep, and puts it back.</summary>
        static void Touch(object o, string at, SimState state, List<string> same)
        {
            foreach (var f in o.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance))
            {
                var was = f.GetValue(o);
                var here = $"{at}.{f.Name}";
                if (was is IList list) { foreach (var x in list) Touch(x, here + "[]", state, same); continue; }
                if (was != null && !(was is string) && !was.GetType().IsPrimitive) { Touch(was, here, state, same); continue; }
                object other = was is bool b ? !b : was is string t ? t + "x" : Convert.ChangeType(Convert.ToDouble(was) + 1, f.FieldType);
                var before = Sim.ComputeStateHash(state);
                f.SetValue(o, other);
                if (Sim.ComputeStateHash(state) == before) same.Add(here);
                f.SetValue(o, was);
            }
        }
    }
}
