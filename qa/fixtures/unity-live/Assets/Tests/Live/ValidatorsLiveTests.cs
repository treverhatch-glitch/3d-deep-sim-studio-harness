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

    static string LostObject() => string.Join("\n", "%YAML 1.1", "%TAG !u! tag:unity3d.com,2011:",
        "--- !u!1 &100", "GameObject:", "  m_ObjectHideFlags: 0", "  serializedVersion: 6", "  m_Component:", "  - component: {fileID: 400}",
        "  - component: {fileID: 11400}", "  m_Layer: 0", "  m_Name: Lost", "  m_IsActive: 1", "--- !u!4 &400", "Transform:",
        "  m_GameObject: {fileID: 100}", "  m_LocalScale: {x: 1, y: 1, z: 1}", "  m_Children: []", "  m_Father: {fileID: 0}",
        "--- !u!114 &11400", "MonoBehaviour:", "  m_GameObject: {fileID: 100}", "  m_Enabled: 1",
        "  m_Script: {fileID: 11500000, guid: 00000000000000000000000000dead01, type: 3}", "");

    [TestCase("/Lost.prefab")]
    [TestCase("/Lost.unity", Description = "a scene nobody has open")]
    public void AMissingScriptIsRefused(string file)
    {
        File.WriteAllText(Planted + file, LostObject());
        AssetDatabase.ImportAsset(Planted + file, ImportAssetOptions.ForceSynchronousImport);
        StringAssert.Contains(file.Substring(1) + ": Lost has 1 missing script", string.Join("\n", Ask("missing-scripts")));
    }

    /// <summary>A .glb of the studio's art gets the importer's presets once, and keeps what somebody chose afterwards.</summary>
    [TestCase("Assets/Art/Live/crate.glb", 0)]
    [TestCase("Assets/Art/Live/Characters/crate.glb", 2)]
    public void AGlbGetsThePresetsAtItsFirstImport(string path, int clips)
    {
        bool hadArt = AssetDatabase.IsValidFolder("Assets/Art");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.Copy("Assets/Tests/Live/Refinery/crate.glb", path, true);
            AssetDatabase.ImportAsset(path, ImportAssetOptions.ForceSynchronousImport);
            var fields = new SerializedObject(AssetImporter.GetAtPath(path));
            Assert.IsTrue(fields.FindProperty("importSettings.generateMipMaps").boolValue, "mipmaps");
            Assert.AreEqual(clips, fields.FindProperty("importSettings.animationMethod").intValue, "clips");
            fields.FindProperty("importSettings.generateMipMaps").boolValue = false;
            fields.ApplyModifiedPropertiesWithoutUndo();
            AssetImporter.GetAtPath(path).SaveAndReimport();
            Assert.IsFalse(new SerializedObject(AssetImporter.GetAtPath(path)).FindProperty("importSettings.generateMipMaps").boolValue, "a person's choice is kept");
        }
        finally { AssetDatabase.DeleteAsset(hadArt ? "Assets/Art/Live" : "Assets/Art"); }
    }

    [Test]
    public void AnArtFolderWithNothingInItIsNotAFault()
    {
        Assume.That(AssetDatabase.IsValidFolder("Assets/Art"), Is.False, "the template ships no art");
        try
        {
            AssetDatabase.CreateFolder("Assets", "Art");
            AssetDatabase.CreateFolder("Assets/Art", "Props");
            CollectionAssert.IsEmpty(Ask("asset-catalog"));
        }
        finally { AssetDatabase.DeleteAsset("Assets/Art"); }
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
