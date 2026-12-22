// The numbers of the game as data. Tuning (Sim.cs) holds the defaults; Assets/Game/Resources/StudioTuning.json holds the ones
// somebody chose, as { "sim.SpawnCost": 420 }. The editor, a build, .NET and the live sliders all read them through here, so
// a number that was tuned in the running game is the number the tests and the recorded games play with.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;

namespace Studio.Sim
{
    /// <summary>What a slider may do with a field of Tuning. AtStart: it only counts when a new game starts.</summary>
    [AttributeUsage(AttributeTargets.Field)]
    public sealed class KnobAttribute : Attribute
    {
        public readonly double Min, Max, Step;
        public bool AtStart;
        public KnobAttribute(double min, double max, double step) { Min = min; Max = max; Step = step; }
    }

    public static class SimTuning
    {
        public const string Prefix = "sim.";

        /// <summary>The fields of Tuning a slider may move, in the order they are written.</summary>
        public static IEnumerable<KeyValuePair<FieldInfo, KnobAttribute>> Knobs()
        {
            foreach (var f in typeof(Tuning).GetFields(BindingFlags.Public | BindingFlags.Instance))
            {
                var k = f.GetCustomAttribute<KnobAttribute>();
                if (k != null) yield return new KeyValuePair<FieldInfo, KnobAttribute>(f, k);
            }
        }

        public static double Get(Tuning t, FieldInfo f) => Convert.ToDouble(f.GetValue(t), CultureInfo.InvariantCulture);

        /// <summary>Sets one number, on its step and in its range; "" or why not.</summary>
        public static string Set(Tuning t, string name, double value)
        {
            foreach (var k in Knobs())
            {
                if (!string.Equals(k.Key.Name, name, StringComparison.Ordinal)) continue;
                if (double.IsNaN(value) || value < k.Value.Min || value > k.Value.Max)
                    return name + " goes from " + Text(k.Value.Min) + " to " + Text(k.Value.Max) + ", not " + Text(value);
                k.Key.SetValue(t, Convert.ChangeType(k.Key.FieldType == typeof(int) ? Math.Floor(value + 0.5) : value, k.Key.FieldType, CultureInfo.InvariantCulture));
                return "";
            }
            return "Tuning has no number called " + name;
        }

        /// <summary>The defaults with the file's numbers over them. A number nobody knows or may not have is a FormatException.</summary>
        public static Tuning Read(string json)
        {
            var t = new Tuning();
            foreach (var pair in Numbers(json))
            {
                if (!pair.Key.StartsWith(Prefix, StringComparison.Ordinal)) continue;
                var why = Set(t, pair.Key.Substring(Prefix.Length), pair.Value);
                if (why != "") throw new FormatException("StudioTuning.json: " + why);
            }
            return t;
        }

        /// <summary>A flat JSON object of numbers. Anything else in it is a FormatException.</summary>
        public static Dictionary<string, double> Numbers(string json)
        {
            var found = new Dictionary<string, double>(StringComparer.Ordinal);
            var s = (json ?? "").Trim().TrimStart('\uFEFF');
            if (s == "") return found;
            if (s[0] != '{' || s[s.Length - 1] != '}') throw new FormatException("StudioTuning.json is not one JSON object");
            var body = s.Substring(1, s.Length - 2).Trim();
            if (body == "") return found;
            foreach (var part in body.Split(','))
            {
                int colon = part.LastIndexOf(':');
                var key = colon < 0 ? "" : part.Substring(0, colon).Trim();
                double value = 0;
                if (key.Length < 3 || key[0] != '"' || key[key.Length - 1] != '"'
                    || !double.TryParse(part.Substring(colon + 1).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out value))
                    throw new FormatException("StudioTuning.json: not a \"name\": number pair: " + part.Trim());
                found[key.Substring(1, key.Length - 2)] = value;
            }
            return found;
        }

        static string Text(double v) => v.ToString("0.####", CultureInfo.InvariantCulture);
    }
}
