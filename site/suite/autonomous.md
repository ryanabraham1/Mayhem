# Autos

Build an auto by placing goals on the field, attach actions and conditions, then preview it.

![The Autos tab](/img/suite/autonomous.jpg)

The badge next to the auto's name shows its run time against the auto period (such as **12.4 of 15 s**), or **Doesn't finish**. If there are problems, an error or warning badge follows; click it to see them. **Export C++** appears there when routines changed since the last export.

Set the robot's size and limits in [Settings → Drive limits](/suite/robot#specs-limits) first; every routine is planned with them. Field coordinates use the blue-alliance origin.

## Routines

The list on the left shows every auto with its path and time; click one to open it. Right-click one to open, rename, duplicate or delete it, or use **+** to create one. The selected auto's steps are a strip above playback:

- **Starting pose.** Drag the robot and its heading handle on the field, or right-click → **Edit starting pose**. **Use robot default start** clears it.
- **Steps.** Drag to reorder, or right-click for **Edit details**, **Duplicate**, **Add pose goal after**, **Add action after**, **Add custom C++ after**, **Move earlier / later / to the start** and **Delete step**. **Add action** at the end of the strip adds one after the selected step.

## Placing goals

Pick a tool above the field, or use its key:

| Tool | Key | Places |
| --- | --- | --- |
| **Select** | `V` / `Esc` | Nothing: click to select, drag to move. Double-click the field to add a pose. |
| **Pose** | `W` | A goal with a fixed heading. The robot settles there. |
| **Any heading** | `T` | A goal the robot reaches at whatever heading. |
| **Pass through** | `G` | A point the robot drives through without stopping. |
| **Draw** | `D` | Drag a route freehand; it becomes a few pass-through points and a final pose after the selected step. Hold Shift on release to keep the heading. |

Drag a goal's knob to turn it; Shift-drag snaps to 15°. Right-click a goal to turn, duplicate or delete it. When goals are stacked, click the stack to spread them out.

For routines with several legs, **Show legs** in the '…' menu puts a strip above the field. Click a leg to focus it; the path is colored by speed.

## The inspector

The right panel edits the selected step. Hide it with its close button and bring it back with **Show inspector**.

### Selected step

| Section | What's there |
| --- | --- |
| **Target** | X, Y, heading and **Max speed here**. |
| **At this point** | **Stop here**, or the handoff radius for pass-through points. |
| **More settings** | The other speed, acceleration and turn limits, step type, heading policy, arrival tolerances, settle time, markers, watchdog timeouts, failure behavior and concurrent callbacks. |
| **Continue when** | Transition conditions and branches. |

Action and custom steps show their callback ID and timing settings directly.

A watchdog fails the routine when it runs out. On an action or custom step, **Done when time runs out** makes it a fixed window instead (for example, aim and shoot for 3.5 s, then continue). Callback IDs must be implemented in your robot code.

### Whole path

**Whole path limits** in the '…' menu: how fast this path moves and turns. Three views:

- **Map.** Each segment's speed cap and handoff radius. Hatched blocks are **Auto**, solid blocks **Manual**; the last block says Stop. **Generate** solves speed caps and corner radii together (in the background, so you can keep editing). Click a block to select that segment, switch it to Manual to pin a value; Generate keeps pins. When poses or limits change the map says **Path changed** until you generate again. **Review limits** means a best-effort result; an unsolvable run asks you to change a manual value.
- **Path limits.** Max speed, acceleration, turn speed and turn acceleration, and the default handoff radius for this routine. They default to the robot's [drive limits](/suite/robot#specs-limits).
- **Range.** Apply only the values you change to a From/Through range of steps.

Per-segment manual limits beat generated and path limits. Generated caps never raise a path limit you lowered.

## Preview

Press play (or Space). Playback under the steps has reset, a scrubber with event markers, and **Inputs & events**, where you pick the preview mode:

| Mode | What it checks |
| --- | --- |
| **Path** | Drives every pose on the first branch. Actions finish instantly and sensor conditions are skipped. |
| **With actions** | Runs actions and waits on inputs like the robot will: arrival, callback results, transition conditions and watchdogs. |

In the **With actions** mode, the same panel sets simulated inputs and callback results. It also has the event list (click one to jump there) and shows what the routine is waiting on. **Freeze drivetrain** keeps the robot still so you can watch a watchdog fail. **Export trace JSON** saves the mode, inputs, events and frames.

The preview is kinematic: it doesn't use PID gains, avoid obstacles or run your custom code. Point-at and motion heading policies and open-ended conditional handoffs use the measured-pose controller preview. Previews stop at 600 s or 1,000 events.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `V` / `Esc`, `W`, `T`, `G`, `D` | Select, Pose, Any heading, Pass through, Draw |
| Double-click | Add a pose |
| Right-click | Goal menu: turn, duplicate, delete |
| Shift + drag knob | Snap heading to 15° |
| Delete | Remove the selected step |
| ⌘/Ctrl Z, ⇧⌘/Ctrl Z | Undo, redo |
| `,` `.` | Previous / next goal |
| `[` `]` | Previous / next leg |
| Drag | Pan the field |
| Space | Play or pause |
| `?` | Show the shortcut list |

## Getting it on the robot

The robot runs routines with Mayhem's C++ library. Choose **Export C++** in the '…' menu, or generate it with `scripts/mayhem.mjs cpp`. Then bind your action and signal IDs in robot code and tune on the real robot; see [Running autos](/robot-code/autos). Exporting a header doesn't deploy anything.
