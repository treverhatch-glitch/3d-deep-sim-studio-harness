// A sound or a piece of music to a prefab that plays it: a sound sits in the world, music does not. When the project has an
// AudioMixer with a group called Music or SFX, it plays through that group. How the clip is loaded is the importer's to say
// (StudioAssetPostprocessor.cs).
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.Audio;

namespace Studio.Editor.Refinery
{
    static class SoundPrefab
    {
        internal static void Build(StudioRefinery.Job job)
        {
            bool music = job.Order.kind == "music";
            var clip = AssetDatabase.LoadAssetAtPath<AudioClip>(job.Order.source);
            if (clip == null || clip.length <= 0f) { job.Problems.Add($"Unity found no sound in {job.Order.source}"); return; }
            var source = job.Root.AddComponent<AudioSource>();
            source.clip = clip;
            source.playOnAwake = false;
            source.loop = job.Order.loop;
            source.volume = Mathf.Clamp01(job.Order.volume);
            source.spatialBlend = music ? 0f : 1f;
            source.outputAudioMixerGroup = Group(music ? "Music" : "SFX");
        }

        static AudioMixerGroup Group(string name) =>
            AssetDatabase.FindAssets("t:AudioMixer").Select(AssetDatabase.GUIDToAssetPath).OrderBy(p => p, System.StringComparer.Ordinal)
                .Select(AssetDatabase.LoadAssetAtPath<AudioMixer>).Where(m => m != null)
                .SelectMany(m => m.FindMatchingGroups(name)).FirstOrDefault(g => g.name == name);
    }
}
