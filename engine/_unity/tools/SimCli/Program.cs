using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using Studio.Sim;

// dotnet run --project tools/SimCli -- parity 1,2,3,4,5
// dotnet run --project tools/SimCli -- save [--seed 1337] [--ticks 70]: a golden save, by the writer the game saves with
// dotnet run --project tools/SimCli -- sweep [--seeds 1,2,3] [--knob spawnCost --values 200,400] [--out report.json]
//   The report of the harness's scripts/balance-sweep.mjs, for this sim: the same rules and the same JSON, which
//   `npm run balance -- --from report.json` shows. Limits: --max-choice-share 0.6 --max-resource 1e9 --max-ticks 600
//   --no-progress-ticks 200 (0 turns a rule off); --sim <name> names the game. Exit 1 when a rule fails.
public static class Program
{
    const string Usage = "usage: SimCli parity <seed,seed,...> | play [--seeds 1,2,3] [--ticks 600] [--idle] | sweep [--seeds 1,2,3] [--knob <Tuning field> --values a,b] [--out <file>]";

    /// <summary>The start-to-win policy a sweep plays. A port whose Sim names it otherwise changes this line.</summary>
    static IReadOnlyList<SimAction> Policy(SimState s, int tick) => Sim.ExpandPolicy(s, tick);

    /// <summary>One policy per way to play the game. With two or more, no one of them may take most of the wins.</summary>
    static readonly Dictionary<string, Func<SimState, int, IReadOnlyList<SimAction>>> Strategies =
        new Dictionary<string, Func<SimState, int, IReadOnlyList<SimAction>>>();

    public static int Main(string[] args)
    {
        var verb = args.Length > 0 ? args[0] : "";
        if (verb == "parity") return Parity(args);
        if (verb == "play") return PlayVerb.Run(args);
        if (verb == "save") return PlayVerb.Save(args);
        if (verb != "sweep") return Refuse(Usage);
        try { return Sweep(args); }
        catch (Exception e) when (e is ArgumentException || e is FormatException || e is OverflowException) { return Refuse($"{e.Message}\n{Usage}"); }
    }

    static int Refuse(string why)
    {
        Console.Error.WriteLine(why);
        return 2;
    }

    static int Parity(string[] args)
    {
        var seeds = args.Length > 1 ? args[1] : "1,2,3,4,5";
        foreach (var s in seeds.Split(',', StringSplitOptions.RemoveEmptyEntries)) Console.WriteLine(Sim.ParityLine(uint.Parse(s.Trim())));
        return 0;
    }

    // ---------- the sweep ----------

    const int Schema = 1;
    const int MinWins = 5;
    const int ScenarioTicks = 600;
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    static readonly HashSet<string> Clock = new HashSet<string> { "tick", "ticks", "frame", "time", "elapsed", "rng", "rngState", "seed", "tuning" };

    sealed class Limits
    {
        public double ChoiceShare, Resource;
        public int Ticks, NoProgress;
        public bool JudgeEnd;
    }

    sealed class Fault
    {
        public string Rule = "", What = "";
        public int Tick;
    }

    sealed class Run
    {
        public uint Seed;
        public string Outcome = "";
        public int Ticks;
        public readonly List<Fault> Faults = new List<Fault>();
        public readonly List<KeyValuePair<int, SimAction>> Actions = new List<KeyValuePair<int, SimAction>>();
        public bool Broken => Faults.Any(f => f.Rule == "nonfinite" || f.Rule == "invariant");
        public void Add(string rule, int tick, string what)
        {
            if (!Faults.Any(f => f.Rule == rule)) Faults.Add(new Fault { Rule = rule, Tick = tick, What = what });
        }
    }

    /// <summary>A JSON object whose keys keep the order they are written in.</summary>
    sealed class Obj : List<KeyValuePair<string, object>>
    {
        public Obj With(string key, object value)
        {
            Add(new KeyValuePair<string, object>(key, value));
            return this;
        }
    }

