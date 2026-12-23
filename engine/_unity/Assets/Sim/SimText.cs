// Plain data as JSON and back, by its public fields: what a save file and a state's hash are made of. A field somebody adds to
// the state is in both from that moment, with no list to keep. Fields go in the order of their names, so the text of a state is
// the same on CoreCLR, Mono and IL2CPP. Reading is strict: a field the save has not, or one the class has not, is said by name.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Reflection;
using System.Text;

namespace Studio.Sim
{
    public static class SimText
    {
        const int MaxDepth = 64;

        /// <summary>Objects become Dictionary&lt;string, object&gt;, arrays List&lt;object&gt;, numbers double. Throws FormatException.</summary>
        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("no text");
            int i = text.Length > 0 && text[0] == '\uFEFF' ? 1 : 0;
            var v = Value(text, ref i, 0);
            Skip(text, ref i);
            if (i != text.Length) throw new FormatException($"text after the JSON value at {i}");
            return v;
        }

        static void Skip(string s, ref int i)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
        }

        static object Value(string s, ref int i, int depth)
        {
            if (depth > MaxDepth) throw new FormatException("the JSON is nested too deep");
            Skip(s, ref i);
            if (i >= s.Length) throw new FormatException("the JSON ends early");
            char c = s[i];
            if (c == '{') return Obj(s, ref i, depth);
            if (c == '[') return Arr(s, ref i, depth);
            if (c == '"') return Str(s, ref i);
            if (Word(s, ref i, "true")) return true;
            if (Word(s, ref i, "false")) return false;
            if (Word(s, ref i, "null")) return null;
            return Num(s, ref i);
        }

        static bool Word(string s, ref int i, string w)
        {
            if (string.CompareOrdinal(s, i, w, 0, w.Length) != 0) return false;
            i += w.Length;
            return true;
        }

        static void Expect(string s, ref int i, char c)
        {
            Skip(s, ref i);
            if (i >= s.Length || s[i] != c) throw new FormatException($"expected '{c}' at {i}");
            i++;
        }

        static Dictionary<string, object> Obj(string s, ref int i, int depth)
        {
            var o = new Dictionary<string, object>();
            i++;
            Skip(s, ref i);
            if (i < s.Length && s[i] == '}') { i++; return o; }
            while (true)
            {
                Skip(s, ref i);
                if (i >= s.Length || s[i] != '"') throw new FormatException($"expected a name at {i}");
                var key = Str(s, ref i);
                Expect(s, ref i, ':');
                o[key] = Value(s, ref i, depth + 1);
                Skip(s, ref i);
                if (i < s.Length && s[i] == ',') { i++; continue; }
                Expect(s, ref i, '}');
                return o;
            }
        }

        static List<object> Arr(string s, ref int i, int depth)
        {
            var a = new List<object>();
            i++;
            Skip(s, ref i);
            if (i < s.Length && s[i] == ']') { i++; return a; }
            while (true)
            {
                a.Add(Value(s, ref i, depth + 1));
                Skip(s, ref i);
                if (i < s.Length && s[i] == ',') { i++; continue; }
                Expect(s, ref i, ']');
                return a;
            }
        }

        static string Str(string s, ref int i)
        {
            var sb = new StringBuilder();
            i++;
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                if (i >= s.Length) break;
                char e = s[i++];
                switch (e)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u':
                        if (i + 4 > s.Length) throw new FormatException("a short \\u escape");
                        sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                        i += 4;
                        break;
                    default: throw new FormatException($"a bad escape \\{e} at {i - 1}");
                }
            }
            throw new FormatException("a string with no end");
        }

        static double Num(string s, ref int i)
        {
            int start = i;
            while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
            if (i == start) throw new FormatException($"unexpected '{s[i]}' at {i}");
            var t = s.Substring(start, i - start);
            if (!double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var v)) throw new FormatException($"a bad number {t}");
            return v;
        }

        /// <summary>A JSON string literal, quotes included.</summary>
        public static string Quote(string v)
        {
            var sb = new StringBuilder(v.Length + 2).Append('"');
            foreach (char c in v)
            {
                if (c == '"') sb.Append("\\\"");
                else if (c == '\\') sb.Append("\\\\");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\t') sb.Append("\\t");
                else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        /// <summary>The public instance fields of a class, by name. known: what this one read or write has looked up already.</summary>
        static FieldInfo[] FieldsOf(Type type, Dictionary<Type, FieldInfo[]> known)
        {
            if (known.TryGetValue(type, out var found)) return found;
            found = type.GetFields(BindingFlags.Public | BindingFlags.Instance);
            Array.Sort(found, (a, b) => string.CompareOrdinal(a.Name, b.Name));
            return known[type] = found;
        }

        public static string Write(object o)
        {
            var sb = new StringBuilder(1024);
            Write(sb, o, 0, new Dictionary<Type, FieldInfo[]>());
            return sb.ToString();
        }

        static void Write(StringBuilder sb, object o, int depth, Dictionary<Type, FieldInfo[]> known)
        {
            var ci = CultureInfo.InvariantCulture;
            if (depth > MaxDepth) throw new FormatException("the state is nested too deep, or holds itself");
            if (o == null) sb.Append("null");
            else if (o is string s) sb.Append(Quote(s));
            else if (o is bool b) sb.Append(b ? "true" : "false");
            else if (o is double d) sb.Append(Number(d));
            else if (o is float f) sb.Append(Number(f));
            else if (o is Enum e) sb.Append(Convert.ToInt64(e, ci).ToString(ci));
            else if (o is long || o is ulong)
            {
                // A JSON number is read as a double: past 2^53 it would come back as another number.
                if (Math.Abs(Convert.ToDouble(o, ci)) > 9007199254740992d) throw new FormatException($"{o} is too large for a save: keep it as text");
                sb.Append(((IFormattable)o).ToString(null, ci));
            }
            else if (o.GetType().IsPrimitive) sb.Append(((IFormattable)o).ToString(null, ci));
            else if (o is IList list)
            {
                sb.Append('[');
                for (int i = 0; i < list.Count; i++) { if (i > 0) sb.Append(','); Write(sb, list[i], depth + 1, known); }
                sb.Append(']');
            }
            else if (o is IEnumerable) throw new FormatException($"{o.GetType().Name} has no fixed order: a state holds lists and plain classes");
            else
            {
                sb.Append('{');
                var fields = FieldsOf(o.GetType(), known);
                for (int i = 0; i < fields.Length; i++)
                {
                    if (i > 0) sb.Append(',');
                    sb.Append(Quote(fields[i].Name)).Append(':');
                    Write(sb, fields[i].GetValue(o), depth + 1, known);
                }
                sb.Append('}');
            }
        }

        static string Number(double v)
        {
            if (double.IsNaN(v) || double.IsInfinity(v)) throw new FormatException("the state holds a number that is not finite");
            return v == 0 ? "0" : v.ToString("R", CultureInfo.InvariantCulture); // Mono and CoreCLR write -0 differently
        }

        /// <summary>
        /// A parsed JSON value as a T. InvalidOperationException, naming the field, when the save and the class do not have the
        /// same fields: the save is of another version and no migration step made it today's.
        /// </summary>
        public static T Read<T>(object raw) => (T)Read(raw, typeof(T), typeof(T).Name, new Dictionary<Type, FieldInfo[]>());

        static object Read(object raw, Type type, string at, Dictionary<Type, FieldInfo[]> known)
        {
            var ci = CultureInfo.InvariantCulture;
            if (raw == null) return type.IsValueType ? throw new FormatException($"{at} is null") : (object)null;
            if (type == typeof(string)) return raw as string ?? throw new FormatException($"{at} is not a text");
            if (type == typeof(bool)) return raw is bool b ? b : throw new FormatException($"{at} is not true or false");
            if (type.IsPrimitive || type.IsEnum)
            {
                if (!(raw is double n)) throw new FormatException($"{at} is not a number");
                if (type == typeof(double)) return n;
                if (type == typeof(float)) return (float)n;
                if (Math.Floor(n) != n) throw new FormatException($"{at} is {n.ToString("R", ci)}, not a whole number");
                try { return type.IsEnum ? Enum.ToObject(type, (long)n) : Convert.ChangeType(n, type, ci); }
                catch (OverflowException) { throw new FormatException($"{at} is {n.ToString("R", ci)}: out of range"); }
            }
            var o = Activator.CreateInstance(type);
            if (o is IList list)
            {
                if (!(raw is List<object> items)) throw new FormatException($"{at} is not a list");
                var item = type.GetGenericArguments()[0];
                for (int i = 0; i < items.Count; i++) list.Add(Read(items[i], item, $"{at}[{i}]", known));
                return list;
            }
            if (!(raw is Dictionary<string, object> from)) throw new FormatException($"{at} is not an object");
            var fields = FieldsOf(type, known);
            foreach (var f in fields)
            {
                if (!from.TryGetValue(f.Name, out var v)) throw new InvalidOperationException($"the save has no {at}.{f.Name}, and no migration step gives it one");
                f.SetValue(o, Read(v, f.FieldType, $"{at}.{f.Name}", known));
            }
            if (from.Count == fields.Length) return o;
            var names = new List<string>(from.Keys);
            names.Sort(string.CompareOrdinal);
            throw new InvalidOperationException($"the save holds {at}.{names.Find(k => Array.Find(fields, f => f.Name == k) == null)}, which this version of the game does not know");
        }
    }
}
