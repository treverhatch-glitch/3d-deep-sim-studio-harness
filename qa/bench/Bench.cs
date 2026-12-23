// What the hidden milestones of the benchmark share. A field a task asks for is looked up by its name, so that one that is missing fails its own
// milestone and not the whole build.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    static class B
    {
        static System.Reflection.FieldInfo Field(object o, string name)
        {
            var f = o.GetType().GetField(name);
            Assert.IsNotNull(f, $"{o.GetType().Name} has no field {name}");
            return f;
        }

        public static int Int(object o, string name) => Convert.ToInt32(Field(o, name).GetValue(o));
        public static void Set(object o, string name, int v) => Field(o, name).SetValue(o, v);

        public static Tuning With(params (string name, int value)[] all)
        {
            var t = new Tuning();
            foreach (var (name, value) in all) Set(t, name, value);
            return t;
        }

        public static SimState New(string level, params (string, int)[] tuning) => Sim.CreateInitialState(1, With(tuning), level);
        public static void Do(SimState s, string type, int x = 0, int z = 0, string kind = "") => Sim.Advance(s, new[] { SimAction.Of(type, x, z, kind) });
        public static void Run(SimState s, int ticks) { for (int i = 0; i < ticks; i++) Sim.Advance(s); }

        /// <summary>A file of the project, from wherever the tests run.</summary>
        public static string Text(string file)
        {
            for (var d = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory); d != null; d = d.Parent)
                if (Directory.Exists(Path.Combine(d.FullName, "Assets", "Sim")))
                {
                    var at = Path.Combine(d.FullName, file);
                    Assert.IsTrue(File.Exists(at), $"{file} is not there");
                    return File.ReadAllText(at);
                }
            throw new FileNotFoundException(file);
        }

        /// <summary>The saves a player of the version before has still load.</summary>
        public static SimState OldSave() => SimSave.Load(Text("Assets/Tests/EditMode/Saves/v1.json")).State;
    }
}
