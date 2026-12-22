// Dev cheats never reach a release build. Cheat code is written inside
//   #if DEV_CHEATS || DEVELOPMENT_BUILD || UNITY_EDITOR
// so a release build compiles none of it, and this guard refuses a release build whose player settings define DEV_CHEATS.
using System;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;

public sealed class StudioSmokeReleaseGuard : IPreprocessBuildWithReport
{
    public const string CheatDefine = "DEV_CHEATS";

    public int callbackOrder => -1000;

    public void OnPreprocessBuild(BuildReport report)
    {
        if ((report.summary.options & BuildOptions.Development) != 0) return;
        var target = NamedBuildTarget.FromBuildTargetGroup(report.summary.platformGroup);
        var defines = PlayerSettings.GetScriptingDefineSymbols(target).Split(';');
        if (Array.Exists(defines, d => d.Trim() == CheatDefine))
            throw new BuildFailedException($"[build] a release build defines {CheatDefine}: remove it from the scripting defines of {target.TargetName}, or make a development build (-studioDevelopment)");
    }
}
