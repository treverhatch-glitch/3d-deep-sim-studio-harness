// The island. As text: its size, the heights of its tiles' corners in centimetres (or "hills <seed>" for ones made from a number), and what
// stands on it, one a line. A person can write one, a file can hold one (Assets/Game/Resources/StudioLevel.txt); with no text it is made
// from the game's seed. Every relic, and the gate, can be reached on foot from the start: Make puts nothing where Reach does not come.
//   size 48
//   hills 77
//   start 0 -1200        x and z in centimetres from the middle
//   gate 0 0
//   relic 900 1300
//   warden 300 300 900 300
//   tree -400 200 60     and rock: x, z, radius
using System;
using System.Collections.Generic;
using System.Globalization;

namespace Studio.Sim
{
    public static class Level
    {
        const int Shore = 40; // a foot stands dry from this height on
        const int Cliff = 150;

        static int Units(int cm) => cm * Grid.One / 100;

        // ---------- the ground ----------

        /// <summary>The height of a corner of the grid.</summary>
        static int Corner(SimState s, int cx, int cz) =>
            cx < 0 || cz < 0 || cx > s.Size || cz > s.Size ? -Grid.One : s.Heights[cz * (s.Size + 1) + cx];

        /// <summary>The ground at a place, between the four corners of its tile. Below zero is the sea.</summary>
        public static int Height(SimState s, int x, int z)
        {
            int ux = x + s.Size * Grid.One / 2, uz = z + s.Size * Grid.One / 2, cx = Grid.Tile(ux), cz = Grid.Tile(uz);
            int fx = ux - cx * Grid.One, fz = uz - cz * Grid.One;
            int near = Corner(s, cx, cz) * (Grid.One - fx) + Corner(s, cx + 1, cz) * fx;
            int far = Corner(s, cx, cz + 1) * (Grid.One - fx) + Corner(s, cx + 1, cz + 1) * fx;
            return (int)(((long)near * (Grid.One - fz) + (long)far * fz) / (Grid.One * Grid.One));
        }

        public static bool Free(SimState s, int x, int z, int reach)
        {
            int h = Height(s, x, z);
            return h >= Shore && h <= reach;
        }

        static int Smooth(int a, int b, int t) => a + (int)((long)(b - a) * t * t / Grid.One * (3 * Grid.One - 2 * t) / Grid.One / Grid.One);

        /// <summary>A number from 0 to 255 for a point of a lattice.</summary>
        static int Dot(uint seed, int x, int z)
        {
            uint h = unchecked(seed + (uint)x * 374761393u + (uint)z * 668265263u);
            h = unchecked((h ^ (h >> 13)) * 1274126177u);
            return (int)((h ^ (h >> 16)) & 255);
        }

        static int Noise(uint seed, int x, int z, int cell)
        {
            int cx = x / cell, cz = z / cell, fx = x % cell * Grid.One / cell, fz = z % cell * Grid.One / cell;
            return Smooth(Smooth(Dot(seed, cx, cz), Dot(seed, cx + 1, cz), fx), Smooth(Dot(seed, cx, cz + 1), Dot(seed, cx + 1, cz + 1), fx), fz);
        }

        static void Hills(SimState s, uint seed)
        {
            int n = s.Size, half = n / 2;
            for (int z = 0; z <= n; z++)
                for (int x = 0; x <= n; x++)
                {
                    int from = Grid.Length((x - half) * 100, (z - half) * 100) * 256 / (half * 100); // 0 in the middle, 256 at the rim
                    int bay = (Noise(seed + 9, x, z, 6) - 128) / 3;
                    int land = Grid.Clamp((225 + bay - from) * 5, -300, 160);
                    int hill = (Noise(seed, x, z, 11) * 2 + Noise(seed + 1, x, z, 5)) / 3 - 90;
                    s.Heights.Add(land < 0 ? land : land + Math.Max(0, hill) * s.Tuning.Hills * land / 160 / 22);
                }
        }

        // ---------- the text ----------

