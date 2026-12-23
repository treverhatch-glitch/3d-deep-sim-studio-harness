// Shapes made in code, all with flat faces: a rounded box, a ball, a cone, a gem, a ring, a rock, a disc, a ground from heights. A game
// is good to look at before its first model is made, and every shape here gives way to a prefab of the same name (StudioProps).
using System;
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    public static class StudioShapes
    {
        static readonly Dictionary<string, Mesh> Made = new Dictionary<string, Mesh>();

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Forget() => Made.Clear();

        sealed class Faces
        {
            readonly List<Vector3> at = new List<Vector3>();
            readonly List<Vector2> uv = new List<Vector2>();
            readonly List<int> order = new List<int>();

            /// <summary>One flat triangle, seen from the side its corners run clockwise on.</summary>
            public void Tri(Vector3 a, Vector3 b, Vector3 c)
            {
                foreach (var p in new[] { a, b, c })
                {
                    order.Add(at.Count);
                    at.Add(p);
                    uv.Add(new Vector2(p.x + 0.5f, p.y + 0.5f));
                }
            }

            public void Quad(Vector3 a, Vector3 b, Vector3 c, Vector3 d) { Tri(a, b, c); Tri(a, c, d); }

            /// <summary>The same, turned to face away from the middle.</summary>
            public void Out(Vector3 a, Vector3 b, Vector3 c)
            {
                if (Vector3.Dot(Vector3.Cross(b - a, c - a), a + b + c) < 0f) Tri(a, c, b); else Tri(a, b, c);
            }

            public Mesh Make(string name)
            {
                var m = new Mesh { name = name, indexFormat = at.Count > 65000 ? UnityEngine.Rendering.IndexFormat.UInt32 : UnityEngine.Rendering.IndexFormat.UInt16 };
                m.SetVertices(at);
                m.SetUVs(0, uv);
                m.SetTriangles(order, 0);
                m.RecalculateNormals();
                m.RecalculateBounds();
                return m;
            }
        }

        static Mesh Once(string name, Action<Faces> draw)
        {
            if (Made.TryGetValue(name, out var m) && m != null) return m;
            var f = new Faces();
            draw(f);
            return Made[name] = f.Make(name);
        }

        /// <summary>A box one metre on a side, its edges cut by `cut`.</summary>
        public static Mesh Box(float cut = 0.08f) => Once($"box-{cut:0.00}", f =>
        {
            float o = 0.5f, i = 0.5f - cut;
            Vector3 P(int axis, float along, float u, float v) => axis == 0 ? new Vector3(along, u, v) : axis == 1 ? new Vector3(u, along, v) : new Vector3(u, v, along);
            for (int axis = 0; axis < 3; axis++)
                for (int s = -1; s <= 1; s += 2)
                {
                    f.Out(P(axis, s * o, -i, -i), P(axis, s * o, i, -i), P(axis, s * o, i, i));
                    f.Out(P(axis, s * o, -i, -i), P(axis, s * o, i, i), P(axis, s * o, -i, i));
                }
            // The cut edges, and the corners between them.
            for (int a = -1; a <= 1; a += 2)
                for (int b = -1; b <= 1; b += 2)
                {
                    Vector3[] X(float x) => new[] { new Vector3(x, a * o, b * i), new Vector3(x, a * i, b * o) };
                    Vector3[] Y(float y) => new[] { new Vector3(a * o, y, b * i), new Vector3(a * i, y, b * o) };
                    Vector3[] Z(float z) => new[] { new Vector3(a * o, b * i, z), new Vector3(a * i, b * o, z) };
                    foreach (var e in new Func<float, Vector3[]>[] { X, Y, Z })
                    {
                        var (p, q) = (e(-i), e(i));
                        f.Out(p[0], p[1], q[1]);
                        f.Out(p[0], q[1], q[0]);
                    }
                    for (int c = -1; c <= 1; c += 2) f.Out(new Vector3(a * o, b * i, c * i), new Vector3(a * i, b * o, c * i), new Vector3(a * i, b * i, c * o));
                }
        });

        static readonly Vector3[] Ico = IcoCorners();

        static Vector3[] IcoCorners()
        {
            float t = (1f + Mathf.Sqrt(5f)) / 2f;
            var v = new[]
            {
                new Vector3(-1, t, 0), new Vector3(1, t, 0), new Vector3(-1, -t, 0), new Vector3(1, -t, 0), new Vector3(0, -1, t), new Vector3(0, 1, t),
                new Vector3(0, -1, -t), new Vector3(0, 1, -t), new Vector3(t, 0, -1), new Vector3(t, 0, 1), new Vector3(-t, 0, -1), new Vector3(-t, 0, 1),
            };
            for (int i = 0; i < v.Length; i++) v[i] = v[i].normalized * 0.5f;
            return v;
        }

        static readonly int[] IcoFaces =
        {
            0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
            3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
        };

        /// <summary>A ball one metre across. fine 0 has twenty faces, 1 eighty, 2 three hundred and twenty. rough: a rock.</summary>
        public static Mesh Ball(int fine = 1, float rough = 0f, int seed = 0) => Once($"ball-{fine}-{rough:0.00}-{seed}", f =>
        {
            Vector3 Bump(Vector3 p)
            {
                if (rough <= 0f) return p;
                float n = Mathf.PerlinNoise(p.x * 3f + seed * 7.3f + 20f, p.y * 3f + p.z * 2f + 20f);
                return p * (1f + (n - 0.5f) * 2f * rough);
            }
            void Split(Vector3 a, Vector3 b, Vector3 c, int left)
            {
                if (left == 0) { f.Out(Bump(a), Bump(b), Bump(c)); return; }
                Vector3 ab = ((a + b) / 2f).normalized * 0.5f, bc = ((b + c) / 2f).normalized * 0.5f, ca = ((c + a) / 2f).normalized * 0.5f;
                Split(a, ab, ca, left - 1);
                Split(b, bc, ab, left - 1);
                Split(c, ca, bc, left - 1);
                Split(ab, bc, ca, left - 1);
            }
            for (int i = 0; i < IcoFaces.Length; i += 3) Split(Ico[IcoFaces[i]], Ico[IcoFaces[i + 1]], Ico[IcoFaces[i + 2]], fine);
        });

        /// <summary>One metre high and across, on its base; top is the width up there (0 a cone, 1 a drum).</summary>
        public static Mesh Cone(int sides = 7, float top = 0f) => Once($"cone-{sides}-{top:0.00}", f =>
        {
            Vector3 At(int k, float r, float y) => new Vector3(Mathf.Cos(k * 2f * Mathf.PI / sides) * r, y, Mathf.Sin(k * 2f * Mathf.PI / sides) * r);
            for (int k = 0; k < sides; k++)
            {
                f.Quad(At(k, 0.5f, 0), At(k, top * 0.5f, 1), At(k + 1, top * 0.5f, 1), At(k + 1, 0.5f, 0));
                f.Tri(At(k, 0.5f, 0), At(k + 1, 0.5f, 0), Vector3.zero);
                f.Tri(At(k + 1, top * 0.5f, 1), At(k, top * 0.5f, 1), Vector3.up);
            }
        });

        /// <summary>A cut stone standing on its point, one metre high.</summary>
        public static Mesh Gem(int sides = 6) => Once($"gem-{sides}", f =>
        {
            Vector3 At(int k, float r, float y) => new Vector3(Mathf.Cos(k * 2f * Mathf.PI / sides) * r, y, Mathf.Sin(k * 2f * Mathf.PI / sides) * r);
            for (int k = 0; k < sides; k++)
            {
                f.Out(At(k, 0.32f, 0.18f), At(k + 1, 0.32f, 0.18f), new Vector3(0, -0.5f, 0));
                f.Out(At(k, 0.32f, 0.18f), At(k + 1, 0.32f, 0.18f), At(k, 0.2f, 0.42f));
                f.Out(At(k + 1, 0.32f, 0.18f), At(k + 1, 0.2f, 0.42f), At(k, 0.2f, 0.42f));
                f.Out(At(k, 0.2f, 0.42f), At(k + 1, 0.2f, 0.42f), new Vector3(0, 0.44f, 0));
            }
        });

        /// <summary>A ring lying flat, one metre across; band is its width.</summary>
        public static Mesh Ring(float band = 0.1f, int sides = 28) => Once($"ring-{band:0.00}-{sides}", f =>
        {
            Vector3 At(int k, float r, float y) => new Vector3(Mathf.Cos(k * 2f * Mathf.PI / sides) * r, y, Mathf.Sin(k * 2f * Mathf.PI / sides) * r);
            float o = 0.5f, i = 0.5f - band, h = band / 2f;
            for (int k = 0; k < sides; k++)
            {
                f.Quad(At(k, i, h), At(k + 1, i, h), At(k + 1, o, h), At(k, o, h));
                f.Quad(At(k, o, -h), At(k, o, h), At(k + 1, o, h), At(k + 1, o, -h));
                f.Quad(At(k + 1, i, -h), At(k + 1, i, h), At(k, i, h), At(k, i, -h));
            }
        });

        /// <summary>Flat, one metre across, facing the player of a 2D game (the way z runs away).</summary>
        public static Mesh Disc(int sides = 24, float squash = 0f) => Once($"disc-{sides}-{squash:0.00}", f =>
        {
            Vector3 At(int k) => new Vector3(Mathf.Cos(k * 2f * Mathf.PI / sides) * 0.5f, Mathf.Sin(k * 2f * Mathf.PI / sides) * 0.5f * (1f - squash), 0);
            for (int k = 0; k < sides; k++) f.Tri(Vector3.zero, At(k + 1), At(k));
        });

        /// <summary>A flat rectangle one metre on a side with round corners, for a 2D game.</summary>
        public static Mesh Card(float round = 0.2f) => Once($"card-{round:0.00}", f =>
        {
            var rim = new List<Vector3>();
            for (int q = 0; q < 4; q++)
                for (int k = 0; k <= 5; k++)
                {
                    float a = (q + k / 5f) * Mathf.PI / 2f, cx = q == 0 || q == 3 ? 0.5f - round : round - 0.5f, cy = q < 2 ? 0.5f - round : round - 0.5f;
                    rim.Add(new Vector3(cx + Mathf.Cos(a) * round, cy + Mathf.Sin(a) * round, 0));
                }
            for (int k = 0; k < rim.Count; k++) f.Tri(Vector3.zero, rim[(k + 1) % rim.Count], rim[k]);
        });

        /// <summary>A flat shape from its rim, which runs against the clock; it must be round enough to be seen whole from its first corner.</summary>
        public static Mesh Flat(string name, IReadOnlyList<Vector2> rim) => Once(name, f =>
        {
            for (int k = 1; k + 1 < rim.Count; k++) f.Tri(rim[0], rim[k + 1], rim[k]);
        });

        /// <summary>A strip under a line of heights: hills against the sky.</summary>
        public static Mesh Skyline(string name, float step, IReadOnlyList<float> heights, float down) => Once(name, f =>
        {
            for (int k = 0; k + 1 < heights.Count; k++)
                f.Quad(new Vector3(k * step, -down, 0), new Vector3(k * step, heights[k], 0), new Vector3((k + 1) * step, heights[k + 1], 0), new Vector3((k + 1) * step, -down, 0));
        });

        /// <summary>Ground over a grid of corners, the middle at 0. Only the tiles `with` says, so that sand and grass wear their own colour.</summary>
        public static Mesh Ground(string name, int size, Func<int, int, float> height, Func<int, int, bool> with) => Once(name, f =>
        {
            Vector3 At(int x, int z) => new Vector3(x - size / 2f, height(x, z), z - size / 2f);
            for (int z = 0; z < size; z++)
                for (int x = 0; x < size; x++)
                {
                    if (!with(x, z)) continue;
                    // Cut along the shorter way across, or ridges look like stairs.
                    if (Mathf.Abs(height(x, z) - height(x + 1, z + 1)) <= Mathf.Abs(height(x + 1, z) - height(x, z + 1)))
                    {
                        f.Tri(At(x, z), At(x, z + 1), At(x + 1, z + 1));
                        f.Tri(At(x, z), At(x + 1, z + 1), At(x + 1, z));
                    }
                    else
                    {
                        f.Tri(At(x, z), At(x, z + 1), At(x + 1, z));
                        f.Tri(At(x + 1, z), At(x, z + 1), At(x + 1, z + 1));
                    }
                }
        });
    }
}
