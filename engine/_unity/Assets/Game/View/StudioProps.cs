// Things in the scene, put together from shapes. Thing("walker") takes the prefab Resources/Props/walker when the game has one (the
// asset refinery puts an approved model there) and calls the code that draws it from shapes when it has not.
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    public sealed class StudioProps
    {
        readonly Transform root;
        readonly Dictionary<string, GameObject> prefabs = new Dictionary<string, GameObject>();
        readonly List<Mesh> made = new List<Mesh>();

        public StudioProps(string name) { root = new GameObject(name).transform; }
        public Transform Root => root;

        /// <summary>A thing with its own place, empty to begin with.</summary>
        public Transform Node(string name, Transform parent = null)
        {
            var t = new GameObject(name).transform;
            t.SetParent(parent != null ? parent : root, false);
            return t;
        }

        /// <summary>A thing by the name of what it is, from its prefab or drawn by `draw`.</summary>
        public Transform Thing(string kind, string name, Action<Transform> draw)
        {
            if (!prefabs.TryGetValue(kind, out var prefab)) prefabs[kind] = prefab = Resources.Load<GameObject>("Props/" + kind);
            var t = Node(name);
            if (prefab != null) UnityEngine.Object.Instantiate(prefab, t, false);
            else draw(t);
            return t;
        }

        /// <summary>Is this kind drawn here, and not a prefab with a mesh of its own?</summary>
        public bool Drawn(string kind) => !prefabs.TryGetValue(kind, out var p) || p == null;

        /// <summary>One shape in a colour.</summary>
        public Transform Part(Transform parent, string name, Mesh mesh, Material material, Vector3 at, Vector3 size, Quaternion turn = default, bool shadow = true)
        {
            var t = Node(name, parent);
            t.localPosition = at;
            t.localScale = size;
            t.localRotation = turn == default ? Quaternion.identity : turn;
            t.gameObject.AddComponent<MeshFilter>().sharedMesh = mesh;
            var r = t.gameObject.AddComponent<MeshRenderer>();
            r.sharedMaterial = material;
            r.shadowCastingMode = shadow ? UnityEngine.Rendering.ShadowCastingMode.On : UnityEngine.Rendering.ShadowCastingMode.Off;
            return t;
        }

        /// <summary>What stands still for the whole game becomes one object with one mesh: hundreds of shapes cost what one does.</summary>
        public void Settle(Transform still, bool shadow = true)
        {
            // One part for each colour; a 2D picture is painted from the back, so there also one for each depth.
            bool flat = StudioDimension.Value == "2d";
            var groups = new SortedDictionary<(int back, int id), (Material wears, List<CombineInstance> shapes)>();
            foreach (var f in still.GetComponentsInChildren<MeshFilter>())
            {
                var wears = f.GetComponent<MeshRenderer>().sharedMaterial;
                var key = (flat ? -Mathf.RoundToInt(f.transform.position.z * 100f) : 0, wears.GetHashCode());
                if (!groups.TryGetValue(key, out var g)) groups[key] = g = (wears, new List<CombineInstance>());
                g.shapes.Add(new CombineInstance { mesh = f.sharedMesh, transform = still.worldToLocalMatrix * f.transform.localToWorldMatrix });
            }
            if (groups.Count == 0) return;
            var parts = new List<CombineInstance>();
            var materials = new List<Material>();
            foreach (var g in groups.Values)
            {
                var one = new Mesh { indexFormat = UnityEngine.Rendering.IndexFormat.UInt32 };
                one.CombineMeshes(g.shapes.ToArray(), true, true);
                parts.Add(new CombineInstance { mesh = one });
                materials.Add(g.wears);
            }
            var whole = new Mesh { name = still.name, indexFormat = UnityEngine.Rendering.IndexFormat.UInt32 };
            whole.CombineMeshes(parts.ToArray(), false, false);
            foreach (var p in parts) UnityEngine.Object.Destroy(p.mesh);
            made.Add(whole);
            for (int i = still.childCount - 1; i >= 0; i--) UnityEngine.Object.Destroy(still.GetChild(i).gameObject);
            still.gameObject.AddComponent<MeshFilter>().sharedMesh = whole;
            var r = still.gameObject.AddComponent<MeshRenderer>();
            r.sharedMaterials = materials.ToArray();
            r.shadowCastingMode = shadow ? UnityEngine.Rendering.ShadowCastingMode.On : UnityEngine.Rendering.ShadowCastingMode.Off;
        }

        public void Clear()
        {
            for (int i = root.childCount - 1; i >= 0; i--) UnityEngine.Object.Destroy(root.GetChild(i).gameObject);
            foreach (var m in made) if (m != null) UnityEngine.Object.Destroy(m);
            made.Clear();
        }
    }
}
