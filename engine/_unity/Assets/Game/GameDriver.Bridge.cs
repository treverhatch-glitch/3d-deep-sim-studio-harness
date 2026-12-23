// The game's side of the playthrough bridge (StudioBridge.cs): its clock, its state for the dump (the kit's KitFill lists the
// entities and the figures), a save file per slot and red's named actions (the kit's KitAct).
// Saving itself is the game's (GameDriver.Save.cs): it is in the store build, and this bridge is not.
using Studio.Sim;
using UnityEngine;

namespace Studio.Game
{
    // Under Studio.Game the bare name "Sim" is the namespace Studio.Sim, not the class in it: the alias makes it the class.
    using Sim = global::Studio.Sim.Sim;

    public sealed partial class GameDriver : IStudioClock, IStudioStateSource, IStudioSaveHooks, IStudioActions
    {
        long IStudioClock.Tick => State.Tick;
        long IStudioClock.Seed => State.Seed;
        bool IStudioClock.Paused => State.Paused;

        void IStudioStateSource.Fill(StudioStateFrame frame)
        {
            KitFill(frame);
            frame.Milestones["won"] = State.Won;
        }

        string IStudioActions.Act(string action) => KitAct(action);

        string IStudioSaveHooks.Save(string slot, out string file) => SaveTo(slot, out file);
        string IStudioSaveHooks.Load(string slot) => LoadFrom(slot);
        string IStudioSaveHooks.LoadFile(string file) => LoadFromFile(file);
    }
}
