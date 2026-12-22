namespace Studio.Game
{
    /// <summary>
    /// The game's dimension and sprite scale, from studio/game.json (dimension, assets.spritePpu). Written by
    /// scripts/scaffold-unity-systems.mjs, and checked against game.json before a lane lands: change it there.
    /// </summary>
    public static class StudioDimension
    {
        public static readonly string Value = "3d";
        public static readonly int PixelsPerUnit = 100;
        public static readonly bool PixelArt = false;
    }
}
