// An arena as text: its size and its pillars, in centimetres, one a line, and nothing else. A person can write one, a file can hold one
// (Assets/Game/Resources/StudioLevel.txt), and Make writes one from the seed: one of four plans, turned and stretched.
//   radius 1400
//   pillar -500 400 120        x, z and radius
// Make keeps the middle free, for the player starts there, and leaves room to run between any two pillars.
using System;
using System.Collections.Generic;
using System.Globalization;

namespace Studio.Sim
{
    public static class Level
    {
        const int Room = 260; // centimetres between two pillars, or a pillar and the wall

        static int Units(int cm) => cm * Grid.One / 100;

        public static void Fill(SimState s, string text)
        {
            foreach (var raw in text.Replace("\r", "").Split('\n'))
            {
                var line = raw.Trim();
                if (line == "" || line[0] == ';') continue;
                var w = line.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                var n = new int[w.Length - 1];
                for (int i = 0; i < n.Length; i++)
                    if (!int.TryParse(w[i + 1], NumberStyles.Integer, CultureInfo.InvariantCulture, out n[i])) throw new FormatException($"the level has no number at \"{w[i + 1]}\": {line}");
                if (w[0] == "radius" && n.Length == 1) s.Radius = Units(n[0]);
                else if (w[0] == "pillar" && n.Length == 3) s.Pillars.Add(new Pillar { X = Units(n[0]), Z = Units(n[1]), R = Units(n[2]) });
                else throw new FormatException("a level holds \"radius <cm>\" and \"pillar <x> <z> <radius>\", not: " + line);
            }
            if (s.Radius < Units(500)) throw new FormatException("the arena's radius is at least 500 cm");
            foreach (var p in s.Pillars)
                if (Grid.Length(p.X, p.Z) < p.R + Units(100)) throw new FormatException("a pillar stands where the player starts");
        }

        public static string Make(SimState s)
        {
            int radius = Sim.Roll(s, 12, 15) * 100;
            var pillars = new List<int[]>();
            void Put(int x, int z, int r)
            {
                if (Grid.Length(x, z) < r + Room || Grid.Length(x, z) > radius - r - Room) return;
                foreach (var p in pillars) if (Grid.Length(x - p[0], z - p[1]) < r + p[2] + Room) return;
                pillars.Add(new[] { x, z, r });
            }
            // The four sides of a square round the middle, so that a plan looks meant.
            void Four(int x, int z, int r) { Put(x, z, r); Put(-z, x, r); Put(-x, -z, r); Put(z, -x, r); }
            int plan = Sim.Roll(s, 1, 4), a = Sim.Roll(s, 45, 65) * 10, big = Sim.Roll(s, 9, 14) * 10;
            if (plan == 1) Four(a, 0, big);
            else if (plan == 2) { Four(a, a * 6 / 10, big); Four(a * 14 / 10, -a * 3 / 10, big * 7 / 10); }
            else if (plan == 3) { Put(a, 0, big * 13 / 10); Put(-a, 0, big * 13 / 10); Put(0, a * 13 / 10, big); Put(0, -a * 13 / 10, big); }
            else for (int i = 0; i < 9; i++) Put(Sim.Roll(s, -100, 100) * radius / 100, Sim.Roll(s, -100, 100) * radius / 100, Sim.Roll(s, 6, 15) * 10);
            var text = $"radius {radius}\n";
            foreach (var p in pillars) text += $"pillar {p[0]} {p[1]} {p[2]}\n";
            return text;
        }
    }
}
