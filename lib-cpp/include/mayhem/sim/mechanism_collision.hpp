#pragma once
// mayhem::sim mechanism-vs-field collision: a robot's moving mechanisms (arm, elevator, wrist, a
// held game piece) against every solid of the field. Header-only, C++17, no dependencies.
//
// The robot declares its mechanisms once, as a MechanismBody: components in the order of its
// AdvantageScope robot model (joints.json / config.json components), each with collider shapes
// in the component's own frame (ColliderShape: spheres, capsules, boxes, hull point sets). Every
// step it gives the body the robot's world pose and the component poses it already computes and
// logs (robot frame, the same Pose3ds AdvantageScope draws).
//
// A season's game gives a FieldSolids: every solid a mechanism can touch, each with a name
// ("station_blue_right"), a group a person would call it by ("coral station", "alliance wall",
// "reef") and tags. Solids are convex prisms (Obstacles' kind), capsules (pipes, bars), triangle
// meshes (TriangleMesh, the field's CAD) and game-defined custom tests.
//
// MechanismBody::Overlap(solids) finds, per solid, the deepest penetration of any shape and says
// which component and shape it was. Blocking(before, after, slop) compares the overlaps before and
// after a motion (a joint step or a chassis step): the motion is blocked when it pushed a
// mechanism deeper into a group of solids than both the slop and where it was before, so a
// mechanism already touching can still move away. The robot sim applies a block the way the
// swerve appendages stop at an obstacle: it rejects the motion (puts its joints, or its chassis,
// back where they were and zeroes their speed), an inelastic contact at the last admissible pose.
//
// How shapes meet solids: each shape is a set of probe spheres (centre, radius) in its component's
// frame, built once when the shape is set:
//   Sphere   one probe.
//   Capsule  probes along the segment, at most `spacing[0]` (and the radius) apart.
//   Box      a lattice filling the box, at most `spacing` apart per axis, each probe of `radius`.
//   Hull     the points given (a sampled outline or point cloud), each of `radius`.
// A probe touches a solid when the sphere (radius + the solid's margin) overlaps it. Probes are
// world-transformed only for shapes whose bounding sphere reaches a solid's bounding box, so a
// mechanism away from everything costs one box test per shape and solid.
//
// Game options: a solid's `tags` and a shape's `passes` are bit sets; a shape goes through every
// solid whose tags it passes (e.g. the channel of a coral path where a reef post may pass). A
// custom solid (a game rule such as a coral's bore over a post) is tested only against shapes
// whose `role` bits it lists, with the whole shape in world coordinates.
#include "mayhem/sim/camera.hpp"
#include "mayhem/sim/field.hpp"
#include "mayhem/sim/mesh.hpp"
#include "mayhem/sim/swerve.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace mayhem::sim {

/** One collider shape of a mechanism component, in the component's frame (metres). */
struct ColliderShape {
  enum class Kind { Sphere, Capsule, Box, Hull };
  Kind kind = Kind::Sphere;
  /** Optional, for contact reports ("held coral"). */
  std::string name;
  /** Sphere: centre a. Capsule: ends a and b. Box: centre a, half extents b (component axes). */
  Vec3 a{0, 0, 0}, b{0, 0, 0};
  /** Sphere and capsule radius; for a box or hull, the radius of each probe (a skin). */
  double radius = 0;
  /** Largest gap between probes: a capsule uses spacing[0]; a box each axis's. */
  Vec3 spacing{0.025, 0.025, 0.025};
  /** Hull: the probe points. */
  std::vector<Vec3> points;
  /** Solid tags this shape goes through (game options, e.g. a coral path's open channel). */
  std::uint32_t passes = 0;
  /** Game-defined roles (e.g. a held coral) that custom solids test. */
  std::uint32_t role = 0;
  bool enabled = true;

