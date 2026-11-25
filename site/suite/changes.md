# Review

Review shows what a code change does to the robot, read straight from the code, so you can review agent-written (or anyone's) code by behavior instead of by diff. It is the tab Mayhem opens on.

![The Review page](/img/suite/changes.jpg)

## Branches to review

In the desktop app, click **Choose robot code folder** and pick the robot repository (later, change it in the '…' menu). Review opens on the first branch waiting. The list on the left is the review queue, read from git:

- **To review**: every branch that isn't in `main` yet and was touched in the last three weeks. Each shows its newest commit, who made it, its risk, and whether a sim proof was run on it. Click one to review it: Mayhem compares the branch with the commit where it left `main`, so `main`'s own later commits don't show up as its changes. The **Review** tab counts these.
- **Edits on this computer**: shown when your working copy has uncommitted edits.
- **Merged and older** (click to open): branches `main` already has, whether merged, rebased or squashed, with how far each has got (in main, on the robot, in a log); then stale branches, and ones you put away with the eye button. A branch you set aside comes back when it gets a new commit.

Mayhem looks for new commits when its window comes to the front; the arrows button looks now.

## Compare any two versions

Choose **Compare other versions** in the '…' menu to set **Before** and **After** by hand:

- **This computer (not committed)**: your working copy, with how many files are edited.
- **Last commit** on the current branch.
- Any branch, branch on GitHub, tag or recent commit.

With no branch waiting and nothing edited on this computer, Review starts on `main` → the last commit of your branch: what the branch changes against the known-good version. Your choice is kept while the app is open.

**Reload** in the '…' menu re-reads the code. **Open review file**, in the same menu, opens a file made by:

```sh
node scripts/mayhem.mjs review <robot repo> [before] [after] --json > review.json
```

The chip at the top gives the overall risk. Red means a safety change.

## Summary

**Summary** is the first of the tabs. At the top:

- **Where it is.** For a branch: its commits, whether it is in `main`, whether the robot runs it (as of the last **Check robot**), and the newest log recorded on it. All four are read from git, the robot and the logs.
- **Pull request.** When the branch has one on GitHub: its checks and a **Merge…** button.
- **Sim proof line.** The run recorded on exactly this commit: how many scenarios, which failed or behave differently, who ran it and when. It is written by whatever ran the simulation (an agent's `run_scenarios`, or this app), not typed in. With none recorded, **Run in sim** runs it and keeps the result on the commit. A run made against a different version says so.

## Changed areas

Below that is a card per changed area, safety changes first; click one to open its tab. Only what changed is shown: an area with no changes has no tab, and a tab lists only the machines, autos, devices, values and controls that changed. Everything else is under Robot and Autos. A state machine also shows up when its graph is the same but the sim proof saw it act differently.

| Tab or card | What it shows |
| --- | --- |
| **Hardware** | A top-view map and a table of CAN IDs and motor configuration, with changes marked; the Summary card has before/after rows. |
| **Controls** | Each driver input and what it does, before and after. Team rule: the same inputs must give the same outcomes, so any change here is called out. Comes from machines that list `operator` inputs in `tools/mayhem/machines.json`. |
| **Values** | Changed constants: limits, gains, ratios. Safety kinds are marked red. |
| **State machines** | Added, removed and changed states and transitions. |
| **Autos** | Before/after planned paths, colored by speed, with drive time and distance differences. These are ideal driving with actions skipped; the sim proof runs the real robot code and physics, so it drives and times differently. |
| **Generated robot code** | Whether the generated header matches the project. |
| **Other code** | Any other file that ends up on the robot (logic in `.cpp` files, vendored libraries, deploy files). Mayhem only compares these and names the files that changed. Such a change is never reported as "no behavior changes"; the sim proof is how you check it. A team scenario that was removed, or that checks less than before, is called out the same way. |
| **Sim proof** | Runs the robot code in simulation, before and after. See below. |

The commits between the two versions are at the bottom.

### Editing values and hardware

On **Edits on this computer** (or with **After** set to **This computer**), click the pencil on a changed device field to change it again. To edit anything else, use [Robot → Values](/suite/robot#values). Only that literal in the C++ source changes, and the edit shows up here as a change.

## Sim proof

**Run in sim** builds both versions and runs every auto, presses every driver button, and runs your team scenarios from `tools/mayhem/scenarios.json`. The first run takes about a minute per version; repeats are cached.

Results are grouped into **Autos**, **Buttons** and **Team scenarios**, each marked pass, fail or different. Open one to replay it:

- **Field** or **3D** view (3D uses the team's CAD robot), **Side by side** or **Overlay**.
- Button results show lanes: shaded where the button is down, gray when idle.
- **Record clip** makes a video you can download. It's kept only while the replay is open.

A team scenario looks like this; [Sim proof scenarios](/robot-code/scenarios) lists every step and expectation:

```json
{
  "scenarios": [
    {
      "name": "Hold A shoots",
      "steps": ["teleop", "wait 0.5", "hold A 2"],
      "expect": ["Shooter mode is SHOOTING by 1.5 s"]
    }
  ]
}
```

If the sim proof says the generated code is out of date, run `tools/mayhem/export.sh` in the robot repo.
