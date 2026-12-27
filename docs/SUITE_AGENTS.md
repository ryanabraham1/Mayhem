# Building robot code with Mayhem

Mayhem is a visual workspace and a set of optional tools. Robot code is the source of truth. You may use arbitrary C++, WPILib commands, custom controllers, dynamic targeting, strategy code, and state machines. The editor does not define the limits of an autonomous routine. Publish a machine description and observations when that helps a human review your work; do not rewrite a good robot architecture just to fit the graph.

## Default autonomous approach

Movement: the path follower is ported from BLine-Lib (BSD 3-Clause; see THIRD_PARTY_NOTICES.md) and wrapped in Mayhem's routines, branching and state machines. Pose steps joined by a single "Always" transition form one BLine path. Each intermediate point hands off only once the robot enters its handoff circle (default 0.45 m; set `projectedHandoff: true` on a goal to also hand off by segment progress, which cuts corners). Speed is P on remaining path distance clamped to max velocity, aimed at the active point, with cross-track correction; speeds are capped and their change limited by the accelerations. Heading blends between rotation targets by monotonic path progress; `markers` place rotation targets and event triggers on segments by progress t. A step marked `stop`, or with a conditional exit, ends the path. A step with a conditional exit and an explicit `handoffRadius` is a conditional pass-through ("go through the approach point if `superstructure.atGoal`, otherwise wait there"): while none of its exits is true the path ends at it, so the robot slows to its pose and waits like a stop step (also when it is reached through earlier pass-through points); once an exit is true the robot drives through and hands off at the radius, without a restart if it is still moving. The C++ runner and `simulate` behave the same. Defaults match BLine: 4.5 m/s, 12 m/s², 720°/s, 1500°/s², gains 5 / 3 / 2, end tolerances 0.03 m and 2°. Wide swings at corners mean the robot's max acceleration is low for its max speed: lower the step's max speed or add points. Not a time-parameterized trajectory solver.

- **Heading through pickups.** The robot's front is +x (its intake on most robots). Heading blends by path progress from the last rotation target to the next Fixed anchor or rotation marker; Free anchors are not targets, so a route of Free points ending in one Fixed heading rotates the whole way and can hit pieces sideways. On a step where the front must lead, set `goal.headingMode: "motion"`: the robot faces its direction of travel on that segment, is already facing it when the segment starts (the previous segment blends toward it, finishing at the handoff circle), and later segments blend on from the heading actually commanded, with no snap. `goal.headingOffset` (radians) is added to Motion and PointAt headings (`Math.PI`: drive backward through it). To hold a heading until progress t on a segment and only then rotate, put a rotation marker at t with the heading to hold (`{ kind: "rotation", t: 0.7, heading: <held> }`); the segment then blends from the marker to the anchor's heading. `simulate` returns `headingWarnings` for any event marker that fires with the front more than 45° off the direction of travel; preview playback shows the robot's heading on the field.
- **Speed caps ahead.** By default (BLine) a step's `maxVelocity` applies only after its handoff, so the robot reaches a slow step fast and brakes there. `constraints.anticipateSpeedCaps: true` (robot, routine, or step) instead limits speed to `sqrt(cap² + 2·maxAcceleration·d)`, where d is the distance to that step's handoff point, so it arrives at the cap. The editor previews such paths with the native follower. Generated constraints still assume the BLine behavior and may be conservative when this is on.
- **Stopping without overshoot.** The P law asks for more braking than a robot with a low limit (arm up, anti-tip) can give; it then overshoots the stop point and crawls back. `constraints.stopDeceleration` (m/s², robot, routine, or step; 0 = off) adds a braking profile for the end of a path: speed ≤ `sqrt(2·stopDeceleration·room)`, `room` being the remaining distance less `(stopLag + dt)`·speed (`constraints.stopLag`, seconds, is how long the drivetrain trails its command). Set it to what the robot can really brake at. When the limit depends on the mechanism's pose, robot code supplies it each tick: `runner.SetStopDeceleration([&](const mayhem::StopQuery& q) { return antiTip.MaxBrake(q.pose, q.end); })` (the lower of that and the step's value is used; a non-positive value leaves the step's setting). `simulate` and the preview use the project's value only. Editor: Robot page and the path's **More limits**.
- **Leaving a step early.** An exit with `interrupt: true` is checked every tick while its step runs, so the step ends as soon as its condition is true: `driveToPoint(...).raceWith(waitForCoralPickup())` is a pose step with `{ "condition": coralSeen, "interrupt": true }` to the next step and an ordinary `Always` exit for "arrived and nothing else was true". Exits are tried in list order; ordinary ones only once the pose is reached (or the action is done). It works on action and custom steps too. Not allowed with `Always`. The next pose step starts from the live pose and speed. An `interrupt` exit does not make a step "conditional": a pose step whose one ordinary exit is `Always` to another pose step still passes through (set `goal.stop` to stop on it). Path-only preview ignores early exits and drives each step to its end. Editor: the step's **Continue when** list, **Leave early when true**.
- **Conditional pass-through look-ahead.** While a conditional pass-through's exit is open, the step after it is known (its first true exit), so its pose, heading and speed cap are looked ahead to like any chained step's: with `anticipateSpeedCaps` the robot crosses the gate at that step's `maxVelocity`.
- **Event markers by distance.** An event marker with `distance` (meters) fires when the robot is that close to the step's goal (`{ "kind": "event", "t": 1, "key": "arm.up", "distance": 1.2 }`, "arm up 1.2 m before the end"), or to a field point with `at` (`"at": { "x": 4.2, "y": 1.1 }`, blue origin; `AllianceRoutine` moves it). `t` is then only where the editor draws it. Distance markers fire on their own; markers placed by `t` fire in list order.
- **Event markers that keep trying.** `"hold": true` on an event marker starts the bound action at the marker and ticks it every loop until it succeeds or the step exits (a `during` action started at the marker), for a request the mechanism may refuse for a moment. Bind it as `{begin, tick, end}`: `tick` returns Running until the request is taken; `end(cancelled)` is called with `true` when the step exited first. Without `hold` a marker only runs `begin`.
- **Robot-side speed limits.** When robot code slows a step in a way Mayhem cannot see (a keep-out around a game piece, a live anti-tip limit), put a short reason in the step's `robotSpeedLimit`. The preview and `simulate` still drive the step at the project's limits, and say so: the preview bar marks the step and shows the routine time as a lower bound, and `simulate_auto` lists it under `notModeled`.
- Coordinates are blue-origin meters, radians, seconds, and field-relative velocities. Explicitly convert any vendor API that expects robot-relative speeds. Apply alliance transformations once, consistently, including point-at targets.
- Final goals require translation and heading tolerance, measured low speed, and a settling interval. Intermediate goals can use a moving handoff radius. Translation goals may leave heading unconstrained.
- Advance actions on observed conditions: possession, mechanism readiness, action completion, or pose arrival. Timeouts are watchdog failures, never evidence that a movement or mechanism succeeded. The one exception is a deliberate fixed window on an action or custom step (aim and shoot for 3.5 s): set `onTimeout: "succeed"` on that step and its `timeout` becomes the window (editor: Advanced, **Done when time runs out**). Pose steps cannot use it.
- Use arbitrary action IDs and concurrent `during` actions for robot-owned work. Signal lookup is typed; missing or mismatched inputs fail closed, including under NOT. Transition order is priority order when several guards are true.
- Handle disabled mode, cancellation, actuator limits, lost sensors, and localization quality in robot code. A client disconnect does not stop robot code. Mayhem's live viewer only subscribes to NetworkTables and cannot issue robot commands.

## Shared project files

The public contract is `app/src/suite/core/model.ts`. The versioned JSON format is `mayhem-suite`, version 1. `extensions` is open and round-trips through the editor. Each routine can override the robot's default starting pose. Robot code owns the decision to reset odometry.

In the desktop app, open or save a linked project file. Local edits save with revision checks. The app watches the linked file: changes on disk (agents, generators, `git checkout`) appear within about a second, including temp-file-plus-rename writes and writes that keep the same revision, and the top bar says `Reloaded from disk · <time>`. The link is remembered per project, so a relaunch (or switching back to that project) reopens the file and picks up anything written meanwhile. A reload keeps the open page, the selected routine and step, the selected machine, state and edge, and the log replay position; a selection that no longer exists falls back to the routine's first step. A file that does not parse or validate (for example, half written) keeps the last good version on screen with an error banner, and recovers on the next good write. If the file changes while the app has edits it could not save, nothing is overwritten: a prompt offers **Load file version** (your copy is kept as a separate project), **Keep mine** (writes it over the file at the next revision) and **Show changes**. Use the same lock/revision protocol to prevent competing writes. The browser build cannot watch files; live reload needs the desktop app.

**Showing a project to the user.** To put a project file in front of the user, linked and live, run `node scripts/mayhem.mjs open <file>` (MCP: `open_in_app {"path": …}`). It validates the file, then hands it to the desktop app with `open -a Mayhem <file>`. A running app comes to the front and switches to that project instead of launching a second copy. The file becomes the linked, watched file (exactly like Agents → Open project file) and is remembered across relaunches. If the library already holds that project (same project `id`), that copy is reused and refreshed from the file. If that copy has edits the file lacks, the user gets the keep/load/show-changes prompt. `open -a Mayhem <file>` and the link `mayhem://open?path=<url-encoded absolute path>` work the same way without Node. This is macOS-only for now (desktop app 0.9.20 or later). Browser mode imports/exports snapshots and keeps its working copy locally. Click the project name in the top bar to create, rename, duplicate, or switch projects. Saved projects are local snapshots; selecting one preserves the outgoing working copy and detaches any file link. Use Open project file to reconnect to an agent-edited file. Each project has independent undo history and preview state; the recording library is shared across projects.