    static int Sweep(string[] args)
    {
        string Opt(string name, string otherwise)
        {
            int i = Array.IndexOf(args, "--" + name);
            if (i < 0) return otherwise;
            return i + 1 < args.Length ? args[i + 1] : throw new ArgumentException($"--{name} needs a value");
        }
        double Num(string name, double otherwise) => double.Parse(Opt(name, otherwise.ToString(Inv)), NumberStyles.Float, Inv);
        string[] Parts(string text) => text.Split(',', StringSplitOptions.RemoveEmptyEntries);

        var seeds = Parts(Opt("seeds", string.Join(",", Enumerable.Range(1, 50)))).Select(s => uint.Parse(s.Trim(), Inv)).ToList();
        if (seeds.Count == 0 || seeds.Distinct().Count() != seeds.Count) throw new ArgumentException("--seeds is not a list of different seeds");
        int ticks = (int)Num("max-ticks", ScenarioTicks);
        var limits = new Limits
        {
            ChoiceShare = Num("max-choice-share", 0.6), Resource = Num("max-resource", 1e9), NoProgress = (int)Num("no-progress-ticks", 200),
            Ticks = ticks > 0 ? ticks : ScenarioTicks, JudgeEnd = ticks > 0,
        };
        var knob = KnobOf(Opt("knob", ""));
        double? current = knob == null ? (double?)null : Convert.ToDouble(knob.GetValue(new Tuning()), Inv);
        var values = new List<double?> { current };
        if (knob != null) values.AddRange(Parts(Opt("values", "")).Select(v => (double?)double.Parse(v.Trim(), NumberStyles.Float, Inv)));
        values = values.Distinct().OrderBy(v => v ?? 0).ToList();

        var sim = Opt("sim", "sim");
        var rows = new List<Obj>();
        var failures = new List<Obj>();
        var whys = new List<KeyValuePair<string, double?>>();
        foreach (var value in values) JudgeValue(sim, knob, value, seeds, limits, rows, failures, whys);

        var report = new Obj().With("schema", Schema).With("sim", sim).With("scenario", "start-to-win")
            .With("knob", knob == null ? null : Camel(knob.Name)).With("current", current).With("seeds", seeds)
            .With("invariants", new Obj().With("maxChoiceShare", limits.ChoiceShare).With("maxResource", limits.Resource)
                .With("maxTicks", limits.JudgeEnd ? limits.Ticks : 0).With("noProgressTicks", limits.NoProgress))
            .With("rows", rows).With("failures", failures)
            .With("notJudged", whys.GroupBy(w => w.Key).Select(g => new Obj().With("rule", "choice-share")
                .With("values", g.Select(w => w.Value).ToList()).With("why", g.Key)).ToList())
            .With("ok", failures.Count == 0);
        var json = Json(report);
        var file = Opt("out", "");
        if (file == "") Console.WriteLine(json);
        else File.WriteAllText(file, json + "\n");
        return failures.Count == 0 ? 0 : 1;
    }

