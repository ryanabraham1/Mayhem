# Third-party notices

## BLine-Lib

Mayhem's path follower (`app/src/suite/core/runtime.ts` and `lib-cpp/include/mayhem/pose_controller.hpp`) is ported from BLine-Lib (https://github.com/edanliahovetsky/BLine-Lib): `FollowPath`, `RotationProgress` and `ChassisRateLimiter`.

```
BSD 3-Clause License

Copyright (c) 2025, Edan Liahovetsky
Copyright (c) 2025, Rebel Robotics (FRC 2638)

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

---

### Attributions

This project incorporates limited portions of code from the following open-source projects:

- **WPILib**  
  © 2009–2024 FIRST and other WPILib contributors.  
  Licensed under the BSD 3-Clause License.  
  Source: <https://github.com/wpilibsuite/allwpilib>

- **PathPlanner**  
  Includes a copy of the `FlippingUtil` class.  
  © mjansen4857 / PathPlanner contributors.  
  Licensed under the MIT License.  
  Source: <https://github.com/mjansen4857/pathplanner>
```

## BLine-Web

Mayhem's path preview and automatic constraint generation
(`app/src/suite/core/pathing/`) and the freehand draw tool's stroke
simplification (`app/src/suite/core/sketch.ts`, from BLine-Web's
`src/core/pathProfile/curveProfile.ts`) are derived from BLine-Web 1.0.0, commit
`1e440b419dc33499e447fbca4ddc2fea69497b71`
(https://github.com/edanliahovetsky/BLine-Web), and modified. BLine-Web is
under the same BSD 3-Clause license and copyright holders as BLine-Lib; the
full text is reproduced above.

## AdvantageScope

Mayhem Studio's 2D field and controller images (`app/src/studio/assets/*.webp`)
come from AdvantageScope and its AdvantageScopeAssets releases by Littleton
Robotics (FRC 6328 "Mechanical Advantage"), resized and re-encoded as WebP. The
current seasons' 3D field models ship with the desktop app and the web Studio:
`scripts/fetch-field-models.mjs` downloads them from the same releases at build
time into `app/public/ascope/` (gzipped, with the licence in
`ascope/LICENSE.txt`). Other fields and robot models are downloaded at run time
and are not shipped. Studio's readers for Driver Station (`.dslog`, `.dsevents`),
CSV and RLOG files follow AdvantageScope's readers so both show the same
values, and `app/src/studio/core/phoenixEnums.ts` (Phoenix 6 enum names) is
copied from AdvantageScope. AdvantageScope is under the BSD 3-Clause license, Copyright (c)
2021-2026 Littleton Robotics. Which file came from where, and the full license
text, are in `app/public/licenses/AdvantageScope-Assets.txt`.

## log-formula (@team581/log-formula)

Studio's computed entries (`app/src/studio/core/computed.ts`) parse, check and
evaluate formulas with `@team581/log-formula`
(https://github.com/jonahsnider/doglog/tree/main/packages/log-formula), the
language DogLog writes formulas in. It is an npm dependency, used unchanged.

```
MIT License

Copyright (c) 2026 Jonah Snider

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## REV revlog-converter

`app/src/studio/core/revlog.ts` and `app/src/studio/core/revlogDbc.ts` are a
port of REV Robotics' `@rev-robotics/revlog-converter` 2.0.0 and a reduced copy
of its CAN definitions, under the BSD 3-Clause license; the copyright notice
and license text are reproduced at the top of `revlogDbc.ts`.

## CTRE owlet

Mayhem does not ship CTRE's owlet. To open `.hoot` logs, the desktop app
downloads it from CTRE (https://redist.ctr-electronics.com) after the user
accepts CTRE's license
(https://raw.githubusercontent.com/CrossTheRoadElec/Phoenix-Releases/refs/heads/master/CTRE_LICENSE.txt).
