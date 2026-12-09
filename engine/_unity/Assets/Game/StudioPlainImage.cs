// A marker for the playthrough bridge's ui listing: the Image (or RawImage) on this GameObject is a plain colour block on
// purpose, so a missing sprite here is not a missing picture. Without it, an Image with no sprite reports "missing".
using UnityEngine;

namespace Studio.Game
{
    [DisallowMultipleComponent]
    public sealed class StudioPlainImage : MonoBehaviour
    {
    }
}
