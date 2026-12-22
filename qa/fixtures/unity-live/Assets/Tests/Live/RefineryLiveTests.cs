// Prompt to prefab in a real editor: files as the harness generates them become prefabs, and each planted fault is refused.
// crate.glb and walk.png with walk.sprites.json are made by the harness's own generators (qa/verify-prefab-refinery.mjs says
// so and fails when they are no longer what those make); the picture and the sound are made here.
using System;
using System.IO;
using System.Linq;
using NUnit.Framework;
using Studio.Editor.Refinery;
using Studio.Game;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

public class RefineryLiveTests
{
    const string Made = "Assets/Art/Planted";
    const string Fixtures = "Assets/Tests/Live/Refinery";

    [SetUp] public void MakeFolder() => Directory.CreateDirectory(Made);

    [TearDown]
    public void Remove()
    {
        AssetDatabase.DeleteAsset("Assets/Art");
        AssetDatabase.Refresh();
    }

    static string Put(string name, byte[] bytes)
    {
        var at = Made + "/" + name;
        File.WriteAllBytes(at, bytes);
        AssetDatabase.ImportAsset(at, ImportAssetOptions.ForceSynchronousImport);
        return at;
    }

    static string Sha(string file)
    {
        using (var sha = System.Security.Cryptography.SHA256.Create())
            return string.Concat(sha.ComputeHash(File.ReadAllBytes(file)).Select(b => b.ToString("x2")));
    }

    static RefineOrder Order(string id, string kind, string source) =>
        new RefineOrder { id = id, kind = kind, source = source, sha256 = Sha(source), licence = "own work", ledger = "A-001", madeBy = "test" };

    static GameObject Built(RefineOrder order)
    {
        var r = StudioRefinery.Refine(order);
        Assert.IsTrue(r.ok, string.Join("\n", r.problems));
        return AssetDatabase.LoadAssetAtPath<GameObject>(r.prefab);
    }

    static string Refused(RefineOrder order)
    {
        var r = StudioRefinery.Refine(order);
        Assert.IsFalse(r.ok, "it was built");
        Assert.IsFalse(File.Exists(Made + "/" + order.id + ".prefab"), "a refused order left a prefab");
        return string.Join("\n", r.problems);
    }

    static string Crate() => Put("crate.glb", File.ReadAllBytes(Fixtures + "/crate.glb"));

    static byte[] Png(int w, int h)
    {
        var t = new Texture2D(w, h, TextureFormat.RGBA32, false);
        t.SetPixels32(Enumerable.Range(0, w * h).Select(i => new Color32((byte)(i % 251), 90, 40, 255)).ToArray());
        var png = t.EncodeToPNG();
        UnityEngine.Object.DestroyImmediate(t);
        return png;
    }

    static byte[] Wav(int samples)
    {
        using (var s = new MemoryStream())
        using (var w = new BinaryWriter(s))
        {
            w.Write("RIFF".ToCharArray()); w.Write(36 + samples * 2); w.Write("WAVEfmt ".ToCharArray());
            w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(48000); w.Write(96000); w.Write((short)2); w.Write((short)16);
            w.Write("data".ToCharArray()); w.Write(samples * 2);
            for (int i = 0; i < samples; i++) w.Write((short)(8000 * Math.Sin(i * 0.05)));
            w.Flush();
            return s.ToArray();
        }
    }

    [Test]
    public void AGeneratedMeshBecomesAPrefabWithLevelsHullMaterialAndStamp()
    {
        var go = Built(Order("crate", "mesh", Crate()));
        Assert.AreEqual(3, go.GetComponent<LODGroup>().GetLODs().Length);
        var hull = go.GetComponentsInChildren<MeshCollider>().Single();
        Assert.IsTrue(hull.convex && hull.sharedMesh != null);
        Assert.IsFalse(hull.GetComponent<Renderer>().enabled, "the hull is drawn");
        foreach (var r in go.GetComponentsInChildren<Renderer>().Where(r => r.enabled))
            StringAssert.StartsWith(Made + "/", AssetDatabase.GetAssetPath(r.sharedMaterial), "a material a person can edit");
        var stamp = go.GetComponent<StudioAssetStamp>();
        Assert.AreEqual("own work", stamp.Licence);
        Assert.AreEqual(Sha(Made + "/crate.glb"), stamp.SourceSha256);
        var size = go.GetComponentsInChildren<Renderer>().First(r => r.enabled).bounds.size;
        Assert.AreEqual(1f, size.y, 0.02f, "one metre high, as it was asked for");
        var bottom = go.GetComponentsInChildren<Renderer>().First(r => r.enabled).bounds.min.y;
        Assert.AreEqual(0f, bottom, 0.02f, "it stands on the ground");
    }

