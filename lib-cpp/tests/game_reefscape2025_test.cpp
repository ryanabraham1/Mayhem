// The 2025 REEFSCAPE game (mayhem::games::reefscape2025): the field and its pieces, a coral sliding
// down a branch and counting at rest (and not past a face's algae), a coral settling in a trough,
// algae in the net and the processor, leave, and the human player's chute.
#include "mayhem/games/reefscape2025.hpp"
#include "sim_check.hpp"

using namespace mayhem;
using namespace mayhem::games::reefscape2025;
using sim::Vec3;

namespace {

constexpr double kDt = 0.001;
constexpr double kChute = station::kChuteHeight;

/** One second of the game with nothing else on the field (coral first, then algae). */
void Run(Game& game, double seconds) {
  const int steps = static_cast<int>(seconds / kDt + 0.5);
  for (int k = 0; k < steps; ++k) {
    game.StepLooseCoral();
    game.StepCoralOnBranches(kDt);
    game.StepCoralPhysics(kDt);
    game.StepAlgaeAndNet(kDt);
    game.match.time += kDt;
  }
}

void FieldAndPieces() {
  Score score;
  Game game(true, {}, score);
  game.PlaceFieldPieces();
  SIM_CHECK(StartingAlgae().size() == 18, "12 reef algae and 6 staged: %zu", StartingAlgae().size());
  SIM_CHECK(game.ReefAndStagedAlgae().size() == 18, "fixed algae %zu", game.ReefAndStagedAlgae().size());
  SIM_CHECK(game.Coral().Pieces().size() == 6, "six staged coral %zu", game.Coral().Pieces().size());
  for (const auto& p : game.Coral().Pieces()) SIM_CHECK(p.state == sim::CylinderState::Standing, "staged coral stands");
  // Red is blue rotated about the field centre.
  const auto blue = BranchTip(false, 0, true, 4), red = BranchTip(true, 0, true, 4);
  SIM_NEAR(blue.x + red.x, kFieldLength, 1e-12, "branch x");
  SIM_NEAR(blue.y + red.y, kFieldWidth, 1e-12, "branch y");
  // Reef algae: high on AB, low on CD.
  SIM_NEAR(game.ReefAndStagedAlgae()[0].z, reef::kHighAlgaeHeight, 1e-12, "AB algae high");
  SIM_NEAR(game.ReefAndStagedAlgae()[1].z, reef::kLowAlgaeHeight, 1e-12, "CD algae low");
}

/** A coral lined up over a free L4 post, let go: onto the post, down it, counted at rest. */
void CoralOnL4Post() {
  Score score;
  Game game(true, {}, score);
  game.PlaceFieldPieces();
  game.match = {0.0, true, false};
  const int face = 3;  // GH: low algae (on L2), so L4 is free
  const auto& post = reef::kBranchPipes[reef::kL4Post];
  const Vec3 tip = PipePoint(false, face, 1.0, post.r1, post.z1);
  // Centred a little above the tip, axis vertical.
  const Vec3 c{tip[0], tip[1], tip[2] + coral::kLengthM / 2 - 0.005};
  const int piece = game.Coral().Spawn(CoralPoseAlong(c, {0, 0, 1}));
  SIM_CHECK(game.TryBranch(piece, c, {0, 0, -1}, {0, 0, -0.5}), "the post goes into the bore");
  SIM_CHECK(game.BranchScored(false, face, true, 4), "GH left L4 taken");
  Run(game, 1.0);
  SIM_CHECK(score.coralScored[3] == 1, "L4 counted %d", score.coralScored[3]);
  SIM_CHECK(score.points == points::kCoralAuto[3] && score.autoPoints == points::kCoralAuto[3], "7 auto points: %d",
            score.points);
  // Sideways (not lined up) it does not go on.
  const Vec3 c2 = PipePoint(false, face, -1.0, post.r1, post.z1);
  const int other = game.Coral().Spawn(CoralPoseAlong(c2, {1, 0, 0}));
  SIM_CHECK(!game.TryBranch(other, c2, {1, 0, 0}, {0, 0, 0}), "a sideways coral does not go on");
}

/** The face's algae rests on its level's branches: a coral cannot go on there until it is off. */
void AlgaeBlocksItsLevel() {
  Score score;
  Game game(true, {}, score);
  game.PlaceFieldPieces();
  const int face = 0;  // AB: high algae, on the L3 branches
  const auto& l3 = reef::kBranchPipes[2];
  const Vec3 base = PipePoint(false, face, 1.0, l3.r0, l3.z0), tip = PipePoint(false, face, 1.0, l3.r1, l3.z1);
  const Vec3 up = Game::Normalized(sim::vec::Sub(tip, base));
  const Vec3 c = sim::vec::Add(tip, sim::vec::Scale(up, coral::kLengthM / 2 - 0.005));
  const int piece = game.Coral().Spawn(CoralPoseAlong(c, up));
  SIM_CHECK(!game.TryBranch(piece, c, sim::vec::Scale(up, -1), {0, 0, 0}), "blocked by the AB algae");
  SIM_CHECK(score.coralBlockedByAlgae == 1, "counted once: %d", score.coralBlockedByAlgae);
  game.ReleaseFixedAlgae(0, {0.5, 0, 0});
  SIM_CHECK(!game.ReefAlgaePresent(false, face), "AB algae off");
  SIM_CHECK(game.TryBranch(piece, c, sim::vec::Scale(up, -1), {0, 0, 0}), "then it goes on");
}

/** An algae dropped onto the blue half of the net (red's net) counts for red only. */
void AlgaeInTheNet() {
  Score score;
  Game game(true, {}, score);
  game.PlaceFieldPieces();
  game.match = {0.0, false, true};
  const double y = kFieldWidth - (barge::kBlueNetMinY + barge::kBlueNetMaxY) / 2;  // red's side
  game.Algae().Launch({barge::kNetX, y, barge::kRimHeight + 0.4}, {0, 0, 0});
  Run(game, 1.5);
  SIM_CHECK(score.algaeNet == 1 && score.points == points::kNet, "net counted for red: %d (%d pts)", score.algaeNet,
            score.points);
  Score blue;
  Game other(true, {}, blue);
  other.PlaceFieldPieces();
  other.match = {0.0, false, false};
  other.Algae().Launch({barge::kNetX, y, barge::kRimHeight + 0.4}, {0, 0, 0});
  Run(other, 1.5);
  SIM_CHECK(blue.algaeNet == 0 && blue.points == 0, "not blue's: %d", blue.algaeNet);
}

/** An algae rolled into the processor opening counts; one against the wall beside it does not. */
void AlgaeInTheProcessor() {
  Score score;
  Game game(true, {}, score);
  game.PlaceFieldPieces();
  game.match = {0.0, false, false};
  const double z = (processor::kOpeningBottom + processor::kOpeningTop) / 2;
  game.Algae().Launch({processor::kBlueX, 0.6, z}, {0, -3.0, 0.9});
  Run(game, 1.0);
  SIM_CHECK(score.algaeProcessor == 1 && score.points == points::kProcessor, "processor %d (%d pts)",
            score.algaeProcessor, score.points);
  Score wall;
  Game beside(true, {}, wall);
  beside.PlaceFieldPieces();
  beside.Algae().Launch({processor::kBlueX + 1.0, 0.6, z}, {0, -3.0, 0.9});
  Run(beside, 1.0);
  SIM_CHECK(wall.algaeProcessor == 0, "beside the opening: %d", wall.algaeProcessor);
}

/** Leave: bumpers fully past the starting line at the end of AUTO, once. */
void Leave() {
  Score score;
  Game game(true, {}, score);
  game.AssessLeave(kStartingLineX - 0.40, 0.84, false);
  SIM_CHECK(!score.left, "bumpers still on the line");
  game.AssessLeave(kStartingLineX - 0.43, 0.84, false);
  SIM_CHECK(score.left && score.points == points::kLeave, "left: %d", score.points);
  game.AssessLeave(kFieldLength - kStartingLineX + 0.43, 0.84, true);
  SIM_CHECK(score.points == points::kLeave, "only once: %d", score.points);
}

/** The human player: one coral per visit, after the delay, only while the robot is still there. */
void HumanPlayer() {
  Score score;
  Game game(true, {}, score);
  const auto exits = ChuteExits(false);
  SIM_CHECK(game.NearChute({exits[0].x, exits[0].y, exits[0].z}, 0.3, false) == 0, "at the left chute");
  SIM_CHECK(game.NearChute({3, 3, 1}, 0.3, false) == -1, "nowhere near");
  int drops = 0;
  for (int k = 0; k < 1000; ++k) drops += game.StationReady(kDt, true, k > 100, 0.35);
  SIM_CHECK(drops == 1, "one coral per visit: %d", drops);
  for (int k = 0; k < 10; ++k) game.StationReady(kDt, false, false, 0.35);
  for (int k = 0; k < 340; ++k) drops += game.StationReady(kDt, true, true, 0.35);
  SIM_CHECK(drops == 1, "not before the delay: %d", drops);
  drops += game.StationReady(kDt, true, true, 0.35) ? 1 : 0;
  for (int k = 0; k < 20; ++k) drops += game.StationReady(kDt, true, true, 0.35);
  SIM_CHECK(drops == 2, "a second visit, a second coral: %d", drops);
  // The opening runs along the face: a robot waiting 0.5 m along it from the middle is at it.
  const auto chutes = Chutes(false);
  const double mx = (chutes[1].a.x + chutes[1].b.x) / 2, my = (chutes[1].a.y + chutes[1].b.y) / 2;
  const double ux = chutes[1].b.x - chutes[1].a.x, uy = chutes[1].b.y - chutes[1].a.y, ul = std::hypot(ux, uy);
  SIM_CHECK(game.NearChute({mx + 0.5 * ux / ul, my + 0.5 * uy / ul, kChute}, 0.3, false) == 1,
            "along the right chute's opening");
}

/**
 * Nobody there: the coral slides down the chute, end first, out over the lip and onto the carpet in
 * front of the station, in line with where it was dropped (each station, both alliances).
 */
void ChuteDrop() {
  for (bool red : {false, true}) {
    for (int k = 0; k < 2; ++k) {
      Score score;
      Game game(true, {}, score);
      game.PlaceFieldPieces();
      const auto chute = Chutes(red)[static_cast<std::size_t>(k)];
      const double t = 0.3;  // along the opening
      const Vec3 at{chute.a.x + t * (chute.b.x - chute.a.x), chute.a.y + t * (chute.b.y - chute.a.y),
                    chute.a.z + 0.1};
      const std::size_t before = game.Coral().Pieces().size();
      const int piece = game.DropFromChute(k, red, at);
      SIM_CHECK(game.Coral().Pieces().size() == before + 1, "one coral");
      // Over the lip and falling within 0.4 s (it starts a coral length up the chute at 1.2 m/s).
      Run(game, 0.4);
      const auto& early = game.Coral().Pieces()[static_cast<std::size_t>(piece)];
      const double past = (early.position[0] - at[0]) * chute.out[0] + (early.position[1] - at[1]) * chute.out[1];
      SIM_CHECK(past > 0 && early.position[2] < kChute, "%s %d: out of the chute: %.3f m past the lip, z %.3f",
                red ? "red" : "blue", k, past, early.position[2]);
      Run(game, 1.6);
      const auto& p = game.Coral().Pieces()[static_cast<std::size_t>(piece)];
      // On the carpet (lying, or standing on an end), in front of the face, near the drop.
      SIM_CHECK(p.position[2] < coral::kLengthM / 2 + 0.02, "%s %d: on the carpet, z %.3f", red ? "red" : "blue", k,
                p.position[2]);
      const double out = (p.position[0] - at[0]) * chute.out[0] + (p.position[1] - at[1]) * chute.out[1];
      SIM_CHECK(out > 0.0 && out < 1.0, "%s %d: in front of the station: %.3f m out", red ? "red" : "blue", k, out);
      const double along = std::hypot(p.position[0] - at[0] - out * chute.out[0], p.position[1] - at[1] - out * chute.out[1]);
      SIM_CHECK(along < 0.15, "%s %d: in line with the drop: %.3f m off", red ? "red" : "blue", k, along);
    }
  }
}

}  // namespace

int main() {
  FieldAndPieces();
  CoralOnL4Post();
  AlgaeBlocksItsLevel();
  AlgaeInTheNet();
  AlgaeInTheProcessor();
  Leave();
  HumanPlayer();
  ChuteDrop();
  return SimResult("game_reefscape2025");
}