  static ColliderShape Sphere(Vec3 centre, double radius) {
    ColliderShape s;
    s.kind = Kind::Sphere;
    s.a = centre;
    s.radius = radius;
    return s;
  }
  static ColliderShape Capsule(Vec3 a, Vec3 b, double radius) {
    ColliderShape s;
    s.kind = Kind::Capsule;
    s.a = a;
    s.b = b;
    s.radius = radius;
    return s;
  }
  /** A box from corner lo to corner hi (component frame), probes at most `spacing` apart. */
  static ColliderShape Box(Vec3 lo, Vec3 hi, Vec3 spacing = {0.025, 0.025, 0.025}, double radius = 0) {
    ColliderShape s;
    s.kind = Kind::Box;
    s.a = {(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2};
    s.b = {std::abs(hi[0] - lo[0]) / 2, std::abs(hi[1] - lo[1]) / 2, std::abs(hi[2] - lo[2]) / 2};
    s.spacing = spacing;
    s.radius = radius;
    return s;
  }
  static ColliderShape Hull(std::vector<Vec3> points, double radius = 0) {
    ColliderShape s;
    s.kind = Kind::Hull;
    s.points = std::move(points);
    s.radius = radius;
    return s;
  }
};

/** A shape in world coordinates, as custom solids see it. */
struct WorldShape {
  ColliderShape::Kind kind = ColliderShape::Kind::Sphere;
  std::uint32_t role = 0;
  /** Sphere: centre a. Capsule: ends a, b. Box: centre a. Hull: the first point. */
  Vec3 a{0, 0, 0}, b{0, 0, 0};
  double radius = 0;
};

/** Everything solid on a field that a mechanism can touch. */
class FieldSolids {
 public:
  enum class Kind { Prism, Capsule, Mesh, Custom };
  using CustomTest = std::function<SurfaceContact(const WorldShape&)>;
  struct Solid {
    std::string name;
    /** What a person calls it: "coral station", "alliance wall", "reef". Blocking compares groups. */
    std::string group;
    Kind kind = Kind::Prism;
    std::uint32_t tags = 0;
    /** Added to every probe's radius against this solid (a thin net, compliance if negative). */
    double margin = 0;
    bool enabled = true;
    /** Bounding box, margin included. */
    Vec3 lo{0, 0, 0}, hi{0, 0, 0};
    // Prism: convex CCW polygon from zMin to zMax.
    std::vector<Vec2> vertices;
    double zMin = 0, zMax = 0;
    double minX = 0, minY = 0, maxX = 0, maxY = 0;
    // Capsule.
    Vec3 a{0, 0, 0}, b{0, 0, 0};
    double radius = 0;
    // Mesh (not owned: it must outlive these solids).
    const TriangleMesh* mesh = nullptr;
    // Custom: tested against shapes whose role has any of these bits.
    std::uint32_t roles = 0;
    CustomTest custom;
  };

