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
#include <initializer_list>
#include <iostream>
#include <iterator>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

#include "RobotHarness.h"
#if __has_include("sim/PhysicsWorld.h")
#include "sim/PhysicsWorld.h"
#define MAYHEM_PROBE_PHYSICS 1
#endif

// The names WPILib 2027 moved or renamed, and its test framework (2026: GoogleTest, 2027: Catch2).
#if __has_include(<wpi/driverstation/RobotState.hpp>)
#define MAYHEM_PROBE_2027 1
#include <wpi/driverstation/MatchState.hpp>
#include <wpi/driverstation/RobotState.hpp>
#include <wpi/hal/SimDevice.hpp>
#include <wpi/nt/GenericEntry.hpp>
#include <wpi/nt/NetworkTableInstance.hpp>
#include <wpi/nt/NetworkTableValue.hpp>
#include <wpi/simulation/AnalogInputSim.hpp>
#include <wpi/simulation/DIOSim.hpp>
#include <wpi/simulation/DriverStationSim.hpp>
#include <wpi/simulation/SimDeviceSim.hpp>
#include <wpi/util/json.hpp>
#else
#include <frc/DriverStation.h>
#include <frc/simulation/AnalogInputSim.h>
#include <frc/simulation/DIOSim.h>
#include <frc/simulation/DriverStationSim.h>
#include <frc/simulation/SimDeviceSim.h>
#include <hal/SimDevice.h>
#include <networktables/GenericEntry.h>
#include <networktables/NetworkTableInstance.h>
#include <networktables/NetworkTableValue.h>
#include <wpi/json.h>
#endif
#if __has_include(<gtest/gtest.h>)
#include <gtest/gtest.h>
#define MAYHEM_PROBE_TEST TEST(MayhemReviewProbe, Scenario)
#define MAYHEM_PROBE_SKIP(why) GTEST_SKIP() << why
#define MAYHEM_PROBE_FAIL(why) ADD_FAILURE() << why
#else
#include <catch2/catch_test_macros.hpp>
#define MAYHEM_PROBE_TEST TEST_CASE("MayhemReviewProbe.Scenario")
#define MAYHEM_PROBE_SKIP(why) SKIP(why)
#define MAYHEM_PROBE_FAIL(why) FAIL_CHECK(why)
#endif

