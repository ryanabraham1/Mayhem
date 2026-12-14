/** Units for numeric signals, as AdvantageScope reads and converts them (its src/shared/units.ts): the same
 * unit groups and factors, the same names (metadata "unit"/"units", struct field types, name suffixes such as
 * VelocityRadPerSec or position_meters), the same conversion and derived-unit rules for derivatives and
 * integrals. Pure functions; callers cache per log. */

export interface UnitConfig {
  value: number;
  names: string[];
  /** Short label shown on axes and after values. */
  symbol: string;
}

const per = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => `${x} per ${y}`));
const squared = (a: string[], b: string[]) => a.flatMap((x) => b.flatMap((y) => [`${x} per ${y} 2`, `${x} per ${y}2`, `${x} per ${y}²`, `${x} per ${y}^2`, `${x} per ${y} squared`, `${x} per ${y} per ${y}`]));
const SEC = ["sec", "second"];
const METER = ["meter", "meters", "metre", "metres"];
const INCH = ["inch", "inches", "in"];
const FOOT = ["foot", "feet", "ft"];
const RAD = ["radian", "radians", "rad", "rads"];
const DEG = ["degree", "degrees", "deg", "degs"];
const ROT = ["rotation", "rotations", "rot", "rots"];

export const UNIT_GROUPS: Record<string, Record<string, UnitConfig>> = {
  length: {
    meters: { value: 1, symbol: "m", names: ["m", ...METER] },
    inches: { value: 1 / 0.0254, symbol: "in", names: ["in", "inch", "inches"] },
    millimeters: { value: 1000, symbol: "mm", names: ["mm", "millimeter", "millimeters", "millimetre", "millimetres"] },
    centimeters: { value: 100, symbol: "cm", names: ["cm", "centimeter", "centimeters", "centimetre", "centimetres"] },
    kilometers: { value: 0.001, symbol: "km", names: ["km", "kilometer", "kilometers", "kilometre", "kilometres"] },
    feet: { value: 1 / (0.0254 * 12), symbol: "ft", names: ["ft", "foot", "feet"] },
    yards: { value: 1 / (0.0254 * 12 * 3), symbol: "yd", names: ["yd", "yard", "yards"] },
    miles: { value: 1 / (0.0254 * 12 * 3 * 1760), symbol: "mi", names: ["mi", "mile", "miles"] },
  },
  angle: {
    radians: { value: 1, symbol: "rad", names: ["rad", "rads", "radian", "radians"] },
    degrees: { value: 180 / Math.PI, symbol: "°", names: ["°", "deg", "degs", "degree", "degrees"] },
    rotations: { value: 1 / (Math.PI * 2), symbol: "rot", names: ["rot", "rots", "rotation", "rotations"] },
  },
  velocity: {
    metersPerSecond: { value: 1, symbol: "m/s", names: ["mps", ...per(METER, SEC), "m/s"] },
    inchesPerSecond: { value: 1 / 0.0254, symbol: "in/s", names: per(INCH, SEC) },
    feetPerSecond: { value: 1 / (0.0254 * 12), symbol: "ft/s", names: ["fps", "ftps", ...per(FOOT, SEC)] },
    milesPerHour: { value: 3600 / (0.0254 * 12 * 3 * 1760), symbol: "mph", names: ["mph", ...per(["mile", "miles", "mi"], ["hour"])] },
    kilometersPerHour: { value: 3600 / 1000, symbol: "km/h", names: ["kph", ...per(["kilometer", "kilometers", "ki", "kilometre", "kilometres"], ["hour"])] },
  },
  angularVelocity: {
    radiansPerSecond: { value: 1, symbol: "rad/s", names: [...per(RAD, SEC), "rad/s"] },
    degreesPerSecond: { value: 180 / Math.PI, symbol: "°/s", names: ["dps", ...per(DEG, SEC)] },
    rotationsPerSecond: { value: 1 / (Math.PI * 2), symbol: "rot/s", names: ["rps", ...per(ROT, SEC)] },
    rotationsPerMinute: { value: 60 / (Math.PI * 2), symbol: "rpm", names: ["rpm", ...per(ROT, ["min", "minute"])] },
  },
  acceleration: {
    metersPerSecondSquared: { value: 1, symbol: "m/s²", names: ["mps 2", "mps2", "mps²", "mps^2", ...squared(METER, SEC), "m/s/s", "m/s^2", "m/s2", "m/s²"] },
    inchesPerSecondSquared: { value: 1 / 0.0254, symbol: "in/s²", names: ["ips 2", "ips2", "ips²", ...squared(INCH, SEC)] },
    feetPerSecondSquared: { value: 1 / (0.0254 * 12), symbol: "ft/s²", names: ["fps 2", "fps2", "fps²", ...squared(FOOT, SEC)] },
    standardGravity: { value: 1 / 9.80665, symbol: "g", names: ["g", "gravity", "gs"] },
  },
  angularAcceleration: {
    radiansPerSecondSquared: { value: 1, symbol: "rad/s²", names: [...squared(RAD, SEC), "rad/s/s", "rad/s^2", "rad/s2", "rad/s²"] },
    degreesPerSecondSquared: { value: 180 / Math.PI, symbol: "°/s²", names: ["dps 2", "dps2", "dps²", ...squared(DEG, SEC)] },
    rotationsPerSecondSquared: { value: 1 / (Math.PI * 2), symbol: "rot/s²", names: ["rps 2", "rps2", "rps²", ...squared(ROT, SEC)] },
  },
  time: {
    seconds: { value: 1, symbol: "s", names: ["s", "sec", "secs", "second", "seconds"] },
    milliseconds: { value: 1000, symbol: "ms", names: ["ms", "msec", "msecs", "milli", "millis", "millisecond", "milliseconds"] },
    microseconds: { value: 1e6, symbol: "µs", names: ["us", "usec", "usecs", "micro", "micros", "microsecond", "microseconds"] },
    nanoseconds: { value: 1e9, symbol: "ns", names: ["ns", "nsec", "nsecs", "nano", "nanos", "nanosecond", "nanoseconds"] },
    minutes: { value: 1 / 60, symbol: "min", names: ["min", "mins", "minute", "minutes"] },
    hours: { value: 1 / 3600, symbol: "h", names: ["hr", "hrs", "hour", "hours"] },
    days: { value: 1 / 86400, symbol: "d", names: ["day", "days"] },
  },
  bytes: {
    bytes: { value: 1, symbol: "B", names: ["byte", "bytes"] },
    kilobytes: { value: 1 / 1024, symbol: "KB", names: ["kb", "kilobyte", "kilobytes"] },
    megabytes: { value: 1 / 1024 ** 2, symbol: "MB", names: ["mb", "megabyte", "megabytes"] },
    gigabytes: { value: 1 / 1024 ** 3, symbol: "GB", names: ["gb", "gigabyte", "gigabytes"] },
    terabytes: { value: 1 / 1024 ** 4, symbol: "TB", names: ["tb", "terabyte", "terabytes"] },
  },
  bandwidth: {
    bitsPerSecond: { value: 1, symbol: "bps", names: ["bps", "bit per second", "bits per second"] },
    bytesPerSecond: { value: 1 / 8, symbol: "B/s", names: ["Bps", "byte per second", "bytes per second"] },
    kilobitsPerSecond: { value: 1 / 1024, symbol: "Kbps", names: ["Kbps", "kilobit per second", "kilobits per second"] },
    kilobytesPerSecond: { value: 1 / (1024 * 8), symbol: "KB/s", names: ["KBps", "kilobyte per second", "kilobytes per second"] },
    megabitsPerSecond: { value: 1 / 1024 ** 2, symbol: "Mbps", names: ["Mbps", "megabit per second", "megabits per second"] },
    megabytesPerSecond: { value: 1 / (1024 ** 2 * 8), symbol: "MB/s", names: ["MBps", "megabyte per second", "megabytes per second"] },
    gigabitsPerSecond: { value: 1 / 1024 ** 3, symbol: "Gbps", names: ["Gbps", "gigabit per second", "gigabits per second"] },
    gigabytesPerSecond: { value: 1 / (1024 ** 3 * 8), symbol: "GB/s", names: ["GBps", "gigabyte per second", "gigabytes per second"] },
    terabitsPerSecond: { value: 1 / 1024 ** 4, symbol: "Tbps", names: ["Tbps", "terabit per second", "terabits per second"] },
    terabytesPerSecond: { value: 1 / (1024 ** 4 * 8), symbol: "TB/s", names: ["TBps", "terabyte per second", "terabytes per second"] },
  },
  frequency: {
    hertz: { value: 1, symbol: "Hz", names: ["hz", "hertz", "<?>/s"] },
    kilohertz: { value: 1e-3, symbol: "kHz", names: ["khz", "kilohertz"] },
    megahertz: { value: 1e-6, symbol: "MHz", names: ["mhz", "megahertz"] },
  },
  ratio: {
    ratio: { value: 1, symbol: "×", names: ["ratio", "ratios", "fraction", "proportion", "duty cycle", "dutycycle", "<?>"] },
    percent: { value: 100, symbol: "%", names: ["%", "pct", "pcts", "percent", "percentage", "percents", "percentages"] },
  },
  temperature: {
    celsius: { value: 1, symbol: "°C", names: ["c", "°c", "℃", "celsius", "celcius"] },
    fahrenheit: { value: 1, symbol: "°F", names: ["f", "°f", "℉", "fahrenheit"] },
    kelvin: { value: 1, symbol: "K", names: ["k", "K", "kelvin"] },
  },
  voltage: {
    volts: { value: 1, symbol: "V", names: ["v", "volt", "volts", "voltage"] },
    millivolts: { value: 1000, symbol: "mV", names: ["mv", "millivolt", "millivolts"] },
  },
  current: {
    amps: { value: 1, symbol: "A", names: ["a", "amp", "amps", "amperage", "current"] },
    milliamps: { value: 1000, symbol: "mA", names: ["ma", "milliamp", "milliamps"] },
  },
  power: {
    watts: { value: 1, symbol: "W", names: ["w", "watt", "watts", "j/s"] },
    milliwatts: { value: 1000, symbol: "mW", names: ["mw", "milliwatt", "milliwatts"] },
    kilowatts: { value: 0.001, symbol: "kW", names: ["kw", "kilowatt", "kilowatts"] },
    horsepower: { value: 1 / 745.6998715822702, symbol: "hp", names: ["hp", "horsepower"] },
  },
  mass: {
    kilograms: { value: 1, symbol: "kg", names: ["kg", "kgs", "kilogram", "kilograms", "kilogramme", "kilogrammes"] },
    grams: { value: 1000, symbol: "g", names: ["gram", "grams", "gramme", "grammes"] },
    pounds: { value: 1 / 0.45359237, symbol: "lb", names: ["lb", "lbs", "pound", "pounds"] },
  },
  force: {
    newtons: { value: 1, symbol: "N", names: ["n", "newton", "newtons"] },
    poundsForce: { value: 1 / 4.4482216152605, symbol: "lbf", names: ["lbf", "pound force", "pounds force"] },
  },
  torque: {
    newtonMeters: { value: 1, symbol: "N·m", names: ["nm", "n*m", "n m", "n·m", "n-m", "newton meter", "newton meters", "newton metre", "newton metres", "newtonmeter", "newtonmeters"] },
    poundFeet: { value: 1 / 1.3558179483314, symbol: "lb·ft", names: ["lb*ft", "lbft", "lb·ft", "ft*lb", "ft·lb", "foot pound", "foot pounds", "pound foot", "pound feet"] },
  },
  momentOfInertia: {
    kilogramSquareMeters: { value: 1, symbol: "kg·m²", names: ["kg*m^2", "kg m^2", "kgm^2", "kg·m²", "kgm2", "kg m2", "kilogram square meter", "kilogram square meters", "kilogram meters squared"] },
  },
  energy: {
    joules: { value: 1, symbol: "J", names: ["j", "joule", "joules"] },
    wattHours: { value: 1 / 3600, symbol: "Wh", names: ["wh", "watt hour", "watt hours"] },
    calories: { value: 1 / 4.184, symbol: "cal", names: ["cal", "calorie", "calories"] },
    potatoes: { value: 1 / 4.184 / 1000 / 110, symbol: "potatoes", names: ["pot", "potato", "potatoes"] },
  },
};

