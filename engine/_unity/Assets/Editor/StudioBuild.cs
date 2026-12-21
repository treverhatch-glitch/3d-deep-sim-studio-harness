// Playable builds from the command line, so the Unity version can be played as it is built:
//   Unity -batchmode -nographics -projectPath <folder> -executeMethod StudioBuild.WebGL   -out <dir> -logFile -
//   Unity -batchmode -nographics -projectPath <folder> -executeMethod StudioBuild.Windows -out <dir> -logFile -
// Optional flags:
//   -studioDevelopment                  gate/dev build (BuildOptions.Development + frame timing stats for ProfilerRecorder)
//   -studioBuildSpeed fast              faster turnaround (LZ4 compression; IL2CPP OptimizeSize when on IL2CPP)
//   -studioCodeOptimization release     sets CompilationPipeline.codeOptimization = CodeOptimization.Release for this build
// Honors enabled existing scenes in EditorBuildSettings.scenes; falls back to Assets/Scenes/Main.unity when empty.
using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEditor.Compilation;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class StudioBuild
{
    const string ScenePath = "Assets/Scenes/Main.unity";

    public static void WebGL() => Run(BuildTarget.WebGL, Arg("-out", "Build/WebGL"));

    public static void Windows() => Run(BuildTarget.StandaloneWindows64, Path.Combine(Arg("-out", "Build/Windows"), "Game.exe"));

    static bool HasFlag(string name)
    {
        var args = Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length; i++)
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    static string Arg(string name, string fallback)
    {
        var args = Environment.GetCommandLineArgs();
        for (int i = 0; i < args.Length - 1; i++)
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
        return fallback;
    }

    static string[] Scenes()
    {
        var enabled = new List<string>();
        var configured = EditorBuildSettings.scenes;
        if (configured != null)
        {
            foreach (var s in configured)
            {
                if (s != null && s.enabled && !string.IsNullOrEmpty(s.path) && File.Exists(s.path))
                    enabled.Add(s.path);
            }
        }
        if (enabled.Count > 0) return enabled.ToArray();
        if (!File.Exists(ScenePath))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ScenePath));
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            EditorSceneManager.SaveScene(scene, ScenePath);
        }
        return new[] { ScenePath };
    }

    static NamedBuildTarget NamedTargetOf(BuildTarget target) =>
        target == BuildTarget.WebGL ? NamedBuildTarget.WebGL : NamedBuildTarget.Standalone;

    static void Run(BuildTarget target, string output)
    {
        if (target == BuildTarget.WebGL)
        {
            // Plays from any static host (the Arcade, Cloudflare Pages, a USB stick): compressed, with the
            // browser-side fallback so no server headers are needed.
            PlayerSettings.WebGL.compressionFormat = WebGLCompressionFormat.Gzip;
            PlayerSettings.WebGL.decompressionFallback = true;
        }
        bool dev = HasFlag("-studioDevelopment");
        string speed = Arg("-studioBuildSpeed", "").Trim().ToLowerInvariant();
        string codeOpt = Arg("-studioCodeOptimization", "").Trim().ToLowerInvariant();
        BuildOptions options = BuildOptions.None;
        if (dev)
        {
            options |= BuildOptions.Development;
            PlayerSettings.enableFrameTimingStats = true;
        }
        if (speed == "fast")
        {
            options |= BuildOptions.CompressWithLz4;
            var named = NamedTargetOf(target);
            if (PlayerSettings.GetScriptingBackend(named) == ScriptingImplementation.IL2CPP)
                PlayerSettings.SetIl2CppCodeGeneration(named, Il2CppCodeGeneration.OptimizeSize);
        }
        var prevCodeOpt = CompilationPipeline.codeOptimization;
        bool changedCodeOpt = false;
        if (codeOpt == "release")
        {
            CompilationPipeline.codeOptimization = CodeOptimization.Release;
            changedCodeOpt = true;
        }
        else if (codeOpt == "debug")
        {
            CompilationPipeline.codeOptimization = CodeOptimization.Debug;
            changedCodeOpt = true;
        }
        var scenes = Scenes();
        BuildReport report;
        try
        {
            report = BuildPipeline.BuildPlayer(new BuildPlayerOptions
            {
                scenes = scenes,
                locationPathName = output,
                target = target,
                options = options,
            });
        }
        finally
        {
            if (changedCodeOpt) CompilationPipeline.codeOptimization = prevCodeOpt;
        }
        var s = report.summary;
        bool ok = s.result == BuildResult.Succeeded;
        string speedLabel = string.IsNullOrEmpty(speed) ? "default" : speed;
        string optLabel = string.IsNullOrEmpty(codeOpt) ? "default" : codeOpt;
        Debug.Log($"[build] {(ok ? "PASS" : "FAIL")} {target} -> {output} ({s.totalSize} bytes, {s.totalErrors} error(s), {s.totalTime.TotalSeconds:0} s, development={dev}, speed={speedLabel}, codeOpt={optLabel}, scenes={scenes.Length})");
        EditorApplication.Exit(ok ? 0 : 1);
    }
}