    [Test]
    public void RefiningAgainKeepsThePrefabsIdentity()
    {
        var order = Order("crate", "mesh", Crate());
        Built(order);
        var before = AssetDatabase.AssetPathToGUID(Made + "/crate.prefab");
        var material = AssetDatabase.AssetPathToGUID(Made + "/crate.mat");
        Built(order);
        Assert.AreEqual(before, AssetDatabase.AssetPathToGUID(Made + "/crate.prefab"));
        Assert.AreEqual(material, AssetDatabase.AssetPathToGUID(Made + "/crate.mat"));
        Assert.IsNotEmpty(material);
    }

    [Test]
    public void APictureASheetASurfaceAndASoundBecomePrefabs()
    {
        var sprite = Built(Order("coin", "sprite", Put("coin.png", Png(64, 64)))).GetComponent<SpriteRenderer>();
        Assert.AreEqual(0.64f, sprite.sprite.bounds.size.x, 0.001f, "64 pixels at 100 a metre");

        File.Copy(Fixtures + "/walk.sprites.json", Made + "/walk.sprites.json");
        var walk = Built(Order("walk", "sheet", Put("walk.png", File.ReadAllBytes(Fixtures + "/walk.png"))));
        var controller = (AnimatorController)walk.GetComponent<Animator>().runtimeAnimatorController;
        var clip = (AnimationClip)controller.layers[0].stateMachine.defaultState.motion;
        var keys = AnimationUtility.GetObjectReferenceCurve(clip, AnimationUtility.GetObjectReferenceCurveBindings(clip).Single());
        Assert.GreaterOrEqual(keys.Length, 3);
        Assert.IsTrue(keys.All(k => k.value is Sprite), "every frame of the clip is a sprite");

        var floor = Built(Order("floor", "texture", Put("floor.png", Png(64, 64)))).GetComponentInChildren<MeshRenderer>();
        Assert.IsNotNull(floor.sharedMaterial.GetTexture("_BaseMap"));
        Assert.AreEqual(1f, floor.bounds.size.x, 0.001f);

        var order = Order("theme", "music", Put("theme.wav", Wav(48000)));
        order.loop = true;
        var theme = Built(order).GetComponent<AudioSource>();
        Assert.IsTrue(theme.loop && theme.clip != null && theme.spatialBlend == 0f && !theme.playOnAwake);
    }

    [Test]
    public void WhatWasNotApprovedOrHasNoLicenceIsRefused()
    {
        var other = Order("crate", "mesh", Crate());
        other.sha256 = new string('0', 64);
        StringAssert.Contains("not the file that was approved", Refused(other));
        var bare = Order("crate", "mesh", Crate());
        bare.licence = "";
        StringAssert.Contains("no licence", Refused(bare));
        StringAssert.Contains("not a kind", Refused(Order("crate", "smell", Crate())));
        StringAssert.Contains(".sprites.json is not there", Refused(Order("lone", "sheet", Put("lone.png", Png(32, 32)))));
    }

    [Test]
    public void WaitingOrdersAreWorkedOffAndAnswered()
    {
        const string waiting = "Library/StudioRefinery";
        Directory.CreateDirectory(waiting);
        File.WriteAllText(waiting + "/coin.order.json", JsonUtility.ToJson(Order("coin", "sprite", Put("coin.png", Png(64, 64)))));
        File.WriteAllText(waiting + "/bad.order.json", "{ not json");
        UnityEngine.TestTools.LogAssert.Expect(LogType.Error, new System.Text.RegularExpressions.Regex("the order cannot be read"));
        EditorApplication.ExecuteMenuItem("Studio/Build waiting prefabs");
        var good = JsonUtility.FromJson<RefineResult>(File.ReadAllText(waiting + "/coin.report.json"));
        Assert.IsTrue(good.ok, string.Join("\n", good.problems));
        Assert.AreEqual(Made + "/coin.prefab", good.prefab);
        Assert.IsFalse(JsonUtility.FromJson<RefineResult>(File.ReadAllText(waiting + "/bad.report.json")).ok);
        Assert.IsEmpty(Directory.GetFiles(waiting, "*.order.json"));
        Directory.Delete(waiting, true);
    }

    [Test]
    public void ASourceChangedBehindAPrefabIsRefusedAtTheLand()
    {
        Built(Order("coin", "sprite", Put("coin.png", Png(64, 64))));
        string[] Ask() => StudioValidatorRunner.Run(new[] { "asset-stamps" }).results.Single().problems ?? new string[0];
        Assert.IsEmpty(Ask());
        Put("coin.png", Png(32, 64));
        StringAssert.Contains("changed since it was built", string.Join("\n", Ask()));
    }
}
