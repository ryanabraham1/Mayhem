// Mayhem review probe. Mayhem copies this file into a temporary checkout of the robot repo
// (src/test/cpp/MayhemReviewProbe.cpp) to run scripted scenarios through the robot's own
// RobotHarness; it is never committed to the robot code.
//
// One scenario per process: MAYHEM_SCENARIO names a JSON file
//   { "alliance": "blue" | "red", "field": bool, "steps": [ ... ] }
// with steps run in order (scenarios.ts compiles the plain step lines into these):
//   { "kind": "mode", "mode": "disabled" | "teleop" | "auto" }
//   { "kind": "auto", "name": "<chooser name>" }
//   { "kind": "button", "button": "A"|"B"|"X"|"Y"|"LB"|"RB"|"LT"|"RT"|"Back"|"Start"|"LS"|"RS"|
//                                 "Up"|"Down"|"Left"|"Right", "down": bool, "controller"?: port }
//   { "kind": "axis", "axis": "leftX"|"leftY"|"rightX"|"rightY"|"leftTrigger"|"rightTrigger",
//                     "value": -1..1, "controller"?: port }
//   { "kind": "wait", "seconds": s }
//   { "kind": "waitUntil", "text": "...", "topics": ["<NT topic or suffix>", ...],
//                          "op": "is"|"above"|"below", "value": "<text>", "seconds": max }
//   { "kind": "matchTime", "seconds": s }   (then counts down while enabled, like the FMS)
//   { "kind": "gameData", "text": "..." }
//   { "kind": "fms", "on": bool }
//   { "kind": "estop", "on": bool }
//   { "kind": "station", "alliance": "red"|"blue", "number": 1..3 }
//   { "kind": "device", "type": "DIO"|"AI"|"SimDevice", "device": "<channel or name>",
//                       "key"?: "<SimDevice value>", "value": "<text>" }
// The robot logs to ROBOT_LOG_DIR as usual; MAYHEM_RESULT receives a JSON summary of the
// simulated field (hits, tipping, battery) when the robot has a physics world, and of each
// waitUntil step (met, when).
//
// With MAYHEM_SESSION set, the probe runs the scenario's steps and then serves a live session:
// each stdin line is a JSON request { "steps": [...], "read"?: [prefix...], "topics"?: prefix,
// "devices"?: bool, "quit"?: bool }; each reply is one stdout line "@@mayhem <json>" with the
// robot's state (time, mode, machine states, pose, battery, the values asked for).
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <type_traits>
#include <vector>

#include <frc/DriverStation.h>
#include <frc/simulation/AnalogInputSim.h>
#include <frc/simulation/DIOSim.h>
#include <frc/simulation/DriverStationSim.h>
#include <frc/simulation/SimDeviceSim.h>
#include <gtest/gtest.h>
#include <hal/SimDevice.h>
#include <networktables/GenericEntry.h>
#include <networktables/NetworkTableInstance.h>
#include <networktables/NetworkTableValue.h>
#include <wpi/json.h>

#include "RobotHarness.h"
#if __has_include("sim/PhysicsWorld.h")
#include "sim/PhysicsWorld.h"
#define MAYHEM_PROBE_PHYSICS 1
#endif