Release downloads include `Mayhem-suite-tools-<tag>.zip`. Extract the whole archive and run the
commands below from its root; no npm installation is needed. The same commands work in a source
checkout. Requires Node 24+ (the version used by CI, with TypeScript stripping and WebSocket support):

```sh
node scripts/mayhem.mjs example > robot.mayhem.json
node scripts/mayhem.mjs inspect robot.mayhem.json
node scripts/mayhem.mjs validate robot.mayhem.json
node scripts/mayhem.mjs simulate robot.mayhem.json '{"mode":"path"}'
node scripts/mayhem.mjs simulate robot.mayhem.json '{"signals":{"pieceDetected":true,"shooterReady":true,"shotComplete":true},"actions":{"intake.acquire":"succeeded","shooter.fire":"succeeded"}}'
node scripts/mayhem.mjs simulate robot.mayhem.json '{"freezeDrive":true}'
node scripts/mayhem.mjs cpp robot.mayhem.json --out src/main/include/MayhemProject.h
node scripts/mayhem.mjs cpp robot.mayhem.json --check src/main/include/MayhemProject.h
node scripts/mayhem.mjs machine apply robot.mayhem.json tools/mayhem/machines.json
node scripts/mayhem.mjs machine spec robot.mayhem.json ShooterMode
node scripts/mayhem.mjs route import-mtraj robot.mayhem.json tools/mayhem/routes.json --dry-run
node scripts/mayhem.mjs analyze run.wpilog
node scripts/mayhem.mjs review ../FRC_Offseason_2026 main WORKTREE
node scripts/mayhem.mjs live roborio-3256-frc.local '{"topics":["/Robot/BatteryVoltage"],"durationMs":1000}'
```

`save <file> '<JSON>'` takes `{ "project": <full project>, "expectedRevision": <current revision or null for a new file> }`. Saves are atomic and increment the revision. Re-read after a revision conflict. Do not delete another writer's lock during an active save.

Use Node 24 or later. The entry point installs a local import hook for the
the path-preview source, including TypeScript syntax that needs transformation.
No npm install or additional launcher flags are required. For portable tools,
keep the extracted archive's full directory tree (including `pathing` and
`scripts/suite-imports.mjs`); copying just `mayhem.mjs` is insufficient.

Routine `constraints` inherit from robot defaults. A node's `generatedConstraints`
contains automatic `maxVelocity` and/or `handoffRadius`; node `constraints` are
manual overrides. Generated speed caps can tighten but never raise the inherited
path speed limit. Positive `goal.handoffRadius` is an explicit manual radius.
The C++ exporter flattens these layers into the existing runtime fields. The
editor preview uses the ideal kinematics and joint constraint generator;
the C++ feedback controller is unchanged. Do not infer robot tracking accuracy
from a successful editor preview.

The same functions are available as MCP tools over newline-delimited JSON-RPC on stdio:

```json
{
  "mcpServers": {
    "mayhem": {
      "command": "node",
      "args": ["/absolute/path/to/Mayhem/scripts/mayhem.mjs", "mcp"]
    }
  }
}
```

Tools: `inspect_project`, `validate_project`, `save_project`, `simulate_auto`, `edit_auto`, `plot_auto`, `optimize_auto` (see "Autos: change, look, fix" and "Making autos fast"), `export_cpp`, `vendor_cpp`, `open_in_app`, `apply_machine_spec`, `machine_spec`, `import_mtraj_route` (see "Authoring machines and routines"), `behavior_diff` (see "Behavior review"), `run_scenarios`, `sim_start`, `sim_do`, `sim_stop` (see "Sim proof"), `list_changes` (see "How your changes get reviewed"), `log_diagnose`, `log_compare`, `log_states`, `analyze_log`, `inspect_live_robot`, and the log-investigation tools below. They do not deploy robot code. Use your normal robot project build/deploy tools.

## Autos: change, look, fix

Three tools make an auto something you can change in small steps and look at, and they tell you when the robot overshoots a stop and crawls back instead of you having to notice it.

- **`edit_auto`** (CLI: `node scripts/mayhem.mjs edit <file> '<JSON>'`) applies ops in order to one routine (`routine`, default the first), validates, and saves with a revision bump (and the generated header, as `save_project`); `dryRun` writes nothing, `plot: true` also draws the result. Ops:
  - `{"set": "<step>.<field…>", "value": v}`: `"score.constraints.stopDeceleration"`, `"score.goal.x"`, `"score.goal.markers"`; also `"routine.<field…>"`, `"robot.constraints.<field>"`, `"use:<use id>.args.<param>"` and `"group:<group id>.<field…>"` for step groups (a produced step is regenerated from its group, so it is refused as a target). `null` deletes. Array segments are an index or an element's `id`.
  - `{"move": "<step>", "x", "y", "heading"}`.
  - `{"insert": {<step>}, "after": "<step>"}` puts the new step into that step's exit (name the exit with `"exit"` when there are several); `"before": "<step>"` sends every way into that step through the new one.
  - `{"remove": "<step>"}`: its callers go where it went (a step with one exit).
  - `{"create": {"id", "name", "start": {x, y, heading}, "steps": [...], "finish": true}}`: a chain joined by `Always`. Pose shorthand `{"id", "x", "y", "heading", "stop"?, "markers"?, "headingMode"?, "constraints"?}` fills BLine tolerances (end 0.03 m / 2°, pass-through 0.1 m / 5°); pose steps pass through, and the last pose before a non-pose step (or the end) stops. Any other step is written in full (`{"id": "shoot", "kind": "action", "action": "shooter.fire", "timeout": 3}`).

  The result has `changes`, and for each routine touched `before`/`after` (status, time, motion issues), `timeChange`, and the problems `fixed` and `new`.
- **`plot_auto`** (CLI: `plot <file> '{"routine", "log", "out"}'`) writes a PNG and returns its path; read the image. Purple is the routine driven by the robot runner's controller on an ideal drive, faint purple the editor preview, orange the run in `log` (a `run_scenarios` auto log or a match log; the routine is found from the log's goal IDs, the pose channel automatically or from `pose`). Stop goals are drawn with their tolerance and numbered, problems are circled and numbered, each overshoot gets a zoomed inset (10 cm grid), and speed and distance-to-goal are charted over time for every run. `issues` lists the same problems as text.
- **Motion findings**, the same everywhere with the same ids: `simulate_auto` returns `motion` (`issues` and each stop step's timing, peak speed and closest approach); `log_diagnose` reports `auto-overshoot`, `auto-heading-overshoot` and `auto-slow-settle` from the runner's `Mayhem/Goals/<routine>/*` channels (pass `project` for step names, tolerances and the plot as `next`; CLI `--project`); `run_scenarios` adds `motion` to each auto result, with a `plot_auto` call in `next`. Each issue has a `fix` and `suggest`: `set` ops for `edit_auto` sized from what the robot did (for an overshoot, `stopDeceleration` from the braking it really managed, or `stopLag` when the profile is already within that).

**Why the editor preview can look clean when the robot overshoots.** The editor's path preview drives plain paths on the path simulator, which brakes on an ideal `sqrt(2·maxAcceleration·d)` profile. The robot's runner (and `follow()` in `simulate`) uses the P law on remaining distance, so it starts braking at `v / translationKp` from the stop; with a low `maxAcceleration` it cannot stop there, overshoots and crawls back. It is also slower: on one 2026 project the runner took 0.5–1 s longer per auto than the preview showed. So motion checks, `edit_auto` and `plot_auto` drive the routine with the runner's controller (`simulate_auto {"follower": "native"}` does it for the whole run). Drivetrain lag and traction are still not modeled; the physics sim is the proof.

Loop: `edit_auto` (or `create`) → `plot_auto` and read the image → fix what `motion.issues` names with its `suggest` → `run_scenarios` with the auto (`names: ["<routine name>"]`) → `plot_auto` with the auto's `logs.after` (or `log_diagnose` with `project`) → `log_compare` before/after. An overshoot fixed in the ideal run can remain in the physics sim when the drive lags its command; `stopLag` is for that.

## Making autos fast

Hand-placed routes tend to be slow: too many pass-through points, corners the robot has to swing around, small handoff circles, a point placed against the hub, a stop the P law overshoots. **`optimize_auto`** (CLI: `node scripts/mayhem.mjs optimize <file> '{"routine", "lock", "plot", "apply"}'`) fixes that without leaving the BLine model: the result is still pose goals with handoff circles, never a trajectory.

It turns only the knobs a person would turn, and drives every candidate with the robot runner's own follower (native, path mode, about 5 ms a run):

- **motion**: the `suggest` fixes of the motion findings (overshoot, creeping in) and, on stop steps without one, a `stopDeceleration` braking profile of at most 0.9 × the robot's `maxAcceleration`.
- **route**: a chain of removable pass-through points (or a straight line) that runs into an obstacle or is slower than it needs to be is replaced by the shortest way around the field's obstacles (a visibility graph over their corners pushed out by the robot's half diagonal plus `clearance`), as pass-through points with a free heading, so they are not rotation targets. A pass-through point placed against an obstacle is pushed clear or removed, and a segment that still clips one gets a point around it. A detour is taken only when it is worth it: 20 s per m·s of footprint inside an obstacle.
- **prune**: pass-through points the route does not need.
- **move**: pass-through points shifted (pattern search, at most `maxMove`, default 1 m, from where they were) to cut the corners they make.
- **handoff**: each pass-through point's handoff radius (0.15–1.25 m), written as a manual `constraints.handoffRadius` (or `goal.handoffRadius` when that is already set).

