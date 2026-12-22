using System;
using System.Reflection;
using UnityEngine;

namespace Studio.Game.Day1Plumbing
{
    /// <summary>The game's own Studio.Game.StudioDimension.Value, or "3d" (said in the log) when the game has none.</summary>
    static class StudioDimension
    {
        public static readonly string Value = Read();

        static string Read()
        {
            foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = a.GetType("Studio.Game.StudioDimension", false);
                FieldInfo f = t != null ? t.GetField("Value", BindingFlags.Public | BindingFlags.Static) : null;
                if (f != null && f.GetValue(null) is string s) return s;
            }
            Debug.LogError("[studio-core] the game has no Studio.Game.StudioDimension.Value: the camera takes it for 3d");
            return "3d";
        }
    }
}
