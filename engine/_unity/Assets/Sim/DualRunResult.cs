namespace Studio.Sim
{
    public sealed class DualRunResult
    {
        public bool Ok;
        public int FirstDivergingTick = -1;
        public string HashA = "";
        public string HashB = "";
        public SimState StateA;
        public SimState StateB;
    }
}
