// The harness's own C# validators, in a real editor. .github/workflows/unity-versions.yml puts this file into a throwaway
// copy of the template; a game never gets it. Each planted fault is one the land has to stop (harness/land-stages.mjs).
using System.IO;
using System.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

public class ValidatorsLiveTests
{
    const string Planted = "Assets/Planted";

    [SetUp] public void MakeFolder() => Directory.CreateDirectory(Planted);

    [TearDown]
    public void Remove()
    {
        AssetDatabase.DeleteAsset(Planted);
        AssetDatabase.Refresh();
    }

    static string[] Ask(string id) => StudioValidatorRunner.Run(new[] { id }).results.Single().problems ?? new string[0];

    [Test]
    public void EveryValidatorAcceptsTheShippedProject()
    {
        AssetDatabase.DeleteAsset(Planted);
        var report = StudioValidatorRunner.Run(new[] { "all" });
        Assert.GreaterOrEqual(report.results.Length, 5, "validators found");
        var said = report.results.Where(r => !r.ok).Select(r => r.id + ": " + string.Join(" | ", r.problems));
        Assert.IsTrue(report.AllOk, string.Join("\n", said));
    }

    [Test]
    public void AMissingScriptIsRefused()
    {
        File.WriteAllText(Planted + "/Lost.prefab", string.Join("\n", "%YAML 1.1", "%TAG !u! tag:unity3d.com,2011:",
            "--- !u!1 &100", "GameObject:", "  m_ObjectHideFlags: 0", "  serializedVersion: 6", "  m_Component:", "  - component: {fileID: 400}",
            "  - component: {fileID: 11400}", "  m_Layer: 0", "  m_Name: Lost", "  m_IsActive: 1", "--- !u!4 &400", "Transform:",
            "  m_GameObject: {fileID: 100}", "  m_LocalScale: {x: 1, y: 1, z: 1}", "  m_Children: []", "  m_Father: {fileID: 0}",
            "--- !u!114 &11400", "MonoBehaviour:", "  m_GameObject: {fileID: 100}", "  m_Enabled: 1",
            "  m_Script: {fileID: 11500000, guid: 00000000000000000000000000dead01, type: 3}", ""));
        AssetDatabase.ImportAsset(Planted + "/Lost.prefab", ImportAssetOptions.ForceSynchronousImport);
        StringAssert.Contains("Lost", string.Join("\n", Ask("missing-scripts")));
    }

    [Test]
    public void AnAnimatorStateWithNoClipIsRefused()
    {
        var controller = AnimatorController.CreateAnimatorControllerAtPath(Planted + "/Empty.controller");
        controller.layers[0].stateMachine.AddState("Walk");
        AssetDatabase.SaveAssets();
        StringAssert.Contains("Walk", string.Join("\n", Ask("animation")));
    }

    [Test]
    public void ABuildWithNoSceneIsRefused()
    {
        var kept = EditorBuildSettings.scenes;
        try
        {
            EditorBuildSettings.scenes = new EditorBuildSettingsScene[0];
            Assert.IsNotEmpty(Ask("build-scene-zero"));
        }
        finally { EditorBuildSettings.scenes = kept; }
    }

    [Test]
    public void AnUnknownValidatorIsAFailureAndNotAPass()
    {
        StringAssert.Contains("no validator", string.Join("\n", Ask("nobody-wrote-this")));
    }
}