Never touched: stop steps' poses, action steps, steps with event markers on their segments (pickups fire by progress along them) or `during` actions, rotation markers or a speed cap (not removed), step-group steps, conditional pass-throughs, and every step in `lock`. A change is kept only when the routine still finishes, the robot's footprint (a rectangle at its heading, plus `clearance`, default 0.05 m) is no deeper into an obstacle or past a wall, motion warnings and heading warnings do not grow, and every event still fires.

The result has `before` and `after` (time, driven distance, pass-through count, warnings, `clearance` with what was hit, how deep and on the way to which step), `timeSaved`, `ops` (`edit_auto` ops that reproduce it exactly), `changes` (each with its phase, reason and time change), `suggestions` (faster changes it will not make because they change what the auto does: driving through a stop that is followed only by more driving, removing a speed cap) and `fixed` (steps it left alone and why). Nothing is written unless `apply: true`; `plot: true` draws the optimized routine with the old route faint. Stop goals that touch an obstacle themselves (scoring against the hub) stay in `after.clearance`: routing cannot change them.

Loop: build the auto (`edit_auto` `create`) → `optimize_auto` with `plot: true`, read the image → `lock` any point that is there for a reason Mayhem cannot see (a lane, a defender, a bump the robot must not cross), run it again → `apply: true` → `run_scenarios`. The follower runs on an ideal drive; the physics sim is the proof.

## Step groups: repeated cycles without a generator script

A routine made of the same few steps several times (approach, pick up, drive in, arm, score) is written once as a **step group** and used several times with different arguments.

```json
"groups": [{
  "id": "cycle", "name": "Cycle",
  "params": [{ "name": "pickup" }, { "name": "score" }, { "name": "level", "default": "superstructure.prepL3" }, { "name": "next" }],
  "nodes": [
    { "id": "pickup", "name": "Pickup", "kind": "pose", "timeout": 6, "goal": "$pickup", "during": ["superstructure.markPickup"] },
    { "id": "arm", "name": "Arm", "kind": "action", "timeout": 3, "action": "$level" },
    { "id": "score", "name": "Score", "kind": "pose", "timeout": 6, "goal": "$score" }
  ],
  "transitions": [
    { "id": "got", "from": "pickup", "to": "arm", "condition": { "kind": "signal", "key": "superstructure.coralSeen", "op": "eq", "value": true }, "interrupt": true },
    { "id": "up", "from": "arm", "to": "score", "condition": { "kind": "always" } },
    { "id": "scored", "from": "score", "to": "$next", "condition": { "kind": "always" } }
  ]
}],
"routines": [{
  "id": "abba", "name": "ABBA 4 Coral", "initial": "c1.pickup",
  "nodes": [{ "id": "done", "name": "Done", "kind": "finish", "timeout": 1 }],
  "transitions": [],
  "uses": [
    { "id": "c1", "group": "cycle", "name": "Cycle 1", "args": { "pickup": { "x": 1.2, "y": 5.8, "heading": 0, "…": "a whole goal" }, "score": { "…": "" }, "next": "c2.pickup" } },
    { "id": "c2", "group": "cycle", "name": "Cycle 2", "args": { "pickup": { "…": "" }, "score": { "…": "" }, "level": "superstructure.prepL4", "next": "done" } }
  ]
}]
```

- In a group's `nodes` and `transitions`, any JSON value that is the string `"$name"` of a declared parameter is replaced by the use's argument: a whole goal, one number, an action ID, a list entry, the ID of the step that follows. A parameter may have a `default`.
- A use produces the steps `<use id>.<step id>` (`c2.pickup`) and exits `<use id>.<exit id>`. An exit's `from`/`to` that names a step of the group means that use's own step; anything else (a `$parameter`, or a routine step such as `done`) is used as written. Other transitions of the routine, and `initial`, refer to produced steps by those IDs.
- The file keeps three things: `groups`, each routine's `uses`, and the produced steps and exits in `nodes` / `transitions` (marked `fromGroup`), so validation, the preview, `simulate`, the C++ exporter, generated headers and older versions of the app all read ordinary steps. The group and the arguments are the source: write or edit those and leave the produced steps out or stale; they are regenerated whenever a project is loaded or saved through the tools (`validate` warns when the file's copy is out of date; a wrong argument is reported on the step it produces). State names in logs are the produced IDs.
- **In the app** a produced step shows its group in the step list, and the inspector says what an edit changes: a value that comes from a parameter (drag the pose, change the level) changes that use's argument; anything else changes the group, and so every use. Right-click a produced step to add another use (a copy of that one's arguments), detach a use into ordinary steps, or remove it. Creating a group and choosing its parameters is done with the tool below or in the JSON; the app does not have that dialog yet.
- **Tool.** `create_step_group` (`node scripts/mayhem.mjs tool create_step_group '<JSON>'`) turns existing steps into a group, kept as its first use: `{ "path": …, "routine": "abba", "group": { "id": "cycle", "name": "Cycle", "steps": ["pickup", "arm", "score"], "params": { "pickup": "pickup.goal", "score": "score.goal", "level": "arm.action", "next": "exit:scored.to" } } }`. Each `params` entry is a path inside a step (`<step id>.<field>…`) or an exit (`exit:<transition id>.to`); the value there becomes the parameter and that use's argument. `{ "path": …, "routine": "abba", "use": { "group": "cycle", "like": "cycle1", "args": { … } } }` adds another use. Both take `dryRun` and `expectedRevision`.

## Authoring machines and routines

Do not keep ad-hoc dict builders in the robot repo for machines or routines. Write a compact spec and apply it; the tools validate it, write the project atomically with a revision bump, and the desktop app reloads it.

### Machine specs

`node scripts/mayhem.mjs machine apply <project> <spec.json | - | JSON> [--dry-run] [--expect-revision N]` (MCP `apply_machine_spec {path, spec, expectedRevision?, dryRun?}`) turns each spec into a `mayhem-machine` manifest and replaces the machine with the same `id` in `extensions.machines`, in place, or appends it. The spec is one machine, a list, or `{"machines": [...]}`. `machine spec <project> <id>` (MCP `machine_spec`) prints an existing machine as a spec, so you can edit it and apply it back. A dry run returns the manifests and writes nothing; a failed apply writes nothing.

```json
{
  "id": "IntakeMode",
  "name": "Intake mode",
  "description": "What the intake is doing.",
  "initial": "STOWED",
  "source": "src/main/cpp/subsystems/Superstructure.cpp",
  "inputChannel": "/RealOutputs/Mayhem/States/Superstructure/inputs/{key}",
  "stateChannel": "/RealOutputs/Superstructure/IntakeMode",
  "inputs": {
    "operator": {
      "intakePressed": { "name": "X pressed (intake on / off)", "event": true },
      "jitterHeld": "Y held (jitter)"
    },
    "internal": {
      "enabled": "Robot enabled",
      "stopAll": { "name": "Stop everything", "event": true },
      "deploy": { "name": "Intake mode wants the slide out", "derivedFrom": ["intakePressed", "jitterHeld"] }
    },
    "sensor": { "distance": { "name": "Shot distance", "type": "number", "unit": "m", "initial": 0 } }
  },
  "states": {
    "STOWED": "Stowed",
    "INTAKING": { "name": "Intaking", "description": "Slide out, rollers in." },
    "JITTERING": "Jittering"
  },
  "transitions": [
    "* -> STOWED: !enabled || stopAll  # Disabled or stop all",
    "STOWED -> INTAKING: enabled && intakePressed  # X",
    "INTAKING -> STOWED: intakePressed  # X",
    "INTAKING -> JITTERING: jitterHeld && distance < 2.5",
    { "from": "JITTERING", "to": "INTAKING", "when": "!jitterHeld", "name": "Y released", "description": "Back to intaking." },
    "* except STOWED -> JITTERING: stateTime > 10"
  ]
}
```

