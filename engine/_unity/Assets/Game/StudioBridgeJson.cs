// The playthrough bridge's JSON: a small reader for requests and saves, and a writer for answers and dumps. Unity's
// JsonUtility reads only fixed classes, and a request is any object. No engine types here, so plain .NET can run it.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace Studio.Game
{
    public static class StudioJson
    {
        const int MaxDepth = 64;

        /// <summary>Objects become Dictionary&lt;string, object&gt;, arrays List&lt;object&gt;, numbers double. Throws FormatException.</summary>
        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("no text");
            int i = text.Length > 0 && text[0] == '﻿' ? 1 : 0;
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
    }

    /// <summary>Writes JSON in order, with the commas. A non-finite number is written as null (JSON has no NaN).</summary>
    public sealed class StudioJsonWriter
    {
        readonly StringBuilder sb = new StringBuilder();
        readonly Stack<bool> first = new Stack<bool>();
        bool afterName;

        void Sep()
        {
            if (afterName) { afterName = false; return; }
            if (first.Count == 0) return;
            if (!first.Pop()) sb.Append(',');
            first.Push(false);
        }

        public StudioJsonWriter BeginObject() { Sep(); sb.Append('{'); first.Push(true); return this; }
        public StudioJsonWriter EndObject() { first.Pop(); sb.Append('}'); return this; }
        public StudioJsonWriter BeginArray() { Sep(); sb.Append('['); first.Push(true); return this; }
        public StudioJsonWriter EndArray() { first.Pop(); sb.Append(']'); return this; }

        public StudioJsonWriter Name(string name)
        {
            Sep();
            sb.Append(StudioJson.Quote(name)).Append(':');
            afterName = true;
            return this;
        }

        public StudioJsonWriter Null() { Sep(); sb.Append("null"); return this; }
        public StudioJsonWriter Value(string v) { Sep(); sb.Append(v == null ? "null" : StudioJson.Quote(v)); return this; }
        public StudioJsonWriter Value(bool v) { Sep(); sb.Append(v ? "true" : "false"); return this; }
        public StudioJsonWriter Value(long v) { Sep(); sb.Append(v.ToString(CultureInfo.InvariantCulture)); return this; }

        public StudioJsonWriter Value(double v)
        {
            Sep();
            sb.Append(double.IsNaN(v) || double.IsInfinity(v) ? "null" : v.ToString("R", CultureInfo.InvariantCulture));
            return this;
        }

        public StudioJsonWriter Field(string name, string v) => Name(name).Value(v);
        public StudioJsonWriter Field(string name, bool v) => Name(name).Value(v);
        public StudioJsonWriter Field(string name, long v) => Name(name).Value(v);
        public StudioJsonWriter Field(string name, double v) => Name(name).Value(v);

        /// <summary>An array of numbers, or null when the array is null.</summary>
        public StudioJsonWriter Field(string name, double[] v)
        {
            Name(name);
            if (v == null) return Null();
            BeginArray();
            foreach (var x in v) Value(x);
            return EndArray();
        }

        public override string ToString() => sb.ToString();
    }
}
