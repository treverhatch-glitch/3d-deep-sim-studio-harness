// Every loaded object of a type, in no order. One place, because Unity 6000.6 replaced the call that 6000.3 has.
using System;
using UnityEngine;

namespace Studio.Game
{
    public static class StudioFind
    {
#if UNITY_6000_6_OR_NEWER
        public static T[] All<T>() where T : UnityEngine.Object => UnityEngine.Object.FindObjectsByType<T>();
        public static UnityEngine.Object[] All(Type type) => UnityEngine.Object.FindObjectsByType(type);
        public static T[] AllWithInactive<T>() where T : UnityEngine.Object => UnityEngine.Object.FindObjectsByType<T>(FindObjectsInactive.Include);
#else
        public static T[] All<T>() where T : UnityEngine.Object => UnityEngine.Object.FindObjectsByType<T>(FindObjectsSortMode.None);
        public static UnityEngine.Object[] All(Type type) => UnityEngine.Object.FindObjectsByType(type, FindObjectsSortMode.None);
        public static T[] AllWithInactive<T>() where T : UnityEngine.Object =>
            UnityEngine.Object.FindObjectsByType<T>(FindObjectsInactive.Include, FindObjectsSortMode.None);
#endif
    }
}