  /** A convex polygon (any winding) from zMin to zMax. Returns its index. */
  int AddPrism(std::string name, std::string group, std::vector<Vec2> vertices, double zMin, double zMax,
               std::uint32_t tags = 0, double margin = 0) {
    geometry::MakeCcw(vertices);
    Solid s;
    s.name = std::move(name);
    s.group = std::move(group);
    s.kind = Kind::Prism;
    s.tags = tags;
    s.margin = margin;
    s.vertices = std::move(vertices);
    s.zMin = zMin;
    s.zMax = zMax;
    s.minX = s.minY = 1e300;
    s.maxX = s.maxY = -1e300;
    for (const auto& v : s.vertices) {
      s.minX = std::min(s.minX, v[0]);
      s.maxX = std::max(s.maxX, v[0]);
      s.minY = std::min(s.minY, v[1]);
      s.maxY = std::max(s.maxY, v[1]);
    }
    s.lo = {s.minX - margin, s.minY - margin, zMin - margin};
    s.hi = {s.maxX + margin, s.maxY + margin, zMax + margin};
    return Push(std::move(s));
  }
  /** An lx by ly box centred at (cx, cy), turned by yaw, from zMin to zMax. */
  int AddBox(std::string name, std::string group, double cx, double cy, double yaw, double lx, double ly,
             double zMin, double zMax, std::uint32_t tags = 0, double margin = 0) {
    const auto corners = OrientedBox{cx, cy, yaw, lx / 2, ly / 2}.Corners();
    return AddPrism(std::move(name), std::move(group), {corners.begin(), corners.end()}, zMin, zMax, tags, margin);
  }
  /**
   * Every enabled prism of `obstacles` whose name `group` maps to a group (an empty group skips it),
   * with the same name. Perimeter walls are half-planes there; add walls as boxes instead.
   */
  void AddObstacles(const Obstacles& obstacles, const std::function<std::string(const std::string&)>& group,
                    std::uint32_t tags = 0, double margin = 0) {
    for (std::size_t i = 0; i < obstacles.Prisms().size(); ++i) {
      const auto& p = obstacles.Prisms()[i];
      if (!obstacles.Enabled(i)) continue;
      std::string g = group(p.name);
      if (g.empty()) continue;
      AddPrism(p.name, std::move(g), p.vertices, p.zMin, p.zMax, tags, margin);
    }
  }
  /** A capsule (a pipe, a bar) from a to b. */
  int AddCapsule(std::string name, std::string group, Vec3 a, Vec3 b, double radius, std::uint32_t tags = 0,
                 double margin = 0) {
    Solid s;
    s.name = std::move(name);
    s.group = std::move(group);
    s.kind = Kind::Capsule;
    s.tags = tags;
    s.margin = margin;
    s.a = a;
    s.b = b;
    s.radius = radius;
    const double r = radius + margin;
    for (int k = 0; k < 3; ++k) {
      s.lo[k] = std::min(a[k], b[k]) - r;
      s.hi[k] = std::max(a[k], b[k]) + r;
    }
    return Push(std::move(s));
  }
  /** A triangle mesh (the field's CAD), not owned: it must outlive these solids. */
  int AddMesh(std::string name, std::string group, const TriangleMesh& mesh, std::uint32_t tags = 0,
              double margin = 0) {
    Solid s;
    s.name = std::move(name);
    s.group = std::move(group);
    s.kind = Kind::Mesh;
    s.tags = tags;
    s.margin = margin;
    s.mesh = &mesh;
    const Vec3 lo = mesh.Lo(), hi = mesh.Hi();
    for (int k = 0; k < 3; ++k) {
      s.lo[k] = lo[k] - margin;
      s.hi[k] = hi[k] + margin;
    }
    return Push(std::move(s));
  }
  /**
   * A game rule as a solid: `test` gets each shape (world coordinates) whose role has any of
   * `roles` and whose bounding sphere reaches [lo, hi]; it returns the contact (depth > 0 touching).
   */
  int AddCustom(std::string name, std::string group, Vec3 lo, Vec3 hi, std::uint32_t roles, CustomTest test,
                std::uint32_t tags = 0) {
    Solid s;
    s.name = std::move(name);
    s.group = std::move(group);
    s.kind = Kind::Custom;
    s.tags = tags;
    s.lo = lo;
    s.hi = hi;
    s.roles = roles;
    s.custom = std::move(test);
    return Push(std::move(s));
  }
  void SetEnabled(int i, bool enabled) { solids_.at(static_cast<std::size_t>(i)).enabled = enabled; }
  const std::vector<Solid>& Solids() const { return solids_; }
  bool Empty() const { return solids_.empty(); }
  void Clear() { solids_.clear(); }

  /** A probe sphere (centre p, radius r) against solid i (not custom ones): depth > 0 overlapping. */
  SurfaceContact SphereContact(std::size_t i, const Vec3& p, double r) const {
    const Solid& s = solids_[i];
    SurfaceContact c;
    if (!s.enabled || p[0] + r < s.lo[0] || p[0] - r > s.hi[0] || p[1] + r < s.lo[1] || p[1] - r > s.hi[1] ||
        p[2] + r < s.lo[2] || p[2] - r > s.hi[2])
      return c;  // (the bounds include the margin)
    r += s.margin;
    switch (s.kind) {
      case Kind::Prism: return PrismContact(s, p, r);
      case Kind::Capsule: return CapsuleContact(s, p, r);
      case Kind::Mesh: {
        Vec3 q = p;
        s.mesh->ForEachContact(q, r, [&](const SurfaceContact& m) {
          if (m.depth > c.depth) c = m;
        });
        return c;
      }
      case Kind::Custom: break;
    }
    return c;
  }

 private:
  std::vector<Solid> solids_;

