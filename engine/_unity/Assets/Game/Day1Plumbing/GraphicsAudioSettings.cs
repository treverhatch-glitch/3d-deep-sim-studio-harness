// PR-11 (NGS-6): Day-1 persisted graphics & audio settings bound to PR-08B StudioMasterMixer.mixer.
using System;
using System.IO;
using UnityEngine;
using UnityEngine.Audio;

namespace Studio.Game.Day1Plumbing
{
    [Serializable]
    public sealed class GameSettingsProfile
    {
        public int schemaVersion = 1;
        public int qualityLevel = 2;
        public bool vSync = true;
        public int targetFrameRate = 60;
        public bool fullScreen = true;
        public float masterVolumeDb = 0f;
        public float musicVolumeDb = -6f;
        public float sfxVolumeDb = 0f;
        public float ambienceVolumeDb = -3f;
        public float voicePaVolumeDb = 0f;
        public float uiVolumeDb = 0f;
    }

    public sealed class GraphicsAudioSettings : MonoBehaviour
    {
        public AudioMixer MasterMixer;
        public GameSettingsProfile Profile = new GameSettingsProfile();

        public static string DefaultSettingsPath =>
            Path.Combine(Application.persistentDataPath, "studio-settings.json");

        void Awake()
        {
            Load();
            Apply();
        }

        public void Load(string filePath = null)
        {
            string p = string.IsNullOrEmpty(filePath) ? DefaultSettingsPath : filePath;
            if (!File.Exists(p))
            {
                Profile = new GameSettingsProfile();
                return;
            }
            try
            {
                var loaded = JsonUtility.FromJson<GameSettingsProfile>(File.ReadAllText(p));
                Profile = loaded ?? new GameSettingsProfile();
            }
            catch
            {
                Profile = new GameSettingsProfile();
            }
        }

        public void Save(string filePath = null)
        {
            string p = string.IsNullOrEmpty(filePath) ? DefaultSettingsPath : filePath;
            string dir = Path.GetDirectoryName(p);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = p + ".tmp";
            File.WriteAllText(tmp, JsonUtility.ToJson(Profile, true));
            if (File.Exists(p)) File.Delete(p);
            File.Move(tmp, p);
        }

        public void Apply()
        {
            if (Profile == null) Profile = new GameSettingsProfile();
            int maxQuality = Mathf.Max(0, QualitySettings.names.Length - 1);
            QualitySettings.SetQualityLevel(Mathf.Clamp(Profile.qualityLevel, 0, maxQuality), true);
            QualitySettings.vSyncCount = Profile.vSync ? 1 : 0;
            Application.targetFrameRate = Profile.targetFrameRate > 0 ? Profile.targetFrameRate : 60;

            if (MasterMixer != null)
            {
                MasterMixer.SetFloat("MasterVolume", Mathf.Clamp(Profile.masterVolumeDb, -80f, 0f));
                MasterMixer.SetFloat("MusicVolume", Mathf.Clamp(Profile.musicVolumeDb, -80f, 0f));
                MasterMixer.SetFloat("SFXVolume", Mathf.Clamp(Profile.sfxVolumeDb, -80f, 0f));
                MasterMixer.SetFloat("AmbienceVolume", Mathf.Clamp(Profile.ambienceVolumeDb, -80f, 0f));
                MasterMixer.SetFloat("VoicePAVolume", Mathf.Clamp(Profile.voicePaVolumeDb, -80f, 0f));
                MasterMixer.SetFloat("UIVolume", Mathf.Clamp(Profile.uiVolumeDb, -80f, 0f));
            }
        }
    }
}