        public static void Fill(SimState s, string text)
        {
            if (text == "") { Make(s); return; }
            foreach (var raw in text.Replace("\r", "").Split('\n'))
            {
                var line = raw.Trim();
                if (line == "" || line[0] == ';') continue;
                var w = line.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                var n = new int[w.Length - 1];
                for (int i = 0; i < n.Length; i++)
                    if (!int.TryParse(w[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out n[i])) throw new FormatException($"the level has no number at \"{w[i + 1]}\": {line}");
                int Need(int count) => n.Length == count ? count : throw new FormatException($"\"{w[0]}\" has {count} numbers: {line}");
                switch (w[0])
                {
                    case "size": Need(1); s.Size = Grid.Clamp(n[0], 16, 96); break;
                    case "hills": Need(1); if (s.Size == 0) s.Size = s.Tuning.Size; Hills(s, (uint)n[0]); break;
                    case "heights": foreach (var h in n) s.Heights.Add(Units(h)); break;
                    case "start": Need(2); s.X = Units(n[0]); s.Z = Units(n[1]); break;
                    case "gate": Need(2); s.GateX = Units(n[0]); s.GateZ = Units(n[1]); break;
                    case "relic": Need(2); AddRelic(s, Units(n[0]), Units(n[1])); break;
                    case "warden": Need(4); AddWarden(s, Units(n[0]), Units(n[1]), Units(n[2]), Units(n[3])); break;
                    case "tree":
                    case "rock": Need(3); s.Blocks.Add(new Block { Kind = w[0], X = Units(n[0]), Z = Units(n[1]), R = Units(n[2]) }); break;
                    default: throw new FormatException("the level has a line nobody reads: " + line);
                }
            }
            if (s.Heights.Count != (s.Size + 1) * (s.Size + 1)) throw new FormatException($"an island of size {s.Size} has {(s.Size + 1) * (s.Size + 1)} heights, not {s.Heights.Count}");
            if (s.Relics.Count == 0) throw new FormatException("a level has a relic");
            var far = Reach(s, s.X, s.Z);
            foreach (var r in s.Relics) if (far[TileOf(s, r.X, r.Z)] < 0) throw new FormatException($"{r.Id} cannot be reached from the start");
            if (far[TileOf(s, s.GateX, s.GateZ)] < 0) throw new FormatException("the gate cannot be reached from the start");
        }

        static void AddRelic(SimState s, int x, int z) => s.Relics.Add(new Relic { Id = "relic-" + (s.Relics.Count + 1), X = x, Z = z });

        static void AddWarden(SimState s, int ax, int az, int bx, int bz) =>
            s.Wardens.Add(new Warden { Id = "warden-" + (s.Wardens.Count + 1), X = ax, Z = az, AX = ax, AZ = az, BX = bx, BZ = bz });

        // ---------- made from the seed ----------

        static void Make(SimState s)
        {
            var t = s.Tuning;
            s.Size = t.Size / 2 * 2;
            for (int tries = 0; ; tries++)
            {
                s.Heights.Clear();
                s.Blocks.Clear();
                Hills(s, (uint)Sim.Roll(s, 1, 1 << 28));
                Woods(s);
                var tiles = Coast(s);
                if (tiles.Count < t.Relics * 8 && tries < 20) continue;
                int at = tiles[Sim.Roll(s, 0, tiles.Count - 1)];
                Middle(s, at, out s.X, out s.Z);
                var far = Reach(s, s.X, s.Z);
                var open = new List<int>();
                for (int i = 0; i < far.Length; i++) if (far[i] > 3) open.Add(i);
                if (open.Count < s.Size * s.Size / 4 && tries < 20) continue;
                Place(s, far, open);
                return;
            }
        }

        static void Woods(SimState s)
        {
            uint seed = (uint)Sim.Roll(s, 1, 1 << 28);
            for (int z = 1; z < s.Size; z += 2)
                for (int x = 1; x < s.Size; x += 2)
                {
                    // Trees stand together where a second noise says so, rocks anywhere; the paths between them stay open.
                    bool wood = Noise(seed, x, z, 9) > 215 - s.Tuning.Trees * 3 / 2;
                    int chance = Sim.Roll(s, 1, 100);
                    if (chance > (wood ? 62 : 6)) continue;
                    int px = (x - s.Size / 2) * Grid.One + Sim.Roll(s, -60, 60), pz = (z - s.Size / 2) * Grid.One + Sim.Roll(s, -60, 60);
                    if (Height(s, px, pz) < Shore * 2) continue;
                    bool rock = chance % 9 == 0;
                    s.Blocks.Add(new Block { Kind = rock ? "rock" : "tree", X = px, Z = pz, R = rock ? Sim.Roll(s, 120, 210) : Sim.Roll(s, 60, 90) });
                }
        }

        /// <summary>Dry tiles near the sea: where somebody would come ashore.</summary>
        static List<int> Coast(SimState s)
        {
            var found = new List<int>();
            for (int i = 0; i < s.Size * s.Size; i++)
            {
                Middle(s, i, out int x, out int z);
                if (Open(s, i) && Height(s, x, z) < 260 && Grid.Length(x, z) > s.Size * Grid.One / 4) found.Add(i);
            }
            return found;
        }

        static void Place(SimState s, int[] far, List<int> open)
        {
            // The gate is a good walk away; the relics lie apart from each other and from the start.
            int longest = 0;
            foreach (var i in open) longest = Math.Max(longest, far[i]);
            var gates = open.FindAll(i => far[i] > longest / 2);
            Middle(s, gates[Sim.Roll(s, 0, gates.Count - 1)], out s.GateX, out s.GateZ);
            for (int apart = s.Size / 3; s.Relics.Count < s.Tuning.Relics; apart = Math.Max(1, apart - 1))
                for (int n = 0; n < 40 && s.Relics.Count < s.Tuning.Relics; n++)
                {
                    Middle(s, open[Sim.Roll(s, 0, open.Count - 1)], out int x, out int z);
                    bool ok = Grid.Length(x - s.X, z - s.Z) > 4 * Grid.One;
                    foreach (var r in s.Relics) ok &= Grid.Length(x - r.X, z - r.Z) > apart * Grid.One;
                    if (ok) AddRelic(s, x, z);
                }
            for (int n = 0; n < 200 && s.Wardens.Count < s.Tuning.Wardens; n++)
            {
                Middle(s, open[Sim.Roll(s, 0, open.Count - 1)], out int ax, out int az);
                Middle(s, open[Sim.Roll(s, 0, open.Count - 1)], out int bx, out int bz);
                int walk = Grid.Length(ax - bx, az - bz);
                if (walk > 4 * Grid.One && walk < 12 * Grid.One && Grid.Length(ax - s.X, az - s.Z) > 12 * Grid.One) AddWarden(s, ax, az, bx, bz);
            }
        }

        // ---------- the ways over it ----------

        static int TileOf(SimState s, int x, int z) =>
            Grid.Clamp(Grid.Tile(z + s.Size * Grid.One / 2), 0, s.Size - 1) * s.Size + Grid.Clamp(Grid.Tile(x + s.Size * Grid.One / 2), 0, s.Size - 1);

        static void Middle(SimState s, int tile, out int x, out int z)
        {
            x = (tile % s.Size - s.Size / 2) * Grid.One + Grid.One / 2;
            z = (tile / s.Size - s.Size / 2) * Grid.One + Grid.One / 2;
        }

        /// <summary>Dry, and no tree or rock on it.</summary>
        static bool Open(SimState s, int tile)
        {
            Middle(s, tile, out int x, out int z);
            if (Height(s, x, z) < Shore * 2) return false;
            foreach (var b in s.Blocks) if (Grid.Sq(b.X - x, b.Z - z) < Grid.Sq(b.R + Sim.HeroRadius + 20, 0)) return false;
            return true;
        }

        static readonly int[] StepX = { 1, -1, 0, 0 }, StepZ = { 0, 0, 1, -1 };

        /// <summary>Steps from a place to every tile, over open tiles and no cliff; -1 where nobody comes. It makes lists: for making and for players, not for the tick.</summary>
        static int[] Reach(SimState s, int fromX, int fromZ, Func<int, bool> shun = null)
        {
            int n = s.Size;
            var far = new int[n * n];
            var open = new bool[n * n];
            for (int i = 0; i < far.Length; i++) { far[i] = -1; open[i] = Open(s, i) && (shun == null || !shun(i)); }
            int start = TileOf(s, fromX, fromZ);
            var line = new Queue<int>();
            far[start] = 0;
            line.Enqueue(start);
            while (line.Count > 0)
            {
                int at = line.Dequeue();
                Middle(s, at, out int x, out int z);
                for (int k = 0; k < 4; k++)
                {
                    int cx = at % n + StepX[k], cz = at / n + StepZ[k], next = cz * n + cx;
                    if (cx < 0 || cz < 0 || cx >= n || cz >= n || far[next] >= 0 || !open[next]) continue;
                    if (Math.Abs(Height(s, x + StepX[k] * Grid.One, z + StepZ[k] * Grid.One) - Height(s, x, z)) > Cliff) continue;
                    far[next] = far[at] + 1;
                    line.Enqueue(next);
                }
            }
            return far;
        }

        /// <summary>Where the policy goes next: a few tiles along the shortest way to the nearest relic, or to the gate.</summary>
        public static void Way(SimState s, out int x, out int z)
        {
            bool Watched(int tile)
            {
                Middle(s, tile, out int mx, out int mz);
                foreach (var w in s.Wardens)
                    if (Grid.Sq(w.X - mx, w.Z - mz) < Grid.Sq((w.Chasing > 0 ? 3 : 6) * Grid.One, 0) && Grid.Sq(s.X - mx, s.Z - mz) > Grid.Sq(2 * Grid.One, 0)) return true;
                return false;
            }
            var far = Reach(s, s.X, s.Z, Watched);
            if (!Goal(s, far, out x, out z)) { far = Reach(s, s.X, s.Z); if (!Goal(s, far, out x, out z)) return; }
            // Back along the way from the goal, to the tile two steps from here.
            int at = TileOf(s, x, z);
            if (far[at] <= 2) return;
            while (far[at] > 2)
            {
                for (int k = 0; k < 4; k++)
                {
                    int cx = at % s.Size + StepX[k], cz = at / s.Size + StepZ[k];
                    if (cx < 0 || cz < 0 || cx >= s.Size || cz >= s.Size || far[cz * s.Size + cx] != far[at] - 1) continue;
                    at = cz * s.Size + cx;
                    break;
                }
            }
            Middle(s, at, out x, out z);
        }

        static bool Goal(SimState s, int[] far, out int x, out int z)
        {
            x = s.GateX;
            z = s.GateZ;
            int best = int.MaxValue;
            foreach (var r in s.Relics)
            {
                int d = far[TileOf(s, r.X, r.Z)];
                if (r.Found || d < 0 || d >= best) continue;
                best = d;
                x = r.X;
                z = r.Z;
            }
            return best < int.MaxValue || (s.Found == s.Relics.Count && far[TileOf(s, x, z)] >= 0);
        }
    }
}