  int Push(Solid s) {
    solids_.push_back(std::move(s));
    return static_cast<int>(solids_.size()) - 1;
  }
  static SurfaceContact PrismContact(const Solid& s, const Vec3& p, double r) {
    // The same closest-point test as Obstacles::SphereVsPrism.
    SurfaceContact c;
    const double x = p[0], y = p[1], z = p[2];
    bool inside;
    Vec2 edgeNormal{0, 0};
    const Vec2 q = geometry::ClosestOnBoundary(s.vertices, {x, y}, inside, edgeNormal);
    if (inside && z >= s.zMin && z <= s.zMax) {
      const double side = std::hypot(x - q[0], y - q[1]), top = s.zMax - z, bottom = z - s.zMin;
      if (top <= side && top <= bottom) {
        c.depth = r + top;
        c.normal = {0, 0, 1};
        c.point = {x, y, s.zMax};
      } else if (bottom <= side) {
        c.depth = r + bottom;
        c.normal = {0, 0, -1};
        c.point = {x, y, s.zMin};
      } else {
        c.depth = r + side;
        c.normal = {edgeNormal[0], edgeNormal[1], 0};
        c.point = {q[0], q[1], z};
      }
      return c;
    }
    const Vec2 h = inside ? Vec2{x, y} : q;
    const double cz = std::clamp(z, s.zMin, s.zMax);
    const double dx = x - h[0], dy = y - h[1], dz = z - cz;
    const double dist = std::sqrt(dx * dx + dy * dy + dz * dz);
    if (dist < 1e-12) {
      c.depth = r;
      c.normal = {edgeNormal[0], edgeNormal[1], 0};
    } else {
      c.depth = r - dist;
      c.normal = {dx / dist, dy / dist, dz / dist};
    }
    c.point = {h[0], h[1], cz};
    return c;
  }
  static SurfaceContact CapsuleContact(const Solid& s, const Vec3& p, double r) {
    const Vec3 ab = vec::Sub(s.b, s.a);
    const double len2 = vec::Dot(ab, ab);
    const double t = len2 > 0 ? std::clamp(vec::Dot(vec::Sub(p, s.a), ab) / len2, 0.0, 1.0) : 0.0;
    const Vec3 q = vec::Add(s.a, vec::Scale(ab, t));
    const Vec3 d = vec::Sub(p, q);
    const double dist = vec::Norm(d);
    SurfaceContact c;
    c.depth = r + s.radius - dist;
    c.normal = dist > 1e-12 ? vec::Scale(d, 1 / dist) : Vec3{0, 0, 1};
    c.point = vec::Add(q, vec::Scale(c.normal, s.radius));
    return c;
  }
};

/** The deepest contact of a mechanism with one solid. */
struct MechanismContact {
  int solid = -1;
  std::string_view solidName, group;  // point into the FieldSolids
  int component = -1;
  std::string_view componentName;     // points into the MechanismBody
  int shape = -1;
  std::string_view shapeName;
  /** Penetration (m, > 0) and the normal pushing the mechanism out, world frame. */
  double depth = 0;
  Vec3 normal{0, 0, 1}, point{0, 0, 0};
};

/** Every solid a mechanism overlaps (one contact each, the deepest). */
struct MechanismOverlap {
  std::vector<MechanismContact> contacts;

