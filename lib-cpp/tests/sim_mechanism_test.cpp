// Mechanism colliders against the field's solids (sim/mechanism_collision.hpp), and both seasons'
// solids: a robot's arm stops at a coral station, an alliance wall, the reef's pipes, the barge,
// the HUB (its body and its CAD mesh above it), whatever it is, and says what it hit.
#include "mayhem/games/rebuilt2026.hpp"
#include "mayhem/games/reefscape2025.hpp"
#include "mayhem/sim/mechanism_collision.hpp"
#include "sim_check.hpp"

#include <chrono>
#include <string>

using namespace mayhem;
using sim::ColliderShape;
using sim::FieldSolids;
using sim::MechanismBody;
using sim::RigidPose;
using sim::Vec3;

namespace {

constexpr double kPi = 3.14159265358979323846;

/** A pose pitched up by `up` radians (WPILib: a rotation of -up about y), at (x, y, z). */
RigidPose Pitched(double x, double y, double z, double up) {
  return {{x, y, z}, sim::vec::FromEuler(0, -up, 0)};
}

/** One component carrying one shape, placed in the world by the robot pose alone. */
struct Probe {
  MechanismBody body;
  int shape;
  explicit Probe(ColliderShape s) {
    body.AddComponent("part");
    shape = body.AddShape(0, std::move(s));
  }
  sim::MechanismOverlap At(const FieldSolids& solids, double x, double y, double z) {
    body.SetPoses(RigidPose{{x, y, z}, {}}, {RigidPose{}});
    return body.Overlap(solids);
  }
};

void ShapesAndPoses() {
  // A capsule from the component origin 1 m along x, on a component pitched up 90 degrees on a
  // robot turned 90 degrees: it stands straight up.
  MechanismBody body;
  SIM_CHECK(body.AddComponent("base") == 0, "first component");
  SIM_CHECK(body.AddComponent("arm") == 1, "second component");
  const int arm = body.AddShape(1, ColliderShape::Capsule({0, 0, 0}, {1, 0, 0}, 0.05));
  body.SetPoses(RigidPose{{2, 3, 0}, sim::vec::FromEuler(0, 0, kPi / 2)}, {RigidPose{}, Pitched(0.5, 0, 0.2, kPi / 2)});
  const Vec3 tip = body.ToWorld(1, {1, 0, 0});
  SIM_NEAR(tip[0], 2.0, 1e-9, "tip x");
  SIM_NEAR(tip[1], 3.5, 1e-9, "tip y (the robot's x is the world's y)");
  SIM_NEAR(tip[2], 1.2, 1e-9, "tip z (pitched straight up)");
  SIM_CHECK(body.ProbeCount(arm) >= 41, "capsule probes at most 2.5 cm apart: %zu", body.ProbeCount(arm));
  // A box fills its volume at the spacing asked for.
  const int box = body.AddShape(0, ColliderShape::Box({0, -0.12, -0.21}, {0.775, 0.12, -0.07}, {0.025, 0.12, 0.07}));
  SIM_CHECK(body.ProbeCount(box) == 32 * 3 * 3, "box lattice 32 x 3 x 3: %zu", body.ProbeCount(box));

  // A slab overhead: the standing capsule reaches into it.
  FieldSolids solids;
  solids.AddBox("slab", "ceiling", 2, 3.5, 0, 0.4, 0.4, 1.15, 1.3);
  const auto overlap = body.Overlap(solids);
  SIM_CHECK(overlap.contacts.size() == 1, "one solid touched: %zu", overlap.contacts.size());
  if (!overlap.contacts.empty()) {
    const auto& c = overlap.contacts[0];
    SIM_CHECK(c.group == "ceiling" && c.solidName == "slab", "names the solid");
    SIM_CHECK(c.componentName == "arm" && c.shape == arm, "names the component and shape");
    SIM_NEAR(c.depth, 1.2 + 0.05 - 1.15, 1e-9, "depth: the capsule's end sphere into the slab");
    SIM_NEAR(c.normal[2], -1.0, 1e-9, "pushed down out of it");
  }
  body.SetShapeEnabled(arm, false);
  SIM_CHECK(body.Overlap(solids).Empty(), "a disabled shape touches nothing");
}

void EverySolidKind() {
  FieldSolids solids;
  solids.AddPrism("block", "block", {{0, 0}, {1, 0}, {1, 1}, {0, 1}}, 0, 1);
  solids.AddCapsule("pipe", "pipe", {3, 0, 0}, {3, 0, 2}, 0.02, 1u << 4);
  sim::TriangleMesh panel("panel");
  panel.AddQuad({5, -1, 0}, {5, 1, 0}, {5, 1, 2}, {5, -1, 2});
  solids.AddMesh("panel", "panel", panel);
  solids.AddPrism("net", "net", {{7, 0}, {8, 0}, {8, 1}, {7, 1}}, 1.0, 1.01, 0, 0.015);
  Probe p(ColliderShape::Sphere({0, 0, 0}, 0.05));
  SIM_NEAR(p.At(solids, 1.03, 0.5, 0.5).SolidDepth(0), 0.02, 1e-9, "sphere into a prism's side");
  SIM_NEAR(p.At(solids, 3.06, 0, 1).SolidDepth(1), 0.01, 1e-9, "sphere into a capsule");
  SIM_NEAR(p.At(solids, 5.03, 0, 1).SolidDepth(2), 0.02, 1e-9, "sphere into a mesh panel");
  SIM_NEAR(p.At(solids, 7.5, 0.5, 1.07).SolidDepth(3), 0.005, 1e-9, "a solid's margin makes it thicker");
  SIM_CHECK(p.At(solids, 2, 2, 0.5).Empty(), "nothing in between");
  // Passing a tag: the pipe is not there for this shape.
  auto through = ColliderShape::Sphere({0, 0, 0}, 0.05);
  through.passes = 1u << 4;
  Probe q(through);
  SIM_CHECK(q.At(solids, 3.06, 0, 1).Empty(), "a shape passes the solids it is told to");
  // A custom solid sees only the roles it lists, with the shape in world coordinates.
  int seen = 0;
  solids.AddCustom("rule", "rule", {9, -1, 0}, {11, 1, 2}, 1u << 2, [&](const sim::WorldShape& w) {
    ++seen;
    sim::SurfaceContact c;
    c.depth = w.b[2] - w.a[2];
    return c;
  });
  auto held = ColliderShape::Capsule({0, 0, 0}, {0, 0, 0.3}, 0.05);
  held.role = 1u << 2;
  Probe r(held);
  SIM_NEAR(r.At(solids, 10, 0, 1).SolidDepth(4), 0.3, 1e-9, "custom rule gets the world capsule");
  SIM_CHECK(p.At(solids, 10, 0, 1).Empty() && seen == 1, "custom rule skips other roles");
  // Disabled solids are not there.
  solids.SetEnabled(0, false);
  SIM_CHECK(p.At(solids, 0.5, 0.5, 0.5).Empty(), "disabled solid");
}

void BlockingMotion() {
  FieldSolids solids;
  solids.AddBox("wall", "wall", 0, 0, 0, 1, 1, 0, 1);
  solids.AddBox("other", "other wall", 3, 0, 0, 1, 1, 0, 1);
  Probe p(ColliderShape::Sphere({0, 0, 0}, 0.05));
  const double slop = 0.007;
  const auto outside = p.At(solids, 0.56, 0, 0.5);
  const auto touching = p.At(solids, 0.547, 0, 0.5);
  const auto into = p.At(solids, 0.53, 0, 0.5);
  SIM_CHECK(!Blocking(outside, touching, slop).blocked, "within the slop: not blocked");
  const auto block = Blocking(outside, into, slop);
  SIM_CHECK(block.blocked && block.contact.solidName == "wall" && block.Blocks("wall"), "into the wall: blocked");
  SIM_CHECK(!Blocking(into, touching, slop).blocked, "backing out of a contact is free");
  SIM_CHECK(!Blocking(into, into, slop).blocked, "staying in a contact is free");
  SIM_CHECK(Blocking(touching, into, slop).blocked, "pushing further in is blocked");
  // Groups are separate: deep in one, a new contact with another still blocks.
  Probe big(ColliderShape::Sphere({0, 0, 0}, 1.0));
  const auto one = big.At(solids, 0.6, 0, 0.5);
  const auto both = big.At(solids, 1.6, 0, 0.5);
  const auto b = Blocking(one, both, slop);
  SIM_CHECK(b.blocked && b.Blocks("other wall") && !b.Blocks("wall"), "a new group blocks");
}

void Reefscape() {
  namespace rs = games::reefscape2025;
  namespace m = rs::mechanism;
  rs::Score score;
  rs::Game game(true, {}, score);
  const auto& solids = game.MechanismSolids();
  SIM_CHECK(!solids.Empty(), "the field has mechanism solids");
  Probe p(ColliderShape::Sphere({0, 0, 0}, 0.03));
  const auto group = [&](double x, double y, double z) {
    const auto o = p.At(solids, x, y, z);
    const auto* d = o.Deepest();
    return d ? std::string(d->group) : std::string();
  };
  // The blue right coral station: 1.2 m up, inside its corner triangle.
  SIM_CHECK(group(0.3, 0.3, 1.2) == m::kStation, "blue coral station: %s", group(0.3, 0.3, 1.2).c_str());
  SIM_CHECK(group(rs::kFieldLength - 0.3, rs::kFieldWidth - 0.3, 0.6) == m::kStation, "red coral station");
  // The alliance wall above the guardrails' height, between the stations.
  SIM_CHECK(group(0.01, 4.0, 1.6) == m::kAllianceWall, "blue alliance wall at 1.6 m: %s", group(0.01, 4.0, 1.6).c_str());
  SIM_CHECK(group(rs::kFieldLength - 0.01, 4.0, 1.6) == m::kAllianceWall, "red alliance wall");
  SIM_CHECK(group(0.01, 4.0, 2.2).empty(), "over the alliance wall");
  // Side guardrails, and the processor's opening in them.
  SIM_CHECK(group(3.0, 0.01, 0.3) == m::kFieldWall, "side wall");
  SIM_CHECK(group(3.0, 0.01, 0.6).empty(), "over the side wall");
  SIM_CHECK(group(rs::processor::kBlueX, 0.0, 0.4).empty(), "into the processor's opening");
  SIM_CHECK(group(rs::processor::kBlueX, 0.01, 0.1) == m::kProcessor, "below the processor's opening");
  // The reef: a pipe, the base, and open air between the branches.
  const auto l3 = rs::BranchTip(false, 0, true, 3);
  SIM_CHECK(group(l3.x, l3.y, l3.z) == m::kReef, "an L3 branch tip");
  const auto face = rs::FaceCenter(false, 0);
  SIM_CHECK(group(face.x, face.y, 0.2) == m::kReef, "the reef's base");
  const auto n = rs::FaceNormal(false, 0);
  SIM_CHECK(group(face.x + 0.3 * n.x, face.y + 0.3 * n.y, 1.0).empty(), "in front of a face");
  // The barge, with its 15 mm skin.
  SIM_CHECK(group(rs::barge::kNetX, rs::kFieldWidth / 2, 1.0) == m::kBarge, "barge centre support");

  // The open channel lets an L4 post through; the L4 arm still stops it.
  const auto post = rs::PipePoint(false, 0, 1.0, rs::reef::kBranchPipes[rs::reef::kL4Post].r0, 1.7);
  auto channel = ColliderShape::Sphere({0, 0, 0}, 0.0);
  channel.passes = m::kOpenChannel;
  Probe c(channel);
  SIM_CHECK(!p.At(solids, post[0], post[1], post[2]).Empty(), "an L4 post stops the arm");
  SIM_CHECK(c.At(solids, post[0], post[1], post[2]).Empty(), "the open channel passes the L4 post");
  const auto arm = rs::PipePoint(false, 0, 1.0, 0.66, 1.38 + (0.66 - 0.537) * (0.2 / 0.243));
  SIM_CHECK(!c.At(solids, arm[0], arm[1], arm[2]).Empty(), "the open channel does not pass the L4 arm");

  // A held coral: lined up over an L4 post it goes on (its bore), sideways it is stopped; it does
  // not catch on the other pipes or the base; it passes a coral station (the chute hands it over)
  // and hits a wall like anything else.
  const auto top = rs::PipePoint(false, 0, 1.0, 0.78, 1.83);
  const double half = rs::coral::kLengthM / 2;
  Probe coral(m::HeldCoral({0, 0, -half}, {0, 0, half}));
  SIM_CHECK(coral.At(solids, top[0], top[1], top[2]).Empty(), "a lined-up coral slides over the post");
  MechanismBody sideways;
  sideways.AddComponent("end effector");
  sideways.AddShape(0, m::HeldCoral({-half, 0, 0}, {half, 0, 0}));
  sideways.SetPoses(RigidPose{{top[0], top[1], 1.75}, {}}, {RigidPose{}});
  const auto struck = sideways.Overlap(solids);
  SIM_CHECK(struck.GroupDepth(m::kReef) > 0.01, "a sideways coral is stopped by the post: %.4f",
            struck.GroupDepth(m::kReef));
  SIM_CHECK(coral.At(solids, l3.x, l3.y, l3.z).Empty(), "a held coral passes the other pipes (its bore)");
  SIM_CHECK(coral.At(solids, 0.3, 0.3, 1.2).Empty(), "a held coral passes a coral station (its chute)");
  SIM_CHECK(!coral.At(solids, -0.05, 4.0, 1.0).Empty(), "a held coral hits the alliance wall");
  // A held algae passes the reef's pipes (it sits among them) and the barge (which strips it).
  Probe algae(m::HeldAlgae({0, 0, 0}));
  SIM_CHECK(algae.At(solids, l3.x, l3.y, l3.z).Empty(), "a held algae passes the pipes");
  SIM_CHECK(!algae.At(solids, 0.3, 0.3, 1.2).Empty(), "a held algae hits a coral station");

  // An empty carpet has none.
  rs::Score other;
  rs::Game empty(false, {}, other);
  SIM_CHECK(empty.MechanismSolids().Empty(), "no field, no solids");
}

void Rebuilt() {
  namespace rb = games::rebuilt2026;
  rb::Score score;
  rb::Game game({}, score);
  const auto& solids = game.MechanismSolids();
  Probe p(ColliderShape::Sphere({0, 0, 0}, 0.03));
  const auto group = [&](double x, double y, double z) {
    const auto o = p.At(solids, x, y, z);
    const auto* d = o.Deepest();
    return d ? std::string(d->group) : std::string();
  };
  const auto hub = rb::hub::Center(false);
  SIM_CHECK(group(hub[0], hub[1] + rb::hub::kHalf - 0.01, 1.0) == "hub", "the HUB's body");
  // Above the body (1.51 m) only the CAD mesh is there: its funnel rises to the 72 in rim.
  bool meshHit = false;
  for (const auto& c : p.At(solids, hub[0] - rb::hub::kHalf + 0.05, hub[1], 1.7).contacts)
    meshHit |= c.group == "hub" && c.solidName.rfind("hub_", 0) == 0;
  SIM_CHECK(meshHit, "the HUB's mesh above its body");
  SIM_CHECK(group(0.01, 4.0, 1.5) == "alliance wall", "blue alliance wall: %s", group(0.01, 4.0, 1.5).c_str());
  SIM_CHECK(group(3.0, 0.01, 0.3) == "field wall", "guardrail");
  SIM_CHECK(group(3.0, 2.0, 1.0).empty(), "open carpet");
}

/** An arm-sized body (900 probes) near the reef: the cost per Overlap stays small. */
void Cost() {
  namespace rs = games::reefscape2025;
  rs::Score score;
  rs::Game game(true, {}, score);
  MechanismBody body;
  for (int c = 0; c < 3; ++c) {
    body.AddComponent("stage " + std::to_string(c));
    body.AddShape(c, ColliderShape::Box({0, -0.12, -0.21}, {0.778, 0.12, -0.07}, {0.025, 0.12, 0.07}));
  }
  const auto face = rs::FaceCenter(false, 0);
  const auto n = rs::FaceNormal(false, 0);
  const int calls = 3000;
  const auto t0 = std::chrono::steady_clock::now();
  std::size_t touched = 0;
  for (int k = 0; k < calls; ++k) {
    const double up = 0.6 + 0.2 * k / calls;
    // An elevator pitched toward the reef, its stages 0.35 m apart: the upper two reach in among the
    // pipes.
    std::vector<RigidPose> stages;
    for (int c = 0; c < 3; ++c) {
      stages.push_back(Pitched(-0.238 + 0.35 * c * std::cos(up), 0, 0.343 + 0.35 * c * std::sin(up), up));
    }
    body.SetPoses(sim::Pose3{face.x + 0.5 * n.x, face.y + 0.5 * n.y, 0, 0, 0, std::atan2(-n.y, -n.x)}, stages);
    touched += body.Overlap(game.MechanismSolids()).contacts.size();
  }
  const double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count() / calls;
  std::printf("mechanism overlap near the reef: %.1f us per call (%zu contacts)\n", us, touched);
  SIM_CHECK(touched >= static_cast<std::size_t>(calls), "the elevator reaches the reef: %zu contacts", touched);
  if (kSimOptimized) SIM_CHECK(us < 100, "overlap at the reef costs %.1f us", us);
}

}  // namespace

int main() {
  ShapesAndPoses();
  EverySolidKind();
  BlockingMotion();
  Reefscape();
  Rebuilt();
  Cost();
  return SimResult("sim_mechanism");
}