namespace {
using XSim = frc::sim::XboxControllerSim;

void SetButton(XSim& c, const std::string& b, bool down) {
  if (b == "A") c.SetAButton(down);
  else if (b == "B") c.SetBButton(down);
  else if (b == "X") c.SetXButton(down);
  else if (b == "Y") c.SetYButton(down);
  else if (b == "LB") c.SetLeftBumperButton(down);
  else if (b == "RB") c.SetRightBumperButton(down);
  else if (b == "Back") c.SetBackButton(down);
  else if (b == "Start") c.SetStartButton(down);
  else if (b == "LS") c.SetLeftStickButton(down);
  else if (b == "RS") c.SetRightStickButton(down);
  else if (b == "LT") c.SetLeftTriggerAxis(down ? 1.0 : 0.0);
  else if (b == "RT") c.SetRightTriggerAxis(down ? 1.0 : 0.0);
  else if (b == "Up") c.SetPOV(down ? 0 : -1);
  else if (b == "Right") c.SetPOV(down ? 90 : -1);
  else if (b == "Down") c.SetPOV(down ? 180 : -1);
  else if (b == "Left") c.SetPOV(down ? 270 : -1);
  else FAIL() << "Unknown button " << b;
}

void SetAxis(XSim& c, const std::string& axis, double value) {
  if (axis == "leftX") c.SetLeftX(value);
  else if (axis == "leftY") c.SetLeftY(value);
  else if (axis == "rightX") c.SetRightX(value);
  else if (axis == "rightY") c.SetRightY(value);
  else if (axis == "leftTrigger") c.SetLeftTriggerAxis(value);
  else if (axis == "rightTrigger") c.SetRightTriggerAxis(value);
  else FAIL() << "Unknown axis " << axis;
}

// Older robot revisions have RobotHarness(bool red) with no simulated-field flag; a template
// keeps the unused constructor call out of the build so the probe compiles against both.
template <typename H>
H& MakeHarness(std::optional<H>& slot, bool red, bool field) {
  if constexpr (std::is_constructible_v<H, bool, bool>) {
    slot.emplace(red, field);
  } else {
    (void)field;
    slot.emplace(red);
  }
  return *slot;
}

wpi::json NtJson(const nt::Value& v) {
  if (v.IsBoolean()) return v.GetBoolean();
  if (v.IsDouble()) return v.GetDouble();
  if (v.IsFloat()) return v.GetFloat();
  if (v.IsInteger()) return v.GetInteger();
  if (v.IsString()) return std::string{v.GetString()};
  if (v.IsBooleanArray()) {
    wpi::json a = wpi::json::array();
    for (int b : v.GetBooleanArray()) a.push_back(b != 0);
    return a;
  }
  if (v.IsDoubleArray()) return std::vector<double>(v.GetDoubleArray().begin(), v.GetDoubleArray().end());
  if (v.IsFloatArray()) return std::vector<float>(v.GetFloatArray().begin(), v.GetFloatArray().end());
  if (v.IsIntegerArray()) return std::vector<int64_t>(v.GetIntegerArray().begin(), v.GetIntegerArray().end());
  if (v.IsStringArray()) return std::vector<std::string>(v.GetStringArray().begin(), v.GetStringArray().end());
  if (v.IsRaw()) {
    // Structs (Pose3d, Translation3d, their arrays) are packed little-endian doubles: the live
    // sim's 3D view reads them as numbers. Anything else is only its size.
    const auto raw = v.GetRaw();
    if (raw.empty() || raw.size() % 8 != 0) return wpi::json{{"bytes", raw.size()}};
    std::vector<double> doubles(raw.size() / 8);
    std::memcpy(doubles.data(), raw.data(), raw.size());
    return wpi::json{{"doubles", doubles}};
  }
  return nullptr;
}

wpi::json HalJson(const HAL_Value& v) {
  switch (v.type) {
    case HAL_BOOLEAN: return v.data.v_boolean != 0;
    case HAL_DOUBLE: return v.data.v_double;
    case HAL_ENUM: return v.data.v_enum;
    case HAL_INT: return v.data.v_int;
    case HAL_LONG: return v.data.v_long;
    default: return nullptr;
  }
}

/** Every NetworkTables topic's current value, read through one subscriber per topic. */
class Topics {
 public:
  std::vector<std::string> Names(const std::string& prefix) {
    std::vector<std::string> out;
    for (auto& t : nt::NetworkTableInstance::GetDefault().GetTopics(prefix)) out.push_back(t.GetName());
    return out;
  }
  std::optional<wpi::json> Get(const std::string& name) {
    auto it = m_entries.find(name);
    if (it == m_entries.end()) {
      auto topic = nt::NetworkTableInstance::GetDefault().GetTopic(name);
      if (!topic.Exists()) return std::nullopt;
      it = m_entries.emplace(name, topic.GetGenericEntry()).first;
    }
    const nt::Value v = it->second.Get();
    if (!v.IsValid()) return std::nullopt;
    return NtJson(v);
  }
  /** The topic a waitUntil names: an exact topic, or the first one ending with /<candidate>. */
  std::optional<std::string> Resolve(const std::vector<std::string>& candidates) {
    for (const auto& c : candidates)
      if (!c.empty() && c[0] == '/' && nt::NetworkTableInstance::GetDefault().GetTopic(c).Exists()) return c;
    const auto all = Names("");
    for (const auto& c : candidates) {
      const std::string tail = c[0] == '/' ? c : "/" + c;
      for (const auto& n : all)
        if (n.size() >= tail.size() && n.compare(n.size() - tail.size(), tail.size(), tail) == 0) return n;
    }
    return std::nullopt;
  }

