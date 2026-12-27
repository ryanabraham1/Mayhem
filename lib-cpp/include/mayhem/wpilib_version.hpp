#pragma once
// Which WPILib this is compiled against: MAYHEM_WPILIB_2027 is 1 on WPILib 2027+ (SystemCore) and
// 0 on 2026 (roboRIO). 2027 moved every header (<frc/...h> to <wpi/...hpp>) and namespace, so the
// adapter headers name WPILib types through the aliases in mayhem::wpilib and the same source
// builds on both. Each adapter adds the aliases for the libraries it needs; this header has no
// dependencies. Core headers do not include it.
#if __has_include(<wpi/util/array.hpp>)
#define MAYHEM_WPILIB_2027 1
#else
#define MAYHEM_WPILIB_2027 0
#endif