export const GROUP_LABEL: Record<string, string> = {
  length: "Length",
  angle: "Angle",
  velocity: "Velocity",
  angularVelocity: "Angular velocity",
  acceleration: "Acceleration",
  angularAcceleration: "Angular acceleration",
  time: "Time",
  bytes: "Data size",
  bandwidth: "Bandwidth",
  frequency: "Frequency",
  ratio: "Ratio",
  temperature: "Temperature",
  voltage: "Voltage",
  current: "Current",
  power: "Power",
  mass: "Mass",
  force: "Force",
  torque: "Torque",
  momentOfInertia: "Moment of inertia",
  energy: "Energy",
};

/** Units of the fields of WPILib structs, by struct name. */
export const STRUCT_UNITS: Record<string, Record<string, string>> = {
  Rotation2d: { value: "radians" },
  Translation2d: { x: "meters", y: "meters" },
  Translation3d: { x: "meters", y: "meters", z: "meters" },
  Twist2d: { dx: "meters", dy: "meters", dtheta: "radians" },
  Twist3d: { dx: "meters", dy: "meters", dz: "meters", rx: "radians", ry: "radians", rz: "radians" },
  ChassisVelocities: { vx: "metersPerSecond", vy: "metersPerSecond", omega: "radiansPerSecond" },
  ChassisSpeeds: { vx: "metersPerSecond", vy: "metersPerSecond", omega: "radiansPerSecond" },
  ChassisAccelerations: { ax: "metersPerSecondSquared", ay: "metersPerSecondSquared", alpha: "radiansPerSecondSquared" },
  DifferentialDriveKinematics: { track_width: "meters" },
  DifferentialDriveWheelPositions: { left: "meters", right: "meters" },
  DifferentialDriveWheelVelocities: { left: "metersPerSecond", right: "metersPerSecond" },
  DifferentialDriveWheelSpeeds: { left: "metersPerSecond", right: "metersPerSecond" },
  DifferentialDriveWheelAccelerations: { left: "metersPerSecondSquared", right: "metersPerSecondSquared" },
  DifferentialDriveWheelVoltages: { left: "volts", right: "volts" },
  MecanumDriveWheelPositions: { front_left: "meters", front_right: "meters", rear_left: "meters", rear_right: "meters" },
  MecanumDriveWheelVelocities: { front_left: "metersPerSecond", front_right: "metersPerSecond", rear_left: "metersPerSecond", rear_right: "metersPerSecond" },
  MecanumDriveWheelSpeeds: { front_left: "metersPerSecond", front_right: "metersPerSecond", rear_left: "metersPerSecond", rear_right: "metersPerSecond" },
  MecanumDriveWheelAccelerations: { front_left: "metersPerSecondSquared", front_right: "metersPerSecondSquared", rear_left: "metersPerSecondSquared", rear_right: "metersPerSecondSquared" },
  SwerveModulePosition: { distance: "meters" },
  SwerveModuleVelocity: { velocity: "metersPerSecond", speed: "metersPerSecond" },
  SwerveModuleState: { speed: "metersPerSecond" },
  SwerveModuleAcceleration: { acceleration: "metersPerSecondSquared", speed: "metersPerSecondSquared" },
  ArmFeedforward: { dt: "seconds" },
  ElevatorFeedforward: { dt: "seconds" },
  SimpleMotorFeedforward: { dt: "seconds" },
  DCMotor: { nominal_voltage: "volts", stall_current: "amps", free_current: "amps", free_speed: "radiansPerSecond" },
};