 private:
  std::map<std::string, nt::GenericEntry> m_entries;
};

bool Matches(const wpi::json& v, const std::string& op, const std::string& want) {
  double num = 0;
  bool isNum = false;
  if (v.is_number()) {
    num = v.get<double>();
    isNum = true;
  } else if (v.is_boolean() && (op == "above" || op == "below")) {
    num = v.get<bool>() ? 1 : 0;
    isNum = true;
  }
  char* end = nullptr;
  const double w = std::strtod(want.c_str(), &end);
  const bool wantNum = end && *end == '\0' && !want.empty();
  if (op == "above") return isNum && wantNum && num > w;
  if (op == "below") return isNum && wantNum && num < w;
  if (isNum && wantNum) return std::abs(num - w) <= 1e-6 * std::max(1.0, std::abs(w));
  if (v.is_boolean()) return (want == "true") == v.get<bool>() && (want == "true" || want == "false");
  if (v.is_string()) return v.get<std::string>() == want;
  return v.dump() == want;
}

class Runner {
 public:
  explicit Runner(RobotHarness& h) : m_h(h) {}

  void Run(const wpi::json& step) {
    const std::string kind = step.at("kind");
    if (kind == "wait") {
      Loops(static_cast<int>(std::lround(step.at("seconds").get<double>() / 0.02)));
    } else if (kind == "waitUntil") {
      WaitUntil(step);
    } else if (kind == "mode") {
      const std::string mode = step.at("mode");
      if (mode == "teleop") m_h.Teleop();
      else if (mode == "auto") m_h.Autonomous();
      else m_h.Disable();
    } else if (kind == "auto") {
      m_h.C().GetAutoChooser().Select(step.at("name").get<std::string>());
    } else if (kind == "button") {
      SetButton(Controller(step.value("controller", 0)), step.at("button"), step.at("down"));
    } else if (kind == "axis") {
      SetAxis(Controller(step.value("controller", 0)), step.at("axis"), step.at("value"));
    } else if (kind == "matchTime") {
      m_matchTime = step.at("seconds").get<double>();
      frc::sim::DriverStationSim::SetMatchTime(*m_matchTime);
    } else if (kind == "gameData") {
      frc::sim::DriverStationSim::SetGameSpecificMessage(step.at("text").get<std::string>());
    } else if (kind == "fms") {
      frc::sim::DriverStationSim::SetFmsAttached(step.at("on").get<bool>());
    } else if (kind == "estop") {
      frc::sim::DriverStationSim::SetEStop(step.at("on").get<bool>());
    } else if (kind == "station") {
      const bool red = step.at("alliance") == "red";
      const int n = std::clamp(step.at("number").get<int>(), 1, 3);
      static constexpr HAL_AllianceStationID kRed[] = {HAL_AllianceStationID_kRed1, HAL_AllianceStationID_kRed2,
                                                        HAL_AllianceStationID_kRed3};
      static constexpr HAL_AllianceStationID kBlue[] = {HAL_AllianceStationID_kBlue1, HAL_AllianceStationID_kBlue2,
                                                         HAL_AllianceStationID_kBlue3};
      frc::sim::DriverStationSim::SetAllianceStationId(red ? kRed[n - 1] : kBlue[n - 1]);
    } else if (kind == "device") {
      Device(step);
    } else {
      FAIL() << "Unknown step " << kind;
    }
    frc::sim::DriverStationSim::NotifyNewData();
  }

