// Deterministic Unity import presets for FBX/GLB/PNG/WAV, with waivers from studio/assets/waivers.json. Texture filter,
// mipmaps and compression follow ProjectSettings/StudioImport.json, which the harness writes from studio/game.json
// (npm run asset -- import-settings): a path no rule matches, or no file, gets the 3D settings.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;

namespace Studio.Editor
{
    public sealed class StudioAssetPostprocessor : AssetPostprocessor
    {
        static readonly Regex RiggedFolderRe = new Regex(
            @"(^|/)(Characters|Rigged|Animated)/",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        static readonly Regex UiSpriteFolderRe = new Regex(
            @"(^|/)UI/",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        [Serializable]
        sealed class WaiverEntry
        {
            public string path = "";
            public string[] rules = Array.Empty<string>();
            public string reason = "";
            public string approvedBy = "";
        }

        [Serializable]
        sealed class WaiverManifest
        {
            public WaiverEntry[] waivers = Array.Empty<WaiverEntry>();
        }

        /// <summary>The studio's own art. A bought pack elsewhere under Assets keeps the settings it came with.</summary>
        const string ArtFolder = "Assets/Art/";

        static bool IsStudioArt(string relPath) =>
            (relPath ?? "").Replace('\\', '/').StartsWith(ArtFolder, StringComparison.OrdinalIgnoreCase);

        const string ImportSettingsDependency = "Studio/ImportSettings";

        [Serializable]
        sealed class TextureRule
        {
            public string name = "";
            public string match = "";
            public string filter = "point";
            public bool mipmaps;
            public bool lossless = true;
        }

        [Serializable]
        sealed class ImportSettings
        {
            public TextureRule[] textureRules = Array.Empty<TextureRule>();
            public int spritePixelsPerUnit;
            public int maxTextureSize;
        }

        static string ImportSettingsPath() =>
            Path.GetFullPath(Path.Combine(Application.dataPath, "..", "ProjectSettings", "StudioImport.json"));

        // Textures depend on the settings file: when it changes, the next refresh imports them again.
        [InitializeOnLoadMethod]
        static void RegisterImportSettings()
        {
            string file = ImportSettingsPath();
            string text = File.Exists(file) ? File.ReadAllText(file) : "";
            AssetDatabase.RegisterCustomDependency(ImportSettingsDependency, Hash128.Compute(text));
        }

        public override uint GetVersion() => 5;

        /// <summary>The first texture rule whose pattern matches the path, or null (the 3D settings).</summary>
        static TextureRule RuleFor(string relPath) => RuleFor(relPath, out _);

        static TextureRule RuleFor(string relPath, out ImportSettings settings)
        {
            settings = new ImportSettings();
            string file = ImportSettingsPath();
            if (!File.Exists(file)) return null;
            try
            {
                settings = JsonUtility.FromJson<ImportSettings>(File.ReadAllText(file)) ?? settings;
                if (settings.textureRules == null) return null;
                string norm = (relPath ?? "").Replace('\\', '/');
                foreach (var rule in settings.textureRules)
                    if (!string.IsNullOrEmpty(rule.match) && Regex.IsMatch(norm, rule.match, RegexOptions.IgnoreCase)) return rule;
            }
            catch (Exception ex)
            {
                Debug.LogError($"[StudioAssetPostprocessor] Could not read ProjectSettings/StudioImport.json: {ex.Message}");
            }
            return null;
        }

        static FilterMode FilterOf(TextureRule rule) =>
            string.Equals(rule.filter, "bilinear", StringComparison.OrdinalIgnoreCase) ? FilterMode.Bilinear : FilterMode.Point;

        static string FindWaiversPath()
        {
            string projectRoot = Path.GetFullPath(Path.Combine(Application.dataPath, ".."));
            string[] candidates =
            {
                Path.Combine(projectRoot, "studio", "assets", "waivers.json"),
                Path.GetFullPath(Path.Combine(projectRoot, "..", "studio", "assets", "waivers.json")),
                Path.GetFullPath(Path.Combine(projectRoot, "..", "..", "studio", "assets", "waivers.json")),
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                if (File.Exists(candidates[i])) return candidates[i];
            }
            return null;
        }

        static bool IsWaived(string relPath, string rule, out string reason)
        {
            reason = "";
            string file = FindWaiversPath();
            if (string.IsNullOrEmpty(file)) return false;
            try
            {
                var manifest = JsonUtility.FromJson<WaiverManifest>(File.ReadAllText(file));
                if (manifest == null || manifest.waivers == null) return false;
                string norm = (relPath ?? "").Replace('\\', '/');
                for (int i = 0; i < manifest.waivers.Length; i++)
                {
                    var w = manifest.waivers[i];
                    if (w == null || string.IsNullOrEmpty(w.path)) continue;
                    string wp = w.path.Replace('\\', '/');
                    bool match = string.Equals(norm, wp, StringComparison.OrdinalIgnoreCase)
                        || norm.EndsWith("/" + wp, StringComparison.OrdinalIgnoreCase);
                    if (!match || w.rules == null) continue;
                    for (int r = 0; r < w.rules.Length; r++)
                    {
                        if (string.Equals(w.rules[r], rule, StringComparison.OrdinalIgnoreCase)
                            || string.Equals(w.rules[r], "*", StringComparison.Ordinal))
                        {
                            reason = string.IsNullOrEmpty(w.reason) ? "waived" : w.reason;
                            return true;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"[StudioAssetPostprocessor] Could not parse waivers.json: {ex.Message}");
            }
            return false;
        }

        static void LogOverrideCheck(string relPath, string rule, string detail)
        {
            if (IsWaived(relPath, rule, out string reason))
            {
                Debug.Log($"[StudioAssetPostprocessor] WAIVED {rule} on {relPath}: {detail} ({reason})");
            }
            else
            {
                Debug.LogError($"[StudioAssetPostprocessor] VIOLATION {rule} on {relPath}: {detail} (add waiver in studio/assets/waivers.json)");
            }
        }

        void OnPreprocessModel()
        {
            string ext = Path.GetExtension(assetPath) ?? "";
            if (!ext.Equals(".fbx", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".glb", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".gltf", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            var imp = assetImporter as ModelImporter;
            if (imp == null) return;

            var rig = RiggedFolderRe.IsMatch(assetPath) ? ModelImporterAnimationType.Generic : ModelImporterAnimationType.None;
            // The first import of the studio's art gets the presets. Every later one keeps what the .meta says: a person who
            // chose Humanoid, or a readable mesh for a NavMesh or a mesh collider, chose it for a reason.
            if (IsStudioArt(assetPath) && imp.importSettingsMissing)
            {
                imp.globalScale = 1.0f;
                imp.isReadable = false;
                imp.animationType = rig;
                return;
            }
            if (!IsStudioArt(assetPath)) return;
            if (Math.Abs(imp.globalScale - 1.0f) > 0.0001f) WarnKept("model-scale", $"its scale is {imp.globalScale}, not 1");
            if (imp.isReadable) WarnKept("readable-mesh", "the mesh is readable, so it is in memory twice");
            if (imp.animationType == ModelImporterAnimationType.None && rig != ModelImporterAnimationType.None)
                WarnKept("rig-type", "it is in a folder for rigged models and has no rig");
        }

        void WarnKept(string rule, string what)
        {
            if (!IsWaived(assetPath, rule, out _))
                Debug.LogWarning($"[StudioAssetPostprocessor] {rule} on {assetPath}: {what}; kept (a waiver in studio/assets/waivers.json ends this warning)");
        }

        void OnPreprocessTexture()
        {
            string ext = Path.GetExtension(assetPath) ?? "";
            if (!ext.Equals(".png", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".jpg", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".jpeg", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".tga", StringComparison.OrdinalIgnoreCase)
                && !ext.Equals(".webp", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            var imp = assetImporter as TextureImporter;
            if (imp == null) return;

            context.DependsOnCustomDependency(ImportSettingsDependency);
            var rule = RuleFor(assetPath, out var settings);
            if (rule == null && !IsStudioArt(assetPath)) return;
            var content = StudioTextureNames.Read(Path.GetFileNameWithoutExtension(assetPath));
            bool isNormal = content == TextureContent.Normal;
            bool isLinearData = content != TextureContent.Color;
            bool isUi = UiSpriteFolderRe.IsMatch(assetPath);
            if (settings.maxTextureSize > imp.maxTextureSize) imp.maxTextureSize = settings.maxTextureSize;
            if (rule != null && !isNormal)
            {
                imp.textureType = TextureImporterType.Sprite;
                if (imp.spriteImportMode == SpriteImportMode.None) imp.spriteImportMode = SpriteImportMode.Single;
                if (settings.spritePixelsPerUnit > 0) imp.spritePixelsPerUnit = settings.spritePixelsPerUnit;
            }

            if (isNormal)
            {
                imp.textureType = TextureImporterType.NormalMap;
                imp.sRGBTexture = false;
            }
            else
            {
                bool expectedSrgb = !isLinearData;
                if (imp.sRGBTexture != expectedSrgb && !IsWaived(assetPath, "texture-colorspace", out _))
                {
                    imp.sRGBTexture = expectedSrgb;
                }
            }

            bool expectedMip = rule != null ? rule.mipmaps : !isUi;
            if (imp.mipmapEnabled != expectedMip && !IsWaived(assetPath, "texture-mipmaps", out _))
            {
                imp.mipmapEnabled = expectedMip;
            }

            if (imp.isReadable && !IsWaived(assetPath, "readable-texture", out _))
            {
                LogOverrideCheck(assetPath, "readable-texture", "isReadable=true overridden to false");
                imp.isReadable = false;
            }

            if (rule != null)
            {
                if (!IsWaived(assetPath, "texture-filter", out _)) imp.filterMode = FilterOf(rule);
                imp.npotScale = TextureImporterNPOTScale.None;
            }

            if (rule != null && rule.lossless)
            {
                if (!IsWaived(assetPath, "texture-compression", out _))
                {
                    imp.textureCompression = TextureImporterCompression.Uncompressed;
                    imp.ClearPlatformTextureSettings("Standalone");
                }
            }
            else if (!IsWaived(assetPath, "texture-compression", out _))
            {
                imp.textureCompression = TextureImporterCompression.CompressedHQ;
                var pc = imp.GetPlatformTextureSettings("Standalone");
                pc.name = "Standalone";
                pc.overridden = true;
                pc.format = isNormal ? TextureImporterFormat.BC5 : TextureImporterFormat.BC7;
                pc.textureCompression = TextureImporterCompression.CompressedHQ;
                imp.SetPlatformTextureSettings(pc);
            }
        }

        void OnPreprocessAudio()
        {
            string ext = Path.GetExtension(assetPath) ?? "";
            if (!ext.Equals(".wav", StringComparison.OrdinalIgnoreCase)) return;
            if (!IsStudioArt(assetPath) && !assetPath.StartsWith("Assets/Audio/", StringComparison.OrdinalIgnoreCase)) return;
            var imp = assetImporter as AudioImporter;
            if (imp == null) return;

            if (!IsWaived(assetPath, "audio-preset", out _))
            {
                imp.forceToMono = false;
                imp.loadInBackground = true;
                var settings = imp.defaultSampleSettings;
                // A piece of music is read from disk as it plays: held in memory it is the largest thing there.
                bool music = assetPath.IndexOf("/Music/", StringComparison.OrdinalIgnoreCase) >= 0;
                settings.loadType = music ? AudioClipLoadType.Streaming : AudioClipLoadType.CompressedInMemory;
                settings.compressionFormat = AudioCompressionFormat.Vorbis;
                settings.quality = 0.7f;
                settings.sampleRateSetting = AudioSampleRateSetting.OverrideSampleRate;
                settings.sampleRateOverride = 48000;
                imp.defaultSampleSettings = settings;
            }
        }

        /// <summary>CI audit entry point: validates the models and textures of Assets/Art against deterministic presets.</summary>
        public static int ValidateProjectAssets()
        {
            int violations = 0;
            if (!AssetDatabase.IsValidFolder("Assets/Art")) return 0;
            foreach (string guid in AssetDatabase.FindAssets("t:Model t:Texture2D", new[] { "Assets/Art" }))
            {
                string p = AssetDatabase.GUIDToAssetPath(guid);
                var imp = AssetImporter.GetAtPath(p);
                if (imp is ModelImporter m)
                {
                    if (Math.Abs(m.globalScale - 1.0f) > 0.0001f && !IsWaived(p, "model-scale", out _))
                    {
                        LogOverrideCheck(p, "model-scale", $"globalScale={m.globalScale}");
                        violations++;
                    }
                    if (m.isReadable && !IsWaived(p, "readable-mesh", out _))
                    {
                        LogOverrideCheck(p, "readable-mesh", "isReadable=true");
                        violations++;
                    }
                }
                else if (imp is TextureImporter t)
                {
                    if (t.isReadable && !IsWaived(p, "readable-texture", out _))
                    {
                        LogOverrideCheck(p, "readable-texture", "isReadable=true");
                        violations++;
                    }
                    var rule = RuleFor(p);
                    if (rule != null && t.filterMode != FilterOf(rule) && !IsWaived(p, "texture-filter", out _))
                    {
                        LogOverrideCheck(p, "texture-filter", $"filterMode={t.filterMode}");
                        violations++;
                    }
                }
            }
            Debug.Log($"[StudioAssetPostprocessor] Audit complete: violations={violations}");
            return violations;
        }
    }
}