  bool Empty() const { return contacts.empty(); }
  /** Deepest penetration into solids of `group` (0 if none). */
  double GroupDepth(std::string_view group) const {
    double d = 0;
    for (const auto& c : contacts)
      if (c.group == group) d = std::max(d, c.depth);
    return d;
  }
  /** Deepest penetration into solid i (0 if none). */
  double SolidDepth(int solid) const {
    for (const auto& c : contacts)
      if (c.solid == solid) return c.depth;
    return 0;
  }
  /** The deepest contact overall (nullptr if none). */
  const MechanismContact* Deepest() const {
    const MechanismContact* best = nullptr;
    for (const auto& c : contacts)
      if (!best || c.depth > best->depth) best = &c;
    return best;
  }
};

/** Whether a motion pushed a mechanism into a solid, and the contacts that did. */
struct MechanismBlock {
  bool blocked = false;
  /** The deepest contact that blocked. */
  MechanismContact contact;
  /** One contact per group the motion pushed into (its deepest), for counting and logging. */
  std::vector<MechanismContact> contacts;
  bool Blocks(std::string_view group) const {
    return std::any_of(contacts.begin(), contacts.end(), [&](const MechanismContact& c) { return c.group == group; });
  }
};

/**
 * A motion from `before` to `after` is blocked by a group of solids when it took the mechanism
 * deeper into that group than both `slop` and its depth there before: moving along or away from a
 * contact is allowed, pushing into one is not.
 */
inline MechanismBlock Blocking(const MechanismOverlap& before, const MechanismOverlap& after, double slop) {
  MechanismBlock out;
  for (const auto& c : after.contacts) {
    if (out.Blocks(c.group)) continue;
    const double now = after.GroupDepth(c.group);
    if (now <= std::max(slop, before.GroupDepth(c.group))) continue;
    for (const auto& d : after.contacts) {
      if (d.group == c.group && d.depth == now) {
        out.contacts.push_back(d);
        if (!out.blocked || d.depth > out.contact.depth) out.contact = d;
        out.blocked = true;
        break;
      }
    }
  }
  return out;
}

/** A robot's moving mechanisms as collider shapes on its model's components. */
class MechanismBody {
 public:
  /** A component (in the robot model's order). Returns its index. */
  int AddComponent(std::string name) {
    components_.push_back({std::move(name), {}});
    return static_cast<int>(components_.size()) - 1;
  }
  /** A collider shape on component c (its frame). Returns the shape's index. */
  int AddShape(int component, ColliderShape shape) {
    if (component < 0 || static_cast<std::size_t>(component) >= components_.size())
      throw std::out_of_range("MechanismBody::AddShape: no such component");
    Shape s;
    s.component = component;
    shapes_.push_back(std::move(s));
    SetShape(static_cast<int>(shapes_.size()) - 1, std::move(shape));
    return static_cast<int>(shapes_.size()) - 1;
  }
  /** Replaces shape i (e.g. a held piece that slides along its path); it stays on its component. */
  void SetShape(int i, ColliderShape shape) {
    Shape& s = shapes_.at(static_cast<std::size_t>(i));
    s.shape = std::move(shape);
    BuildProbes(s);
  }
  void SetShapeEnabled(int i, bool enabled) { shapes_.at(static_cast<std::size_t>(i)).shape.enabled = enabled; }
  const ColliderShape& GetShape(int i) const { return shapes_.at(static_cast<std::size_t>(i)).shape; }
  std::size_t ComponentCount() const { return components_.size(); }
  std::size_t ShapeCount() const { return shapes_.size(); }
  const std::string& ComponentName(int c) const { return components_.at(static_cast<std::size_t>(c)).name; }
  /** Probes of shape i (component frame): centre and radius. */
  std::size_t ProbeCount(int i) const { return shapes_.at(static_cast<std::size_t>(i)).probes.size(); }

  /**
   * The robot's world pose and each component's pose in the robot frame (the poses logged for
   * AdvantageScope's robot model), in component order. Missing components stay where they were.
   */
  void SetPoses(const RigidPose& robot, const std::vector<RigidPose>& components) {
    robot_ = robot;
    for (std::size_t i = 0; i < components_.size() && i < components.size(); ++i) components_[i].pose = components[i];
  }
  void SetPoses(const Pose3& robot, const std::vector<RigidPose>& components) {
    SetPoses(RigidPose{{robot.x, robot.y, robot.z}, vec::FromEuler(robot.roll, robot.pitch, robot.yaw)}, components);
  }
  /** One component's pose in the robot frame. */
  void SetComponentPose(int c, const RigidPose& pose) { components_.at(static_cast<std::size_t>(c)).pose = pose; }
  /** A component-frame point in world coordinates, at the poses last set. */
  Vec3 ToWorld(int c, const Vec3& p) const {
    const RigidPose w = rigid::Compose(robot_, components_.at(static_cast<std::size_t>(c)).pose);
    return vec::Add(w.position, rigid::Rotate(w.orientation, p));
  }

