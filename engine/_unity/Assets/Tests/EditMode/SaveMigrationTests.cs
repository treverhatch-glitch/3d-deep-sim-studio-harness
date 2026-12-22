// Every golden save of an older schema version loads in today's game with nothing lost. The goldens are v<N>.json in
// Assets/Tests/EditMode/Saves/, or in studio/fixtures/saves/ for a version that is not there. Pure NUnit, no engine: Edit
// Mode and `dotnet test` run the same file. The text twin (which fields a golden must hold) is unity-saves.mjs.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using NUnit.Framework;

namespace Studio.Sim.Tests
{
    public class SaveMigrationTests
    {
        static readonly string[] Folders = { "Assets/Tests/EditMode/Saves", "studio/fixtures/saves" };

        /// <summary>A golden's text, looked for in the folders above the working folder and above the test assembly.</summary>
        static string Golden(int version)
        {
            foreach (var folder in Folders)
                foreach (var start in new[] { Directory.GetCurrentDirectory(), AppDomain.CurrentDomain.BaseDirectory })
                    for (var d = new DirectoryInfo(start); d != null; d = d.Parent)
                    {
                        var file = Path.Combine(d.FullName, folder, $"v{version}.json");
                        if (File.Exists(file)) return File.ReadAllText(file);
                    }
            return null;
        }

        static SimSaveEnvelope Load(int version)
        {
            var text = Golden(version);
            if (text == null) Assert.Ignore($"no golden save v{version}.json in {string.Join(" or ", Folders)}");
            return (SimSaveEnvelope)new Reader(text).Read(typeof(SimSaveEnvelope));
        }

        [Test]
        public void EveryOlderSaveMigratesWithNothingLost()
        {
            var today = Load(Sim.CurrentSchemaVersion);
            Assert.AreEqual(Sim.ComputeStateHash(today.State), today.StateHash, "the current golden holds the state its hash is of");
            for (int v = 1; v < Sim.CurrentSchemaVersion; v++)
            {
                var old = Load(v);
                Assert.AreEqual(v, old.SchemaVersion);
                var before = Describe(old);
                var now = SimMigrations.Migrate(old);
                Assert.AreEqual(Sim.CurrentSchemaVersion, now.SchemaVersion);
                Assert.AreEqual(today.StateHash, now.StateHash, $"v{v}.json is the same game as v{Sim.CurrentSchemaVersion}.json");
                var after = Describe(now);
                foreach (var line in before)
                    if (!line.StartsWith("/SchemaVersion=") && !line.StartsWith("/StateHash="))
                        Assert.IsTrue(after.Contains(line), $"v{v}.json: {line} was lost by the migration");
            }
        }

        [Test]
        public void AMigratedSavePlaysOnLikeTheCurrentOne()
        {
            var a = Sim.StartMidgame(Load(1), 25);
            var b = Sim.StartMidgame(Load(Sim.CurrentSchemaVersion), 25);
            Assert.AreEqual(b.StateHash, a.StateHash);
        }

        [Test]
        public void ASaveOfALaterGameIsRefused()
        {
            var save = Load(Sim.CurrentSchemaVersion);
            save.SchemaVersion = Sim.CurrentSchemaVersion + 1;
            Assert.Throws<InvalidOperationException>(() => SimMigrations.Migrate(save));
        }

        [Test]
        public void ACutOffSaveIsNeverReadAsAWholeOne()
        {
            var text = Golden(Sim.CurrentSchemaVersion);
            if (text == null) Assert.Ignore("no golden save");
            text = text.TrimEnd();
            for (int n = 0; n < text.Length; n += 97)
                Assert.Throws<FormatException>(() => new Reader(text.Substring(0, n)).Read(typeof(SimSaveEnvelope)), $"cut at {n}");
        }

        /// <summary>Every value of a save as "/path=value", so that two saves are compared field by field.</summary>
        static HashSet<string> Describe(object o, string at = "", HashSet<string> into = null)
        {
            into = into ?? new HashSet<string>();
            if (o == null || o is string || o.GetType().IsPrimitive) into.Add(at + "=" + Convert.ToString(o, CultureInfo.InvariantCulture));
            else if (o is IList list) for (int i = 0; i < list.Count; i++) Describe(list[i], $"{at}/{i}", into);
            else foreach (var f in o.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance)) Describe(f.GetValue(o), $"{at}/{f.Name}", into);
            return into;
        }

        /// <summary>JSON into the sim's plain classes, field by field. A field the class does not have is an error: it would be lost.</summary>
        sealed class Reader
        {
            readonly string s;
            int i;

            public Reader(string text) { s = text; }

            public object Read(Type type)
            {
                var v = Value(type);
                Skip();
                if (i != s.Length) throw Bad("text after the save");
                return v;
            }

            FormatException Bad(string why) => new FormatException($"{why} at {i}");

            void Skip() { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }

            char Peek()
            {
                Skip();
                if (i >= s.Length) throw Bad("the save ends early");
                return s[i];
            }

            bool Take(char c)
            {
                if (Peek() != c) return false;
                i++;
                return true;
            }

            void Must(char c) { if (!Take(c)) throw Bad($"expected {c}"); }

            object Value(Type type)
            {
                char c = Peek();
                if (c == '"') return Text();
                if (type.IsGenericType && c == '[') return Items(type);
                if (c == '{') return Object(type);
                int from = i;
                while (i < s.Length && ",]} \t\r\n".IndexOf(s[i]) < 0) i++;
                var word = s.Substring(from, i - from);
                if (word == "null" && !type.IsValueType) return null;
                if (type == typeof(bool) && (word == "true" || word == "false")) return word == "true";
                if (type == typeof(bool) || type == typeof(string) || !type.IsPrimitive) throw Bad($"{word} is not a {type.Name}");
                return Convert.ChangeType(word, type, CultureInfo.InvariantCulture);
            }

            IList Items(Type type)
            {
                var list = (IList)Activator.CreateInstance(type);
                Must('[');
                if (Take(']')) return list;
                do list.Add(Value(type.GetGenericArguments()[0])); while (Take(','));
                Must(']');
                return list;
            }

            object Object(Type type)
            {
                var o = Activator.CreateInstance(type);
                Must('{');
                if (Take('}')) return o;
                do
                {
                    Peek();
                    var name = Text();
                    var field = type.GetField(name) ?? throw Bad($"{type.Name} has no field {name}");
                    Must(':');
                    field.SetValue(o, Value(field.FieldType));
                }
                while (Take(','));
                Must('}');
                return o;
            }

            string Text()
            {
                if (s[i] != '"') throw Bad("expected a text");
                var sb = new StringBuilder();
                for (i++; i < s.Length && s[i] != '"'; i++)
                {
                    if (s[i] != '\\') { sb.Append(s[i]); continue; }
                    i++;
                    if (i >= s.Length) break;
                    int at = "nrtbf".IndexOf(s[i]);
                    if (s[i] == 'u' && i + 4 < s.Length) { sb.Append((char)Convert.ToInt32(s.Substring(i + 1, 4), 16)); i += 4; }
                    else sb.Append(at < 0 ? s[i] : "\n\r\t\b\f"[at]);
                }
                if (i >= s.Length) throw Bad("the save ends early");
                i++;
                return sb.ToString();
            }
        }
    }
}
