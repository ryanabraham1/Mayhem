# The app at a glance

Mayhem opens to **Review**. The top bar switches between five tabs. Next to the logo is the project; the **Team** chip shows the robot connection and opens its settings. The **Review** tab shows a count when branches are waiting for you.

| Tab | What it's for |
| --- | --- |
| [Review](/suite/changes) | The branches waiting for review, and what each one does: driver controls, state machines, values, hardware, autos, and a sim proof. |
| [Autos](/suite/autonomous) | Place pose goals on the field, add actions and conditions, preview the routine. |
| [Robot](/suite/robot) | [State machines](/suite/state-machines) (simulated, live over NT4 or replayed from a log), every value in the code, how the robot works, the robot code in simulation, and what is on the robot now. |
| [Logs](/suite/logs) | Import and analyze `.wpilog` recordings: findings, power, signals and pose replay. |
| [Settings](/suite/projects#settings) | Project, drive limits, connection, log collection, agents, appearance and updates. |

Whatever reads robot code (Review, Robot → Values, Simulate and On the robot now) needs the **desktop app** and a **robot code folder**. Choose the folder once from any of them; the rest use the same one. If the folder has a `robot.mayhem.json`, choosing it also opens that project, linked to the file, so Autos and State machines show this robot.

## Desktop vs. browser

| | Desktop app | Browser (`pnpm dev`) |
| --- | --- | --- |
| Autos, preview, state simulation, log analysis | Yes | Yes |
| Live file link to a project in the robot repo | Yes | Download snapshots only |
| Review, Values, Simulate, On the robot now | Yes | Review opens saved review files |
| Log collection, AdvantageScope, deploy | Yes | No |

Install the desktop app from [Installation](/guide/installation).