    static FieldInfo KnobOf(string name)
    {
        if (name == "") return null;
        var field = typeof(Tuning).GetFields().FirstOrDefault(f => string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase));
        return field ?? throw new ArgumentException($"Tuning has no field {name}");
    }

    static Tuning TuningOf(FieldInfo knob, double? value)
    {
        var tuning = new Tuning();
        if (knob == null || value == null) return tuning;
        var typed = Convert.ChangeType(value.Value, knob.FieldType, Inv);
        if (Convert.ToDouble(typed, Inv) != value.Value) throw new ArgumentException($"{knob.Name} cannot hold {value.Value.ToString(Inv)}");
        knob.SetValue(tuning, typed);
        return tuning;
    }

    /// <summary>One knob value over every seed: its row, its failures, and why the strategies were not judged.</summary>
    static void JudgeValue(string sim, FieldInfo knob, double? value, List<uint> seeds, Limits limits, List<Obj> rows, List<Obj> failures,
        List<KeyValuePair<string, double?>> whys)
    {
        var changed = new Obj();
        if (knob != null) changed.With(Camel(knob.Name), value);
        List<Run> Play(Func<SimState, int, IReadOnlyList<SimAction>> policy) => seeds.Select(s => PlayOne(s, TuningOf(knob, value), policy, limits)).ToList();
        Obj Failure(string rule, string choice, string what, List<Obj> at, Run first, int tick) => new Obj()
            .With("rule", rule).With("value", value).With("choice", choice).With("what", what).With("at", at)
            .With("replay", new Obj().With("cartridge", sim).With("seed", first.Seed).With("tick", tick).With("tuning", changed)
                .With("actions", first.Actions.Where(a => a.Key <= tick).Select(a => new Obj().With("tick", a.Key).With("action", a.Value)).ToList()));
        void Group(List<Run> played, string choice)
        {
            foreach (var g in played.SelectMany(r => r.Faults.Select(f => new { Run = r, Fault = f })).GroupBy(x => x.Fault.Rule))
            {
                var at = g.Select(x => new Obj().With("seed", x.Run.Seed).With("tick", x.Fault.Tick)).ToList();
                failures.Add(Failure(g.Key, choice, g.First().Fault.What, at, g.First().Run, g.First().Fault.Tick));
            }
        }

        var runs = Play(Policy);
        Group(runs, null);
        var won = new List<KeyValuePair<string, List<Run>>>();
        foreach (var s in Strategies)
        {
            var own = Play(s.Value);
            Group(own, s.Key);
            won.Add(new KeyValuePair<string, List<Run>>(s.Key, own.Where(r => r.Outcome == "won" && r.Faults.Count == 0).ToList()));
        }
        int total = won.Sum(w => w.Value.Count);
        void Skip(string why) => whys.Add(new KeyValuePair<string, double?>(why, value));
        if (limits.ChoiceShare <= 0) Skip("maxChoiceShare is 0");
        else if (won.Count < 2) Skip("the sim's command line declares fewer than two Strategies");
        else if (total < MinWins) Skip($"{total} wins in all are too few to say ({MinWins} needed)");
        else
        {
            var top = won.OrderByDescending(w => w.Value.Count).First();
            double share = (double)top.Value.Count / total;
            if (share > limits.ChoiceShare)
            {
                var what = $"\"{top.Key}\" takes {Sim.JsRound(share * 100)}% of {total} wins (limit {Sim.JsRound(limits.ChoiceShare * 100)}%)";
                var at = top.Value.Select(r => new Obj().With("seed", r.Seed).With("tick", r.Ticks)).ToList();
                failures.Add(Failure("choice-share", top.Key, what, at, top.Value[0], top.Value[0].Ticks));
            }
        }

        var ended = runs.Where(r => !r.Broken).ToList();
        var wins = ended.Where(r => r.Outcome == "won").Select(r => r.Ticks).OrderBy(t => t).ToList();
        int n = wins.Count;
        rows.Add(new Obj().With("value", value).With("runs", runs.Count).With("won", n)
            .With("lost", ended.Count(r => r.Outcome == "lost")).With("unfinished", ended.Count(r => r.Outcome == ""))
            .With("broken", runs.Count - ended.Count).With("winRate", Round4((double)n / runs.Count))
            .With("medianTick", n == 0 ? null : (object)((wins[(n - 1) / 2] + wins[n / 2]) / 2.0))
            .With("minTick", n == 0 ? null : (object)wins[0]).With("maxTick", n == 0 ? null : (object)wins[n - 1])
            .With("choices", won.Select(w => new Obj().With("name", w.Key).With("runs", seeds.Count).With("won", w.Value.Count)
                .With("share", total == 0 ? 0 : Round4((double)w.Value.Count / total))).ToList())
            .With("inBand", null));
    }

    /// <summary>One run, watched tick by tick; it stops at the first broken state, or when the game is over.</summary>
    static Run PlayOne(uint seed, Tuning tuning, Func<SimState, int, IReadOnlyList<SimAction>> policy, Limits limits)
    {
        var run = new Run { Seed = seed };
        var state = Sim.CreateInitialState(seed, tuning);
        string last = null;
        int since = 0;
        void Watch(int tick, bool over)
        {
            var members = Members(state).Where(m => !Clock.Contains(m.Key)).ToList();
            foreach (var m in members)
            {
                if (limits.Resource <= 0 || !IsNumber(m.Value) || Math.Abs(Convert.ToDouble(m.Value, Inv)) <= limits.Resource) continue;
                run.Add("resource", tick, $"{m.Key} is {Json(m.Value)} (limit {Json(limits.Resource)})");
            }
            if (over || limits.NoProgress <= 0) return;
            var now = Json(members.Select(m => m.Value).ToList());
            if (now != last) { last = now; since = tick; }
            if (tick - since >= limits.NoProgress) run.Add("no-progress", since + 1, $"nothing changes for {limits.NoProgress} ticks and the game is not over");
        }

        Watch(0, false);
        for (int t = 1; t <= limits.Ticks; t++)
        {
            var actions = policy(state, t) ?? Array.Empty<SimAction>();
            foreach (var a in actions) run.Actions.Add(new KeyValuePair<int, SimAction>(t, a));
            try { state = Sim.Step(state, actions); }
            catch (Exception e)
            {
                run.Add("invariant", t, $"STEP_THREW: {e.Message}");
                return run;
            }
            run.Ticks = t;
            var bad = NonFinite(state, "state");
            if (bad != null) run.Add("nonfinite", t, bad);
            foreach (var found in Sim.Invariants(state)) run.Add("invariant", t, found);
            if (run.Broken) return run;
            run.Outcome = Sim.Outcome(state) ?? "";
            Watch(t, run.Outcome != "");
            if (run.Outcome != "") return run;
        }
        if (limits.JudgeEnd && run.Faults.Count == 0) run.Add("never-ends", run.Ticks, $"no outcome after {limits.Ticks} ticks");
        return run;
    }

    // ---------- any plain data, by its fields ----------

    static double Round4(double x) => Math.Floor(x * 1e4 + 0.5) / 1e4;
    static string Camel(string name) => name.Length == 0 ? name : char.ToLowerInvariant(name[0]) + name.Substring(1);
    static bool IsNumber(object v) => v is int || v is long || v is double || v is float || v is uint || v is ulong || v is short || v is byte || v is decimal;

    /// <summary>An object's fields, private ones and the ones behind properties too, under their JSON names.</summary>
    static List<KeyValuePair<string, object>> Members(object o)
    {
        var out_ = new List<KeyValuePair<string, object>>();
        foreach (var f in o.GetType().GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
        {
            var name = f.Name[0] == '<' ? f.Name.Substring(1, f.Name.IndexOf('>') - 1) : f.Name.TrimStart('_');
            out_.Add(new KeyValuePair<string, object>(Camel(name), f.GetValue(o)));
        }
        return out_;
    }

    static bool IsPlain(object v) => v == null || v is string || v is bool || v is char || v is Enum || IsNumber(v);

    /// <summary>The first NaN or Infinity in a value, as text ("state.price is NaN"), or null.</summary>
    static string NonFinite(object v, string at)
    {
        if (v is double d) return double.IsNaN(d) || double.IsInfinity(d) ? $"{at} is {d.ToString(Inv)}" : null;
        if (v is float f) return float.IsNaN(f) || float.IsInfinity(f) ? $"{at} is {f.ToString(Inv)}" : null;
        if (IsPlain(v)) return null;
        int i = 0;
        var parts = v is IEnumerable list
            ? list.Cast<object>().Select(x => new KeyValuePair<string, object>($"{at}[{i++}]", x))
            : Members(v).Select(m => new KeyValuePair<string, object>($"{at}.{m.Key}", m.Value));
        return parts.Select(p => NonFinite(p.Value, p.Key)).FirstOrDefault(found => found != null);
    }

    static string Json(object v)
    {
        var sb = new StringBuilder();
        Write(sb, v);
        return sb.ToString();
    }

    static void Write(StringBuilder sb, object v)
    {
        if (v == null || NonFinite(IsNumber(v) ? v : null, "") != null) sb.Append("null");
        else if (v is bool b) sb.Append(b ? "true" : "false");
        else if (v is double d && Math.Abs(d) < 1e15 && Math.Floor(d) == d) sb.Append(((long)d).ToString(Inv));
        else if (IsNumber(v)) sb.Append(((IFormattable)v).ToString(null, Inv));
        else if (IsPlain(v)) Quote(sb, v.ToString());
        else if (v is IEnumerable list && !(v is Obj))
        {
            sb.Append('[');
            int n = 0;
            foreach (var x in list) { if (n++ > 0) sb.Append(','); Write(sb, x); }
            sb.Append(']');
        }
        else
        {
            sb.Append('{');
            int n = 0;
            foreach (var m in v is Obj o ? o : Members(v))
            {
                if (n++ > 0) sb.Append(',');
                Quote(sb, m.Key);
                sb.Append(':');
                Write(sb, m.Value);
            }
            sb.Append('}');
        }
    }

    static void Quote(StringBuilder sb, string text)
    {
        sb.Append('"');
        foreach (char c in text)
        {
            if (c == '"' || c == '\\') sb.Append('\\').Append(c);
            else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", Inv));
            else sb.Append(c);
        }
        sb.Append('"');
    }
}