export const ALL_UNITS: Record<string, UnitConfig> = Object.assign({}, ...Object.values(UNIT_GROUPS));
export const GROUP_BY_UNIT: Record<string, string> = Object.fromEntries(Object.entries(UNIT_GROUPS).flatMap(([g, units]) => Object.keys(units).map((u) => [u, g])));

/** Every spelling of every unit, as AdvantageScope expands them (spaces, underscores, "per" as "/"). */
export const UNIT_SUFFIXES: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const [key, config] of Object.entries(ALL_UNITS))
    for (const name of config.names) {
      if (!name) continue;
      out[name] = key;
      out[" " + name] = key;
      out["_" + name] = key;
      if (name.includes(" ")) {
        out[name.replaceAll(" ", "")] = key;
        out[name.replaceAll(" ", "_")] = key;
        // snake_case after a word (velocity_rad_per_sec), which AdvantageScope's docs promise.
        out["_" + name.replaceAll(" ", "_")] = key;
      }
      if (name.includes(" per ")) {
        out[name.replaceAll(" per ", "/")] = key;
        out[name.replaceAll(" per ", "/").replaceAll(" ", "")] = key;
        out[name.replaceAll(" per ", "/").replaceAll(" ", "_")] = key;
      }
    }
  return out;
})();
const SUFFIX_LIST = Object.keys(UNIT_SUFFIXES).filter((s) => !s.includes("/"));
const SUFFIX_LOWER = SUFFIX_LIST.map((s) => s.toLowerCase());

