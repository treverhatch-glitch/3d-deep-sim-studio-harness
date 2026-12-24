// A level is a picture made of letters, the highest row first, and nothing else: a person can draw one, a file can hold one
// (Assets/Game/Resources/StudioLevel.txt) and Make writes one from the seed. Make puts together pieces that can always be crossed:
// no gap is wider than GapMax, no step higher than two tiles, and after each danger comes a place to stand.
using System;
using System.Collections.Generic;

namespace Studio.Sim
{
    public static class Level
    {
        public const char Air = '.', Ground = '#', Shelf = '=', Spike = '^', Coin = 'o', Walker = 'w', Start = 'S', Door = 'D', Flag = 'C', Spring = 'J';
        const string Letters = ".#=^owSDCJ";
        const int Rows = 14;

        /// <summary>The letter at a tile; y counts from the lowest row. Outside the picture there is air.</summary>
        public static char At(SimState s, int x, int y)
        {
            int row = s.Map.Count - 1 - y;
            return row < 0 || row >= s.Map.Count || x < 0 || x >= s.Map[row].Length ? Air : s.Map[row][x];
        }

        /// <summary>Ground, and the two ends of the level: nobody runs out of it.</summary>
        public static bool Solid(SimState s, int x, int y) => x < 0 || x >= s.Map[0].Length || At(s, x, y) == Ground;

        /// <summary>No ground in this column at all.</summary>
        public static bool Pit(SimState s, int x)
        {
            for (int y = 0; y < s.Map.Count; y++) if (Solid(s, x, y)) return false;
            return true;
        }

        public static List<string> Read(string text)
        {
            var rows = new List<string>();
            foreach (var line in text.Replace("\r", "").Split('\n')) if (line.Length > 0 && line[0] != ';') rows.Add(line);
            if (rows.Count == 0) throw new FormatException("the level has no rows");
            foreach (var r in rows)
            {
                if (r.Length != rows[0].Length) throw new FormatException($"every row of the level is as wide as the first ({rows[0].Length}): this one has {r.Length}: {r}");
                foreach (var c in r) if (Letters.IndexOf(c) < 0) throw new FormatException($"'{c}' means nothing in a level: {Letters}");
            }
            foreach (var one in new[] { Start, Door })
                if (rows.FindAll(r => r.IndexOf(one) >= 0).Count != 1) throw new FormatException($"a level has one '{one}'");
            return rows;
        }

        /// <summary>Puts the picture into the state: the ground stays a map; coins and walkers become things of their own.</summary>
        public static void Fill(SimState s, List<string> rows)
        {
            int high = rows.Count;
            for (int r = 0; r < high; r++)
            {
                var line = rows[r].ToCharArray();
                for (int x = 0; x < line.Length; x++)
                {
                    int px = x * Grid.One + Grid.One / 2, py = (high - 1 - r) * Grid.One;
                    if (line[x] == Coin) s.Things.Add(new Thing { Id = $"coin-{x}-{high - 1 - r}", Kind = "coin", X = px, Y = py + Grid.One / 2 });
                    else if (line[x] == Walker) s.Things.Add(new Thing { Id = $"walker-{x}", Kind = "walker", X = px, Y = py, VX = -1 });
                    else if (line[x] == Start) { s.X = s.SafeX = px; s.Y = s.SafeY = py; }
                    else continue;
                    if (line[x] == Coin) s.CoinsInLevel++;
                    line[x] = Air;
                }
                s.Map.Add(new string(line));
            }
        }

        // ---------- the grammar ----------

        sealed class Drawing
        {
            readonly SimState s;
            readonly List<char[]> columns = new List<char[]>();
            public int Height = 3;
            public int Width => columns.Count;
            public Drawing(SimState s) { this.s = s; }
            public int Roll(int lo, int hi) => Sim.Roll(s, lo, hi);

            public char[] Column(bool ground)
            {
                var c = new char[Rows];
                for (int y = 0; y < Rows; y++) c[y] = ground && y < Height ? Ground : Air;
                columns.Add(c);
                return c;
            }

            public void Flat(int n, bool coins = false)
            {
                for (int i = 0; i < n; i++) { var c = Column(true); if (coins) c[Height + 1] = Coin; }
            }

            public List<string> Picture()
            {
                var rows = new List<string>();
                for (int y = Rows - 1; y >= 0; y--)
                {
                    var line = new char[Width];
                    for (int x = 0; x < Width; x++) line[x] = columns[x][y];
                    rows.Add(new string(line));
                }
                return rows;
            }
        }

        public static List<string> Make(SimState s)
        {
            var d = new Drawing(s);
            var t = s.Tuning;
            d.Flat(3);
            d.Column(true)[d.Height] = Start;
            d.Flat(5);
            bool flag = false;
            while (d.Width < t.LevelLength - 10)
            {
                if (!flag && d.Width > t.LevelLength / 2)
                {
                    d.Flat(1);
                    d.Column(true)[d.Height] = Flag;
                    flag = true;
                }
                // The first quarter shows each thing once, alone; from there on they come as the chance has it.
                bool danger = d.Roll(1, 100) <= (d.Width < t.LevelLength / 4 ? t.Danger / 2 : t.Danger);
                if (danger) Danger(d, t); else Rest(d);
            }
            d.Flat(4, coins: true);
            d.Column(true)[d.Height] = Door;
            d.Flat(4);
            return d.Picture();
        }

        static void Danger(Drawing d, Tuning t)
        {
            switch (d.Roll(1, 4))
            {
                case 1:
                case 2:
                    int wide = d.Roll(1, t.GapMax);
                    for (int i = 0; i < wide; i++) d.Column(false)[d.Height + (i == wide / 2 ? 3 : 2)] = Coin;
                    d.Flat(4);
                    break;
                case 3:
                    d.Flat(3);
                    d.Column(true)[d.Height] = Walker;
                    d.Flat(4);
                    break;
                default:
                    int sharp = d.Roll(1, 2);
                    for (int i = 0; i < sharp; i++) d.Column(true)[d.Height] = Spike;
                    d.Flat(4);
                    break;
            }
        }

        static void Rest(Drawing d)
        {
            switch (d.Roll(1, 4))
            {
                case 1: d.Flat(d.Roll(2, 4), coins: true); break;
                case 2:
                    d.Height = Grid.Clamp(d.Height + (d.Roll(0, 1) == 0 ? -1 : 1) * d.Roll(1, 2), 2, 6);
                    d.Flat(d.Roll(3, 4));
                    break;
                case 3:
                    d.Flat(1);
                    for (int i = 0; i < 4; i++) { var c = d.Column(true); c[d.Height + 2] = Shelf; c[d.Height + 3] = Coin; }
                    d.Flat(2);
                    break;
                default: d.Flat(d.Roll(2, 3)); break;
            }
        }
    }
}