namespace {
#ifdef MAYHEM_PROBE_2027
namespace ntc = wpi::nt;
namespace wsim = wpi::sim;
using SimValue = wpi::hal::SimValue;
using Json = wpi::util::json;
using DS = wpi::RobotState;
double MatchTime() { return wpi::MatchState::GetMatchTime().value(); }
void SetGameData(const std::string& text) { wsim::DriverStationSim::SetGameData(text); }
void SetStation(bool red, int number) {
  using S = wpi::hal::AllianceStationID;
  static constexpr S kRed[] = {S::RED_1, S::RED_2, S::RED_3}, kBlue[] = {S::BLUE_1, S::BLUE_2, S::BLUE_3};
  wsim::DriverStationSim::SetAllianceStationId((red ? kRed : kBlue)[number - 1]);
}
bool IsBool(const Json& j) { return j.is_bool(); }
bool Bool(const Json& j) { return j.get_bool(); }
double Num(const Json& j) { return j.get_number(); }
std::string Str(const Json& j) { return j.get_string(); }
const std::vector<Json>& List(const Json& j) { return j.get_array(); }
Json Parse(const std::string& text) { return Json::parse_or_throw(text); }
std::string Dump(const Json& j, bool pretty = false) { return pretty ? j.to_string_pretty() : j.to_string(); }
#else
namespace ntc = nt;
namespace wsim = frc::sim;
using SimValue = hal::SimValue;
using Json = wpi::json;
using DS = frc::DriverStation;
double MatchTime() { return DS::GetMatchTime().value(); }
void SetGameData(const std::string& text) { wsim::DriverStationSim::SetGameSpecificMessage(text); }
void SetStation(bool red, int number) {
  static constexpr HAL_AllianceStationID kRed[] = {HAL_AllianceStationID_kRed1, HAL_AllianceStationID_kRed2,
                                                   HAL_AllianceStationID_kRed3};
  static constexpr HAL_AllianceStationID kBlue[] = {HAL_AllianceStationID_kBlue1, HAL_AllianceStationID_kBlue2,
                                                    HAL_AllianceStationID_kBlue3};
  wsim::DriverStationSim::SetAllianceStationId((red ? kRed : kBlue)[number - 1]);
}
bool IsBool(const Json& j) { return j.is_boolean(); }
bool Bool(const Json& j) { return j.get<bool>(); }
double Num(const Json& j) { return j.get<double>(); }
std::string Str(const Json& j) { return j.get<std::string>(); }
const Json& List(const Json& j) { return j; }
Json Parse(const std::string& text) { return Json::parse(text); }
std::string Dump(const Json& j, bool pretty = false) { return j.dump(pretty ? 2 : -1); }
#endif
double NumOr(const Json& j, const char* key, double other) { return j.contains(key) ? Num(j.at(key)) : other; }
bool BoolOr(const Json& j, const char* key, bool other) { return j.contains(key) ? Bool(j.at(key)) : other; }
std::string StrOr(const Json& j, const char* key, const std::string& other) {
  return j.contains(key) ? Str(j.at(key)) : other;
}
std::vector<std::string> StrList(const Json& j) {
  std::vector<std::string> out;
  for (const auto& e : List(j)) out.push_back(Str(e));
  return out;
}
Json Object(std::initializer_list<std::pair<const char*, Json>> entries) {
  Json out = Json::object();
  for (const auto& [key, value] : entries) out[key] = value;
  return out;
}

// The harness says which controller the robot is driven with.
using XSim = std::remove_cvref_t<decltype(std::declval<RobotHarness&>().Driver())>;

template <typename C>
void SetTrigger(C& c, bool left, double value) {
  if constexpr (requires { c.SetLeftTriggerAxis(value); }) {
    left ? c.SetLeftTriggerAxis(value) : c.SetRightTriggerAxis(value);
  } else {
    left ? c.SetLeftTrigger(value) : c.SetRightTrigger(value);
  }
}

/** The four letter buttons and the two in the middle, which WPILib 2027's Gamepad names by position. */
template <typename C>
bool SetFaceButton(C& c, const std::string& b, bool down) {
  if constexpr (requires { c.SetAButton(down); }) {
    if (b == "A") c.SetAButton(down);
    else if (b == "B") c.SetBButton(down);
    else if (b == "X") c.SetXButton(down);
    else if (b == "Y") c.SetYButton(down);
    else return false;
  } else {
    if (b == "A") c.SetFaceDownButton(down);
    else if (b == "B") c.SetFaceRightButton(down);
    else if (b == "X") c.SetFaceLeftButton(down);
    else if (b == "Y") c.SetFaceUpButton(down);
    else return false;
  }
  return true;
}
template <typename C>
bool SetMenuButton(C& c, const std::string& b, bool down) {
  if (b != "Back" && b != "Start") return false;
  if constexpr (requires { c.SetBackButton(down); }) {
    b == "Back" ? c.SetBackButton(down) : c.SetStartButton(down);
  } else {
    b == "Back" ? c.SetViewButton(down) : c.SetMenuButton(down);
  }
  return true;
}
template <typename C>
bool SetDpad(C& c, const std::string& b, bool down) {
  const int angle = b == "Up" ? 0 : b == "Right" ? 90 : b == "Down" ? 180 : b == "Left" ? 270 : -1;
  if (angle < 0) return false;
  if constexpr (requires { c.SetDpadUpButton(down); }) {
    if (angle == 0) c.SetDpadUpButton(down);
    else if (angle == 90) c.SetDpadRightButton(down);
    else if (angle == 180) c.SetDpadDownButton(down);
    else c.SetDpadLeftButton(down);
  } else {
    c.SetPOV(down ? angle : -1);
  }
  return true;
}

void SetButton(XSim& c, const std::string& b, bool down) {
  if (b == "LB") c.SetLeftBumperButton(down);
  else if (b == "RB") c.SetRightBumperButton(down);
  else if (b == "LS") c.SetLeftStickButton(down);
  else if (b == "RS") c.SetRightStickButton(down);
  else if (b == "LT" || b == "RT") SetTrigger(c, b == "LT", down ? 1.0 : 0.0);
  else if (!SetFaceButton(c, b, down) && !SetMenuButton(c, b, down) && !SetDpad(c, b, down))
    MAYHEM_PROBE_FAIL("Unknown button " + b);
}

void SetAxis(XSim& c, const std::string& axis, double value) {
  if (axis == "leftX") c.SetLeftX(value);
  else if (axis == "leftY") c.SetLeftY(value);
  else if (axis == "rightX") c.SetRightX(value);
  else if (axis == "rightY") c.SetRightY(value);
  else if (axis == "leftTrigger" || axis == "rightTrigger") SetTrigger(c, axis == "leftTrigger", value);
  else MAYHEM_PROBE_FAIL("Unknown axis " + axis);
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

Json NtJson(const ntc::Value& v) {
  if (v.IsBoolean()) return v.GetBoolean();
  if (v.IsDouble()) return v.GetDouble();
  if (v.IsFloat()) return v.GetFloat();
  if (v.IsInteger()) return static_cast<int64_t>(v.GetInteger());
  if (v.IsString()) return std::string{v.GetString()};
  if (v.IsBooleanArray()) {
    Json a = Json::array();
    for (int b : v.GetBooleanArray()) a.emplace_back(Json(b != 0));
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
    if (raw.empty() || raw.size() % 8 != 0) return Object({{"bytes", static_cast<int64_t>(raw.size())}});
    std::vector<double> doubles(raw.size() / 8);
    std::memcpy(doubles.data(), raw.data(), raw.size());
    return Object({{"doubles", Json(doubles)}});
  }
  return nullptr;
}

Json HalJson(const HAL_Value& v) {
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
    for (auto& t : ntc::NetworkTableInstance::GetDefault().GetTopics(prefix)) out.push_back(t.GetName());
    return out;
  }
  std::optional<Json> Get(const std::string& name) {
    auto it = m_entries.find(name);
    if (it == m_entries.end()) {
      auto topic = ntc::NetworkTableInstance::GetDefault().GetTopic(name);
      if (!topic.Exists()) return std::nullopt;
      it = m_entries.emplace(name, topic.GetGenericEntry()).first;
    }
    const ntc::Value v = it->second.Get();
    if (!v.IsValid()) return std::nullopt;
    return NtJson(v);
  }
  /** The topic a waitUntil names: an exact topic, or the first one ending with /<candidate>. */
  std::optional<std::string> Resolve(const std::vector<std::string>& candidates) {
    for (const auto& c : candidates)
      if (!c.empty() && c[0] == '/' && ntc::NetworkTableInstance::GetDefault().GetTopic(c).Exists()) return c;
    const auto all = Names("");
    for (const auto& c : candidates) {
      const std::string tail = c[0] == '/' ? c : "/" + c;
      for (const auto& n : all)
        if (n.size() >= tail.size() && n.compare(n.size() - tail.size(), tail.size(), tail) == 0) return n;
    }
    return std::nullopt;
  }

 private:
  std::map<std::string, ntc::GenericEntry> m_entries;
};

bool Matches(const Json& v, const std::string& op, const std::string& want) {
  double num = 0;
  bool isNum = false;
  if (v.is_number()) {
    num = Num(v);
    isNum = true;
  } else if (IsBool(v) && (op == "above" || op == "below")) {
    num = Bool(v) ? 1 : 0;
    isNum = true;
  }
  char* end = nullptr;
  const double w = std::strtod(want.c_str(), &end);
  const bool wantNum = end && *end == '\0' && !want.empty();
  if (op == "above") return isNum && wantNum && num > w;
  if (op == "below") return isNum && wantNum && num < w;
  if (isNum && wantNum) return std::abs(num - w) <= 1e-6 * std::max(1.0, std::abs(w));
  if (IsBool(v)) return (want == "true") == Bool(v) && (want == "true" || want == "false");
  if (v.is_string()) return Str(v) == want;
  return Dump(v) == want;
}

class Runner {
 public:
  explicit Runner(RobotHarness& h) : m_h(h) {}

