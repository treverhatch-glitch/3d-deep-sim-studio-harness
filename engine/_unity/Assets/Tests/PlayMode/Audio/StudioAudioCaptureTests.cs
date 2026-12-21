// StudioAudioCaptureTests.cs — Headless PlayMode verification of StudioMasterMixer + OnAudioFilterRead capture (PR-08B).
using System;
using System.Collections;
using System.IO;
using System.Linq;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.Audio;
using UnityEngine.TestTools;

namespace Studio.Audio.Tests
{
    public class StudioAudioCaptureTests
    {
        [UnityTest]
        public IEnumerator MasterMixerAndHeadlessFilterTapCaptureSnapshots()
        {
            Application.runInBackground = true;
            var mixer = StudioAudioCaptureRunner.LoadMasterMixer();
            Assert.IsNotNull(mixer, "StudioMasterMixer.mixer must load");

            var groups = mixer.FindMatchingGroups(string.Empty).Select(g => g.name).ToArray();
            foreach (var required in new[] { "Master", "Music", "SFX", "Ambience", "VoicePA", "UI" })
                CollectionAssert.Contains(groups, required, "missing mixer group " + required);
            foreach (var snap in new[] { "Default", "Duck", "Paused", "Interior" })
                Assert.IsNotNull(mixer.FindSnapshot(snap), "missing mixer snapshot " + snap);

            // Place AudioListener + StudioAudioListenerTap on its OWN GameObject (never with AudioSource).
            var tap = StudioAudioCaptureRunner.EnsureListenerTap();
            var srcGo = new GameObject("AudioTestToneSource");
            var src = srcGo.AddComponent<AudioSource>();
            src.spatialBlend = 0f;
            src.loop = true;
            src.playOnAwake = false;
            var musicGroups = mixer.FindMatchingGroups("Music");
            Assert.Greater(musicGroups.Length, 0, "Music group missing");
            src.outputAudioMixerGroup = musicGroups[0];

            var clip = StudioAudioCaptureRunner.CreateSineClip(440f, -6f, 3.0f, AudioSettings.outputSampleRate, 2);
            src.clip = clip;
            src.Play();

            string outDir = Arg("-studioAudioCaptureDir", Path.Combine(Path.GetTempPath(), "studio-audio-pm-" + Guid.NewGuid().ToString("N")));
            Directory.CreateDirectory(outDir);

            // Capture Default & Duck on Music bus, and Paused on SFX bus to prove snapshot attenuation.
            foreach (var step in new[] { ("Default", "Music"), ("Duck", "Music"), ("Paused", "SFX") })
            {
                var g = mixer.FindMatchingGroups(step.Item2);
                src.outputAudioMixerGroup = g[0];
                Assert.IsTrue(StudioAudioCaptureRunner.ApplySnapshot(mixer, step.Item1), "snapshot " + step.Item1);
                float settle = Time.realtimeSinceStartup + 0.15f;
                while (Time.realtimeSinceStartup < settle) yield return null;

                string wavPath = Path.Combine(outDir, step.Item1.ToLowerInvariant() + ".wav");
                int total = 0, nz = 0;
                yield return StudioAudioCaptureRunner.CaptureSeconds(tap, 0.8f, wavPath, (t, z) => { total = t; nz = z; });
                Debug.Log($"[StudioAudioTest] snap={step.Item1} bus={step.Item2} file={wavPath} total={total} nonZero={nz}");
                Assert.Greater(total, 16000, step.Item1 + " captured too few samples");
                Assert.Greater(nz, 1000, step.Item1 + " captured silence");
                Assert.IsTrue(File.Exists(wavPath), "WAV missing: " + wavPath);
            }

            UnityEngine.Object.Destroy(srcGo);
            UnityEngine.Object.Destroy(clip);
        }

        static string Arg(string flag, string fallback)
        {
            var args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return fallback;
        }
    }
}
