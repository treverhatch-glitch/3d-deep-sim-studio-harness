// StudioAudioListenerTap.cs — Headless-safe master bus PCM capture via AudioListener.OnAudioFilterRead (PR-08B).
// Attach ONLY to the GameObject holding AudioListener (never share a GameObject with an AudioSource).
// Requires ProjectSettings/AudioManager.asset m_EnableOutputSuspension: 0 and Application.runInBackground = true.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEngine;

namespace Studio.Audio
{
    [RequireComponent(typeof(AudioListener))]
    public sealed class StudioAudioListenerTap : MonoBehaviour
    {
        readonly object gate = new object();
        readonly List<float> buffer = new List<float>(48000 * 4);
        volatile bool capturing;
        int capturedChannels;
        int capturedSampleRate;
        int callbackCount;

        public bool IsCapturing => capturing;
        public int CallbackCount => callbackCount;

        public int SampleCount
        {
            get { lock (gate) return buffer.Count; }
        }

        public int NonZeroSampleCount
        {
            get
            {
                lock (gate)
                {
                    int n = 0;
                    for (int i = 0; i < buffer.Count; i++)
                        if (Math.Abs(buffer[i]) > 1e-7f) n++;
                    return n;
                }
            }
        }

        public static StudioAudioListenerTap CreateListenerHost(string name = "StudioAudioListenerHost")
        {
            var go = new GameObject(name);
            go.AddComponent<AudioListener>();
            return go.AddComponent<StudioAudioListenerTap>();
        }

        void Awake()
        {
            Application.runInBackground = true;
            if (GetComponent<AudioSource>() != null)
            {
                Debug.LogError("[StudioAudioListenerTap] AudioSource found on AudioListener GameObject; place AudioSource on a separate GameObject.");
                enabled = false;
            }
        }

        public void BeginCapture()
        {
            if (GetComponent<AudioSource>() != null)
                throw new InvalidOperationException("StudioAudioListenerTap must live on an AudioListener-only GameObject (no AudioSource).");
            Application.runInBackground = true;
            lock (gate)
            {
                buffer.Clear();
                capturedChannels = 0;
                capturedSampleRate = AudioSettings.outputSampleRate;
                callbackCount = 0;
                capturing = true;
            }
        }

        public float[] StopCapture(out int sampleRate, out int channels)
        {
            capturing = false;
            lock (gate)
            {
                sampleRate = capturedSampleRate > 0 ? capturedSampleRate : 48000;
                channels = capturedChannels > 0 ? capturedChannels : 2;
                return buffer.ToArray();
            }
        }

        // Audio thread callback: strictly lock-guarded copy, zero Unity API calls.
        void OnAudioFilterRead(float[] data, int channels)
        {
            if (!capturing || data == null || data.Length == 0) return;
            lock (gate)
            {
                if (!capturing) return;
                if (capturedChannels == 0) capturedChannels = channels;
                callbackCount++;
                for (int i = 0; i < data.Length; i++) buffer.Add(data[i]);
            }
        }

        public int EndCaptureAndWriteWav(string outPath, bool float32 = false)
        {
            var pcm = StopCapture(out int sr, out int ch);
            WriteWav(outPath, pcm, sr, ch, float32);
            return pcm.Length;
        }

        public static void WriteWav(string outPath, float[] interleaved, int sampleRate, int channels, bool float32 = false)
        {
            string full = Path.GetFullPath(outPath);
            string dir = Path.GetDirectoryName(full);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            int bits = float32 ? 32 : 16;
            int bytesPerSample = bits / 8;
            int dataBytes = interleaved.Length * bytesPerSample;
            using (var fs = new FileStream(full, FileMode.Create, FileAccess.Write))
            using (var bw = new BinaryWriter(fs, Encoding.ASCII))
            {
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(36 + dataBytes);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16);
                bw.Write((ushort)(float32 ? 3 : 1));
                bw.Write((ushort)channels);
                bw.Write(sampleRate);
                bw.Write(sampleRate * channels * bytesPerSample);
                bw.Write((ushort)(channels * bytesPerSample));
                bw.Write((ushort)bits);
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(dataBytes);
                if (float32)
                {
                    for (int i = 0; i < interleaved.Length; i++) bw.Write(interleaved[i]);
                }
                else
                {
                    for (int i = 0; i < interleaved.Length; i++)
                    {
                        float s = interleaved[i];
                        if (s > 1f) s = 1f;
                        else if (s < -1f) s = -1f;
                        short v = (short)Math.Round(s * 32767f);
                        bw.Write(v);
                    }
                }
            }
        }
    }
}
