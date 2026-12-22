// A place an agent must (or may) reach, for the harness's walkable gate (docs/WORLD.md). A must goal that no spawn can
// reach fails the gate; one that is not a must only warns.
using UnityEngine;

namespace Studio.Game
{
    public sealed class StudioGoal : MonoBehaviour
    {
        [Tooltip("The walkable gate fails when no spawn can reach this goal.")]
        public bool must = true;
    }
}
