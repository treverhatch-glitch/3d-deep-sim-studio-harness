// A few seconds of the game as pictures, the same seconds each time: the policy that wins plays the seed, the clock runs in steps of one
// frame whatever the machine's speed, and each frame is a file. Two builds, or one build with two sets of numbers, can then be laid side
// by side. Not in the store build.
//   -studioClip <folder> [-studioClipSeconds 10] [-studioClipFps 12] [-studioClipFrom <tick>] [-studioSeed n] [-studioData <folder>]
//   It writes 000.jpg, 001.jpg, ... and, when it is done, clip.json; then the player quits.
#if !SHIP_BUILD
using System;
using System.Collections;
using System.Globalization;
using System.IO;
using UnityEngine;

namespace Studio.Game
{
    public sealed class StudioClip : MonoBehaviour
    {
        string folder;
        int fps, frames, from;

        static string Arg(string name, string otherwise)
        {
            var args = Environment.GetCommandLineArgs();
            int i = Array.IndexOf(args, name);
            return i >= 0 && i + 1 < args.Length ? args[i + 1] : otherwise;
        }

        static int Whole(string name, int otherwise, int lo, int hi) =>
            int.TryParse(Arg(name, ""), NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? Mathf.Clamp(n, lo, hi) : otherwise;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            var folder = Arg("-studioClip", "");
            if (folder == "") return;
            var clip = new GameObject("StudioClip").AddComponent<StudioClip>();
            DontDestroyOnLoad(clip.gameObject);
            clip.folder = Path.GetFullPath(folder);
            clip.fps = Whole("-studioClipFps", 12, 1, 60);
            clip.frames = clip.fps * Whole("-studioClipSeconds", 10, 1, 120);
            clip.from = Whole("-studioClipFrom", 0, 0, 1000000);
        }

        IEnumerator Start()
        {
            Application.runInBackground = true;
            Directory.CreateDirectory(folder);
            while (GameDriver.Instance == null) yield return null;
            var game = GameDriver.Instance;
            game.Autoplay = true;
            game.SkipTo(from);
            Time.captureFramerate = fps;
            yield return null;
            int made = 0;
            for (; made < frames; made++)
            {
                yield return new WaitForEndOfFrame();
                var picture = ScreenCapture.CaptureScreenshotAsTexture();
                File.WriteAllBytes(Path.Combine(folder, made.ToString("000", CultureInfo.InvariantCulture) + ".jpg"), picture.EncodeToJPG(82));
                Destroy(picture);
                yield return null;
            }
            var w = new StudioJsonWriter();
            w.BeginObject().Field("fps", fps).Field("frames", made).Field("seed", (long)game.Seed).Field("from", from).Field("tick", game.State.Tick)
                .Field("state", global::Studio.Sim.Sim.ComputeStateHash(game.State)).EndObject();
            File.WriteAllText(Path.Combine(folder, "clip.json"), w.ToString());
            Application.Quit();
        }
    }
}
#endif
