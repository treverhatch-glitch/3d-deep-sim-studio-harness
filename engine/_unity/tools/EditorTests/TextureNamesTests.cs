using NUnit.Framework;
using Studio.Editor;

namespace Studio.Sim.Tests
{
    public class TextureNamesTests
    {
        [TestCase("rock_normal", TextureContent.Normal)]
        [TestCase("rock_normal_2k", TextureContent.Normal)]
        [TestCase("T_Wall_Normal_01", TextureContent.Normal)]
        [TestCase("T_Wall_N", TextureContent.Normal)]
        [TestCase("brick-nor-gl-4K", TextureContent.Normal)]
        [TestCase("WoodPlanksNormalGL", TextureContent.Normal)]
        [TestCase("rock_roughness", TextureContent.Data)]
        [TestCase("T_Metal_Metallic", TextureContent.Data)]
        [TestCase("rock_ao_2k", TextureContent.Data)]
        [TestCase("rock_ambient_occlusion", TextureContent.Data)]
        [TestCase("tank_ORM", TextureContent.Data)]
        [TestCase("terrain_height", TextureContent.Data)]
        [TestCase("wall_arm_1k", TextureContent.Data)]
        [TestCase("T_Metal_BaseColor", TextureContent.Color)]
        [TestCase("normal_guy_albedo", TextureContent.Color)]
        [TestCase("rough_seas_painting", TextureContent.Color)]
        [TestCase("robot_arm_diffuse_2k", TextureContent.Color)]
        [TestCase("hero", TextureContent.Color)]
        [TestCase("tile_012", TextureContent.Color)]
        [TestCase("", TextureContent.Color)]
        public void TheNameSaysWhatIsInside(string name, TextureContent expected) =>
            Assert.AreEqual(expected, StudioTextureNames.Read(name));
    }
}