const charIsCapital = (text: string, i: number) => {
  const c = text.charAt(i);
  return c === c.toUpperCase();
};

/**
 * Unit names that are also ordinary words or single letters, so they are read as units only after a
 * separator (velocity_m, "time s", Elevator_In), never as the last word of a camelCase name: kA is a
 * feedforward gain, not amps, ElevatorMin a limit, not minutes, IntakeIn a direction, not inches.
 */
const WORD_UNITS = new Set(["a", "c", "f", "g", "j", "k", "n", "s", "v", "w", "in", "min", "mins", "pot", "cal", "mi", "ma"]);
/** Feedforward and PID gains (kS, kV, kA, kG, kP, kI, kD, kFF): numbers without a unit of their own. */
const GAIN = /(^|[/_\s.])k(S|V|A|G|P|I|D|F|FF|Cos)$/;

/** The unit a name ends with (PositionMeters, velocity_rad_per_sec, "timestamp s"), or null. */
export function unitForName(name: string): string | null {
  if (GAIN.test(name)) return null;
  const lower = name.toLowerCase();
  let best: string | null = null;
  let bestLength = 0,
    bestMatched = -1;
  for (let i = 0; i < SUFFIX_LIST.length; i++) {
    const suffix = SUFFIX_LIST[i];
    const s = SUFFIX_LOWER[i];
    if (name.length <= s.length || !lower.endsWith(s) || lower.endsWith("/" + s)) continue;
    const separated = suffix.startsWith("_") || suffix.startsWith(" ");
    if (!separated && (WORD_UNITS.has(s) || !charIsCapital(name, name.length - suffix.length))) continue;
    if (suffix.length < bestLength) continue;
    // Longest suffix wins; among equally long ones, the one whose case matches best.
    let matched = 0;
    for (let j = 0; j < suffix.length; j++) if (name[name.length - suffix.length + j] === suffix[j]) matched++;
    if (suffix.length > bestLength || matched > bestMatched) {
      best = suffix;
      bestLength = suffix.length;
      bestMatched = matched;
    }
  }
  return best === null ? null : UNIT_SUFFIXES[best];
}