- **Header fields**: `id` (required); `name` (default `id`); `description`; `initial` (default the first state); `selection: "priority"`; `stateChannel`; `source` (code reference for every state); `inputChannel` (each input's `channel`; `{machine}` and `{key}` are replaced).
- **`inputs`**: category (`operator`, `sensor`, `internal`, `timer`, `auto`) → key → a display name, or `{name, type, initial, unit, event, channel, derivedFrom}`. Types default to boolean (initial `false`; numbers `0`, strings `""`). `event: true` marks a one-shot input. `derivedFrom` entries are same-machine keys or `"<Machine>::<key>"` for another machine's input. Inputs appear in the manifest (and the generated `Inputs` struct) in the order written. `stateTime` is declared for you when a condition uses it.
- **`states`**: ID → display name or `{name, description, source}`, in declaration order (or a list of IDs / `{id, ...}` objects).
- **`transitions`**, in priority order: `"FROM -> TO: condition  # name"`, `"* -> TO: ..."` (from any state), `"* except A, B -> TO: ..."`, or `{id, from, to, when, name, description, except}` when a state ID contains spaces or you want a description. IDs default to `<from>-to-<to>` (`any-to-<to>` for `*`; repeats get `-2`).
- **Conditions**: input keys; `&&`/`and`, `||`/`or`, `!`/`not`, parentheses; comparisons `==`, `!=`, `>`, `<`, `>=`, `<=` with `true`/`false`, numbers or quoted strings; `always`. A bare boolean input means `== true` and `!input` means `== false`; `!=`, `>=`, `<=` are stored as `not` of `==`, `<`, `>`. An undeclared input, a type mismatch, or an unknown state is an error naming the machine, the transition and the reason. Inputs that no transition reads are reported as warnings.

### Routes from solved `.mtraj` passes

`node scripts/mayhem.mjs route import-mtraj <project> <spec.json | - | JSON> [--dry-run] [--expect-revision N]` (MCP `import_mtraj_route`) builds or rebuilds routines from solved classic-planner passes. Each pass becomes pose steps at its original waypoints plus the fewest extra points that keep the driven line within `pathTolerance` m and the heading within `headingTolerance` degrees of the solve (Douglas-Peucker between waypoints), merged when closer than `minDt` s. Each step gets the solved position and heading (fixed heading, profiled), and a speed cap equal to the fastest solved speed on its segment × `speedScale`, clamped to [`minSpeed`, `maxSpeed`] (default: the robot's max velocity); the last step of a pass stops, with `finalSpeed`. Pass-through steps hand off at `cornerRadius`. Solved events listed in `events` become event markers at their position on the segment; others are reported and skipped. `.mtraj` paths are relative to the project file. A dry run returns the routines and writes nothing.

```json
{
  "events": { "intake": "superstructure.intake" },
  "endEvents": ["superstructure.stow"],
  "options": { "pathTolerance": 0.15, "headingTolerance": 10, "minDt": 0.15, "finalSpeed": 3 },
  "constraints": { "translationKp": 4.5 },
  "routines": [
    {
      "routine": "depot-sweep",
      "name": "Depot Trench Sweep",
      "finish": { "id": "done" },
      "passes": [
        {
          "mtraj": "tools/mayhem/solved/DepotTrenchSweepBumpPt1.mtraj",
          "after": [{ "id": "align-shoot-0", "name": "Aim and shoot", "kind": "custom",
                      "action": "drivetrain.alignAndShoot", "timeout": 3.5, "onTimeout": "succeed" }]
        }
      ]
    }
  ]
}
```

- Top-level `events`, `endEvents`, `options` and `constraints` are defaults for every routine in `routines` (a single routine spec works too). `endEvents` fire at the end of each pass (t = 1 on its last step).
- `options` (defaults): `pathTolerance` 0.15, `headingTolerance` 10, `minDt` 0.15, `speedScale` 1, `minSpeed` 0.8, `maxSpeed` robot max, `finalSpeed` 3, `cornerRadius` 0.3, `pointTolerance` 0.12, `pointHeadingTolerance` 0.2 rad, `finalTolerance` 0.15, `finalHeadingTolerance` 0.08 rad, `settleTime` 0.04, `stepTimeout` 5.
- `after` steps are appended after their pass (IDs default to `<routine>-pass<n>-after<k>`). Every step continues to the next with an Always transition, then a finish step (`finish: false` to leave it out; `{id, name}` to name it). Step IDs are `<routine>-pass<n>-p<k>`. The routine's start pose is the first pass's first sample, and an existing routine keeps its other fields.
- With the 3256 robot's solved passes this reproduces `rebuild_routes.py` exactly for passes it did not hand-edit. Hand-placed passes and per-point heading overrides are ordinary edits afterwards (in the app or with `save_project`).

## Generated C++ for robot code

**Stable downloads.** Every release `vX.Y.Z` (from v0.9.13) carries, at
`https://github.com/ryanabraham1/Mayhem/releases/download/vX.Y.Z/<file>`:

| File | Contents |
| --- | --- |
| `Mayhem-suite-tools-vX.Y.Z.zip` | Node CLI/MCP (`Mayhem-suite-tools-vX.Y.Z/scripts/mayhem.mjs`), the C++ headers it vendors, docs, examples. Node 24+, no npm install. |
| `Mayhem-cpp-vX.Y.Z.zip` | Header-only C++ library with CMake files and tests. |
| `Mayhem-suite-SHA256SUMS.txt` | SHA-256 of both archives. |
| `MayhemCpp.json`, `MayhemCpp-2027.json`, `MayhemCpp-maven.zip` | The C++ vendordep (WPILib 2026, 2027) and its maven repo, for offline installs. |

The hosted vendordep is `https://ryanabraham1.github.io/Mayhem/MayhemCpp.json` (WPILib 2027: `MayhemCpp-2027.json`; maven at
`https://ryanabraham1.github.io/Mayhem/maven/`, artifact `mayhemlib:MayhemCpp-cpp:<C++ version>`).
Pin the tools to a release in robot CI rather than cloning the repo:

```sh
MAYHEM=v0.9.13
curl -fsSLO "https://github.com/ryanabraham1/Mayhem/releases/download/$MAYHEM/Mayhem-suite-tools-$MAYHEM.zip"
curl -fsSLO "https://github.com/ryanabraham1/Mayhem/releases/download/$MAYHEM/Mayhem-suite-SHA256SUMS.txt"
grep " Mayhem-suite-tools-$MAYHEM.zip\$" Mayhem-suite-SHA256SUMS.txt | shasum -a 256 -c -   # sha256sum -c on Linux
unzip -q "Mayhem-suite-tools-$MAYHEM.zip"
node "Mayhem-suite-tools-$MAYHEM/scripts/mayhem.mjs" cpp robot.mayhem.json --check src/main/include/MayhemProject.h
```

`releases/latest/download/...` is not stable for these because the file names contain the tag;
always pin. Releases built locally while GitHub Actions is unavailable are macOS-only for the
desktop app, but still attach these files.


Use the official exporter; do not maintain a second one in the robot repo. `cpp <project> --out <header>` writes a C++17 header (and leaves an up-to-date file untouched); `cpp <project> --check <header>` exits 1 with a regenerate command when the header is stale, so put it in CI or a Gradle task. Output depends only on project content (not `revision` or key order) and a successful run writes nothing to stderr. The header (`namespace mayhem_generated`) contains:

- every routine: `routine_<i>::routine`, `::name` (chooser label), `::startPose`, `::signalKeys` (the inputs its guards read), `::preview` (its path as the editor's path-only playback drives it, a pose about every 0.1 m from the start pose, blue origin), and the `routines` array of `mayhem::RoutineInfo{name, routine, startPose, preview}` (`mayhem::FindRoutine(routines, nameOrId)`);
- `autonomous::manifest`: one `Autonomous` mayhem-machine manifest for the live viewer and log replay. States are the union of routine nodes; transition IDs are `"<routine id>/<transition id>"` (`mayhem::QualifiedTransitionId`), unique across routines. `AutoRunner::Attach` reports with exactly these IDs;
- every `extensions.machines` graph as a `mayhem::MachineView` (`machine_<i>::machine`, alias `<MachineId>::machine` when the ID is a C++ identifier, and the `machines` array), each with its manifest embedded (`manifest.Text()` for `Describe`);
- `fieldLength` / `fieldWidth` for alliance transforms.

In robot code (details and signatures in `lib-cpp/README.md`):

- Mechanism graphs: use the typed machine `mayhem_generated::<Machine>::Machine` (below): set its `In()` fields, `Settle()` once per loop, and test `Is(State::X)` / `Current()`. The string API (`mayhem::StateMachine(machine, signalCallback)`, `Tick(dt)`, `State()`) still works. Guards are typed and fail closed; declaration order is priority; `stateTime` is built in. Do not emulate a machine with an AutoRunner routine of fake custom nodes.
- Autos: `mayhem::AllianceRoutine(routines[i], fieldLength, fieldWidth)` then `Apply(FieldTransform::Flip)` for red (covers goal poses, PointAt aim points, rotation markers, the start pose and `Preview()`). Do not flip nodes by hand. To draw the selected auto while disabled, use `mayhem::PreviewPath(routines[i], transform, fieldLength, fieldWidth)` (or `AllianceRoutine::Preview()`): it is the path the follower is previewed to drive, not straight lines between steps.
- Robot actions: bind each action, custom step and path-event ID on the runner instead of string if-chains in `RobotHooks` (below), and fail at startup when `Unbound()` is not empty.
- Driving to a live-pose goal: `mayhem::PoseDriver` (`pose_driver.hpp`, framework-free): `Start(now)` once, then `Update(now)` each loop returns `Running`/`Reached`/`Failed`; `Cancel()` stops it. It wraps `PoseController` with a watchdog and writes one zero velocity when it ends. Command-based robots can use `mayhem::DriveToPose` (`wpilib.hpp`, needs wpilibNewCommands), which is the same driver as a command. Log observation without the command framework: `mayhem::WpiLogObserver` from `wpilib_log.hpp` (needs only `wpi/DataLog.h`). A robot without wpilibNewCommands must not include `wpilib.hpp`; every other header compiles without frc2.
- Install the headers with the MayhemCpp vendordep (`https://ryanabraham1.github.io/Mayhem/MayhemCpp.json`, or `MayhemCpp-2027.json` for WPILib 2027) or `node scripts/mayhem.mjs vendor <robot dir>` (copies every header in `lib-cpp/include/mayhem` and writes a SHA-256 snapshot; `--check` for CI). Headers are only compiled when included, so vendoring `wpilib.hpp` into a command-free robot is harmless. Do not hand-copy headers or keep your own hash file.
- `AutoRunner` clamps a loop overrun (`dt > RunnerOptions::maxDt`, default 0.1 s) instead of failing the routine; watchdogs use real time. Read goal errors from `LastResult()` / `ActiveGoal()` instead of recomputing them, or `Attach(observer, autonomous::manifest, clock)` to emit Enter/Guard/Transition/GoalProgress.

### Typed machines, events and settling (C++ library 0.7.0)

For every `extensions.machines` graph, `cpp` also emits a typed API in the machine's namespace: `enum class State` (one value per state, in declaration order), `struct Inputs` (one field per declared input with its manifest type and initial value: `bool`, `double` or `std::string`; `stateTime` is built in), guards that read the struct directly, and `using Machine = mayhem::TypedMachine<Def>`. A misspelled input or state is a compile error, not a guard that silently fails closed. Input keys and state IDs become C++ names by replacing other characters with `_` (`intake.requested` → `intake_requested`); a name that does not start with a letter gets a `k` prefix, a keyword gets a trailing `_`, and the field comment shows the original key.

```cpp
mayhem_generated::ShooterMode::Machine shooter;                    // member; not copyable
using Shooter = mayhem_generated::ShooterMode::State;
shooter.Attach(observer, [] { return frc::Timer::GetFPGATimestamp().value(); },
               mayhem::InputLogging::On);                          // startup: clock + input logging

auto& in = shooter.In();                                          // every loop
in.enabled = frc::DriverStation::IsEnabled();
in.shootHeld = controller.GetAButton();
in.stopAll = stopRequested;                                       // event: reset after this loop
shooter.Settle();                                                 // dt from the clock; or Settle(dt)
if (shooter.Is(Shooter::SHOOTING)) { ... }
switch (shooter.Current()) { case Shooter::OFF: ...; }
```

- **One-shot events.** Mark an input `"event": true` in the manifest (button presses, one-loop requests such as `intakePressed`, `autoIntake`, `stopAll`). It is visible to the first step of a loop only: a typed machine resets the field to its `initial` value after that step, and `StateMachine::Settle` reads it as `initial` on later steps. Inputs without the flag are levels.
- **Settle to a fixpoint.** `Settle(dt, maxSteps = 8)` steps until no transition fires, all in one loop; time advances on the first step only. It returns the transitions taken, and `Settled()` is false if it stopped at `maxSteps` (a cycle). A released inside the alliance zone goes SHOOTING → OFF → REV in one `Settle`, and an X press toggles INTAKING on once instead of on and off again. `Tick(dt)` is still exactly one step. The States page's simulate mode settles the same way, and shows event inputs as **press** buttons.
- **Clocked ticks.** After `SetClock(clock)`, or `Attach(observer, clock)` with a clock, `Tick()` and `Settle()` without a dt use the time since the previous clocked call (or since `SetClock`/`Reset`). Without a clock that dt is 0: guards run, `stateTime` does not advance.
- **Automatic input logging.** `Attach(observer, clock, mayhem::InputLogging::On)` registers every declared input with the observer and reports its value on the first step of every `Tick`/`Settle` (off by default). `WpiLogObserver` writes a typed WPILOG entry at the input's manifest `channel` (or `Mayhem/States/<machine>/inputs/<key>`), and `NtStateObserver` publishes `/Mayhem/States/<machine>/inputs/<key>`, which the live viewer and log replay read. A custom observer implements `RegisterInput(machine, input)` and `Input(machine, key, value, timestamp)` (new `StateObserver` virtuals with no-op defaults; `CombinedObserver` forwards them). Declare `stateTime` as an input to log it too.
- `Untyped()` returns the underlying `StateMachine` (`Signal(key)`, `View()`); `Machine::Name(State::X)` is the manifest ID for logs.

### Binding autonomous actions (C++ library 0.8.0)

```cpp
mayhem::AllianceRoutine routine(*mayhem::FindRoutine(gen::routines, "Depot Trench Sweep"), gen::fieldLength, gen::fieldWidth);
mayhem::AutoRunner runner(routine.View());       // no RobotHooks needed
runner.Bind("superstructure.intake", mayhem::Instant([&] { superstructure.StartIntaking(); }))
      .Bind("superstructure.stow", mayhem::Instant([&] { superstructure.StowIntake(); }))
      .Bind("drivetrain.alignAndShoot", {[&] { /* begin */ },
                                         [&] { /* tick: aim, request the shot */ return mayhem::ActionStatus::Running; },
                                         [&](bool cancelled) { /* end: stop shooting */ }})
      .BindSignal("superstructure.ready", [&] { return mayhem::SignalValue{superstructure.IsReadyToShoot()}; });
if (const auto report = runner.UnboundReport(); !report.empty()) throw std::runtime_error("Unbound auto IDs:\n" + report);
runner.SetClock([] { return frc::Timer::GetFPGATimestamp().value(); });   // or Attach(observer, manifest, clock)

// autonomousInit: routine.Apply(red ? Flip : None); reset odometry to routine.StartPose(); runner.Start(velocity);
// each loop:      drive(runner.Tick(pose, velocity));   // dt from the clock
```

- `Bind(id, {begin, tick, end})`: `begin` on entering the step, `tick` every loop until it returns Succeeded or Failed (an empty `tick` succeeds at once), `end(cancelled)` once on exit. `Instant(fn)` runs `fn` and succeeds. A path event marker with that ID runs `begin` when it fires; with `"hold": true` on the marker it is begun there and ticked until it succeeds or the step exits.
- `BindSignal(key, fn)` supplies a guard input.
- `Unbound()` / `UnboundReport()` list every action, `during` action, path event and guard signal of the routine with no binding (each once, with the first node using it). Check it at boot so a missing binding fails then, not mid-match. An unbound action fails its step.
- `RobotHooks` still works: `AutoRunner(routine, hooks)` sends everything that is not bound to the hooks, so you can migrate one ID at a time (bindings win). Guards receive your hooks object unless you bind signals.
- `Tick(pose, measured)` without a dt uses the clock; without a clock it fails the routine rather than stall. `Tick(pose, measured, dt)` is unchanged.
- A step with `onTimeout: "succeed"` (`AutoNode::onTimeout = TimeoutOutcome::Succeed`) ends as done when its `timeout` expires, so a fixed window such as the 3.5 s align-and-shoot is data in the project instead of a timer in `TickAction`. The action can still succeed sooner or fail. Simulation, validation and the editor treat it the same way.

## Behavior review

People on the team review what a change does to the robot, not the code. The desktop app's **Changes** page and the `behavior_diff` tool (CLI: `node scripts/mayhem.mjs review <robot repo> [before] [after] [--json]`) compare two revisions (`before` defaults to `HEAD`, `after` to the uncommitted working tree, `WORKTREE`; `base: "main"` instead of `before` compares `after` with the commit where it left main, which is what the app shows for a branch). Everything is read deterministically from the files, never from an agent's description:

- **Hardware and values** from `src/main/include/**/*.h`: `constexpr`/`const` constants at namespace or class scope and CTRE configuration chains (`.WithCurrentLimits(CurrentLimitsConfigs{}.WithStatorCurrentLimit(80_A))`), with units from literals (`80_A`, `4.3_tps`), unit types, `[unit]` in the doc comment or the name (`…Seconds`). Derived values are evaluated and report the input that changed them. A CAN ID constant (`kLeftMotorId`, `kMotorIds = {44, // top left …}`) names a device; a configuration applies to the devices its name matches (`RightMotorConfigs` → right motor, `MotorConfigs` → every motor of that subsystem; `auto c = RightMotorConfigs();` inherits). Values in a `sim` namespace or named `kSim…` are simulation-only and not reviewed.
- **State machines and driver controls** from `tools/mayhem/machines.json`: states, transitions (matched by from/to, including priority order) and inputs. Changes that involve an `operator` input are driver-control changes; the team rule is that the same driver inputs give the same outcomes.
- **Autos** from the root `*.mayhem.json`: step changes, and each routine driven in the path preview before and after.
- **Other code**: every other file that ends up on the robot (`src/main/**` except the build stamp, `vendordeps/*.json`, `build.gradle`) is compared by content. The review cannot say what a changed `.cpp` file, vendored library or deploy file does, so it lists the files ("Other code" on the Changes page, `otherCode` in the full report) and never reports such a change as empty. A constants header counts only when none of its values changed; the generated `MayhemProject.h` only when nothing it is generated from changed (it was edited by hand).
- **Sim proof scenarios** from `tools/mayhem/scenarios.json`: a scenario that was removed, or whose steps changed or that lost an expectation, is a finding. Adding scenarios or expectations is not.

Risk: **red** = a CAN ID, motor direction, brake/coast, current limit, travel limit, gear ratio or calibration offset changed, a device was added/removed, or two devices of the same type now share a CAN ID; **yellow** = controls, machines or other values changed, a changed auto no longer finishes, other robot code changed, or a sim proof scenario was removed or loosened; **green** = only auto paths changed and every changed path finishes; **none** = nothing that reaches the robot changed. Yellow from other code is expected for most real fixes: people judge it by the sim proof recorded on the commit. Run `behavior_diff` on your change before asking for review, and keep these shapes (named constants, one configuration function per motor group, transitions in machines.json) so the review can read your code. People can also edit a value from the page; that rewrites only that literal in the working tree, so expect such edits in `git status`.

## Sim proof

`run_scenarios` (CLI: `node scripts/mayhem.mjs sim <robot repo> [after] [--before <rev>] [--only button,auto,custom]`; the app: Changes → Sim proof) builds a revision with Mayhem's probe test (`app/src/suite/core/review/probe.cpp`, copied into a clean export of that revision, never committed) and runs each scenario through the robot's own `RobotHarness`, one process each, logging a WPILOG:

- every controller button tapped and held for 2 s from teleop (the button → outcome map),
- every routine in the root `*.mayhem.json` as a full-length auto (20 s for 2026 REBUILT, 15 s for 2025 REEFSCAPE, from the project's field) on the full field (`auto completes`, `no tip-over`),
- the team's `tools/mayhem/scenarios.json`.

`tools/mayhem/scenarios.json` is the regression gate; keep it passing and add a scenario for every behavior a driver relies on:

```json
{ "scenarios": [ {
  "name": "Outtaking blocks shooting (outside the zone)",
  "steps": ["teleop", "wait 0.3", "stick left 0 1", "wait 1.2", "stick left 0 0", "wait 0.5", "down LT", "wait 0.3", "down A", "wait 1", "up A", "up LT"],
  "expect": ["Shooter mode is OFF at 2.2 s", "Shooter mode never SHOOTING"]
} ] }
```

Steps:
- Modes and autos: `teleop` | `auto` | `disabled`, `select auto <name>`.
- Time: `wait <s>`, and `wait until <machine or NT topic> is|above|below <value> [within <s> s]` (default 10 s), e.g. `wait until Shooter mode is SHOOTING within 3 s` or `wait until /RealOutputs/Shooter/VelocityRPS above 50`. Prefer it to a fixed wait when the next input depends on the robot getting somewhere; a wait that never comes true fails the scenario.
- The driver's controller (port 0): `press <button>` (tap), `hold <button> <s>`, `down`/`up <button>`, `stick left|right <x> <y>` (forward +y), `trigger LT|RT <0..1>` (part-way). Prefix `operator` for the operator's controller (port 1), or `controller <port>` for another: `operator hold X 1`. Buttons: A B X Y LB RB LT RT Back Start LS RS Up Down Left Right.
- Driver Station and field: `match time <s>` (counts down while enabled, as the FMS does), `game data <text>`, `fms on|off`, `estop` / `estop off`, `station red|blue <1-3>`.
- Sensors: `set DIO <channel> true|false`, `set AI <channel> <volts>`, `set <SimDevice> <value> <v>` (a HAL SimDevice value; `sim_do {devices: true}` lists them with their direction, `>` an input to robot code). Phoenix 6 registers its limit switches this way (`set "CANDIO:Talon FX (v6)[19]/Fwd Limit" value true`); its other sensors (CANrange distance, encoder positions) come from the physics world and can't be forced.

Expectations: `<machine> is <STATE> by|at <t> s`, `<machine> reaches <STATE>`, `<machine> never <STATE>`, `value <log channel> is|above|below <v> [by|at <t> s]`, `value <log channel> never is|above|below <v>` (the channel by its exact name or its ending, e.g. `value Shooter/VelocityRPS above 50 by 2 s`), `robot within <r> m of <x>, <y> [by|at <t> s]` (blue-origin meters, the simulated true pose), `auto completes`, `no tip-over`, `no collisions`, `battery stays above <v> V` (machine and state by name or id; seconds from the scenario start). A machine state that flips back and forth (6+ changes 0.1 s apart) always fails.

Outcomes are compared on every machine's `Mayhem/States/<id>/state` log channel, the drive mode, the auto status and the simulated robot pose; a difference in what the robot does for the same inputs is reported. Builds and runs are cached per commit in `~/.mayhem/review-sim`. The project file, `machines.json` and the generated `MayhemProject.h` must agree: `behavior_diff` reports red when a source changed but the generated code did not, because the robot (and the sim) would still run the old behavior.

### Closed loop: code, simulate, read, fix

1. Change the robot code (regenerate `MayhemProject.h` with `tools/mayhem/export.sh` if you touched `robot.mayhem.json` or `machines.json`). Saves from the Mayhem app and from `save_project` (and `save`, `machine apply`, `route import-mtraj`) regenerate `src/main/include/commands/MayhemProject.h` next to the project themselves, byte for byte what `cpp --out` writes, when the robot's pinned Mayhem (`docs/mayhem/vendor-snapshot.json`) has the same C++ exporter (`scripts/exporter-compat.mjs` compares their output). Otherwise the header is left alone and the save says why (`header` in the `save_project` result, a notice in the app); edit the file any other way and you regenerate it yourself.
2. `run_scenarios` with `after: "WORKTREE"` and either `names` (a few existing scenarios) or inline `scenarios` for the behavior you are testing. The working tree rebuilds incrementally (~45 s); a run of a few scenarios takes seconds. Each failed or changed result carries a `timeline` (every machine's states, flickering collapsed) and its log path.
3. `log_diagnose` on that log (or on a log the person hands you): the failures, errors first, each with an `id`, evidence and a `next` call that shows it. Run `next`, read the code it points at, and fix the cause. For a state-machine problem, `log_states` on that log: each transition with the inputs at that moment; a flickering burst names both directions and the inputs that kept both guards true.
4. Run the same scenario on the fix and `log_compare {before, after}` the two logs: `fixed`, `new`, `persisting` (better/worse) and the metrics that moved. Keep going until the finding you set out to fix is in `fixed` and nothing is in `new`. Fix and repeat. Before handing off, add the scenario that reproduces the bug to `tools/mayhem/scenarios.json` so it stays fixed (it must be `red-green`, see below), commit, and run everything on the commit: `run_scenarios {base: "main", after: "HEAD"}` (CLI: `sim <repo> HEAD --base main`).

### Live sim: explore before you write the scenario

When you don't yet know what the robot does (a bug report you can't explain, a sensor-driven state no scenario reaches), drive the robot's simulation step by step instead of guessing a whole scenario: `sim_start {repo}` builds the working tree (or `rev`) with the probe and keeps the robot program running on stepped time with the physics world; `sim_do {session, steps: [...]}` runs scenario step lines and returns the robot's state after them (time, mode, match time, every machine's state, pose, battery and physics metrics, each `wait until` result); `read: ["Shooter/"]` adds the current values of matching NetworkTables topics, `topics: "/"` lists topic names, `devices: true` lists WPILib SimDevices. `sim_stop` ends it and returns the session's WPILOG (with a `log_diagnose` call in `next`). From a shell: `node scripts/mayhem.mjs sim-shell <repo> [rev] [--red] [--no-field]` reads one step (or `read <substring>…`, `topics <prefix>`, `devices`) per stdin line and prints the state as JSON after each.

A live session proves nothing to the person reviewing: once you know the behavior, write it as a scenario with the same step lines and run it with `run_scenarios` (red → green, below).

### Test first: red → green

A scenario that passes with or without your change proves nothing about the change. For a bug fix (or a new behavior), write the scenario before the fix, and let the sim judge it on both versions:

1. Write the scenario that shows the bug, and run it inline on the unfixed code: `run_scenarios {repo, before: "HEAD", scenarios: [{name, steps, expect}]}`. Its `tests` verdict is `still-failing` (it fails on both): good, it catches the bug. If it is `passes-on-base`, it doesn't: tighten the expectation (an earlier `by`, an `at`, a `never`) until it fails. Read its `timeline` to see what the robot really did.
2. Fix the code and run it again. Keep going until the verdict is `red-green` (fails before, passes now) and no scenario is `breaks` (passed before, fails now).
3. Add the scenario to `tools/mayhem/scenarios.json`, commit, and run everything: `run_scenarios {base: "main", after: "HEAD"}`. Every scenario the branch adds or changes is judged against `main` again, and the proof recorded on the commit says which ones reproduced the bug (`tests.reproduced`) and which only guard old behavior (`tests.passesOnBase`). The reviewer reads that line, e.g. "48 scenarios pass, 1 behaves differently; 1 new scenario fails before this change and passes with it". A refactor that should change nothing needs no new scenario ("no new scenario" with "same behavior" is the proof).

`testsNext` in the result says what to do about each verdict.

When a person corrects what the robot does ("B should still home while A is held"), the correction becomes a scenario that fails without your fix, not a note in a rules file: a scenario is checked on every change after yours, a note only when someone reads it.

### Coverage: states no scenario checks

A full run (no `names`/`groups`) also returns `coverage`: how many machine states (besides the initial state and the state a machine boots in) the runs reach, how many some scenario checks (`is X by|at`, `reaches X`), and the gaps, never-reached ones first:

- `unchecked`: a run reaches the state but no scenario expects it, so it can change without the proof noticing. `draft` is a scenario built from the run that reached it (its steps, and a deadline just after when it got there). It records what the robot does now: confirm with the person that this is intended before adding it, or it locks a bug in.
- `unreached`: no run gets there. `enteredBy` lists the transitions into it and the inputs their conditions read (with category: an `operator` input is a button to press; a `sensor` input the sim must produce). Write a scenario that drives those inputs, or say that the sim can't produce them.

Close the gaps on the machines your change touches before saying it is ready.

### Model check: every state, every input

`check_machines` (CLI: `node scripts/mayhem.mjs check <repo> [rev] [--base main] [--json]`, exit 1 on a problem) runs each state machine in `tools/mayhem/machines.json` from every state under every combination of the inputs its exits (and its neighbors' exits) read: booleans both ways, numbers either side of each threshold, strings each named value and one other. Each combination is one robot loop, as `mayhem::StateMachine::Settle`. It reports:

- `unreachable`: no inputs lead to the state from the initial state.
- `no-exit`: once there, nothing leaves it (fine for a final state, a trap otherwise).
- `never-fires`: an earlier transition in priority order is true whenever this one is; the text names it.
- `loops`: inputs under which one loop never settles, i.e. the state flickers. `inputs` is the smallest example (every other input at its `initial`).
- `unknown-input`: a condition reads a key the machine has no input for.

It is exact for the machine as written; it can't see the code that computes the inputs, so a finding may need inputs the robot never produces together. Up to 131k combinations per state it tries them all, past that a fixed random sample (`partial`). With `base`, only problems the change adds (`new`) count; `behavior_diff` and `verify_change` report those.

### The gate: verify_change

`verify_change {repo, base: "main", after: "HEAD", by}` (CLI: `verify <repo> [after] [--base main] [--by <name>] [--refactor]`, exit 1 unless ready) runs `behavior_diff`, the model check and the full sim proof (recorded on the commit) and judges them by fixed rules. Not ready when a scenario fails, a scenario this change adds is `breaks` or `still-failing`, the model check finds a new problem, a scenario was removed or loosened, or robot code or a machine changed and no new scenario is `red-green`. `--refactor` says nothing should behave differently: then any scenario that behaves differently fails it. Tuned values and auto paths don't need a new scenario; the reviewer sees them directly. `reasons` say what to fix, `warnings` what a person will see (behavior differences, safety changes, coverage gaps on the machines you touched). Run it on your committed branch before saying a change is ready.

### A proof belongs to a commit

People judge a change by the sim proof of that exact commit, and they are shown the recorded run, never a description of one. When `after` is a commit, `run_scenarios` writes a summary of the run onto it as a git note (`refs/notes/mayhem-proof`): who ran it (`by`), when, how many scenarios, the names that failed and the names that behave differently, the version it was compared with, and `partial` when `names`/`groups` left some out. The app does the same when a person runs the Sim proof tab on a commit. A run on uncommitted files is not recorded, and a new commit has no proof until one is run on it. Notes stay on this computer unless pushed (`git push origin refs/notes/mayhem-proof`). Do not describe proof results in words instead.

## How your changes get reviewed

People tell you what they want in your chat, and review what you did in the Mayhem app. There is no task queue: the unit of review is a branch.

1. Work on a branch, never on `main`, and commit. Ask the person in the chat when what they want is unclear; do not guess.
2. `behavior_diff {repo, base: "main", after: "HEAD"}` shows what the reviewer will be shown: values, controls, machines, autos, and every other code file you touched. Anything there you did not mean to change is a problem.
3. `run_scenarios {repo, base: "main", after: "HEAD", by: "<your name>"}` with no `names` or `groups`, so every button, every auto and every team scenario runs and the result is recorded on the commit. Every scenario you added for a fix must be `red-green` in `tests`; none may be `breaks`. A difference in a driver button's outcome that the person did not ask for is a regression: fix it, commit, and run it again.
4. Say the branch is ready. Never remove or loosen a scenario to make a run pass (the review reports that), never deploy, and never push to `main`.

In the app, **Changes** lists every branch that is not in main yet (`list_changes` returns the same list: each branch with `base`, the commit it left main at, how many commits it adds, and whether main already has it). Each one shows its risk, the proof recorded on its newest commit, and the comparison `base..sha`. A branch main already has, whether merged, rebased or squashed, moves to **Merged**, where the app follows it without you: on the robot once the build stamp read off the robot includes it, and in a log once a collected log says it ran that code (`/RealOutputs/Mayhem/Build`).

A person merges from there too: when the reviewed branch has a pull request on GitHub, its Summary shows the PR with its checks and a **Merge…** button (through the `gh` CLI and its sign-in). Merging is refused while checks fail or are running, the PR is a draft, conflicts, or GitHub has a newer commit than the one reviewed; the confirm step restates what goes into what, lists the review's safety findings and whether a sim proof is recorded on the head commit, and merges only that commit. Afterwards the app offers to pull `main` into the checkout; uncommitted edits are never discarded (git refuses, or they are set aside in a stash and put back, staying in the stash when `main` changed the same files). Agents never merge.

## What's on the robot

The robot repo's build writes `src/main/deploy/mayhem-build.json` (`sha`, `branch`, `dirty`, `builtAt`, `builtBy`, `computer`; git-ignored; `MAYHEM_BUILD_SHA`/`MAYHEM_BUILD_BRANCH` override git for clean exports), GradleRIO deploys it, and the robot logs it once at boot as `/RealOutputs/Mayhem/Build`. Every log therefore names its commit: use it as the `before` of a behavior_diff when investigating a match. Never deploy with uncommitted changes; the app flags such deploys because nobody can rebuild them. `main` is the known-good version: the app compares what the robot runs with `main`, and "Put main back on the robot" (people only) builds a clean export of `main` and runs GradleRIO `deploy`. Work on your own branches and open pull requests; never push to `main` yourself.

## Robot explainer

`tools/mayhem/explainer.json` (`{ "parts": { "<subsystem>": "<plain words>" } }`) holds the team's descriptions shown on Overview → How the robot works. People edit it in the app; when you add or reshape a subsystem, update its part description, and give new state machine states a `description` (shown with the part).

## Digging into logs

Start with `log_diagnose` (CLI: `node scripts/mayhem.mjs diagnose <log>`). It finds, without configuration:

- **Setpoint tracking.** Setpoints are paired with what they control by name: a setpoint leaf (`reqVelocity`, `goalPosition`, `…Setpoint`) with the same subsystem's measured channel of that quantity (sign-flipped followers allowed; pairs in different units are skipped), or two paths that differ in one segment (`ModuleTargets/0/speed` ↔ `ModuleStates/0/speed`, compared as magnitudes). For each constant hold while enabled it reports `tracking-unreachable` (pinned at the most it ever does while asked for more; a warning when that is the largest setpoint ever given, i.e. a max-speed constant above what the mechanism does), `tracking-never-reached`, `tracking-oscillates` (leaves the band 3+ times after reaching it), `tracking-slow` and `tracking-offset` (steady-state error). Indexed copies (swerve modules) are one finding. `context.tracking` lists the pairs checked and `context.unpairedSetpoints` the ones it could not check.
- **Flickering flags** (`flag-flicker`), with the channel or tracking error and the threshold that reproduces the flag (`true when < 5.23, 97% agreement`): the signal hovering at a threshold is the cause. **States switching back and forth** (`state-flicker`, any string state channel) and **Mayhem machines fighting themselves** (`machine-flicker`, with the inputs).
- `loop-overrun` (work time over 20 ms, or a period over 30 ms), `alert` (WPILib `Alerts/errors|warnings`), `console` errors, `current-limited` (stator current pinned at its peak for 0.5 s+: stalled or jammed), `pose-jump` (robot pose moving 0.4 m+ faster than 8 m/s), and power findings (summed motor current is `info` only, since in sim it overstates battery current).

Findings are grouped by `id` (kind plus channels, never times), so the same problem in another run has the same id, with `occurrences`, the first times (`at`), the match `phases` it happened in and a `metric` (larger is worse). Only enabled time counts. `context` gives the phases (`disabled`/`auto`/`teleop`/`test` from the DS channels), the selected auto, every state channel's sequence, Mayhem machines and subsystem commands. `ignore: ["<id substring>" | "<kind>"]` drops known sim artifacts. `log_compare {before, after}` (CLI: `compare <before> <after>`) diagnoses both and returns `verdict` (`improved`, `regressed` for a new or worse error, `mixed`, `unchanged`), `fixed`, `new`, `persisting`, moved `metrics` and differing state `sequences`.

`analyze_log` returns a compact power summary (add `channels`, `from`/`to` for per-channel stats, or `detail: "full"` for everything). To investigate further, use the exploration tools; all take a WPILOG path (parsed once and cached, a few at a time) and return small ranked results:

1. `log_anomalies` — scan every channel for outliers, big jumps, sampling dropouts, flatlined sensors, boolean flapping, and channels that stop or start logging. Each hit has a time.
2. `log_what_changed` — for a suspicious `time`, rank the channels that deviated most from their own normal within `window` seconds, with before/after values.
3. `log_table` — line up to 20 channels on one clock (`step` or `points`, max 500 rows) to compare them at the same instants; up to 8 channels also returns pairwise correlation.
4. `log_events` — merged chronological changes of state/boolean/string channels (state machines, modes, alerts); dashboard plumbing, guard flags and NetworkTables copies are skipped unless `all: true`.
6. `log_states` — each Mayhem state machine's transitions with the inputs at each one; flickering bursts collapsed and explained.
5. `list_log_channels` — find channel names; `filter` takes case-insensitive substrings, which also match derived `/x`, `/heading`, `/0/speed` pose and module channels. Arrays of more than 16 elements (Field2d paths, trajectories) are one `<parent>/*` row unless `expandArrays: true`; `log_anomalies` and `log_what_changed` skip their elements and dashboard plumbing unless named.

Typical loop: diagnose → run each finding's `next` → read the code → fix → compare. Without a finding to start from: anomalies → what changed at that time → table of the suspects → events for the state that was active. Findings are symptoms to verify, not proven causes. Struct arrays (swerve module states/positions, Pose3d lists) are decoded into per-element channels, capped at 32 elements.

## Driving Studio

With the app open, every Studio action is an app command: `node scripts/mayhem.mjs app commands studio` lists them, and `app do <command> '<args JSON>'` runs one (MCP: `app_commands`, `app_do`). For example `studio.status` (what is open and where the playhead is), `studio.connect` / `studio.disconnect` (live robot), `studio.dashboard` and `studio.series` (build views), `studio.seek` / `studio.zoom` / `studio.play`, `studio.values` / `studio.stats` / `studio.table` (read numbers), and `studio.capture` (a PNG of a pane or the window, saved to a file for you to read). `ui_snapshot` and `ui_act` reach anything else on screen. With several windows open, add `--app <index>` (`app status` lists them).

## State-machine visibility without architectural constraints

`examples/suite/intake.machine.json` demonstrates the `mayhem-machine` v1 format. It lists state IDs, typed inputs, transitions/conditions, optional code references, and optional existing channel names. Import it in State machines, store it under project `extensions.machines`, or publish its JSON at `/Mayhem/Schema/<machine>`.

Every transition (machine manifests and routines alike) can carry an optional `name` (short edge label, e.g. `"Hood clear"`) and `description` (why the edge exists). The graph shows `name` when present; otherwise the whole compact condition (`deploy ∧ ¬hoodClear`, `stateTime > 2.5`, `shotDemand ∨ ¬enabled`), wrapped. Only a condition longer than about 96 characters keeps just the terms that tell the state's edges apart (`… shoot ∧ jitter`). States are laid out in layers from the initial state, top to bottom. Every label is measured and placed on its own wire, clear of states and other labels, and edges that loop back get their own lanes. Hovering a state highlights its wires and dims the rest. In an autonomous routine's graph, each run of two or more pass-through poses (one unconditional exit, no event marker, `during` action, stop or settle) shows as one "Drive path" card with its point count, length, time span and a small trace. Click the card to show its points, and use "Collapse paths" to fold them again. Steps that do something (event markers such as intake on, stops, custom actions, branches) keep their own cards. A routine that is a single chain snakes across the view in rows. This is display only; the project's nodes are unchanged. Hover an edge or click its label for the full condition and description; the inspector lists a state's outgoing edges in priority order. Name your transitions: it is the cheapest way to make a large machine reviewable.

A machine transition can leave every state: `{"id": "toShoot", "from": "*", "to": "SHOOT", "except": ["HOME"], "condition": …}` is checked in every state except its target `SHOOT` and the optional `except` states, at its position in declaration order. A priority supervisor (each target reachable from every other state, the first true one winning) is one `"*"` transition per target in priority order, instead of one per source and target. Validation, the C++ exporter and `mayhem::StateMachine`, simulation and log replay all treat it this way, and observers report the real source state. Routines do not accept `"*"`. In the graph, a `"*"` transition, or a target that (almost) every state reaches on the same condition, shows as a "from any state" chip on its target and a row in a priority list above the graph. "Show all wires" draws the wires anyway, and the inspector still lists the selected state's exits in priority order.

For a supervisor that picks one state from the current requests, set `"selection": "priority"` on the machine. Then the rows (usually all `"from": "*"`) are checked from the top on every tick, and a `"*"` row is checked in its own target state too. The first true row picks the state; if that is the current state, the machine stays there (no re-entry: `stateTime` keeps counting, no lower row fires). End with an "otherwise" row whose condition is `{"kind": "always"}`. Each row then states only what it needs, with no negations of the rows above. Holding B keeps `HOME` even while A is also held, because the `home` row comes first:

```json
{"format": "mayhem-machine", "version": 1, "id": "Superstructure", "name": "Superstructure", "initial": "IDLE", "selection": "priority",
 "transitions": [
   {"id": "disabled",  "from": "*", "to": "IDLE",       "name": "Robot disabled",     "condition": {"kind": "signal", "key": "enabled", "op": "eq", "value": false}},
   {"id": "home",      "from": "*", "to": "HOME",       "name": "Home",               "condition": {"kind": "signal", "key": "home", "op": "eq", "value": true}},
   {"id": "shoot",     "from": "*", "to": "SHOOT",      "name": "Shoot",              "condition": {"kind": "signal", "key": "shoot", "op": "eq", "value": true}},
   {"id": "otherwise", "from": "*", "to": "IDLE",       "name": "Nothing requested",  "condition": {"kind": "always"}}
 ], "states": [...], "inputs": [...]}
```

`mayhem::StateMachine` (C++ library 0.5.0, `MachineView::prioritySelect`, emitted by `cpp`), simulation and replay follow the same rule. The State machines page draws a priority machine as a decision ladder instead of a graph. Each question is written with input names and "and" / "or" / "not" (e.g. "O Home requested (B)?"). A "yes" arrow points to the state it picks, a "no" arrow falls to the next question, and the current state and the deciding question are highlighted live, in replay and in simulation. Give inputs readable `name`s (with the button, e.g. "Home requested (B)"), because that is what people read. Both fields round-trip through the editor, `validate`, and the exported manifests.

Every input (machine `inputs[]` and project `signals[]`) can carry an optional `category`: `"operator"` (driver or controller request), `"sensor"` (measured: encoders, beam breaks, flywheel at speed, pose), `"internal"` (code-derived: latched intent, zone flags, demands from another machine; the default when missing), `"timer"` (`stateTime`, also the default for that key), or `"auto"` (requested by the autonomous routine). Graph conditions mark each input with its category as a colored letter badge (O operator, S sensor, I internal, T timer, A auto), with a legend; the inputs panel groups by category; and when the active state changes (simulate, live, or log replay) the view says why, e.g. `Ready → Jittering because O jitterDemand` (the inputs of the taken edge that changed; a `stateTime` deadline blames the timer). An internal flag can list its sources with `derivedFrom: ["shoot", "intake"]` (keys of other inputs of the same machine, or of `signals[]` for a project signal). A source in another machine of the same project is an object, `derivedFrom: [{ "machine": "Superstructure", "key": "jitter" }]`; a dotted string such as `"Superstructure.jitter"` is always a same-machine key, because keys may contain dots. The inputs panel shows such a source as `from Superstructure · jitter` with that input's category badge, its hover names the source input and the categories at the root of the chain (e.g. `driven by operator input`), and a multi-hop chain that ends in a different category says `driven by O operator`. Both fields are validated (`validate` checks that the machine and key exist; a single imported or live-published manifest checks only the shape, since it cannot see the other machines) and round-trip into exported manifests; the C++ runtime does not read them.

An input can also carry `"event": true`: a one-shot press or request that is true for one robot loop only (see "Typed machines, events and settling"). The defaults are `/Mayhem/States/<machine>/state` for state and the input's key for its channel. You can use custom `stateChannel` and per-input `channel` names. Supply actual inputs as well as the schema: a diagram cannot reconstruct unlogged decisions. Optional C++ observers publish state, transitions, guard results, and goal errors to NetworkTables or WPILOG. See `lib-cpp/README.md`.

Use the live view to inspect actual values. Use recording playback to review prior transitions and values at the same cursor. Local input controls are for exploring a manifest; they do not change the robot.

## Evidence and limits

The editor defaults to **Path only** playback: it follows the first outgoing edge in declared order, skips robot actions and sensor guards, and animates the reachable pose sequence. This is a geometric/control preview, not a successful autonomous execution claim. For branch or mechanism validation, select **Full routine with inputs**. Callback result selectors and typed sensor controls are visible beneath playback. A running callback blocks its action state; failure stops the routine; success is latched until the state exits. Concurrent callbacks can also fail the routine. Watchdogs still fail blocked states. Preview cycles stop at 600 seconds or 1000 execution events to bound trace memory.

The robot's runner does not brake on the editor's ideal profile (see "Autos: change, look, fix"): `simulate_auto`'s `motion`, `edit_auto` and `plot_auto` use the runner's controller, `follower: "native"` runs a whole simulation with it.

The CLI/MCP defaults to full routine behavior. Supply an `actions` map keyed by callback ID with `running`, `succeeded`, or `failed` values. Missing callbacks remain running. `mode: "path"` requests pose-only playback explicitly. Trace exports record the selected mode and action assumptions.

The built-in preview uses an ideal kinematic plant. It does not run arbitrary C++ actions, model traction/contact, or prove a route is clear. Supply simulation sensor values deliberately. The field warnings are conservative straight-segment checks against enabled field obstacles, not an avoidance controller.

Log analysis runs in a worker and reports recorded symptoms and missing coverage. Current rules include sustained voltage sag/high current, an actual brownout flag, explicit loop timing, fault/reset/timeout flags, disconnections, and rapid state changes. Power integration uses the common recorded voltage/current interval. Keep raw logs; do not infer a mechanical root cause from one threshold.

Before describing an auto as robot-ready, build the target robot code, test cancellation and missing inputs, verify coordinate/heading conventions, and drive the real robot under supervision. Report separately what was simulated, compiled, and physically tested.

## Robot logging references

See [ROBOT_LOGGING.md](ROBOT_LOGGING.md) for the current 2026 example, units, log folders and mapping behavior. It is an optional compatibility reference. Keep future seasons free to change channel names, mechanisms and code architecture; describe changes with mappings/manifests rather than forcing robot code into the app.
