# Mayhem suite user guide

The rebuilt app combines pose-based autonomous editing, state-machine inspection, and log analysis. It opens to **Review**; the top bar switches between Review, Autos, Robot, Logs and Settings. Settings holds the project, drive limits, connection, log collection and agent setup.

This guide describes the development suite in this checkout. See [suite status](SUITE_STATUS.md) for verification history and release gaps.

## Start and manage projects

Run the browser suite from the repository root:

```sh
cd app
pnpm install
pnpm dev
```

Open `http://localhost:5173`. Pose editing, preview, state simulation and imported-log analysis do not require Python or a robot. See [building](BUILDING.md) for desktop setup.

Open **Settings → Project** to create, rename, duplicate, open, or switch saved projects. Each project contains its robot limits, routines, typed inputs and state-machine manifests. Local copies are saved on this computer; use **Project → Export project** for a portable JSON backup.

Suite files use the `mayhem-suite` version 1 JSON format, conventionally `name.mayhem.json`.

In the desktop app, **Settings → Agents → Save project file** creates a live file link in your robot repository. External edits reload with revision checks; app edits save back. If a conflict banner appears, export your current work before reopening and reconciling the linked file. Browser downloads are snapshots, without live file linking. **Settings → Export recovery snapshot** retrieves a recovery copy when available.

## Author an autonomous routine

1. Open **Settings → Drive limits** and enter the robot dimensions, drive limits and controller gains. Define the typed inputs that your guards will use. Coordinates use the blue-alliance origin; project values use meters, radians and seconds, while heading controls display degrees.
2. Open **Autos**. Choose or create one in the list on the left. Drag its starting robot and heading handle, or edit the starting pose in the inspector.
3. Choose **Pose** (`W`), **Any heading** (`T`) or **Pass through** (`G`) above the field, then click the field. **Select** (`V` or Escape) goes back to selecting and dragging goals. A pose constrains heading, Any heading does not, and Pass through advances through a goal without settling to a stop. **Draw path** (`D`) adds a freehand route.
4. Select a step to edit its name, position, heading, max speed, and whether it stops or hands off; **More settings** has heading policy, arrival tolerances, settle time and limits. Shift-drag a heading knob to snap to 15°. **More settings** is also where you set callback IDs, concurrent actions, transition conditions, branches, timeouts and failure behavior. A step's watchdog fails the routine when it runs out; on an action or custom step, **Done when time runs out** turns it into a fixed window instead (for example, aim and shoot for 3.5 s, then continue). Callback IDs must be implemented by your robot code.
5. Drag steps in the strip above playback to reorder them, click the error or warning badge to see problems, and preview the result. Undo/redo uses Command/Ctrl+Z and Shift+Command/Ctrl+Z; Delete removes the selected step.

Standard pose and translation chains use the ideal kinematic preview engine. Match the starting pose, every translation/rotation target, handoff modes/radii, and velocity/acceleration limits when comparing with bline.run. The preview does not use PID gains, perform obstacle avoidance, or execute your robot's custom code. The exported robot follower uses measured-pose feedback and still requires tuning.

## Tune constraints

Open **Whole path limits** from the '…' menu. The **Map** shows each segment’s speed and
handoff radius side by side. **Generate** uses the constraint generator to
solve speed caps and corner radii together, running in a worker so editing stays
responsive. Hatched blocks are Auto; solid blocks are Manual. The final handoff
block says Stop because the endpoint finishes by tolerance.

Click a block to select that segment on the field. Switch to **Manual** to pin a
speed or radius; Generate preserves these pins. Switch back to **Auto** to let
the generator manage it. Clear generated constraints removes only automatic
outputs. When poses or limits change, the map says **Path changed** until you
generate again. A best-effort result says **Review limits**; an unsolvable run
asks you to adjust manual values rather than claiming success.

**Path limits** edits velocity, acceleration, turn speed/acceleration and default
handoff radius for this routine, inherited from **Settings → Drive limits**. **Range** applies just the
values you change to a From/Through step range. A segment’s limits apply while
driving toward its target. Per-segment manual limits override generated and path
limits. Generated speed caps cannot raise a newly lowered path speed limit.

Selecting a pose shows X, Y, heading, **Max speed here**, **Stop here** and the handoff radius where
applicable. **More settings** holds its other motion limits, heading policies, markers, arrival
tolerances, callbacks and watchdogs. Transition conditions are under **Continue when**.

## Preview the path and routine

Playback under the steps has play/pause (Space), reset, a time scrubber, and **Inputs & events**, where you pick the preview mode:

| Mode | What it checks |
| --- | --- |
| **Path** (default) | Drives the pose sequence on the first branch, skipping actions and sensor conditions. Use it to inspect the whole route. |
| **With actions** | Checks arrival, simulated callback results, transition conditions and watchdogs. Set typed inputs and callback statuses there. |

