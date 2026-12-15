// Unity AssetPostprocessor: fixes texture import flags by file name so a data map is never colour-compressed.
// Copy into Assets/Editor/. The name suffixes (_Height, _Mask, ...) follow the studio's texture naming.
using UnityEditor;
using System.Text.RegularExpressions;

public class HatchfieldTexturePostprocessor : AssetPostprocessor
{
    // Linear data maps: heights, masks, roughness, occlusion, splat weights.
    static readonly Regex DataMap = new Regex(@"(_Height|_Mask|_Roughness|_AO|_Splat\w*)\.", RegexOptions.IgnoreCase);
    // Tangent-space normal maps.
    static readonly Regex NormalMap = new Regex(@"_Normal\.", RegexOptions.IgnoreCase);

    void OnPreprocessTexture()
    {
        var ti = (TextureImporter)assetImporter;

        if (NormalMap.IsMatch(assetPath))
        {
            // Normal map: typed NormalMap, stored linear.
            ti.textureType = TextureImporterType.NormalMap;
            ti.sRGBTexture = false;
            ti.mipmapEnabled = true;
        }
        else if (DataMap.IsMatch(assetPath))
        {
            // Data map: linear values, never colour-compressed, no sRGB curve; mipmaps off keeps values exact at the
            // source size (ground and landscape tests read them back).
            ti.sRGBTexture = false;
            ti.textureCompression = TextureImporterCompression.Uncompressed;
            ti.mipmapEnabled = false;
        }
        else
        {
            // Colour texture: sRGB on, mipmaps on, high-quality block compression (BC7 on desktop).
            ti.sRGBTexture = true;
            ti.mipmapEnabled = true;
            ti.textureCompression = TextureImporterCompression.CompressedHQ;
        }
    }
}
