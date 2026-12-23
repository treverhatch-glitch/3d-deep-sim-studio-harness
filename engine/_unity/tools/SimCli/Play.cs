using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using Studio.Sim;

// dotnet run --project tools/SimCli -- play [--seeds 1,2,3] [--ticks <the kit's>] [--idle] [--tuning <StudioTuning.json>]
//   One JSON line a seed: how the game ended, on which tick, its state's hash, what broke a rule of the game, and the worst
//   tick's cost in bytes and milliseconds. The start-to-win policy plays; --idle: nobody does. harness/sim-gates.mjs judges it.
public static class PlayVerb
{
    public static int Run(string[] args)
    {
        string Opt(string name, string otherwise) { int i = Array.IndexOf(args, "--" + name); return i < 0 || i + 1 >= args.Length ? otherwise : args[i + 1]; }
        int ticks = int.Parse(Opt("ticks", Sim.ScenarioTicks.ToString(CultureInfo.InvariantCulture)), CultureInfo.InvariantCulture);
        bool idle = Array.IndexOf(args, "--idle") >= 0;
        var file = Opt("tuning", "");
        var tuning = file == "" || !File.Exists(file) ? new Tuning() : SimTuning.Read(File.ReadAllText(file));
        foreach (var seed in Opt("seeds", "1,2,3").Split(',').Select(s => uint.Parse(s.Trim(), CultureInfo.InvariantCulture)))
            Console.WriteLine(Line(seed, ticks, idle, tuning));
        return 0;
    }

    public static int Save(string[] args)
    {
        int At(string name, int otherwise) { int i = Array.IndexOf(args, name); return i < 0 ? otherwise : int.Parse(args[i + 1], CultureInfo.InvariantCulture); }
        var state = Sim.CreateInitialState((uint)At("--seed", 1337));
        for (int t = 1; t <= At("--ticks", 70); t++) Sim.Advance(state, Sim.ExpandPolicy(state, t));
        Console.WriteLine(SimSave.Text(state, state.ActionLog.Count, "golden"));
        return 0;
    }

    static string Line(uint seed, int ticks, bool idle, Tuning tuning)
    {
        var state = Sim.CreateInitialState(seed, tuning);
        var found = new List<string>();
        long worstBytes = 0, worstTime = 0;
        int t = 0;
        while (t < ticks && Sim.Outcome(state) == "" && found.Count == 0)
        {
            t++;
            var asked = idle ? Array.Empty<SimAction>() : Sim.ExpandPolicy(state, t);
            long bytes = GC.GetAllocatedBytesForCurrentThread(), time = Stopwatch.GetTimestamp();
            Sim.Advance(state, asked);
            time = Stopwatch.GetTimestamp() - time;
            bytes = GC.GetAllocatedBytesForCurrentThread() - bytes;
            if (t > 20 && asked.Length == 0) { worstBytes = Math.Max(worstBytes, bytes); worstTime = Math.Max(worstTime, time); }
            found = Sim.Invariants(state);
        }
        var sb = new StringBuilder();
        sb.Append("{\"seed\":").Append(seed).Append(",\"outcome\":\"").Append(Sim.Outcome(state)).Append("\",\"tick\":").Append(state.Tick);
        sb.Append(",\"hash\":\"").Append(Sim.ComputeStateHash(state)).Append("\",\"findings\":[");
        sb.Append(string.Join(",", found.Select(f => "\"" + f.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"")));
        sb.Append("],\"worstTickBytes\":").Append(worstBytes).Append(",\"worstTickMs\":");
        sb.Append((worstTime * 1000.0 / Stopwatch.Frequency).ToString("0.###", CultureInfo.InvariantCulture)).Append('}');
        return sb.ToString();
    }
}