/** The unit named in an entry's metadata: JSON {"unit"|"units": …} (also under "properties"), or a "unit…" line. */
export function unitForMetadata(metadata: string): string | null {
  if (!metadata) return null;
  try {
    const parsed = JSON.parse(metadata);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const read = (o: Record<string, unknown>) => {
        let value = "";
        for (const k of ["unit", "units", "Unit", "Units"]) if (typeof o[k] === "string") value = (o[k] as string).toLowerCase();
        return value;
      };
      let value = read(parsed);
      if (!value && parsed.properties && typeof parsed.properties === "object" && !Array.isArray(parsed.properties)) value = read(parsed.properties);
      if (value && value in UNIT_SUFFIXES) return UNIT_SUFFIXES[value];
    }
  } catch {
    /* not JSON: try the line form below */
  }
  for (const line of metadata.split("\n").filter((l) => l.toLowerCase().startsWith("unit"))) {
    const unit = unitForName(line);
    if (unit) return unit;
  }
  return null;
}

/** The unit of a struct field: `path` inside struct `type` ("rotation/value" in Pose2d is radians).
 * `memberType(struct, field)` gives a field's struct type from the log's schemas. */
export function unitForStructPath(type: string, path: string, memberType: (struct: string, field: string) => string | null): string | null {
  const parts = path.split("/").filter((p) => !/^\d+$/.test(p));
  let struct: string | null = type;
  for (let i = 0; i < parts.length - 1 && struct; i++) struct = memberType(struct, parts[i]);
  if (!struct) return null;
  return STRUCT_UNITS[struct]?.[parts[parts.length - 1]] ?? null;
}

/** The member types of a struct schema ("double x;Rotation2d rotation" → {x: double, rotation: Rotation2d}). */
export function schemaMembers(schema: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of schema.split(";")) {
    const decl = raw.replace(/enum\s*\{[^}]*\}/, "").trim();
    const m = /^(\S+)\s+([A-Za-z_][\w]*)/.exec(decl);
    if (m) out[m[2]] = m[1];
  }
  return out;
}

