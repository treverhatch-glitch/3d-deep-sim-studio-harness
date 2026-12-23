// Whole-number geometry for the rules: 256 units are one metre (or one tile). No float, no Math.Sqrt: the same answer on every
// processor, in the editor, in .NET and in an IL2CPP build.
namespace Studio.Sim
{
    public static class Grid
    {
        public const int One = 256;

        public static int Clamp(int v, int lo, int hi) => v < lo ? lo : v > hi ? hi : v;

        /// <summary>v, moved toward target by at most step.</summary>
        public static int Toward(int v, int target, int step) => v < target ? (v + step > target ? target : v + step) : v - step < target ? target : v - step;

        /// <summary>The tile a place is in, also left of zero.</summary>
        public static int Tile(int v) => v >= 0 ? v / One : -((One - 1 - v) / One);

        public static long Sq(int x, int z) => (long)x * x + (long)z * z;

        public static int Sqrt(long n)
        {
            if (n <= 0) return 0;
            long r = n, next = (r + 1) / 2;
            while (next < r) { r = next; next = (r + n / r) / 2; }
            return (int)r;
        }

        public static int Length(int x, int z) => Sqrt(Sq(x, z));

        /// <summary>(x, z) at a length of `to`; nothing stays nothing.</summary>
        public static void Scale(ref int x, ref int z, int to)
        {
            int len = Length(x, z);
            if (len == 0) return;
            x = (int)((long)x * to / len);
            z = (int)((long)z * to / len);
        }

        /// <summary>Pushes (x, z) out of a circle, straight away from its middle. True when it was inside.</summary>
        public static bool PushOut(ref int x, ref int z, int cx, int cz, int radius)
        {
            int dx = x - cx, dz = z - cz;
            if (Sq(dx, dz) >= (long)radius * radius) return false;
            if (dx == 0 && dz == 0) dx = 1;
            Scale(ref dx, ref dz, radius + 1);
            x = cx + dx;
            z = cz + dz;
            return true;
        }
    }
}