  /** The robot's state now: what a live session returns after each request. */
  wpi::json Snapshot(const wpi::json& request) {
    wpi::json s = {{"time", m_t},
                   {"mode", frc::DriverStation::IsDisabled() ? "disabled" : frc::DriverStation::IsAutonomous() ? "auto" : "teleop"},
                   {"matchTime", frc::DriverStation::GetMatchTime().value()},
                   {"estop", frc::DriverStation::IsEStopped()}};
    wpi::json states = wpi::json::object();
    for (const auto& name : m_topics.Names("/")) {
      const auto pos = name.find("Mayhem/States/");
      if (pos == std::string::npos || name.rfind("/state") != name.size() - 6 || name.find("RealOutputs") != std::string::npos) continue;
      const std::string id = name.substr(pos + 14, name.size() - 6 - pos - 14);
      if (id.find('/') != std::string::npos) continue;
      if (auto v = m_topics.Get(name)) states[id] = *v;
    }
    s["states"] = states;
#ifdef MAYHEM_PROBE_PHYSICS
    s["physics"] = Physics();
    const auto& p = s["physics"]["end"];
    s["pose"] = {{"x", p[0]}, {"y", p[1]}, {"heading", p[2]}};
#endif
    if (request.contains("read")) {
      wpi::json values = wpi::json::object();
      int n = 0;
      for (const auto& prefix : request.at("read")) {
        const std::string q = prefix.get<std::string>();
        for (const auto& name : m_topics.Names("")) {
          if (name.find(q) == std::string::npos || n >= 300) continue;
          if (auto v = m_topics.Get(name)) {
            values[name] = *v;
            n++;
          }
        }
      }
      s["values"] = values;
    }
    if (request.contains("topics")) {
      const auto names = m_topics.Names(request.at("topics").get<std::string>());
      s["topics"] = names.size() > 500 ? std::vector<std::string>(names.begin(), names.begin() + 500) : names;
      if (names.size() > 500) s["topicsTruncated"] = names.size();
    }
    if (request.value("devices", false)) {
      wpi::json devices = wpi::json::object();
      frc::sim::SimDeviceSim::EnumerateDevices("", [&](const char* name, HAL_SimDeviceHandle handle) {
        wpi::json values = wpi::json::object();
        frc::sim::SimDeviceSim{handle}.EnumerateValues(
            [&](const char* key, HAL_SimValueHandle, int direction, const HAL_Value* value) {
              values[std::string{direction == HAL_SimValueInput ? ">" : direction == HAL_SimValueOutput ? "<" : "<>"} + key] =
                  HalJson(*value);
            });
        devices[name] = values;
      });
      s["devices"] = devices;
    }
    if (!m_newWaits.empty()) s["waits"] = m_newWaits;
    m_newWaits = wpi::json::array();
    return s;
  }

  wpi::json Physics() {
#ifdef MAYHEM_PROBE_PHYSICS
    const auto& m = sim::PhysicsWorld::Get().GetMetrics();
    const auto pose = sim::PhysicsWorld::Get().TruePose();
    return {{"tippedOver", m.tippedOver},     {"brownedOut", m.brownedOut},
            {"hits", m.hits},                 {"wallHits", m.wallHits},
            {"obstacleHits", m.obstacleHits}, {"beachedSeconds", m.beachedSeconds},
            {"minBatteryVolts", m.minBatteryVolts},
            {"maxTotalCurrent", m.maxTotalCurrent},
            {"shotsFired", m.shotsFired},     {"intaked", m.intaked},
            {"scoredOwnHub", m.scoredOwnHub},
            {"end", {pose.X().value(), pose.Y().value(), pose.Rotation().Radians().value()}}};
#else
    return nullptr;
#endif
  }

  double Time() const { return m_t; }
  const wpi::json& Waits() const { return m_waits; }

 private:
  XSim& Controller(int port) {
    if (port == 0) return m_h.Driver();
    auto& c = m_controllers[port];
    if (!c) c = std::make_unique<XSim>(port);
    return *c;
  }

  void Loops(int loops) {
    for (int i = 0; i < loops; i++) Loop();
  }
  void Loop() {
    // The FMS counts the match time down while the robot is enabled; the sim only does once a
    // scenario set one.
    if (m_matchTime && frc::DriverStation::IsEnabled()) {
      m_matchTime = std::max(0.0, *m_matchTime - 0.02);
      frc::sim::DriverStationSim::SetMatchTime(*m_matchTime);
    }
    m_h.Step(1);
    m_t += 0.02;
  }

