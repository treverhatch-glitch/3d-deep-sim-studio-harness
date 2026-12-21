using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using Studio.Sim;

// dotnet run --project tools/SimCli -- parity 1,2,3,4,5
// dotnet run --project tools/SimCli -- step --seed 1 --ticks 20
// dotnet run --project tools/SimCli -- dual-check --seed 1 --ticks 30 [--inject-drift-tick 12]
// dotnet run --project tools/SimCli -- unknown-action --seed 1 --action BOGUS
// dotnet run --project tools/SimCli -- checkpoint --seed 1 --day 14 --rules-hash <sha256>
// dotnet run --project tools/SimCli -- roundtrip-migration --from 1 --to 2
// dotnet run --project tools/SimCli -- midgame --checkpoint <file> --ticks 20
public static class Program
{
    static readonly JsonSerializerOptions JsonOpts = new JsonSerializerOptions
    {
        IncludeFields = true,
        PropertyNameCaseInsensitive = true,
    };

    static string ArgOf(string[] args, string name, string fallback = "")
    {
        for (int i = 0; i < args.Length - 1; i++)
            if (args[i] == name) return args[i + 1];
        return fallback;
    }

    static string Esc(string s) => (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");

    public static int Main(string[] args)
    {
        if (args.Length == 0)
        {
            Console.Error.WriteLine("usage: SimCli parity|step|dual-check|unknown-action|checkpoint|roundtrip-migration|midgame ...");
            return 2;
        }
        var cmd = args[0];
        if (cmd == "parity")
        {
            var seeds = args.Length > 1 ? args[1] : "1,2,3,4,5";
            foreach (var s in seeds.Split(',', StringSplitOptions.RemoveEmptyEntries))
                Console.WriteLine(Sim.ParityLine(uint.Parse(s.Trim(), CultureInfo.InvariantCulture)));
            return 0;
        }
        if (cmd == "step")
        {
            uint seed = uint.Parse(ArgOf(args, "--seed", "1"), CultureInfo.InvariantCulture);
            int ticks = int.Parse(ArgOf(args, "--ticks", "20"), CultureInfo.InvariantCulture);
            var res = Sim.Step(seed, null, ticks, Sim.ExpandPolicy);
            Console.WriteLine(
                $"{{\"seed\":{seed},\"tick\":{res.State.Tick},\"stateHash\":\"{res.StateHash}\"," +
                $"\"credits\":{res.State.Credits},\"energy\":{res.State.Energy}," +
                $"\"unknownActionCount\":{res.State.UnknownActionCount},\"schemaVersion\":{Sim.CurrentSchemaVersion}}}");
            return res.State.UnknownActionCount == 0 ? 0 : 1;
        }
        if (cmd == "dual-check")
        {
            uint seed = uint.Parse(ArgOf(args, "--seed", "1"), CultureInfo.InvariantCulture);
            int ticks = int.Parse(ArgOf(args, "--ticks", "30"), CultureInfo.InvariantCulture);
            int drift = int.Parse(ArgOf(args, "--inject-drift-tick", "-1"), CultureInfo.InvariantCulture);
            var res = Sim.RunDualDeterminismCheck(seed, ticks, Sim.ExpandPolicy, drift);
            Console.WriteLine(
                $"{{\"ok\":{(res.Ok ? "true" : "false")},\"seed\":{seed},\"ticks\":{ticks}," +
                $"\"firstDivergingTick\":{res.FirstDivergingTick},\"hashA\":\"{res.HashA}\",\"hashB\":\"{res.HashB}\"}}");
            return res.Ok ? 0 : 1;
        }
        if (cmd == "unknown-action")
        {
            uint seed = uint.Parse(ArgOf(args, "--seed", "1"), CultureInfo.InvariantCulture);
            string act = ArgOf(args, "--action", "UNKNOWN_ACTION");
            Sim.ResetTelemetry();
            var state = Sim.CreateInitialState(seed);
            bool threw = false;
            string err = "";
            try
            {
                Sim.Step(state, new[] { new SimAction { Type = act } });
            }
            catch (UnknownActionException ex)
            {
                threw = true;
                err = ex.Message;
            }
            Console.WriteLine(
                $"{{\"threw\":{(threw ? "true" : "false")},\"unknownActionCount\":{Sim.UnknownActionCount},\"error\":\"{Esc(err)}\"}}");
            return 1;
        }
        if (cmd == "checkpoint")
        {
            uint seed = uint.Parse(ArgOf(args, "--seed", "1"), CultureInfo.InvariantCulture);
            int day = int.Parse(ArgOf(args, "--day", "0"), CultureInfo.InvariantCulture);
            string rulesHash = ArgOf(args, "--rules-hash", "");
            int tpd = int.Parse(ArgOf(args, "--ticks-per-day", Sim.TicksPerDay.ToString(CultureInfo.InvariantCulture)), CultureInfo.InvariantCulture);
            var env = Sim.CreateCheckpoint(seed, day, rulesHash, tpd);
            Console.WriteLine(JsonSerializer.Serialize(env, JsonOpts));
            return 0;
        }
        if (cmd == "roundtrip-migration")
        {
            int fromVer = int.Parse(ArgOf(args, "--from", "1"), CultureInfo.InvariantCulture);
            int toVer = int.Parse(ArgOf(args, "--to", Sim.CurrentSchemaVersion.ToString(CultureInfo.InvariantCulture)), CultureInfo.InvariantCulture);
            var env = Sim.CreateCheckpoint(1, 7, "roundtrip");
            env.SchemaVersion = fromVer;
            env.State.SchemaVersion = fromVer;
            try
            {
                var migrated = SimMigrations.Migrate(env, toVer);
                string saved = JsonSerializer.Serialize(migrated, JsonOpts);
                var reloaded = JsonSerializer.Deserialize<SimSaveEnvelope>(saved, JsonOpts);
                string hashAfterReload = Sim.ComputeStateHash(reloaded.State);
                bool ok = reloaded.SchemaVersion == toVer && hashAfterReload == migrated.StateHash;
                Console.WriteLine(
                    $"{{\"ok\":{(ok ? "true" : "false")},\"fromVersion\":{fromVer},\"toVersion\":{toVer}," +
                    $"\"hashAfterSave\":\"{migrated.StateHash}\",\"hashAfterReload\":\"{hashAfterReload}\"}}");
                return ok ? 0 : 1;
            }
            catch (Exception ex)
            {
                Console.WriteLine(
                    $"{{\"ok\":false,\"fromVersion\":{fromVer},\"toVersion\":{toVer},\"error\":\"{Esc(ex.Message)}\"}}");
                return 1;
            }
        }
        if (cmd == "midgame")
        {
            string cpFile = ArgOf(args, "--checkpoint", "");
            int ticks = int.Parse(ArgOf(args, "--ticks", "20"), CultureInfo.InvariantCulture);
            if (string.IsNullOrEmpty(cpFile) || !File.Exists(cpFile))
            {
                Console.Error.WriteLine($"checkpoint file not found: {cpFile}");
                return 2;
            }
            var env = JsonSerializer.Deserialize<SimSaveEnvelope>(File.ReadAllText(cpFile, Encoding.UTF8), JsonOpts);
            int startTick = env.State.Tick;
            var res = Sim.StartMidgame(env, ticks);
            Console.WriteLine(
                $"{{\"ok\":true,\"startTick\":{startTick},\"endTick\":{res.State.Tick}," +
                $"\"stateHash\":\"{res.StateHash}\",\"unknownActionCount\":{res.State.UnknownActionCount}}}");
            return res.State.UnknownActionCount == 0 ? 0 : 1;
        }
        Console.Error.WriteLine($"unknown SimCli command: {cmd}");
        return 2;
    }
}
