#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using UnityEditor;
using UnityEngine;

/// <summary>
/// The art of the project as the editor imported it, against studio/asset-library.json: every asset under Assets/Art is in
/// an entry, every stamped one is imported and has the bytes of its stamp, and a verified one has its two tests in
/// .studio/compiled-tests.json. The text twin is harness/pipelines/asset/catalog.mjs, which runs before an editor starts.
/// </summary>
public sealed class StudioAssetCatalogValidator : IStudioValidator
{
    const string Art = "Assets/Art";

    [Serializable] sealed class PartRow { public string file = ""; public string sha256 = ""; }
    [Serializable] sealed class BoundRow { public string headlessIntake = ""; public string playthroughScene = ""; }
    [Serializable]
    sealed class EntryRow
    {
        public string assetId = "";
        public string status = "";
        public string sha256 = "";
        public string canonicalPath = "";
        public PartRow[] parts = new PartRow[0];
        public BoundRow boundTests = new BoundRow();
    }
    [Serializable] sealed class LibraryDoc { public EntryRow[] assets = new EntryRow[0]; }
    [Serializable] sealed class TestRow { public string mode = ""; public string name = ""; public string runState = ""; }
    [Serializable] sealed class TestsDoc { public TestRow[] tests = new TestRow[0]; }

    public string Id => "asset-catalog";

    public ValidatorResult Run(ValidatorContext ctx)
    {
        var problems = new List<string>();
        if (!AssetDatabase.IsValidFolder(Art)) return ValidatorResult.Of(Id, problems);
        if (Directory.GetFiles(Art, "*", SearchOption.AllDirectories).All(f => f.EndsWith(".meta"))) return ValidatorResult.Of(Id, problems);
        var studio = StudioFolder(ctx.ProjectPath);
        var file = studio == null ? null : Path.Combine(studio, "studio", "asset-library.json");
        if (file == null || !File.Exists(file))
        {
            problems.Add(Art + " has files and there is no studio/asset-library.json: node harness/asset-catalog.mjs stamp <file>");
            return ValidatorResult.Of(Id, problems);
        }
        var library = JsonUtility.FromJson<LibraryDoc>(File.ReadAllText(file));
        var tests = TestsIn(Path.Combine(studio, ".studio", "compiled-tests.json"));
        var covered = new HashSet<string>(StringComparer.Ordinal);
        foreach (var e in library.assets)
        {
            if (e.status == "planned") continue;
            covered.Add(e.canonicalPath);
            foreach (var p in e.parts) covered.Add(p.file);
            if (e.status == "deprecated") continue;
            CheckFile(ctx.ProjectPath, e.canonicalPath, e.sha256, problems);
            foreach (var p in e.parts) CheckFile(ctx.ProjectPath, p.file, p.sha256, problems);
            if (e.status == "verified" && tests != null)
            {
                CheckTest(e, "EditMode", e.boundTests.headlessIntake, tests, problems);
                CheckTest(e, "PlayMode", e.boundTests.playthroughScene, tests, problems);
            }
        }
        foreach (var guid in AssetDatabase.FindAssets("", new[] { Art }))
        {
            var path = AssetDatabase.GUIDToAssetPath(guid);
            if (!AssetDatabase.IsValidFolder(path) && covered.Add(path)) problems.Add(path + ": no entry of the asset catalog has it");
        }
        return ValidatorResult.Of(Id, problems);
    }

    static void CheckFile(string project, string path, string sha256, List<string> problems)
    {
        var full = Path.Combine(project, path);
        if (!File.Exists(full)) { problems.Add(path + ": the file is gone"); return; }
        if (AssetDatabase.GetMainAssetTypeAtPath(path) == null) problems.Add(path + ": the editor could not import it");
        var raw = File.ReadAllBytes(full);
        if (Hash(raw) == sha256) return;
        // A text checked out with the other system's line ends is the same asset, as the text twin judges it.
        var text = System.Text.Encoding.GetEncoding("ISO-8859-1");
        if (Array.IndexOf(raw, (byte)0, 0, Math.Min(raw.Length, 8000)) < 0)
        {
            var lf = text.GetString(raw).Replace("\r\n", "\n");
            if (Hash(text.GetBytes(lf)) == sha256 || Hash(text.GetBytes(lf.Replace("\n", "\r\n"))) == sha256) return;
        }
        problems.Add(path + ": its SHA-256 is not its stamp's");
    }

    static void CheckTest(EntryRow e, string mode, string name, Dictionary<string, string> tests, List<string> problems)
    {
        string state;
        if (string.IsNullOrEmpty(name) || !name.StartsWith(mode + ".", StringComparison.Ordinal) || !tests.TryGetValue(name, out state))
            problems.Add(e.canonicalPath + ": \"" + name + "\" is not a compiled " + mode + " test");
        else if (state != "Runnable") problems.Add(e.canonicalPath + ": " + name + " is " + state);
    }

    /// <summary>The compiled tests by mode and full name, or null when the editor has not listed them yet.</summary>
    static Dictionary<string, string> TestsIn(string file)
    {
        if (!File.Exists(file)) return null;
        var by = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var t in JsonUtility.FromJson<TestsDoc>(File.ReadAllText(file)).tests)
        {
            var key = t.mode + "." + t.name.Split('(')[0];
            string was;
            if (!by.TryGetValue(key, out was) || was != "Runnable") by[key] = t.runState;
        }
        return by;
    }

    /// <summary>The studio's folder: the project's own, or up to two above it.</summary>
    static string StudioFolder(string project)
    {
        foreach (var up in new[] { "", "..", "../.." })
        {
            var dir = Path.GetFullPath(Path.Combine(project, up));
            if (File.Exists(Path.Combine(dir, "studio", "game.json"))) return dir;
        }
        return null;
    }

    static string Hash(byte[] bytes)
    {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
}
#endif
