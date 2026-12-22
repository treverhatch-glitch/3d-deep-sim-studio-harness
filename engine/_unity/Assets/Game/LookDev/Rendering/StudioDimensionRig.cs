// Holds the main camera to the game's dimension: 2d is orthographic, square to the XY plane and pixel perfect for pixel
// art; 2.5d is an orthographic isometric view. A 3d game, a test scene and the look-dev scenes are left alone.
using UnityEngine;
using UnityEngine.Rendering.Universal;
using UnityEngine.SceneManagement;

namespace Studio.Game.LookDev
{
    [DefaultExecutionOrder(10000)]
    public sealed class StudioDimensionRig : MonoBehaviour
    {
        const int ReferenceWidth = 320;
        const int ReferenceHeight = 180;
        static readonly Quaternion Isometric = Quaternion.Euler(30f, 45f, 0f);

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Boot()
        {
            if (StudioDimension.Value == "3d") return;
            var rig = new GameObject("StudioDimensionRig") { hideFlags = HideFlags.HideInHierarchy };
            DontDestroyOnLoad(rig);
            rig.AddComponent<StudioDimensionRig>();
        }

        // After the game's own camera code: the camera may be made or moved in any frame.
        void LateUpdate()
        {
            var scene = SceneManager.GetActiveScene().name;
            if (scene == "StudioTestWorld" || scene.StartsWith("GoldenLookDev")) return;
            var cam = Camera.main;
            if (cam != null) Hold(cam);
        }

        public static void Hold(Camera cam)
        {
            cam.orthographic = true;
            if (StudioDimension.Value == "2.5d")
            {
                cam.transform.rotation = Isometric;
                return;
            }
            cam.transform.rotation = Quaternion.identity;
            var p = cam.transform.position;
            if (p.z > -1f) cam.transform.position = new Vector3(p.x, p.y, -10f);
            if (!StudioDimension.PixelArt || cam.GetComponent<PixelPerfectCamera>() != null) return;
            var pixel = cam.gameObject.AddComponent<PixelPerfectCamera>();
            pixel.assetsPPU = StudioDimension.PixelsPerUnit;
            pixel.refResolutionX = ReferenceWidth;
            pixel.refResolutionY = ReferenceHeight;
        }
    }
}
