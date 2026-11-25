# Introduction

Mayhem is one desktop app for a robot's software. You build pose-based autos, watch state machines run, analyze match logs, see what code is on the robot, and review what a code change actually does before it goes on the robot, whether a coding agent or a teammate wrote it.

![Mayhem](/img/suite/overview.jpg)

## How the pieces fit

Mayhem works on the robot code repository you already have. It doesn't replace your code; it reads it and adds a few files next to it.

| Piece | Where it lives | What it does |
| --- | --- | --- |
| **The desktop app** | Your laptop | Every tab in this guide. |
| **`robot.mayhem.json`** | Root of the robot repo | The project: robot limits, autonomous routines and state machines. The app edits it; agents can too. |
| **`tools/mayhem/`** | Robot repo | Driver-control machines, sim proof scenarios and the robot explainer. See [the tools/mayhem folder](/reference/repo-files). |
| **The C++ library** | Robot code (`MayhemCpp` vendordep) | Runs the exported routines and state machines on the robot. See [Robot code](/robot-code/setup). |
| **`MayhemProject.h`** | Robot code, generated | Your routines and machines as C++, exported from the project. |
| **Agents (optional)** | Your laptop | Coding agents change the code on a branch; you review each branch in Review. See [Agents](/agents/). |

## Choose your path

| You want to | Start here |
| --- | --- |
| Install the app | [Installation](/guide/installation) |
| Build and preview an auto | [Your first auto](/guide/quick-start) |
| See how a team uses it week to week | [A week with Mayhem](/guide/workflow) |
| Find your way around the app | [The app at a glance](/suite/overview) |
| Get autos and state machines running on the robot | [Set up a robot repo](/robot-code/setup) |
| Review a robot code change | [Review](/suite/changes) |
| Work with coding agents | [Connect an agent](/agents/) |
| Work on Mayhem itself | [Building and contributing](/reference/building) |

## The tabs

- **[Review](/suite/changes):** the branches waiting for review, and what each one does to controls, state machines, values, hardware and autos, with a before/after sim proof.
- **[Autos](/suite/autonomous):** place goals, add actions and conditions, preview the path or the full routine.
- **[Robot](/suite/robot):** [state machine](/suite/state-machines) graphs (in simulation, live over NT4, or replayed from a log), every value in the code, a clickable map of how the robot works, and the robot code in simulation.
- **[Logs](/suite/logs):** findings, power, signals and pose replay for every recording.

[Settings](/suite/projects#settings) has the project, connection, drive limits, log collection and agents.

::: warning What the preview doesn't prove
The auto preview is kinematic. It doesn't run your custom robot code, model traction or avoid obstacles, and the pose controller still has to be tuned on the real robot. See the [implementation status](https://github.com/ryanabraham1/Mayhem/blob/main/docs/SUITE_STATUS.md) for what's been verified.
:::