export function convert(value: number, from: string, to: string): number {
  const f = ALL_UNITS[from],
    t = ALL_UNITS[to];
  if (!f || !t) return value;
  const standard = from === "fahrenheit" ? (value - 32) / 1.8 : from === "kelvin" ? value - 273.15 : value / f.value;
  return to === "fahrenheit" ? standard * 1.8 + 32 : to === "kelvin" ? standard + 273.15 : standard * t.value;
}

/** `convert(v, from, to)` as v * scale + offset (every unit conversion is affine). */
export function affine(from: string, to: string): { scale: number; offset: number } {
  const offset = convert(0, from, to);
  return { scale: convert(1, from, to) - offset, offset };
}

export type Filter = "none" | "differentiate" | "integrate";

/** The unit of a derivative or integral (meters → metersPerSecond, amps → ampsSeconds). */
export function filteredUnit(unit: string, filter: Filter | undefined): string {
  if (filter === "differentiate") {
    if (unit.endsWith("PerSecondSquared")) return unit.slice(0, -"PerSecondSquared".length) + "PerSecondCubed";
    if (unit.endsWith("PerSecond")) return unit + "Squared";
    return unit + "PerSecond";
  }
  if (filter === "integrate") {
    if (unit.endsWith("PerSecondCubed")) return unit.slice(0, -"PerSecondCubed".length) + "PerSecondSquared";
    if (unit.endsWith("PerSecondSquared")) return unit.slice(0, -"Squared".length);
    if (unit.endsWith("PerSecond")) return unit.slice(0, -"PerSecond".length);
    return unit + "Seconds";
  }
  return unit;
}

/** A short label for a unit key, including derived ones (voltsPerSecond → V/s, ampsSeconds → A·s). */
export function unitSymbol(unit: string): string {
  const known = ALL_UNITS[unit];
  if (known) return known.symbol;
  for (const [suffix, tail] of [
    ["PerSecondCubed", "/s³"],
    ["PerSecondSquared", "/s²"],
    ["PerSecond", "/s"],
    ["Seconds", "·s"],
  ] as const)
    if (unit.endsWith(suffix) && unit.length > suffix.length) return unitSymbol(unit.slice(0, -suffix.length)) + tail;
  return unit;
}

/** Manual conversion of an axis: from → to (same group) times an extra factor; no units means factor only. */
export interface Conversion {
  group: string | null;
  from?: string;
  to?: string;
  factor: number;
}

export function conversionAffine(c: Conversion): { scale: number; offset: number } {
  if (c.from && c.to && c.group) {
    const a = affine(c.from, c.to);
    return { scale: a.scale * c.factor, offset: a.offset * c.factor };
  }
  return { scale: c.factor, offset: 0 };
}

/** Evaluates a factor typed by a person: numbers, pi, e, + - * / ^ and parentheses ("1.5*pi", "60/(2*pi)"). */
export function evalFactor(text: string): number {
  const src = text.replace(/\s+/g, "").toLowerCase();
  let i = 0;
  const peek = () => src[i];
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") v = src[i++] === "+" ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = power();
    while (peek() === "*" || peek() === "/") v = src[i++] === "*" ? v * power() : v / power();
    return v;
  };
  const power = (): number => {
    const b = unary();
    if (peek() === "^") {
      i++;
      return b ** power();
    }
    return b;
  };
  const unary = (): number => {
    if (peek() === "-") {
      i++;
      return -unary();
    }
    if (peek() === "+") {
      i++;
      return unary();
    }
    return atom();
  };
  const atom = (): number => {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (peek() !== ")") throw new Error("Missing )");
      i++;
      return v;
    }
    if (src.startsWith("pi", i)) {
      i += 2;
      return Math.PI;
    }
    if (peek() === "π") {
      i++;
      return Math.PI;
    }
    if (peek() === "e" && !/[0-9.]/.test(src[i + 1] ?? "")) {
      i++;
      return Math.E;
    }
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(src.slice(i));
    if (!m) throw new Error(`Unexpected "${src.slice(i, i + 4) || "end"}"`);
    i += m[0].length;
    return Number(m[0]);
  };
  const v = expr();
  if (i < src.length) throw new Error(`Unexpected "${src.slice(i, i + 4)}"`);
  if (!Number.isFinite(v)) throw new Error("Not a finite number");
  return v;
}
