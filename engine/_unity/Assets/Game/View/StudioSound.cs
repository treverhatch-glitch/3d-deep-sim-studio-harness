// The game's sounds by the name of what happened: Play("jump"). A clip Resources/Sounds/jump wins; without one the sound is made here from
// a short recipe, so a game is never silent and never holds a sound nobody has a licence for. Music is made the same way: a slow
// round of four chords with a line over it, from a seed.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    /// <summary>A sound as numbers: a tone that slides from one pitch to another and dies away, with some noise in it.</summary>
    public struct StudioTone
    {
        public float From, To, Seconds, Noise, Loud;
        public bool Square;
        public int Steps; // more than 1: the pitch climbs in steps, as a prize does

        public StudioTone(float from, float to, float seconds, float loud = 0.5f, float noise = 0f, bool square = false, int steps = 1)
        {
            From = from; To = to; Seconds = seconds; Loud = loud; Noise = noise; Square = square; Steps = steps;
        }
    }

    public sealed class StudioSound
    {
        const int Rate = 44100;
        const int Voices = 8;

        readonly Dictionary<string, AudioClip> clips = new Dictionary<string, AudioClip>();
        readonly Dictionary<string, float> last = new Dictionary<string, float>();
        readonly AudioSource[] voices = new AudioSource[Voices];
        readonly AudioSource music;
        int next;
        public float Volume = 0.8f;
        /// <summary>How often each sound was played: what a check listens to, with no loudspeaker.</summary>
        public readonly Dictionary<string, int> Played = new Dictionary<string, int>();

        public StudioSound(GameObject on)
        {
            for (int i = 0; i < Voices; i++) { voices[i] = on.AddComponent<AudioSource>(); voices[i].playOnAwake = false; }
            music = on.AddComponent<AudioSource>();
            music.loop = true;
            music.playOnAwake = false;
            if (StudioFind.All<AudioListener>().Length == 0) on.AddComponent<AudioListener>();
        }

        public void Teach(string name, StudioTone tone)
        {
            var own = Resources.Load<AudioClip>("Sounds/" + name);
            clips[name] = own != null ? own : Make(name, tone);
        }

        public void Play(string name, float loud = 1f, float pitch = 1f)
        {
            if (!clips.TryGetValue(name, out var clip) || clip == null) { Debug.LogWarning("[sound] nobody taught the sound " + name); return; }
            // The same sound twice in a breath is one sound.
            if (last.TryGetValue(name, out var at) && Time.unscaledTime - at < 0.03f) return;
            last[name] = Time.unscaledTime;
            Played[name] = (Played.TryGetValue(name, out var n) ? n : 0) + 1;
            var v = voices[next = (next + 1) % Voices];
            v.pitch = pitch;
            v.PlayOneShot(clip, loud * Volume);
        }

        static AudioClip Make(string name, StudioTone t)
        {
            int n = Mathf.Max(1, (int)(t.Seconds * Rate));
            var data = new float[n];
            var chance = new System.Random(name.Length * 31 + name[0]);
            double phase = 0;
            for (int i = 0; i < n; i++)
            {
                float k = (float)i / n, along = t.Steps > 1 ? Mathf.Floor(k * t.Steps) / (t.Steps - 1) : k;
                phase += Mathf.Lerp(t.From, t.To, along) / Rate;
                float wave = Mathf.Sin((float)(phase % 1.0) * 2f * Mathf.PI);
                if (t.Square) wave = Mathf.Clamp(wave * 4f, -1f, 1f) * 0.6f;
                float fade = Mathf.Min(1f, i / (Rate * 0.004f)) * Mathf.Pow(1f - k, 1.6f);
                data[i] = Mathf.Lerp(wave, (float)chance.NextDouble() * 2f - 1f, t.Noise) * fade * t.Loud;
            }
            var clip = AudioClip.Create(name, n, 1, Rate, false);
            clip.SetData(data, 0);
            return clip;
        }

        /// <summary>Starts the music: root in hertz, beats a minute, a minor or a major key.</summary>
        public void Music(float root, float beats, bool minor, int seed, float loud = 0.22f)
        {
            var own = Resources.Load<AudioClip>("Sounds/music");
            music.clip = own != null ? own : Round(root, beats, minor, seed);
            music.volume = loud * Volume;
            music.Play();
        }

        public void Hush(bool on) => music.volume = on ? music.volume * 0.4f : music.volume / 0.4f;

        static AudioClip Round(float root, float beats, bool minor, int seed)
        {
            int beat = (int)(Rate * 60f / beats), n = beat * 32;
            var data = new float[n];
            int[] scale = minor ? new[] { 0, 2, 3, 5, 7, 8, 10 } : new[] { 0, 2, 4, 5, 7, 9, 11 };
            int[] chords = minor ? new[] { 0, 5, 3, 4 } : new[] { 0, 4, 5, 3 };
            float Pitch(int step)
            {
                int oct = step / 7;
                return root * Mathf.Pow(2f, oct + scale[step % 7] / 12f);
            }
            void Note(int start, int length, float hz, float loud, float bright)
            {
                for (int i = 0; i < length; i++)
                {
                    float t = (float)i / Rate, k = (float)i / length;
                    float env = Mathf.Min(1f, i / (Rate * 0.01f)) * Mathf.Exp(-3f * k) * Mathf.Min(1f, (1f - k) * 12f);
                    float w = Mathf.Sin(2f * Mathf.PI * hz * t) + bright * Mathf.Sin(4f * Mathf.PI * hz * t) * 0.4f;
                    data[(start + i) % n] += w * env * loud;
                }
            }
            var chance = new System.Random(seed);
            for (int bar = 0; bar < 8; bar++)
            {
                int chord = chords[bar % 4], at = bar * 4 * beat;
                Note(at, beat * 4, Pitch(chord) / 2f, 0.26f, 0.2f);
                Note(at + beat * 2, beat * 2, Pitch(chord + 4) / 2f, 0.18f, 0.2f);
                foreach (int voice in new[] { 0, 2, 4 }) Note(at, beat * 4, Pitch(chord + voice + 7), 0.07f, 0f);
                for (int k = 0; k < 8; k++)
                {
                    if (chance.NextDouble() < 0.3) continue;
                    int step = chord + 7 + new[] { 0, 2, 4, 7 }[chance.Next(4)];
                    Note(at + k * beat / 2, beat, Pitch(step), 0.12f, 0.6f);
                }
            }
            var clip = AudioClip.Create("music", n, 1, Rate, false);
            clip.SetData(data, 0);
            return clip;
        }
    }
}
