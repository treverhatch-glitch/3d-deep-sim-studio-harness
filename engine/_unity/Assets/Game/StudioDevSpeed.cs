// The harness's dev speed (STUDIO_DEV_SPEED, docs/NATIVE-ENGINE.md "Dev speed"): a train's complete batch run may be told
// STUDIO_GAME_SPEED (1 to 100), STUDIO_GAME_SPEED_SLIP (1 to 3) and STUDIO_GAME_SPEED_1X (test classes, ";"-separated,
// that must run at normal speed). Apply() runs the game clock at Speed and prints "[game-speed] honoured <n>" once, to
// the log and to $STUDIO_TEST_LINES when set; only then does the harness count the run as one at speed. A test's own
// real-time wait uses Seconds(); a test class Pinned() names sets Time.timeScale to 1 in its setup. Unset: Speed 1.
// The harness's online engine job compiles it and runs it at speed 1 only.
using System;
using System.Globalization;
using System.IO;
using UnityEngine;

namespace Studio.Game
{
    public static class StudioDevSpeed
    {
        static bool applied;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        public static void ResetStatics()
        {
            applied = false;
        }

        static float Read(string name, float min, float max, float fallback)
        {
#if SHIP_BUILD // a player's environment does not change the game's speed
            string raw = null;
#else
            var raw = Environment.GetEnvironmentVariable(name);
#endif
            if (string.IsNullOrEmpty(raw) || !float.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var v)) return fallback;
            return v >= min && v <= max ? v : fallback;
        }

        /// <summary>The game speed the run was told, 1 when unset or not a number from 1 to 100.</summary>
        public static float Speed => Read("STUDIO_GAME_SPEED", 1f, 100f, 1f);

        /// <summary>The slippage factor, 1 when unset or not from 1 to 3.</summary>
        public static float Slip => Read("STUDIO_GAME_SPEED_SLIP", 1f, 3f, 1f);

        /// <summary>A wait set at normal speed, at this run's speed: atNormalSpeed x Slip / Speed, never longer.</summary>
        public static float Seconds(float atNormalSpeed) => Math.Min(atNormalSpeed, atNormalSpeed * Slip / Speed);

        /// <summary>Is this test class pinned to normal speed (STUDIO_GAME_SPEED_1X)?</summary>
        public static bool Pinned(string className)
        {
            var raw = Environment.GetEnvironmentVariable("STUDIO_GAME_SPEED_1X");
            if (string.IsNullOrEmpty(raw) || string.IsNullOrEmpty(className)) return false;
            foreach (var c in raw.Split(';')) if (c.Trim() == className) return true;
            return false;
        }

        /// <summary>The playthrough bridge's speed command: the game clock at x, from 0 (stopped) to 100. Returns it.</summary>
        public static float Set(float x)
        {
            var v = Mathf.Clamp(x, 0f, 100f);
            Time.timeScale = v;
            return v;
        }

        /// <summary>Runs the game clock at Speed and says so once. Nothing when the speed is 1.</summary>
        public static void Apply()
        {
            if (applied || Speed <= 1f) return;
            applied = true;
            Time.timeScale = Speed;
            var line = "[game-speed] honoured " + Speed.ToString(CultureInfo.InvariantCulture);
            Debug.Log(line);
            var lines = Environment.GetEnvironmentVariable("STUDIO_TEST_LINES");
            if (string.IsNullOrEmpty(lines)) return;
            try { File.AppendAllText(lines, line + "\n"); }
            catch (IOException) { /* a help for the harness's watch, never a condition of the run */ }
        }
    }
}
