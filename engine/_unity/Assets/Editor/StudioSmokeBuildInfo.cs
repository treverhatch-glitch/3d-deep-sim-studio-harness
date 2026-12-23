// Writes studio-build.json beside every standalone player: whether it is a development build, and of what version.
// The harness's smoke run (harness/engines/unity/smoke.mjs) reads it to choose its contract: a development build is driven through
// the playthrough bridge, a release build only runs its read-only tour and is checked for doors left open.
using System;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

public sealed class StudioSmokeBuildInfo : IPostprocessBuildWithReport
{
    public const string FileName = "studio-build.json";

    [Serializable]
    sealed class Info
    {
        public int schemaVersion = 1;
        public bool development;
        public string productName;
        public string version;
        public string unityVersion;
        public string target;
    }

    public int callbackOrder => 0;

    public void OnPostprocessBuild(BuildReport report)
    {
        if (report.summary.platformGroup != BuildTargetGroup.Standalone) return;
        var info = new Info
        {
            development = (report.summary.options & BuildOptions.Development) != 0,
            productName = PlayerSettings.productName,
            version = PlayerSettings.bundleVersion,
            unityVersion = Application.unityVersion,
            target = report.summary.platform.ToString(),
        };
        var dir = Path.GetDirectoryName(Path.GetFullPath(report.summary.outputPath));
        File.WriteAllText(Path.Combine(dir, FileName), JsonUtility.ToJson(info, true) + "\n");
    }
}
