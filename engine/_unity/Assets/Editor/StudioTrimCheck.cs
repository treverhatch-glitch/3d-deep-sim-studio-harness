#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;

namespace Studio.Editor
{
    public static class StudioTrimCheck
    {
        public static void ReportEnterPlayMode()
        {
            Debug.Log(
                $"[ut1-trim] enterPlayModeOptionsEnabled={EditorSettings.enterPlayModeOptionsEnabled} " +
                $"enterPlayModeOptions={(int)EditorSettings.enterPlayModeOptions}"
            );
        }
    }
}
#endif