  /** Every solid the enabled shapes overlap at the poses last set (deepest contact per solid). */
  MechanismOverlap Overlap(const FieldSolids& solids) const {
    MechanismOverlap out;
    const auto& list = solids.Solids();
    if (list.empty() || shapes_.empty()) return out;
    // World pose of each component.
    world_.resize(components_.size());
    for (std::size_t c = 0; c < components_.size(); ++c) {
      const RigidPose w = rigid::Compose(robot_, components_[c].pose);
      world_[c] = {w.position, vec::ToMatrix(w.orientation)};
    }
    best_.assign(list.size(), MechanismContact{});
    for (std::size_t si = 0; si < shapes_.size(); ++si) {
      const Shape& s = shapes_[si];
      if (!s.shape.enabled || s.probes.empty()) continue;
      const Frame& f = world_[static_cast<std::size_t>(s.component)];
      const Vec3 centre = vec::Add(f.position, vec::Mul(f.rotation, s.centre));
      bool transformed = false;
      for (std::size_t i = 0; i < list.size(); ++i) {
        const FieldSolids::Solid& solid = list[i];
        if (!solid.enabled || (solid.tags & s.shape.passes) != 0) continue;
        if (solid.kind == FieldSolids::Kind::Custom && (solid.roles & s.shape.role) == 0) continue;
        if (!Touches(centre, s.reach, solid.lo, solid.hi)) continue;
        SurfaceContact deepest;
        if (solid.kind == FieldSolids::Kind::Custom) {
          deepest = solid.custom(World(s, f));
        } else {
          if (!transformed) {
            // The probes in the world, and their box (each probe's radius included).
            // In chunks of neighbouring probes, each with its box, so a thin solid (a pipe) is
            // tested only against the probes near it.
            probes_.resize(s.probes.size());
            const std::size_t chunks = (s.probes.size() + kChunk - 1) / kChunk;
            chunkLo_.assign(chunks + 1, Vec3{1e300, 1e300, 1e300});
            chunkHi_.assign(chunks + 1, Vec3{-1e300, -1e300, -1e300});
            for (std::size_t k = 0; k < s.probes.size(); ++k) {
              probes_[k] = vec::Add(f.position, vec::Mul(f.rotation, s.probes[k]));
              for (const std::size_t box : {k / kChunk, chunks}) {
                for (int a = 0; a < 3; ++a) {
                  chunkLo_[box][a] = std::min(chunkLo_[box][a], probes_[k][a] - s.radii[k]);
                  chunkHi_[box][a] = std::max(chunkHi_[box][a], probes_[k][a] + s.radii[k]);
                }
              }
            }
            transformed = true;
          }
          const std::size_t chunks = chunkLo_.size() - 1;
          if (!Overlaps(chunkLo_[chunks], chunkHi_[chunks], solid.lo, solid.hi)) continue;
          for (std::size_t box = 0; box < chunks; ++box) {
            if (!Overlaps(chunkLo_[box], chunkHi_[box], solid.lo, solid.hi)) continue;
            const std::size_t end = std::min(probes_.size(), (box + 1) * kChunk);
            for (std::size_t k = box * kChunk; k < end; ++k) {
              const SurfaceContact c = solids.SphereContact(i, probes_[k], s.radii[k]);
              if (c.depth > deepest.depth) deepest = c;
            }
          }
        }
        if (deepest.depth > 0 && deepest.depth > best_[i].depth) {
          auto& b = best_[i];
          b.solid = static_cast<int>(i);
          b.solidName = solid.name;
          b.group = solid.group;
          b.component = s.component;
          b.componentName = components_[static_cast<std::size_t>(s.component)].name;
          b.shape = static_cast<int>(si);
          b.shapeName = s.shape.name;
          b.depth = deepest.depth;
          b.normal = deepest.normal;
          b.point = deepest.point;
        }
      }
    }
    for (const auto& b : best_)
      if (b.solid >= 0) out.contacts.push_back(b);
    return out;
  }

 private:
  struct Component {
    std::string name;
    RigidPose pose;
  };
  struct Shape {
    int component = 0;
    ColliderShape shape;
    std::vector<Vec3> probes;
    std::vector<double> radii;
    Vec3 centre{0, 0, 0};  // bounding sphere, component frame
    double reach = 0;
  };
  struct Frame {
    Vec3 position{0, 0, 0};
    vec::Mat3 rotation{1, 0, 0, 0, 1, 0, 0, 0, 1};
  };
  std::vector<Component> components_;
  std::vector<Shape> shapes_;
  RigidPose robot_;
  mutable std::vector<Frame> world_;
  mutable std::vector<Vec3> probes_, chunkLo_, chunkHi_;
  static constexpr std::size_t kChunk = 16;

