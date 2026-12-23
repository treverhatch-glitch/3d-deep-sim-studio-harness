// What makes an event felt: bits that fly, a camera that shakes, a thing that jumps in size, a stop of a few hundredths of a second. It
// changes nothing in the rules. StudioTuning.json turns each down ("juice.shake": 0).
using System.Collections.Generic;
using UnityEngine;

namespace Studio.Game
{
    public sealed class StudioJuice
    {
        const int Bits = 180;

        sealed class Bit
        {
            public Transform At;
            public MeshRenderer Look;
            public Vector3 Speed, Spin;
            public float Left, Life, Size, Weight;
        }

        sealed class Punch
        {
            public Transform At;
            public Vector3 Rest, Size;
            public float Left, Life;
        }

        readonly List<Bit> bits = new List<Bit>();
        readonly List<Punch> punches = new List<Punch>();
        readonly System.Random chance = new System.Random(7); // the view's own: the rules never see it
        readonly bool flat;
        float shake;
        public float ShakeStrength = 1f, BitsStrength = 1f;

        public StudioJuice(StudioProps props)
        {
            flat = StudioDimension.Value == "2d";
            var home = props.Node("Bits");
            for (int i = 0; i < Bits; i++)
            {
                var t = props.Part(home, "bit", flat ? StudioShapes.Card(0.15f) : StudioShapes.Box(0.02f), null, Vector3.zero, Vector3.zero, default, false);
                t.gameObject.SetActive(false);
                bits.Add(new Bit { At = t, Look = t.GetComponent<MeshRenderer>() });
            }
        }

        float Any(float lo, float hi) => lo + (float)chance.NextDouble() * (hi - lo);

        /// <summary>Bits of a material that fly from a place and fall. up: how much of the push goes upwards.</summary>
        public void Burst(Vector3 at, Material wears, int count, float speed, float size, float life = 0.6f, float up = 0.6f, float weight = 12f)
        {
            count = Mathf.RoundToInt(count * BitsStrength);
            foreach (var b in bits)
            {
                if (count <= 0) return;
                if (b.Left > 0f) continue;
                count--;
                b.At.gameObject.SetActive(true);
                b.At.position = at;
                b.Look.sharedMaterial = wears;
                var way = new Vector3(Any(-1, 1), Any(-1, 1), flat ? 0f : Any(-1, 1)).normalized;
                b.Speed = (Vector3.Lerp(way, Vector3.up, up * 0.6f)) * speed * Any(0.5f, 1.1f);
                b.Spin = flat ? new Vector3(0, 0, Any(-500, 500)) : new Vector3(Any(-500, 500), Any(-500, 500), 0);
                b.Life = b.Left = life * Any(0.6f, 1.2f);
                b.Size = size * Any(0.6f, 1.3f);
                b.Weight = weight;
            }
        }

        /// <summary>The camera shakes: 0.2 a step, 1 a disaster.</summary>
        public void Shake(float strength) => shake = Mathf.Max(shake, strength * ShakeStrength);

        /// <summary>A thing jumps to `size` times its own and settles.</summary>
        public void Punched(Transform at, Vector3 size, float life = 0.18f)
        {
            if (at == null) return;
            var p = punches.Find(x => x.At == at);
            if (p == null) punches.Add(p = new Punch { At = at, Rest = at.localScale });
            p.Size = size;
            p.Left = p.Life = life;
        }

        /// <summary>Once a frame, after the camera was placed: returns how far it is shaken aside.</summary>
        public Vector3 Move(float dt)
        {
            foreach (var b in bits)
            {
                if (b.Left <= 0f) continue;
                b.Left -= dt;
                if (b.Left <= 0f) { b.At.gameObject.SetActive(false); continue; }
                b.Speed += Vector3.down * b.Weight * dt;
                b.At.position += b.Speed * dt;
                b.At.Rotate(b.Spin * dt, Space.Self);
                b.At.localScale = Vector3.one * b.Size * Mathf.Clamp01(b.Left / b.Life * 2f);
            }
            for (int i = punches.Count - 1; i >= 0; i--)
            {
                var p = punches[i];
                p.Left -= dt;
                if (p.At == null) { punches.RemoveAt(i); continue; }
                float k = Mathf.Clamp01(p.Left / p.Life);
                p.At.localScale = Vector3.Scale(p.Rest, Vector3.Lerp(Vector3.one, p.Size, k * k));
                if (p.Left <= 0f) { p.At.localScale = p.Rest; punches.RemoveAt(i); }
            }
            shake = Mathf.Max(0f, shake - dt * 2.4f);
            if (shake <= 0f) return Vector3.zero;
            float t = Time.unscaledTime * 31f, s = shake * shake * 0.6f;
            return new Vector3(Mathf.PerlinNoise(t, 0f) - 0.5f, Mathf.PerlinNoise(0f, t) - 0.5f, 0f) * 2f * s;
        }

        /// <summary>From one value to another at a pace that does not depend on the frame rate.</summary>
        public static float Ease(float from, float to, float pace, float dt) => Mathf.Lerp(from, to, 1f - Mathf.Exp(-pace * dt));
        public static Vector3 Ease(Vector3 from, Vector3 to, float pace, float dt) => Vector3.Lerp(from, to, 1f - Mathf.Exp(-pace * dt));
    }
}
