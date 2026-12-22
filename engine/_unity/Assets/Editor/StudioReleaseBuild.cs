#if UNITY_EDITOR
// The build players get: a release Windows player with SHIP_BUILD defined for this one build, so the playthrough bridge is
// not in it (StudioBridge.TryParseArgs). The project's own defines are not changed: gate and playtest builds keep the bridge.
//   Unity -batchmode -nographics -projectPath <folder> -executeMethod StudioReleaseBuild.Windows -out <dir> -logFile -
// It writes studio-release.json beside the player: harness/release-package.mjs packs nothing else.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

public static class StudioReleaseBuild
{
    public const string ShipDefine = "SHIP_BUILD";
    public const string InfoName = "studio-release.json";

    [Serializable]
    sealed class Info
    {
        public int schemaVersion = 1;
        public bool ship = true;
        public string[] defines;
        public string backend;
    }

    public static void Windows()
    {
        var folder = Path.GetFullPath(OutFolder());
        string why;
        try { why = Build(folder); }
        catch (Exception e) { why = e.GetType().Name + ": " + e.Message; }
        Debug.Log($"[build] {(why == null ? "PASS" : "FAIL")} store -> {folder}{(why == null ? "" : ": " + why)}");
        EditorApplication.Exit(why == null ? 0 : 1);
    }

    /// <summary>Null when the player was built, else what stopped it.</summary>
    static string Build(string folder)
    {
        var defines = new List<string>(PlayerSettings.GetScriptingDefineSymbols(NamedBuildTarget.Standalone).Split(';'));
        defines.RemoveAll(string.IsNullOrWhiteSpace);
        if (defines.Contains(StudioSmokeReleaseGuard.CheatDefine)) return "the player settings define " + StudioSmokeReleaseGuard.CheatDefine;
        if (Directory.Exists(folder) && Directory.GetFileSystemEntries(folder).Length > 0)
        {
            if (!File.Exists(Path.Combine(folder, InfoName))) return "the output folder holds files that are not an older store build";
            Directory.Delete(folder, true);
        }
        var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
        {
            scenes = StudioBuild.Scenes(),
            locationPathName = Path.Combine(folder, "Game.exe"),
            target = BuildTarget.StandaloneWindows64,
            targetGroup = BuildTargetGroup.Standalone,
            options = BuildOptions.CompressWithLz4HC | BuildOptions.StrictMode | BuildOptions.CleanBuildCache,
            extraScriptingDefines = new[] { ShipDefine },
        });
        if (report.summary.result != BuildResult.Succeeded) return $"{report.summary.result}, {report.summary.totalErrors} error(s)";
        defines.Add(ShipDefine);
        var info = new Info { defines = defines.ToArray(), backend = PlayerSettings.GetScriptingBackend(NamedBuildTarget.Standalone).ToString() };
        File.WriteAllText(Path.Combine(folder, InfoName), JsonUtility.ToJson(info, true) + "\n");
        return null;
    }

    static string OutFolder()
    {
        var args = Environment.GetCommandLineArgs();
        int at = Array.IndexOf(args, "-out");
        return at >= 0 && at + 1 < args.Length ? args[at + 1] : "Build/Store";
    }
}
#endif