  static bool Overlaps(const Vec3& alo, const Vec3& ahi, const Vec3& blo, const Vec3& bhi) {
    return ahi[0] >= blo[0] && alo[0] <= bhi[0] && ahi[1] >= blo[1] && alo[1] <= bhi[1] && ahi[2] >= blo[2] &&
           alo[2] <= bhi[2];
  }
  mutable std::vector<MechanismContact> best_;

  static bool Touches(const Vec3& c, double r, const Vec3& lo, const Vec3& hi) {
    return c[0] + r >= lo[0] && c[0] - r <= hi[0] && c[1] + r >= lo[1] && c[1] - r <= hi[1] && c[2] + r >= lo[2] &&
           c[2] - r <= hi[2];
  }
  static WorldShape World(const Shape& s, const Frame& f) {
    WorldShape w;
    w.kind = s.shape.kind;
    w.role = s.shape.role;
    w.radius = s.shape.radius;
    const auto at = [&](const Vec3& p) { return vec::Add(f.position, vec::Mul(f.rotation, p)); };
    w.a = at(s.shape.kind == ColliderShape::Kind::Hull && !s.shape.points.empty() ? s.shape.points.front() : s.shape.a);
    w.b = s.shape.kind == ColliderShape::Kind::Capsule ? at(s.shape.b) : w.a;
    return w;
  }
  static void BuildProbes(Shape& s) {
    const ColliderShape& c = s.shape;
    s.probes.clear();
    s.radii.clear();
    const auto add = [&](const Vec3& p, double r) {
      s.probes.push_back(p);
      s.radii.push_back(r);
    };
    switch (c.kind) {
      case ColliderShape::Kind::Sphere: add(c.a, c.radius); break;
      case ColliderShape::Kind::Capsule: {
        const double len = vec::Norm(vec::Sub(c.b, c.a));
        double step = c.spacing[0] > 0 ? c.spacing[0] : 0.025;
        if (c.radius > 0) step = std::min(step, c.radius);
        const int n = std::max(1, static_cast<int>(std::ceil(len / step - 1e-9)));
        for (int k = 0; k <= n; ++k) add(vec::Add(c.a, vec::Scale(vec::Sub(c.b, c.a), static_cast<double>(k) / n)), c.radius);
        break;
      }
      case ColliderShape::Kind::Box: {
        int n[3];
        for (int k = 0; k < 3; ++k) {
          const double sp = c.spacing[k] > 0 ? c.spacing[k] : 0.025;
          n[k] = c.b[k] > 0 ? std::max(1, static_cast<int>(std::ceil(2 * c.b[k] / sp - 1e-9))) : 0;
        }
        const auto coord = [&](int k, int i) { return n[k] == 0 ? c.a[k] : c.a[k] - c.b[k] + 2 * c.b[k] * i / n[k]; };
        for (int i = 0; i <= n[0]; ++i)
          for (int j = 0; j <= n[1]; ++j)
            for (int l = 0; l <= n[2]; ++l) add({coord(0, i), coord(1, j), coord(2, l)}, c.radius);
        break;
      }
      case ColliderShape::Kind::Hull:
        for (const auto& p : c.points) add(p, c.radius);
        break;
    }
    // Bounding sphere about the probes' box centre.
    Vec3 lo{1e300, 1e300, 1e300}, hi{-1e300, -1e300, -1e300};
    for (const auto& p : s.probes)
      for (int k = 0; k < 3; ++k) {
        lo[k] = std::min(lo[k], p[k]);
        hi[k] = std::max(hi[k], p[k]);
      }
    if (s.probes.empty()) lo = hi = {0, 0, 0};
    s.centre = {(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2};
    s.reach = 0;
    for (std::size_t k = 0; k < s.probes.size(); ++k)
      s.reach = std::max(s.reach, vec::Norm(vec::Sub(s.probes[k], s.centre)) + s.radii[k]);
    // Custom solids see the shape itself: a capsule's or sphere's full radius.
    s.reach = std::max(s.reach, c.radius);
  }
};

}  // namespace mayhem::sim
