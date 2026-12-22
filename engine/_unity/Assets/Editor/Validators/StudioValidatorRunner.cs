#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

/// <summary>
/// Runs many validators in one editor: the editor service's validate-batch request, or with no warm editor
///   -batchmode -executeMethod StudioValidatorRunner.RunBatch -studioValidators id,id -studioValidatorOut file
/// (no -quit: RunBatch ends the editor, 0 all passed, 1 a validator failed, 2 the batch did not run).
/// </summary>
public static class StudioValidatorRunner
{
    public static void RunBatch()
    {
        int code = 2;
        try
        {
            AssetDatabase.Refresh();
            var report = Run((Arg("-studioValidators") ?? "all").Split(','));
            Write(report, Arg("-studioValidatorOut"));
            code = report.AllOk ? 0 : 1;
        }
        catch (Exception e) { Debug.LogError("[studio-validators] " + e); }
        EditorApplication.Exit(code);
    }

    /// <summary>One result per asked id ("all" or nothing: every validator). The caller has refreshed the assets.</summary>
    public static ValidatorReport Run(string[] ids)
    {
        var all = StudioValidatorRegistry.All();
        bool everyOne = ids == null || ids.Length == 0 || Array.IndexOf(ids, "all") >= 0;
        var ctx = new ValidatorContext();
        var results = new List<ValidatorResult>();
        foreach (var id in everyOne ? new List<string>(all.Keys) : new List<string>(ids))
        {
            IStudioValidator v;
            if (all.TryGetValue(id, out v)) results.Add(RunOne(v, ctx));
            else results.Add(ValidatorResult.Of(id, new List<string> { "no validator in this project has the id " + id }));
        }
        return new ValidatorReport { results = results.ToArray() };
    }

    static ValidatorResult RunOne(IStudioValidator v, ValidatorContext ctx)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        ValidatorResult r;
        // One that throws fails alone; the others still run.
        try { r = v.Run(ctx) ?? ValidatorResult.Of(v.Id, new List<string> { "it returned no result" }); }
        catch (Exception e) { r = ValidatorResult.Of(v.Id, new List<string> { "it threw " + e.GetType().Name + ": " + e.Message }); }
        r.id = v.Id;
        r.ms = watch.ElapsedMilliseconds;
        return r;
    }

    /// <summary>Writes the report beside its target and renames it, so a reader never sees half of it.</summary>
    public static void Write(ValidatorReport report, string file)
    {
        if (string.IsNullOrEmpty(file)) throw new ArgumentException("no output file (-studioValidatorOut)");
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file)));
        var tmp = file + ".tmp";
        File.WriteAllText(tmp, JsonUtility.ToJson(report));
        if (File.Exists(file)) File.Delete(file);
        File.Move(tmp, file);
    }

    static string Arg(string name)
    {
        var a = Environment.GetCommandLineArgs();
        int i = Array.IndexOf(a, name);
        return i >= 0 && i < a.Length - 1 ? a[i + 1] : null;
    }
}
#endif
