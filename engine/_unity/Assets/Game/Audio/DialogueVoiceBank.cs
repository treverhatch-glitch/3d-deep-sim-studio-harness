// The game's voice lines: bank.json and the WAVs beside it, as harness/voice-pipeline.mjs makes them. For a Unity game
// voice.outDir in studio/game.json is <project>/Assets/Game/Resources/voice. Lines are asked for by line id and locale,
// so another voice provider changes the files and no code. A line with no voice yet has its text and no clip.
using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Audio;

namespace Studio.Game
{
    public sealed class DialogueVoiceBank
    {
        [Serializable]
        public sealed class Cue
        {
            public int startMs;
            public int endMs;
            public string text;
        }

        [Serializable]
        public sealed class Line
        {
            public string lineId;
            public string characterId;
            public string emotion;
            public string locale;
            public string text;
            public string systemLane;
            public string wavPath;
            public int durationMs;
            public Cue[] subtitleCues;
            public string sha256;

            /// <summary>The subtitle at this time of the line, or an empty text between and after them.</summary>
            public string SubtitleAt(float seconds)
            {
                int ms = Mathf.RoundToInt(seconds * 1000f);
                if (subtitleCues != null)
                    foreach (var c in subtitleCues)
                        if (ms >= c.startMs && ms < c.endMs) return c.text;
                return "";
            }
        }

        [Serializable]
        sealed class BankFile
        {
            public int schema;
            public Line[] lines;
        }

        const string Folder = "voice";
        const string Mixer = "StudioMasterMixer";
        const string Bus = "VoicePA";

        readonly Dictionary<string, Line> lines = new Dictionary<string, Line>(StringComparer.Ordinal);
        AudioMixerGroup bus;

        public int Count { get { return lines.Count; } }

        /// <summary>The bank of the built game. One with no lines when the game has none.</summary>
        public static DialogueVoiceBank Load()
        {
            var file = Resources.Load<TextAsset>(Folder + "/bank");
            return FromJson(file != null ? file.text : "");
        }

        /// <summary>A bank from bank.json's text, so a test needs no Resources folder.</summary>
        public static DialogueVoiceBank FromJson(string json)
        {
            var bank = new DialogueVoiceBank();
            var file = string.IsNullOrEmpty(json) ? null : JsonUtility.FromJson<BankFile>(json);
            if (file == null || file.lines == null) return bank;
            foreach (var line in file.lines) bank.lines[Key(line.lineId, line.locale)] = line;
            return bank;
        }

        static string Key(string lineId, string locale) { return locale + "/" + lineId; }

        /// <summary>The line in this locale, else in the fallback one.</summary>
        public bool TryGet(string lineId, string locale, out Line line, string fallback = "en")
        {
            return lines.TryGetValue(Key(lineId, locale), out line) || lines.TryGetValue(Key(lineId, fallback), out line);
        }

        /// <summary>The line's sound, or null when it is not in the build.</summary>
        public AudioClip Clip(Line line)
        {
            return Resources.Load<AudioClip>(Folder + "/" + Key(line.lineId, line.locale));
        }

        /// <summary>Plays the line on the voice bus of the studio's mixer. False when it has no sound: show its text.</summary>
        public bool Play(AudioSource source, Line line)
        {
            var clip = Clip(line);
            if (clip == null) return false;
            if (bus == null)
            {
                var mixer = Resources.Load<AudioMixer>(Mixer);
                var groups = mixer != null ? mixer.FindMatchingGroups(Bus) : new AudioMixerGroup[0];
                if (groups.Length > 0) bus = groups[0];
            }
            if (bus != null) source.outputAudioMixerGroup = bus;
            source.clip = clip;
            source.Play();
            return true;
        }
    }
}
