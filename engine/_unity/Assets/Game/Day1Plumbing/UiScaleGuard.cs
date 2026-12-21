// PR-11 (NGS-6): Day-1 CanvasScaler reference resolution + Screen.safeArea UI scaling guard.
using UnityEngine;
using UnityEngine.UI;

namespace Studio.Game.Day1Plumbing
{
    [RequireComponent(typeof(CanvasScaler))]
    public sealed class StudioUiScaleGuard : MonoBehaviour
    {
        public Vector2 ReferenceResolution = new Vector2(1920f, 1080f);
        [Range(0f, 1f)]
        public float MatchWidthOrHeight = 0.5f;
        public RectTransform SafeAreaRoot;

        Rect lastSafeArea;
        Vector2Int lastScreenSize;

        void Awake()
        {
            EnforceScaler();
            ApplySafeArea(true);
        }

        void Update()
        {
            if (Screen.safeArea != lastSafeArea || Screen.width != lastScreenSize.x || Screen.height != lastScreenSize.y)
            {
                ApplySafeArea(false);
            }
        }

        public void EnforceScaler()
        {
            var scaler = GetComponent<CanvasScaler>();
            if (scaler == null) return;
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = ReferenceResolution;
            scaler.screenMatchMode = CanvasScaler.ScreenMatchMode.MatchWidthOrHeight;
            scaler.matchWidthOrHeight = MatchWidthOrHeight;
        }

        public bool ValidateScaler(out string problem)
        {
            var scaler = GetComponent<CanvasScaler>();
            if (scaler == null)
            {
                problem = "CanvasScaler component missing";
                return false;
            }
            if (scaler.uiScaleMode != CanvasScaler.ScaleMode.ScaleWithScreenSize)
            {
                problem = $"CanvasScaler must use ScaleWithScreenSize (found {scaler.uiScaleMode})";
                return false;
            }
            if (scaler.referenceResolution.x < 1280f || scaler.referenceResolution.y < 720f)
            {
                problem = $"Reference resolution {scaler.referenceResolution} is below 1280x720 minimum";
                return false;
            }
            problem = "";
            return true;
        }

        public void ApplySafeArea(bool force)
        {
            var safe = Screen.safeArea;
            if (!force && safe == lastSafeArea && Screen.width == lastScreenSize.x && Screen.height == lastScreenSize.y)
                return;
            lastSafeArea = safe;
            lastScreenSize = new Vector2Int(Screen.width, Screen.height);

            var target = SafeAreaRoot != null ? SafeAreaRoot : transform as RectTransform;
            if (target == null || Screen.width <= 0 || Screen.height <= 0) return;

            Vector2 anchorMin = safe.position;
            Vector2 anchorMax = safe.position + safe.size;
            anchorMin.x = Mathf.Clamp01(anchorMin.x / Screen.width);
            anchorMin.y = Mathf.Clamp01(anchorMin.y / Screen.height);
            anchorMax.x = Mathf.Clamp01(anchorMax.x / Screen.width);
            anchorMax.y = Mathf.Clamp01(anchorMax.y / Screen.height);
            target.anchorMin = anchorMin;
            target.anchorMax = anchorMax;
        }
    }
}