  void Run(const Json& step) {
    const std::string kind = Str(step.at("kind"));
    if (kind == "wait") {
      Loops(static_cast<int>(std::lround(Num(step.at("seconds")) / 0.02)));
    } else if (kind == "waitUntil") {
      WaitUntil(step);
    } else if (kind == "mode") {
      const std::string mode = Str(step.at("mode"));
      if (mode == "teleop") m_h.Teleop();
      else if (mode == "auto") m_h.Autonomous();
      else m_h.Disable();
    } else if (kind == "auto") {
      m_h.C().GetAutoChooser().Select(Str(step.at("name")));
    } else if (kind == "button") {
      SetButton(Controller(static_cast<int>(NumOr(step, "controller", 0))), Str(step.at("button")), Bool(step.at("down")));
    } else if (kind == "axis") {
      SetAxis(Controller(static_cast<int>(NumOr(step, "controller", 0))), Str(step.at("axis")), Num(step.at("value")));
    } else if (kind == "matchTime") {
      m_matchTime = Num(step.at("seconds"));
      wsim::DriverStationSim::SetMatchTime(*m_matchTime);
    } else if (kind == "gameData") {
      SetGameData(Str(step.at("text")));
    } else if (kind == "fms") {
      wsim::DriverStationSim::SetFmsAttached(Bool(step.at("on")));
    } else if (kind == "estop") {
      wsim::DriverStationSim::SetEStop(Bool(step.at("on")));
    } else if (kind == "station") {
      SetStation(Str(step.at("alliance")) == "red", std::clamp(static_cast<int>(Num(step.at("number"))), 1, 3));
    } else if (kind == "device") {
      Device(step);
    } else {
      MAYHEM_PROBE_FAIL("Unknown step " + kind);
    }
    wsim::DriverStationSim::NotifyNewData();
  }

