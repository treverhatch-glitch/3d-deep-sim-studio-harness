// StudioAudioCaptureRunner.cs — Standalone & PlayMode headless WAV capture through StudioMasterMixer (PR-08B).
// CLI: <Game.exe> -batchmode -nographics -studioAudioCapture <out.wav> [-studioAudioSeconds 1.2] [-studioAudioSnapshot Default]
//      [-studioAudioMixerGroup Music] [-studioAudioSelfTest] [-studioAudioDuckMatrix <outDir>] -logFile <run.log>
// Uses AudioListener.OnAudioFilterRead tap + yield return null + Time.realtimeSinceStartup for headless timing.
using System;
using System.Collections;
using System.Globalization;
using System.IO;
using UnityEngine;
using UnityEngine.Audio;

namespace Studio.Audio
{
    public sealed class StudioAudioCaptureRunner : MonoBehaviour
    {
        public AudioMixer Mixer;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void BootFromCli()
        {
            string outWav = Arg("-studioAudioCapture", null);
            string duckDir = Arg("-studioAudioDuckMatrix", null);
            if (string.IsNullOrEmpty(outWav) && string.IsNullOrEmpty(duckDir)) return;

            Application.runInBackground = true;
            var go = new GameObject("StudioAudioCaptureRunner");
            DontDestroyOnLoad(go);
            var runner = go.AddComponent<StudioAudioCaptureRunner>();
            runner.StartCoroutine(runner.RunCli(outWav, duckDir));
        }

        public static AudioMixer LoadMasterMixer(AudioMixer explicitMixer = null)
        {
            if (explicitMixer != null) return explicitMixer;
            var res = Resources.Load<AudioMixer>("StudioMasterMixer");
            if (res != null) return res;
#if UNITY_EDITOR
            return UnityEditor.AssetDatabase.LoadAssetAtPath<AudioMixer>("Assets/Audio/Resources/StudioMasterMixer.mixer");
#else
            return null;
#endif
        }

        public static AudioClip CreateSineClip(float hz = 440f, float dbFs = -6f, float seconds = 2.0f, int sampleRate = 48000, int channels = 2)
        {
            int frames = Mathf.Max(1, Mathf.RoundToInt(sampleRate * seconds));
            float amp = Mathf.Pow(10f, dbFs / 20f);
            var data = new float[frames * channels];
            double step = 2.0 * Math.PI * hz / sampleRate;
            for (int i = 0; i < frames; i++)
            {
                float v = (float)(amp * Math.Sin(step * i));
                for (int c = 0; c < channels; c++) data[i * channels + c] = v;
            }
            var clip = AudioClip.Create("StudioSine440", frames, channels, sampleRate, false);
            clip.SetData(data, 0);
            return clip;
        }

        public static IEnumerator CaptureSeconds(StudioAudioListenerTap tap, float seconds, string outWav, Action<int, int> onDone = null)
        {
            Application.runInBackground = true;
            tap.BeginCapture();
            float endAt = Time.realtimeSinceStartup + Mathf.Max(0.2f, seconds);
            while (Time.realtimeSinceStartup < endAt) yield return null;
            int nonZero = tap.NonZeroSampleCount;
            int total = tap.EndCaptureAndWriteWav(outWav, false);
            onDone?.Invoke(total, nonZero);
        }

        public static StudioAudioListenerTap EnsureListenerTap()
        {
            var existing = FindAnyObjectByType<AudioListener>();
            if (existing != null && existing.GetComponent<AudioSource>() == null)
            {
                var tap = existing.GetComponent<StudioAudioListenerTap>();
                return tap != null ? tap : existing.gameObject.AddComponent<StudioAudioListenerTap>();
            }
            if (existing != null) existing.enabled = false;
            return StudioAudioListenerTap.CreateListenerHost("StudioAudioListenerHost");
        }

        IEnumerator RunCli(string outWav, string duckDir)
        {
            float seconds = FloatArg("-studioAudioSeconds", 1.2f);
            string snapName = Arg("-studioAudioSnapshot", "Default");
            string groupName = Arg("-studioAudioMixerGroup", "Music");
            bool selfTest = HasFlag("-studioAudioSelfTest") || !string.IsNullOrEmpty(duckDir);

            var mixer = LoadMasterMixer(Mixer);
            var tap = EnsureListenerTap();
            GameObject srcGo = null;
            AudioClip clip = null;

            if (selfTest)
            {
                srcGo = new GameObject("StudioAudioToneSource");
                var src = srcGo.AddComponent<AudioSource>();
                src.spatialBlend = 0f;
                src.loop = true;
                src.playOnAwake = false;
                if (mixer != null)
                {
                    var groups = mixer.FindMatchingGroups(groupName);
                    if (groups != null && groups.Length > 0) src.outputAudioMixerGroup = groups[0];
                }
                clip = CreateSineClip(440f, -6f, Mathf.Max(2.0f, seconds + 0.5f), AudioSettings.outputSampleRate, 2);
                src.clip = clip;
                src.Play();
            }

            if (!string.IsNullOrEmpty(duckDir))
            {
                Directory.CreateDirectory(duckDir);
                foreach (var snap in new[] { "Default", "Duck", "Paused" })
                {
                    ApplySnapshot(mixer, snap);
                    float settle = Time.realtimeSinceStartup + 0.15f;
                    while (Time.realtimeSinceStartup < settle) yield return null;
                    string file = Path.Combine(duckDir, snap.ToLowerInvariant() + ".wav");
                    int total = 0, nz = 0;
                    yield return CaptureSeconds(tap, seconds, file, (t, z) => { total = t; nz = z; });
                    Debug.Log($"[StudioAudioCapture] snapshot={snap} file={file} total={total} nonZero={nz} dsp={AudioSettings.dspTime:0.0000}");
                }
            }
            else if (!string.IsNullOrEmpty(outWav))
            {
                ApplySnapshot(mixer, snapName);
                float settle = Time.realtimeSinceStartup + 0.10f;
                while (Time.realtimeSinceStartup < settle) yield return null;
                int total = 0, nz = 0;
                yield return CaptureSeconds(tap, seconds, outWav, (t, z) => { total = t; nz = z; });
                Debug.Log($"[StudioAudioCapture] snapshot={snapName} file={outWav} total={total} nonZero={nz} dsp={AudioSettings.dspTime:0.0000}");
            }

            if (srcGo != null) Destroy(srcGo);
            if (clip != null) Destroy(clip);
            Application.Quit(0);
        }

        public static bool ApplySnapshot(AudioMixer mixer, string snapshotName)
        {
            if (mixer == null || string.IsNullOrEmpty(snapshotName)) return false;
            var snap = mixer.FindSnapshot(snapshotName);
            if (snap == null) return false;
            snap.TransitionTo(0f);
            return true;
        }

        static bool HasFlag(string flag)
        {
            foreach (var a in Environment.GetCommandLineArgs())
                if (string.Equals(a, flag, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        static string Arg(string flag, string fallback)
        {
            var args = Environment.GetCommandLineArgs();
            for (int i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return fallback;
        }

        static float FloatArg(string flag, float fallback) =>
            float.TryParse(Arg(flag, ""), NumberStyles.Float, CultureInfo.InvariantCulture, out float v) ? v : fallback;
    }
}