  void WaitUntil(const wpi::json& step) {
    std::vector<std::string> candidates = step.at("topics");
    const std::string op = step.value("op", "is"), want = step.at("value").get<std::string>();
    const int max = static_cast<int>(std::lround(step.value("seconds", 10.0) / 0.02));
    const double start = m_t;
    wpi::json result = {{"text", step.value("text", std::string{})}, {"from", start}, {"met", false}};
    for (int i = 0; i <= max; i++) {
      if (auto topic = m_topics.Resolve(candidates)) {
        result["topic"] = *topic;
        if (auto v = m_topics.Get(*topic)) {
          result["last"] = *v;
          if (Matches(*v, op, want)) {
            result["met"] = true;
            result["time"] = m_t;
            break;
          }
        }
      }
      if (i < max) Loop();
    }
    m_waits.push_back(result);
    m_newWaits.push_back(result);
  }

  void Device(const wpi::json& step) {
    const std::string type = step.at("type"), device = step.at("device"), value = step.at("value");
    if (type == "DIO") {
      frc::sim::DIOSim{std::stoi(device)}.SetValue(value == "true" || value == "1");
    } else if (type == "AI") {
      frc::sim::AnalogInputSim{std::stoi(device)}.SetVoltage(std::stod(value));
    } else {
      const std::string key = step.at("key");
      frc::sim::SimDeviceSim sim{device.c_str()};
      hal::SimValue v = sim.GetValue(key.c_str());
      if (!v) {
        ADD_FAILURE() << "No simulated device value " << device << " " << key;
        return;
      }
      HAL_Value now = v.GetValue();
      switch (now.type) {
        case HAL_BOOLEAN: now = HAL_MakeBoolean(value == "true" || value == "1"); break;
        case HAL_DOUBLE: now = HAL_MakeDouble(std::stod(value)); break;
        case HAL_ENUM: now = HAL_MakeEnum(std::stoi(value)); break;
        case HAL_INT: now = HAL_MakeInt(std::stoi(value)); break;
        case HAL_LONG: now = HAL_MakeLong(std::stoll(value)); break;
        default: ADD_FAILURE() << "Can't set " << device << " " << key; return;
      }
      v.SetValue(now);
    }
  }

  RobotHarness& m_h;
  std::map<int, std::unique_ptr<XSim>> m_controllers;
  Topics m_topics;
  std::optional<double> m_matchTime;
  wpi::json m_waits = wpi::json::array();
  wpi::json m_newWaits = wpi::json::array();
  double m_t = 0;
};
}  // namespace

TEST(MayhemReviewProbe, Scenario) {
  const char* path = std::getenv("MAYHEM_SCENARIO");
  if (path == nullptr) {
    GTEST_SKIP() << "Run by Mayhem with MAYHEM_SCENARIO set.";
  }
  std::ifstream in{path};
  const wpi::json scenario = wpi::json::parse(in);
  std::optional<RobotHarness> harness;
  RobotHarness& h = MakeHarness(harness, scenario.value("alliance", std::string{"blue"}) == "red",
                                scenario.value("field", false));
  Runner runner{h};
  for (const auto& step : scenario.at("steps")) runner.Run(step);
  if (std::getenv("MAYHEM_SESSION") != nullptr) {
    auto reply = [](const wpi::json& j) { std::cout << "@@mayhem " << j.dump() << std::endl; };
    reply(runner.Snapshot(wpi::json::object()));
    for (std::string line; std::getline(std::cin, line);) {
      if (line.empty()) continue;
      wpi::json request;
      try {
        request = wpi::json::parse(line);
        if (request.value("quit", false)) break;
        for (const auto& step : request.value("steps", wpi::json::array())) runner.Run(step);
        reply(runner.Snapshot(request));
      } catch (const std::exception& e) {
        reply({{"error", e.what()}, {"time", runner.Time()}});
      }
    }
  }
  wpi::json result = {{"seconds", runner.Time()}, {"waits", runner.Waits()}};
#ifdef MAYHEM_PROBE_PHYSICS
  result["physics"] = runner.Physics();
#endif
  h.Disable();
  h.Step(2);
  if (const char* out = std::getenv("MAYHEM_RESULT")) {
    std::ofstream{out} << result.dump(2);
  }
}
