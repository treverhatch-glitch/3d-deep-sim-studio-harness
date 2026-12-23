// The last step of a picture, as StudioStyle.json says: "bloom" (light that spills over from what glows), "contrast" and "saturation". On the
// main camera of a running game, whoever made it; a test scene and the look-dev scenes are left alone.
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.Rendering.Universal;

namespace Studio.Game.LookDev
{
    [DefaultExecutionOrder(10001)]
    public sealed class StudioFinish : MonoBehaviour
    {
        Camera done;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            if (StudioLook.Number("bloom", 0f) <= 0f && StudioLook.Number("contrast", 0f) == 0f && StudioLook.Number("saturation", 0f) == 0f) return;
            if (!GameDriver.ShouldAutoBoot()) return;
            var go = new GameObject("StudioFinish") { hideFlags = HideFlags.HideInHierarchy };
            DontDestroyOnLoad(go);
            var volume = go.AddComponent<Volume>();
            volume.isGlobal = true;
            var profile = ScriptableObject.CreateInstance<VolumeProfile>();
            var bloom = profile.Add<Bloom>();
            bloom.threshold.Override(0.95f);
            bloom.intensity.Override(StudioLook.Number("bloom", 0f));
            bloom.scatter.Override(0.6f);
            var colour = profile.Add<ColorAdjustments>();
            colour.contrast.Override(StudioLook.Number("contrast", 0f));
            colour.saturation.Override(StudioLook.Number("saturation", 0f));
            volume.sharedProfile = profile;
            go.AddComponent<StudioFinish>();
        }

        // The game may make its camera after this, or make another one.
        void LateUpdate()
        {
            var cam = Camera.main;
            if (cam == null || cam == done) return;
            cam.GetUniversalAdditionalCameraData().renderPostProcessing = true;
            done = cam;
        }
    }
}