Playback interpolates fixed 20 ms simulation samples at the display refresh rate; exported frames retain the fixed simulation steps. Mayhem-specific point-at/motion heading policies and explicit conditional open-ended handoffs use the measured-pose controller preview.

If With actions waits at an action or condition, the status explains what is blocking it. **Freeze drivetrain** exercises watchdog failure. **Export trace JSON** records the preview mode, inputs, action statuses, events and frames. Preview is bounded to 600 seconds or 1,000 execution events; a successful preview still needs robot integration and tuning.

## Inspect state machines

Open **Robot → State machines** and pick a machine. Its '…' menu has **Replay a log**, **Import machine** and **Example manifest**. To see an auto as a graph, use **Show as state machine** in the '…' menu on Autos. Use the data-source selector to simulate, watch live values, or replay a recording. In simulation, changing typed inputs steps the machine through its transitions; inspect a node to see its guards and outgoing transitions. Global “from any state” transitions appear as chips to keep the graph readable.

Live inspection uses read-only NT4 subscriptions; set them up under **Settings → Connection**. Manifests must map to the signals your robot publishes. For recorded replay, use **Replay a log**. See [robot logging](ROBOT_LOGGING.md) for the signal contract.

## Import and analyze logs

In **Logs**, import a `.wpilog` recording, then select it in the library. Originals persist locally in IndexedDB. The report is one page: a verdict, a finding timeline, a graph, then the findings and current draws. The graph switch has:

| Graph | Use |
| --- | --- |
| **Power** | Inspect voltage, brownouts, current and energy. Estimates are labeled in the report. |
| **Any signal** | Search channels and plot recorded values at the shared playback cursor. |
| **Field** | Replay recognized pose data at the same cursor. |

**What went wrong** lists the findings; click one to move the cursor there. **Biggest current draws** ranks the top five, expandable to all. **Signal mapping** and **Coverage and limits** are collapsed at the bottom.

Export the original or the analysis report from the recording's '…' menu. In the desktop app, the **AdvantageScope** button opens the selected original in an installed viewer; set its application path under **Settings → Connection** if automatic detection fails.

Imports support WPILOG 1.0 scalars, numeric/boolean/string arrays and structs, read from the schemas the log carries (AdvantageKit and custom structs included; common WPILib types keep their `/x`, `/y`, `/heading` names). Unknown types and missing diagnostic coverage are reported. Files open up to 512 MB. Above two million decoded samples, runs of repeated values collapse to their first and last sample, which changes nothing you can see; if that isn't enough, high-rate signals are thinned keeping each stretch's lowest and highest values. Battery voltage, total current and loop timing are never thinned, and **Coverage and limits** names the signals that were. Agent tools (CLI/MCP) read up to ten million samples before thinning. Uploads to the team website are gzipped (about a third of the size), so logs up to 512 MB fit its 250 MB storage limit. Findings depend on available signals and should be checked against their evidence; real match diagnostic accuracy remains unvalidated.

## Connect and collect recordings

Under **Settings → Connection**, enter your team number or an address override and click **Connect** for live NT4 observations. Live viewing does not command the robot. Direct connections are intended for desktop or localhost; hosted HTTPS pages can be restricted from connecting to a local robot.

Desktop **Settings → Log collection** supports **Robot over Ethernet** (SFTP) or **Folder (simulation, USB)**. Configure the source, list files, and download selected recordings, or enable automatic collection. Polling runs every 15 seconds while Mayhem is open and waits for files to stop growing. Connection, collection and upload services continue when you switch pages. The app does not need to remain on Logs.

For **Team upload**, on the same page, enter the team website and a device upload token obtained from its Logs → Connect Mayhem flow. Enable automatic upload to queue imported/collected logs; failed uploads retry with backoff. Choose **Remember the token on this computer** to resume after restarting, or **Pause uploads** to suspend the queue. See [team log setup](TEAM_LOGS.md) for deployment and token details. Physical roboRIO collection and Windows/Linux viewer behavior still need validation.

## Hand off to robot code or an agent

**Settings → Agents** contains a copyable project brief, CLI/MCP setup, the live file link, C++ export and the raw project document. Review the field and graph after agent edits, then validate and preview the routine before using it on hardware.

- [Suite agent guide](SUITE_AGENTS.md): revision-safe editing, CLI commands and MCP tools.
- [C++ integration](../lib-cpp/README.md): pose controller, executor, callbacks and optional WPILib adapters. Exporting a header does not deploy or register callbacks on the robot.
- [Example robot](../examples/suite/example-robot/README.md): a made-up robot with three autos and an arm-and-claw state machine to explore.

The new controller still needs physical robot testing. Native collection, updater installation and cross-platform packages need their own checks; browser preview alone does not establish release readiness.
