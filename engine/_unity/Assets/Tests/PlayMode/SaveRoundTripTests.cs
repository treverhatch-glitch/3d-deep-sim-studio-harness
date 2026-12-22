// What the player saves is what comes back. Every public field of the state, however deep, gets a value of its own; a
// field someone adds to the sim and forgets in StudioSimSave fails here by name. Plain .NET runs this file too.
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
                var file = Path.Combine(folder, "slot.json");
                var w = new StudioJsonWriter().BeginObject();
                StudioSimSave.Write(w, s);
                StudioSaveFile.Write(file, w.EndObject().ToString());
                var back = StudioSaveFile.Read(file, t => StudioSimSave.Read((Dictionary<string, object>)StudioJson.Parse(t)), out var why);
                Assert.IsNull(why);
                return back;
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
    }
}