  /** The robot's state now: what a live session returns after each request. */
  Json Snapshot(const Json& request) {
    Json s = Object({{"time", m_t},
                     {"mode", DS::IsDisabled() ? "disabled" : DS::IsAutonomous() ? "auto" : "teleop"},
                     {"matchTime", MatchTime()},
                     {"estop", DS::IsEStopped()}});
    Json states = Json::object();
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
    const Json p = s["physics"].at("end");
    s["pose"] = Object({{"x", p.at(0)}, {"y", p.at(1)}, {"heading", p.at(2)}});
#endif
    if (request.contains("read")) {
      Json values = Json::object();
      int n = 0;
      for (const auto& q : StrList(request.at("read"))) {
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
      const auto names = m_topics.Names(Str(request.at("topics")));
      s["topics"] = Json(names.size() > 500 ? std::vector<std::string>(names.begin(), names.begin() + 500) : names);
      if (names.size() > 500) s["topicsTruncated"] = static_cast<int64_t>(names.size());
    }
    if (BoolOr(request, "devices", false)) {
      Json devices = Json::object();
      wsim::SimDeviceSim::EnumerateDevices("", [&](const char* name, HAL_SimDeviceHandle handle) {
        Json values = Json::object();
        // HAL_SimValueDirection; its constants were renamed in 2027, their values were not.
        constexpr int kSimInput = 0, kSimOutput = 1;
        wsim::SimDeviceSim{handle}.EnumerateValues(
            [&](const char* key, HAL_SimValueHandle, int direction, const HAL_Value* value) {
              values[std::string{direction == kSimInput ? ">" : direction == kSimOutput ? "<" : "<>"} + key] =
                  HalJson(*value);
            });
        devices[name] = values;
      });
      s["devices"] = devices;
    }
    if (!m_newWaits.empty()) s["waits"] = m_newWaits;
    m_newWaits = Json::array();
    return s;
  }

  Json Physics() {
#ifdef MAYHEM_PROBE_PHYSICS
    const auto& m = sim::PhysicsWorld::Get().GetMetrics();
    const auto pose = sim::PhysicsWorld::Get().TruePose();
    return Object({{"tippedOver", m.tippedOver},     {"brownedOut", m.brownedOut},
            {"hits", m.hits},                 {"wallHits", m.wallHits},
            {"obstacleHits", m.obstacleHits}, {"beachedSeconds", m.beachedSeconds},
            {"minBatteryVolts", m.minBatteryVolts},
            {"maxTotalCurrent", m.maxTotalCurrent},
            {"shotsFired", m.shotsFired},     {"intaked", m.intaked},
            {"scoredOwnHub", m.scoredOwnHub},
            {"end", Json(std::vector<double>{pose.X().value(), pose.Y().value(), pose.Rotation().Radians().value()})}});
#else
    return nullptr;
#endif
  }

  double Time() const { return m_t; }
  const Json& Waits() const { return m_waits; }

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
    if (m_matchTime && DS::IsEnabled()) {
      m_matchTime = std::max(0.0, *m_matchTime - 0.02);
      wsim::DriverStationSim::SetMatchTime(*m_matchTime);
    }
    m_h.Step(1);
    m_t += 0.02;
  }

