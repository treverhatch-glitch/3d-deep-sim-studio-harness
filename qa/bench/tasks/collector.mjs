/** qa/bench/tasks/collector.mjs — tasks on the third-person kit (qa/bench/tasks/platformer.mjs says how a task is written). */
const RULES = 'Assets/Sim/Rules.cs';
const LEVEL = 'Assets/Sim/Level.cs';
/** A flat island by hand: dry ground all over, the start in the middle, one relic and the gate far off. */
const FLAT = `static string Island(string more = "")
        {
            const int size = 24;
            var h = string.Join(" ", Enumerable.Repeat("100", (size + 1) * (size + 1)));
            return $"size {size}\\nheights {h}\\nstart 0 0\\ngate 900 900\\nrelic -900 -900\\n{more}";
        }
        `;
const COUNTERS = '        public int Jumps, Hurts, Spotted;';

export default [
  {
    id: 'longer-day',
    kit: 'collector',
    hard: 1,
    ask: 'Make the first island gentler: the day lasts 260 seconds, there are 5 relics and 3 wardens. These are numbers, not rules: set them in the tuning file the game reads (Assets/Game/Resources/StudioTuning.json) and leave the C# alone.',
    tests: `
        [Test] public void TheFileSetsThem()
        {
            var t = SimTuning.Read(B.Text("Assets/Game/Resources/StudioTuning.json"));
            Assert.AreEqual((260, 5, 3), (t.Daylight, t.Relics, t.Wardens));
        }
        [Test] public void TheRulesKeepTheirDefaults() => Assert.AreEqual((180, 7, 4), (new Tuning().Daylight, new Tuning().Relics, new Tuning().Wardens));`,
    solution: { files: { 'Assets/Game/Resources/StudioTuning.json': '{ "sim.Daylight": 260, "sim.Relics": 5, "sim.Wardens": 3 }\n' } },
  },
  {
    id: 'rest',
    kit: 'collector',
    hard: 1,
    ask: 'Standing still should pay: while the player holds no direction, breath comes back twice as fast as BreathBack says. Walking and running stay as they are.',
    tests: `
        ${FLAT}static int Back(int x)
        {
            var s = B.New(Island());
            B.Do(s, "move", x);
            B.Run(s, 20);
            s.Breath = 100;
            B.Run(s, 10);
            return s.Breath - 100;
        }
        [Test] public void TwiceAsFastAtRest() => Assert.AreEqual(10 * 2 * new Tuning().BreathBack, Back(0));
        [Test] public void AsBeforeWhileWalking() => Assert.AreEqual(10 * new Tuning().BreathBack, Back(-256));`,
    solution: { edits: [[RULES, '(runs ? -3 : t.BreathBack)', '(runs ? -3 : moving ? t.BreathBack : 2 * t.BreathBack)']] },
  },
  {
    id: 'hearing',
    kit: 'collector',
    hard: 3,
    ask: 'Wardens should hear: a new number Hearing in Tuning (0 to 30 metres, default 0). A player who runs closer than that to a warden is noticed as if seen, also behind a rock or a hill. Walking makes no noise, and nobody is heard while the moment of safety after a hit lasts. At 0 nothing changes.',
    tests: `
        ${FLAT}static Warden After(int hearing, bool run, string more = "rock 200 0 120\\nwarden 600 0 600 0\\n")
        {
            var s = B.New(Island(more), ("Hearing", hearing));
            if (run) B.Do(s, "run", 1);
            B.Do(s, "move", -256);
            B.Run(s, 3);
            return s.Wardens[0];
        }
        [Test] public void ARunnerIsHeardBehindARock() => Assert.Greater(After(10, true).Chasing, 0);
        [Test] public void AWalkerIsNot() => Assert.AreEqual(0, After(10, false).Chasing);
        [Test] public void NobodyFartherOffHears() => Assert.AreEqual(0, After(4, true).Chasing);
        [Test] public void NobodyHearsByDefault() => Assert.AreEqual(0, After(0, true).Chasing);`,
    solution: {
      save: { tuning: { Hearing: 0 } },
      edits: [
        [
          RULES,
          '        [Knob(20, 80, 2, AtStart = true)] public int Size = 48;',
          '        [Knob(0, 30, 1)] public int Hearing = 0;\n        [Knob(20, 80, 2, AtStart = true)] public int Size = 48;',
        ],
        [
          RULES,
          'if (s.Safe == 0 && far < Grid.Sq(t.Sight * Grid.One, 0) && Sees(s, w))',
          'bool heard = s.Running && !s.Winded && (s.MoveX != 0 || s.MoveZ != 0) && far < Grid.Sq(t.Hearing * Grid.One, 0);\n            if (s.Safe == 0 && (heard || (far < Grid.Sq(t.Sight * Grid.One, 0) && Sees(s, w))))',
        ],
      ],
    },
  },
  {
    id: 'heart',
    kit: 'collector',
    hard: 3,
    ask: 'Add hearts to pick up: a line "heart <x> <z>" in the level text (centimetres, like a relic). Who comes as close as to a relic gets one heart back, never more than Tuning.Hearts, and the heart is gone; with all hearts full it stays for later. Keep them in a list Pickups of SimState and count the ones taken in a field Healed. The island maker does not have to place any.',
    tests: `
        ${FLAT}[Test] public void ItGivesOneBackOnce()
        {
            var s = B.New(Island("heart 0 0\\n"));
            s.Hearts = 2;
            B.Run(s, 5);
            Assert.AreEqual(3, s.Hearts);
            Assert.AreEqual(1, B.Int(s, "Healed"));
        }
        [Test] public void WithAllHeartsItStays()
        {
            var s = B.New(Island("heart 0 0\\n"));
            B.Run(s, 5);
            Assert.AreEqual(0, B.Int(s, "Healed"));
            s.Hearts = 1;
            B.Run(s, 1);
            Assert.AreEqual(2, s.Hearts);
        }
        [Test] public void ATickOnACopyLeavesTheFirstAlone()
        {
            var s = B.New(Island("heart 0 0\\n"));
            s.Hearts = 2;
            var before = Sim.ComputeStateHash(s);
            Sim.Step(s);
            Assert.AreEqual(before, Sim.ComputeStateHash(s));
        }
        [Test] public void OldSavesLoad() => Assert.AreEqual(0, B.Int(B.OldSave(), "Healed"));`,
    solution: {
      save: { state: { Healed: 0, Pickups: [] } },
      edits: [
        [
          RULES,
          '    public sealed class Warden\n',
          '    public sealed class Pickup\n    {\n        public int X, Z;\n        public bool Taken;\n        public Pickup Clone() => (Pickup)MemberwiseClone();\n    }\n\n    public sealed class Warden\n',
        ],
        [
          RULES,
          '        public List<Warden> Wardens = new List<Warden>();',
          '        public List<Warden> Wardens = new List<Warden>();\n        public List<Pickup> Pickups = new List<Pickup>();\n        public int Healed;',
        ],
        [
          RULES,
          '            copy.Wardens = Wardens.ConvertAll(w => w.Clone());',
          '            copy.Wardens = Wardens.ConvertAll(w => w.Clone());\n            copy.Pickups = Pickups.ConvertAll(p => p.Clone());',
        ],
        [
          RULES,
          '            if (s.Found == s.Relics.Count &&',
          '            for (int i = 0; i < s.Pickups.Count; i++)\n            {\n                var p = s.Pickups[i];\n                if (p.Taken || s.Hearts >= s.Tuning.Hearts || Grid.Sq(p.X - s.X, p.Z - s.Z) > Grid.Sq(300, 0)) continue;\n                p.Taken = true;\n                s.Hearts++;\n                s.Healed++;\n            }\n            if (s.Found == s.Relics.Count &&',
        ],
        [
          LEVEL,
          '                    case "warden": Need(4);',
          '                    case "heart": Need(2); s.Pickups.Add(new Pickup { X = Units(n[0]), Z = Units(n[1]) }); break;\n                    case "warden": Need(4);',
        ],
      ],
    },
  },
  {
    id: 'early-jump', kit: 'collector', hard: 2,
    ask: 'A jump pressed a moment before landing should count, and how long that moment is should be a number: JumpMemory in Tuning (1 to 20, default 5). A press of jump is remembered for that many ticks, the one it was made in included, and the jump starts if the player stands on the ground in one of them. The default plays exactly as now.',
    tests: `
        ${FLAT}static SimState Again(int memory, int before)
        {
            SimState Jump(int at)
            {
                var s = B.New(Island(), ("JumpMemory", memory));
                B.Do(s, "jump");
                for (int t = 1; t < 300; t++)
                {
                    if (t == at) B.Do(s, "jump"); else B.Run(s, 1);
                    if (at == 0 && s.Grounded) return s;
                }
                return s;
            }
            return Jump(Jump(0).Tick - 1 - before);
        }
        [Test] public void APressJustBeforeLandingCounts() => Assert.AreEqual(2, Again(5, 3).Jumps);
        [Test] public void ALongerMemoryCountsAnEarlierPress() { Assert.AreEqual(1, Again(5, 12).Jumps); Assert.AreEqual(2, Again(18, 12).Jumps); }
        [Test] public void AShortMemoryForgets() => Assert.AreEqual(1, Again(1, 3).Jumps);`,
    solution: {
      save: { tuning: { JumpMemory: 5 } },
      edits: [
        [RULES, '        [Knob(1, 30, 1)] public int Gravity = 6;', '        [Knob(1, 30, 1)] public int Gravity = 6;\n        [Knob(1, 20, 1)] public int JumpMemory = 5;'],
        [RULES, 'if (s.Grounded && s.SincePress < 6)', 'if (s.Grounded && s.SincePress <= t.JumpMemory)'],
      ],
    },
  },
  {
    id: 'day-is-short',
    kit: 'collector',
    hard: 1,
    ask: 'The game says it is dark long before the clock in the corner reaches nought. Find out why and mend it.',
    setup: [
      [
        RULES,
        'else if (s.Tick >= s.Tuning.Daylight * TicksPerSecond) s.Lost = true;',
        'else if (s.Tick >= s.Tuning.Daylight * 20) s.Lost = true;',
      ],
    ],
    tests: `
        ${FLAT}static int Dark(int seconds)
        {
            var s = B.New(Island(), ("Daylight", seconds));
            for (int i = 0; i < 5000 && !s.Lost; i++) Sim.Advance(s);
            return s.Tick;
        }
        [Test] public void ItIsDarkWhenTheDayIsOver() { Assert.AreEqual(40 * Sim.TicksPerSecond, Dark(40)); Assert.AreEqual(100 * Sim.TicksPerSecond, Dark(100)); }`,
    solution: { edits: [[RULES, 's.Tuning.Daylight * 20)', 's.Tuning.Daylight * TicksPerSecond)']] },
  },
];