  void WaitUntil(const Json& step) {
    const std::vector<std::string> candidates = StrList(step.at("topics"));
    const std::string op = StrOr(step, "op", "is"), want = Str(step.at("value"));
    const int max = static_cast<int>(std::lround(NumOr(step, "seconds", 10.0) / 0.02));
    const double start = m_t;
    Json result = Object({{"text", StrOr(step, "text", "")}, {"from", start}, {"met", false}});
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
    m_waits.emplace_back(Json(result));
    m_newWaits.emplace_back(Json(result));
  }

  void Device(const Json& step) {
    const std::string type = Str(step.at("type")), device = Str(step.at("device")), value = Str(step.at("value"));
    if (type == "DIO") {
      wsim::DIOSim{std::stoi(device)}.SetValue(value == "true" || value == "1");
    } else if (type == "AI") {
      wsim::AnalogInputSim{std::stoi(device)}.SetVoltage(std::stod(value));
    } else {
      const std::string key = Str(step.at("key"));
      wsim::SimDeviceSim sim{device.c_str()};
      SimValue v = sim.GetValue(key.c_str());
      if (!v) {
        MAYHEM_PROBE_FAIL("No simulated device value " + device + " " + key);
        return;
      }
      HAL_Value now = v.GetValue();
      switch (now.type) {
        case HAL_BOOLEAN: now = HAL_MakeBoolean(value == "true" || value == "1"); break;
        case HAL_DOUBLE: now = HAL_MakeDouble(std::stod(value)); break;
        case HAL_ENUM: now = HAL_MakeEnum(std::stoi(value)); break;
        case HAL_INT: now = HAL_MakeInt(std::stoi(value)); break;
        case HAL_LONG: now = HAL_MakeLong(std::stoll(value)); break;
        default: MAYHEM_PROBE_FAIL("Can't set " + device + " " + key); return;
      }
      v.SetValue(now);
    }
  }

  RobotHarness& m_h;
  std::map<int, std::unique_ptr<XSim>> m_controllers;
  Topics m_topics;
  std::optional<double> m_matchTime;
  Json m_waits = Json::array();
  Json m_newWaits = Json::array();
  double m_t = 0;
};
}  // namespace

MAYHEM_PROBE_TEST {
  const char* path = std::getenv("MAYHEM_SCENARIO");
  if (path == nullptr) {
    MAYHEM_PROBE_SKIP("Run by Mayhem with MAYHEM_SCENARIO set.");
  }
  std::ifstream in{path};
  const Json scenario = Parse({std::istreambuf_iterator<char>{in}, {}});
  std::optional<RobotHarness> harness;
  RobotHarness& h = MakeHarness(harness, StrOr(scenario, "alliance", "blue") == "red",
                                BoolOr(scenario, "field", false));
  Runner runner{h};
  for (const auto& step : List(scenario.at("steps"))) runner.Run(step);
  if (std::getenv("MAYHEM_SESSION") != nullptr) {
    auto reply = [](const Json& j) { std::cout << "@@mayhem " << Dump(j) << std::endl; };
    reply(runner.Snapshot(Json::object()));
    for (std::string line; std::getline(std::cin, line);) {
      if (line.empty()) continue;
      Json request;
      try {
        request = Parse(line);
        if (BoolOr(request, "quit", false)) break;
        if (request.contains("steps"))
          for (const auto& step : List(request.at("steps"))) runner.Run(step);
        reply(runner.Snapshot(request));
      } catch (const std::exception& e) {
        reply(Object({{"error", std::string{e.what()}}, {"time", runner.Time()}}));
      }
    }
  }
  Json result = Object({{"seconds", runner.Time()}, {"waits", runner.Waits()}});
#ifdef MAYHEM_PROBE_PHYSICS
  result["physics"] = runner.Physics();
#endif
  h.Disable();
  h.Step(2);
  if (const char* out = std::getenv("MAYHEM_RESULT")) {
    std::ofstream{out} << Dump(result, true);
  }
}
