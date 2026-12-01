/**
 * ============================================================================
 * MAP MACHINERY
 * ============================================================================
 * Bridge geometry, road generation, shape lookups and validation.
 *
 * >>> To change the world, edit mapData.js - not this file. <<<
 *
 * World.js builds the geography from here, ZoneManager.js places content
 * markers, and the minimap draws it, so they can never disagree.
 *
 * See MAP.md for the full guide.
 * ============================================================================
 */

import {
  getOutline,
  boundingRadius,
  rayDistanceToBoundary,
  distanceToEdge,
  polygonBounds,
  insetPolygon,
  pointInPolygon
} from './shapes.js'
import { ISLANDS, BRIDGES } from './mapData.js'
import { SIGNAL_HOLD, turnDirection } from './vehicleLights.js'
import {
  massOf,
  contactBetween,
  impactResponse,
  separation,
  addKnock,
  stepKnock,
  speedAfterImpact,
  stunnedSpeed,
  PUSH_RATE,
  IMPACT_SPEED
} from './impacts.js'
import {
  BRIDGE_RISE,
  BRIDGE_CHANNEL,
  BRIDGE_DECK_THICKNESS,
  BOAT_AIR_DRAFT,
  CARGO_AIR_DRAFT,
  bridgeDeckProfile,
  bridgeClearance,
  bridgeFrame,
  bridgeDeckAt
} from './bridgeDeck.js'
import {
  sampleSpline,
  bowedPath,
  distanceToPath,
  chaikinSmooth,
  chaikinClosed,
  resamplePath,
  turningRadii,
  pathLength
} from './curves.js'
import {
  makeHeightField,
  hillHeight,
  coastFactor,
  roadProfile,
  roadNetworkProfile,
  terracePads,
  nearestOnPath,
  rectanglesOverlap,
  PAD_MARGIN,
  PAD_BLEND,
  ROAD_SHOULDER,
  ROAD_BLEND
} from './terrain.js'

// ---------------------------------------------------------------------------
// GLOBAL SETTINGS
// ---------------------------------------------------------------------------

/** Where the car spawns and respawns. Should sit on an island. */
export const SPAWN_POINT = { x: 0, y: 2, z: 0 }

/**
 * Where the car actually starts, with the ground taken into account.
 *
 * SPAWN_POINT's `y` is now a drop HEIGHT rather than an absolute one: put a
 * hill under the starting point and a fixed y would spawn the car inside it,
 * where it would either be flung out or fall through and respawn for ever.
 */
export function spawnPoint() {
  return {
    x: SPAWN_POINT.x,
    y: groundHeight(SPAWN_POINT.x, SPAWN_POINT.z) + SPAWN_POINT.y,
    z: SPAWN_POINT.z
  }
}

/** How thick the island slabs are, below the ground at that point. */
export const ISLAND_DEPTH = 8

/** Height of the sea surface. */
export const SEA_LEVEL = -1.4

/** Drive below this and the car respawns at SPAWN_POINT. */
export const FALL_LIMIT = -4.5



/** Default width of a road, and the clearance props keep from one. */
export const DEFAULT_ROAD_WIDTH = 7

/**
 * How wide an ARTERY is - the ring roads and the runs across the bridges.
 *
 * Mike: "I still see a bunch of traffic jams... Can we add multi-lane roads
 * for the main arteries of traffic?"
 *
 * Measured after the signals were fixed, genuine queueing is 49.8% of all
 * stopped time - up from 27.6%, not because it got worse but because the red
 * lights that used to dwarf it went from 60% to 32%. Queueing is what lane
 * capacity fixes, so this is now the right lever rather than a hunch.
 *
 * FOURTEEN, AND THE NUMBER IS DERIVED. Four lanes means each is `width / 4`
 * wide and the two carriageways in one direction sit `width / 4` apart. The
 * widest thing on the road is a bus at 2.5, so 3.5 leaves it half a metre
 * either side - the same clearance a bus has on a 7-unit two-lane street
 * today, which is the standard this world already drives at.
 *
 * Thirteen was tried first, because `mapData.js` already sets `ringWidth: 13`
 * on the speedway and reusing a number the map had already proved seemed
 * tidy. It puts two same-direction lanes 3.25 apart, against a
 * `LANE_SHARED_GAP` of 3.2 that exists to dedupe lanes which accidentally
 * share tarmac - a five-centimetre margin between "dual carriageway" and
 * "the same road counted twice". The gap is now told about deliberate
 * parallel lanes instead of being dodged, but 14 is still the honest width
 * for four lanes and 13 was only ever borrowed from a racing circuit.
 */
export const ARTERIAL_WIDTH = 14

/**
 * How big an island has to be before its ring becomes an artery.
 *
 * 75 sits between blog at 70, which cannot turn a 14-wide ribbon without
 * folding it, and stunt at 72 / speedway at 76 - both closed courses excluded
 * for other reasons - with the smallest island that DOES carry one being
 * skills at 79. See ringWidthOf() for the measurement.
 */
export const ARTERIAL_MIN_RADIUS = 75

/**
 * Default width of a bridge deck.
 *
 * Wider than the road running across it, so there is a concrete shoulder
 * either side with the railings outside that. It was 8.5 against a 7-unit
 * road - a 0.75 shoulder each side - and the road across a bridge is now
 * ARTERIAL_WIDTH, so this has to move with it or the carriageway hangs three
 * and a half units out over the water on each side with the parapet somewhere
 * underneath it.
 *
 * Stated as a derivation rather than a number for exactly that reason: the two
 * are not independent, and the last time this project let two surfaces that
 * have to meet pick their own heights it put a 30cm wall across a pier (see
 * PIER_DECK_Y).
 */
export const BRIDGE_SHOULDER = 0.75
export const DEFAULT_BRIDGE_WIDTH = ARTERIAL_WIDTH + BRIDGE_SHOULDER * 2

/**
 * How much automatic bridge-to-centre roads bow sideways.
 * 0 = dead straight spokes, 0.3 = quite winding. Islands can override
 * this with their own `roadCurve`.
 */
export const DEFAULT_ROAD_CURVE = 0.16

/** Samples per span when smoothing a road. Higher = smoother, more geometry. */
export const ROAD_SMOOTHNESS = 9

/**
 * Target gap between points along a road, in world units.
 *
 * Corner rounding works over roughly the length of the segments either
 * side of the corner, so this is really "how wide a corner may be". A
 * 7-unit road needs about 2 units of run to bend 30 degrees without the
 * inside edge folding over itself, which is what leaves gaps.
 */
export const ROAD_POINT_SPACING = 2.2

/**
 * How far in from the coast the ring road sits, as a fraction of the
 * island's reach. Bigger pulls the loop tighter to the middle.
 * Islands can override with `ringInset` (world units), or opt out with
 * `noRing: true`.
 *
 * It was 0.34, which put the ring at 68% of the way to the coast on average
 * and left roughly half of every island as empty grass behind the beach.
 * Mike's request was to use more land, and this is the half of it that is one
 * number: at 0.2 the loop reaches 82%, and because the town grid is clipped to
 * the ring, everything inside it gets the room too.
 *
 * The number is not the whole rule. See RING_SHORE_CLEAR.
 */
export const RING_INSET_FRACTION = 0.2

/**
 * However far out the fraction would put it, the ring keeps this much land
 * beyond its OUTER KERB - the pavement's edge, not the centre line.
 *
 * A fraction on its own is the wrong shape of rule for the wrong reason. It
 * keeps the loop in step with the coastline, which is exactly what it is for,
 * but the coastlines here are 'crescent', 'triangle' and 'long', and a fifth
 * of a long bearing is a lot of land while a fifth of a short one is not
 * enough to stand a road on. Sweeping the fraction alone from 0.34 down to 0.2
 * took ABOUT's tightest clearance from 8.5 units to 2.6 while the hub still
 * had 7.
 *
 * So the fraction says where the ring would like to be and this says where it
 * may not go, applied per bearing and re-applied after every smoothing pass -
 * because smoothing averages neighbouring radii, and averaging across a bay
 * pushes the loop back out over the water it was just pulled out of.
 */
export const RING_SHORE_CLEAR = 4

/**
 * Streets inside a town are narrower than the ring road and the bridge
 * roads, which reads as a hierarchy: main road round the edge, side
 * streets within.
 */
export const DEFAULT_STREET_WIDTH = 5.5

/** Shorter than this and a clipped street is a stub, not a road. */
export const MIN_STREET_LENGTH = 18

/** Pavement between the kerb and the building line. */
export const PAVEMENT_WIDTH = 2.4

/** Default footprint of a plot in a town row, and the gap between them. */
export const DEFAULT_PLOT_WIDTH = 9
export const DEFAULT_PLOT_DEPTH = 8
export const PLOT_GAP = 2.5

/** Back gardens: the strip between two rows of buildings back to back. */
export const BLOCK_GARDEN = 2

/**
 * How far apart the streets of a town grid run.
 *
 * DERIVED, and from the LARGEST thing that has to fit in a block, which is not
 * the houses.
 *
 * It was a flat 34 with a comment saying it "has to fit two rows of buildings
 * back to back plus their gardens - about 34 units for 8-deep buildings". The
 * houses come to 28.3, so the comment was six units out - and setting the
 * block to 28.3 immediately took the world from seven stations to four, with no
 * hospital anywhere in it, which quietly ends the ambulance run because there
 * is nowhere to take the patient. A 24-wide hospital wants 24 plus its
 * clearance both sides plus the street: 35.5.
 *
 * So 34 was right, for a reason nothing had written down. It is written down
 * now, and derived, so shrinking a station or widening a street moves the
 * streets to suit instead of silently emptying the town of fire engines.
 *
 * The density Mike asked for comes from the ring reaching 82% of the way to
 * the coast instead of 68%, and from four islands having street grids instead
 * of two - not from packing the streets tighter than the buildings.
 *
 * An island can still override it with `blockSize`.
 */
export const BLOCK_FOR_HOUSES =
  DEFAULT_STREET_WIDTH + PAVEMENT_WIDTH * 2 + DEFAULT_PLOT_DEPTH * 2 + BLOCK_GARDEN

export const BLOCK_FOR_CIVIC = 24 + 3 * 2 + DEFAULT_STREET_WIDTH

export const DEFAULT_BLOCK_SIZE = Math.max(BLOCK_FOR_HOUSES, BLOCK_FOR_CIVIC)

/**
 * How thinly buildings are spread along the roads of an island that isn't a
 * town: keep one plot in every N. A town keeps all of them.
 *
 * 0 means no buildings from the roadside at all - a jungle island's huts
 * come from the scatter, and a hut in a clearing is meant to look like one.
 */
export const ROADSIDE_DENSITY = { mixed: 2, jungle: 0, plain: 0 }

/** Footpaths to buildings no road passes. Narrower than a pavement. */
export const WALKWAY_WIDTH = 1.8

/**
 * Beyond this a building isn't on a back lot, it's standing in a field,
 * and a long path out to it looks stranger than no path at all.
 */
export const MAX_WALKWAY_LENGTH = 40

/**
 * Clear ground that must be left between two roads that aren't meeting.
 *
 * A street clipped from a grid can end up running almost alongside the
 * ring, leaving a sliver of pavement between two carriageways - which
 * looks like a mistake, because it is one. Streets that spend most of
 * their length this close to another road are dropped.
 */
export const MIN_ROAD_SEPARATION = 9

/**
 * How far two roads may run alongside each other before one of them is a
 * mistake, in world units.
 *
 * Measured as a LENGTH, not as a fraction of the street, because that's
 * what's actually objectionable: 30 units of double carriageway looks
 * wrong whether the street is 40 units long or 200.
 */
export const MAX_PARALLEL_RUN = 26

/**
 * The shallowest angle at which a street may join the ring, in degrees.
 *
 * A street meeting the ring at 8 degrees doesn't read as a junction - the
 * two carriageways converge over tens of units and leave a long thin
 * wedge of pavement between them, which looks like a mistake. Below this
 * the street is dropped rather than trimmed: a grid line grazing the edge
 * of the island wasn't worth having.
 */
export const MIN_JUNCTION_ANGLE = 32

/**
 * Junctions closer together than this are treated as one for signalling.
 *
 * Where a street meets the ring at an angle, the crossing maths finds two
 * or three separate contact points a dozen units apart. Signalling each
 * one gave a dozen poles in one place. Drivers see one junction there, so
 * it gets one set of lights.
 */
export const SIGNAL_MERGE_DISTANCE = 22

/**
 * How close two road ends have to be before they are the same junction.
 *
 * buildNetwork() uses this to decide whether an end landing near another
 * road joins it, and the street generator uses it to tell a junction it has
 * landed ON from one it has landed NEXT TO. Those two have to be the same
 * number: a street that stops three units from a bridge approach makes one
 * four-armed crossroads, and a rule that read it as two junctions would
 * demolish a perfectly good street to separate them.
 */
export const NODE_MERGE_TOLERANCE = DEFAULT_ROAD_WIDTH * 0.75

/**
 * How far apart two junctions on the same road have to be.
 *
 * NOT the same question as SIGNAL_MERGE_DISTANCE, though it started out
 * sharing that number. That one is about what looks like one intersection to
 * a driver. This one is about what a vehicle can queue on, and the traffic
 * has more to say about it than the eye does:
 *
 *   - the stretch between them becomes a lane, and a lane is measured after
 *     the quarter-width offset, so on the inside of a bend it comes out
 *     shorter than the gap between the junctions - 22.2 became 21.2 on the
 *     CONTACT ring
 *   - a vehicle holds back for anything within JUNCTION_GUARD (13) of a
 *     junction it is entering, so on a lane much under 26 a car waiting at
 *     one end is already inside the guard of the other, and the two junctions
 *     take turns refusing each other
 *
 * At 22 a sedan on the CONTACT ring covered 113 units in five minutes -
 * crawling, not stopped, which is why the stuck-vehicle backstop never fired.
 * Measured: 22 gave that, 26 clears it.
 */
export const JUNCTION_SPACING = 26

/**
 * Approaches within this many degrees of each other count as one.
 *
 * Two roads meeting at a shallow angle arrive from nearly the same
 * direction; signalling both puts two poles side by side facing the same
 * way, which reads as a mistake rather than as traffic control.
 */
export const ARM_MERGE_ANGLE = 40

/** Clear ground a signal pole needs between itself and any carriageway. */
export const POLE_CLEARANCE = 1.2

/**
 * Clear ground kept around a bridge landing.
 *
 * The arrival at an island is the one view every visitor gets, and a
 * building on the kerb right where the bridge lands stands directly in
 * it. Nothing is placed within this of a landing.
 */
export const LANDING_CLEARANCE = 26

// ---------------------------------------------------------------------------
// MONORAIL
// ---------------------------------------------------------------------------

/**
 * How high the top of the guideway runs, in world units.
 *
 * Started at 16, which was chosen to fly over a five-floor building with
 * room to spare. That turned out to look like a viaduct on stilts - too far
 * above the town to belong to it - so it came down by a third.
 *
 * At 11 the beam is BELOW the tallest thing the towns generate, which is
 * the whole reason monorailCeiling() exists: the line no longer clears the
 * buildings, so the buildings have to clear the line.
 *
 * The chase camera sits 5 to 7 units up, so it still passes underneath with
 * a couple of units to spare. Going much lower would start hiding the car.
 */
export const MONORAIL_HEIGHT = 11

/** Width of the beam. Narrow - a monorail rides a single beam, not rails. */
export const MONORAIL_BEAM_WIDTH = 2.6

/** How deep the beam is, top face to underside. */
export const MONORAIL_BEAM_DEPTH = 1.5

/**
 * Air kept between the beam's underside and whatever is beneath it.
 *
 * Not a safety margin - a visible gap. Half a unit reads as a roof touching
 * the beam even when the arithmetic says it clears.
 */
export const MONORAIL_CLEARANCE = 1.4

/**
 * How far either side of the beam's centre line the corridor reaches.
 *
 * Wide enough for the trains (1.8 either side), the station platforms
 * (3.5), and enough beyond that a building doesn't appear to graze a
 * passing train.
 */
export const MONORAIL_CORRIDOR = 6

/**
 * How far apart the piers stand.
 *
 * Real monorail spans run 25-30m. Any closer and the world fills up with
 * columns; any further and the beam looks unsupported.
 */
export const MONORAIL_PIER_SPACING = 27

/**
 * The order the line visits the islands.
 *
 * A closed loop, so the last one runs back to the first. The default is
 * worked out from where the islands actually are - see monorailOrder() -
 * which means moving an island in the editor reroutes the line instead of
 * leaving it crossing itself. Set `monorail: false` on an island to have
 * the line skip it.
 */
export const MONORAIL_SPEED = 26

/** Seconds a train waits at each station. */
export const MONORAIL_DWELL = 4.5

/** How many trains run the loop. Spaced evenly around it. */
export const MONORAIL_TRAINS = 3

/** Cars per train, and how long each car is. */
export const MONORAIL_CARS = 3
export const MONORAIL_CAR_LENGTH = 11

/**
 * Over what distance a train slows for a station, and picks up again after
 * one. Braking is the longer of the two: a train that dawdles away from a
 * platform looks careful, one that arrives at full speed and stops dead
 * looks broken.
 */
export const MONORAIL_BRAKING = 55
export const MONORAIL_PULLAWAY = 34

/**
 * How much room a train keeps behind the one in front.
 *
 * Three trains on this loop are hundreds of units apart and would never
 * meet, so this looks like belt and braces - but the speed of a train is a
 * function of where it is, and a train dwelling at a platform is stopped
 * while the one behind is still closing. Turn MONORAIL_TRAINS up and
 * without this they eventually pile into the same station.
 */
export const MONORAIL_HEADWAY = 40

/** Clear ground a pier or a station stair tower needs from any road. */
export const MONORAIL_ROAD_CLEARANCE = 4.2

/**
 * Below this, a pier is dropped rather than built.
 *
 * Half a pier's width plus a little. A column this close to a carriageway
 * is standing in it, and the span either side can carry the extra reach.
 */
export const MONORAIL_PIER_MIN_CLEARANCE = 1.9

/** How far to the side of the beam the platforms and stair tower sit. */
export const MONORAIL_PLATFORM_OFFSET = 3.5
export const MONORAIL_TOWER_OFFSET = 7.4

/** Length of a platform, and of the canopy over it. */
export const MONORAIL_PLATFORM_LENGTH = 26

/**
 * Where the fountain stands in a plaza, and how much room it takes.
 *
 * World.js builds it; the monorail needs to know so a stair tower doesn't
 * come down in the water. Stated once, here, because the alternative is the
 * monorail carrying its own guess about where fountains go - and a guess
 * like that goes stale silently the day the plaza changes.
 */
export const PLAZA_FOUNTAIN_OFFSET = 6
export const PLAZA_FOUNTAIN_RADIUS = 4.2

/**
 * The radius of the curve at each station, in world units.
 *
 * The line is straight spans joined by arcs of this radius - which is how
 * elevated railways are actually built, and the only construction that
 * gives a usable curve here.
 *
 * Two things that don't work, both tried and measured:
 *
 *  - A spline through the station points. To pass exactly through a point
 *    AND turn 120 degrees, the curve has to do it in almost no distance:
 *    measured radius 5.7 units, a hairpin no train could sit on. Slackening
 *    the tension makes the corners sharper still, and tightening it makes
 *    the curve swing 40 units past the island before coming back.
 *  - Chaikin smoothing. It rounds a corner over about the length of the
 *    segments either side of it, so on a finely spaced path it does nothing
 *    (8 passes took the tightest radius from 1.6 to 3.4), and on the coarse
 *    six-point loop it cuts the corners off entirely, 60 units at a time.
 *
 * The turn has to happen somewhere, and an arc puts it where you can
 * choose how tight it is. The cost is that a station sits off the middle of
 * its island - by R x (1/sin(half the angle) - 1), which is 44 units on the
 * sharpest corner here. Every station is still well inland; the test
 * measures it rather than trusting the arithmetic.
 */
export const MONORAIL_CURVE_RADIUS = 40

/**
 * A curve may not eat more than this fraction of the span either side of
 * it. Two sharp corners close together would otherwise ask for more
 * straight than there is, and the arcs would run through each other.
 */
export const MONORAIL_MAX_CURVE_SHARE = 0.42

/** Turns shallower than this are left as they are. Degrees. */
export const MONORAIL_MIN_TURN = 4

/** How finely the finished loop is resampled. Drives the beam geometry. */
export const MONORAIL_POINT_SPACING = 3.4

/**
 * A stop this close to the middle of the archipelago can't be placed by
 * bearing, because it hasn't got one worth speaking of. Expressed as a
 * fraction of how far out the islands sit on average.
 */
export const MONORAIL_INNER_FRACTION = 0.45

// ---------------------------------------------------------------------------
// TRAFFIC
// ---------------------------------------------------------------------------

/**
 * How long a full two-way traffic light cycle takes, and how much amber
 * comes at the end of each green.
 *
 * These used to live in World.js. They moved here when the cars started
 * obeying the lights: the cycle has to be one piece of arithmetic that both
 * the lamps and the drivers read, or they drift apart and you get cars
 * crossing on red while the lamp says otherwise.
 */
/**
 * How long a set of lights takes to go round, and how much of that is amber.
 *
 * EIGHTEEN SECONDS WAS TOO LONG, and it was the largest single cause of a city
 * that stood still. Measured with only 29 vehicles on the whole map - a nearly
 * empty world, no jam possible - a vehicle still spent 27.5% of its life
 * stationary at a red. That is structural: 124 of the 175 lanes end at a
 * signal, so a car crossing an island meets one almost every lane, and half of
 * an 18-second cycle is a nine-second wait.
 *
 * Twelve leaves each phase five seconds of green after amber, which measured
 * as MORE throughput rather than less - the queues clear in shorter bursts and
 * the vehicle behind does not have time to settle to a stop.
 *
 * Worth knowing if this is ever tuned again: the offsets are a hash of the
 * junction's position, so consecutive lights along an arterial are
 * uncorrelated and clearing one means arriving at the next on a red about half
 * the time. Coordinating them into a green wave is the real fix and is a much
 * bigger change - a ring road's wave runs the wrong way for half the traffic.
 */
export const TRAFFIC_CYCLE = 12
export const TRAFFIC_AMBER = 2

/**
 * Shorter than this and a piece of road between two junctions isn't worth a
 * lane: a car would spend the whole of it deciding what to do next.
 */
export const LANE_MIN_LENGTH = 11

/**
 * Over what distance a lane's sideways offset fades to nothing at a junction.
 *
 * This is what makes consecutive lanes meet at a point instead of a couple of
 * units apart, and it is the whole of the fix for jagged turns: the heading
 * was already rate-limited, but the POSITION jumped sideways at every lane
 * change and no amount of heading smoothing hides that.
 */
/**
 * How close two lane ends must be to count as connected.
 *
 * Sharing a junction index is not sufficient. A closed ring gets attached to a
 * node when another road's end lands near it, and "near" is a five-unit
 * tolerance - so a ring lane claimed a successor whose start was 56 units
 * away, and a car taking that turn crossed the island in one frame.
 *
 * Generous enough for a genuine turn, where the two lanes are on opposite
 * sides of two different roads and about 3.6 units apart at the corner.
 *
 * A FIXED SEVEN WAS A WIDTH IN DISGUISE. "About 3.6 units apart at the corner"
 * is `width / 4` for each of two 7-unit roads, plus slack - so the constant
 * only ever worked because every road in the world was the same width. Widen
 * the ring to ARTERIAL_WIDTH and the same corner puts the two lane ends 7
 * apart before any slack at all, so genuine turns stopped connecting and the
 * lane network came apart: tests/fire.mjs measured 24 of 170 lanes able to
 * reach a given fire, against a floor of 80%.
 *
 * Expressed as the geometry it always was, `laneJoinTolerance()` returns
 * exactly 7 for two 7-unit roads, so nothing about the old map moves.
 */
export const LANE_JOIN_MARGIN = 3.5

export function laneJoinTolerance(a, b) {
  const wa = (a && a.width) || DEFAULT_ROAD_WIDTH
  const wb = (b && b.width) || DEFAULT_ROAD_WIDTH
  return (wa + wb) / 4 + LANE_JOIN_MARGIN
}

/** Kept for callers that have no lanes to hand. */
export const LANE_JOIN_TOLERANCE = 7

/**
 * When two lanes count as the same piece of tarmac and one has to go.
 *
 * A street is allowed to run alongside the ring for up to 26 units, so their
 * lanes can genuinely occupy the same ground. Cars on them then interpenetrate
 * with no way out - reversing along a parallel road never widens the gap.
 */
export const LANE_SHARED_GAP = 3.2
export const LANE_SHARED_LENGTH = 12

/** Cruising speeds, world units a second. The player's car tops out at 18. */
export const TRAFFIC_SPEEDS = {
  sedan: 12,
  convertible: 13.5,
  pickup: 11.5,
  suv: 12.5,
  police: 15,
  ambulance: 14,
  // A wrecker is a working truck, not a blue-light vehicle. Slowest thing on
  // the road bar the bus.
  tow: 10,
  fire: 11,
  bus: 9
}

/** Bumper to bumper. How much room a vehicle keeps to the one in front. */
export const TRAFFIC_HEADWAY = 7

/** How hard a vehicle can accelerate and brake. */
export const TRAFFIC_ACCEL = 7
export const TRAFFIC_BRAKE = 16

/** How far back a vehicle starts slowing for a red light. */
export const TRAFFIC_STOP_SIGHT = 26

/**
 * How close to the middle of a junction another vehicle has to be before one
 * arriving will hold back.
 *
 * This is what keeps unsignalled junctions from being a demolition derby.
 * Signals handle the big crossroads; most junctions on this map have only
 * three arms and no lights, and something has to give way there.
 */
export const JUNCTION_GUARD = 13

/**
 * How long a vehicle will wait before it stops giving way.
 *
 * A valve, not a behaviour. Every deadlock found so far had a specific cause
 * and each was fixed at the cause; this is here so that the next one nobody
 * has thought of resolves itself in fifteen seconds instead of leaving a car
 * standing in the road for the rest of the session. The collision veto still
 * applies, so an impatient vehicle can nose forward but cannot hit anything.
 */
export const TRAFFIC_PATIENCE = 15

/**
 * The slowest a vehicle will go while merely giving way.
 *
 * Every rule about who goes first is advisory: it lowers a vehicle's speed
 * but never to nothing. Only a red light, the vehicle directly in front on
 * the same lane, and the two-dimensional collision veto can actually stop
 * one. That distinction is what removed the last deadlock - two cars on
 * adjacent twelve-unit ring pieces, each waiting for the other to leave the
 * entrance of its onward lane, both stationary for 286 seconds out of 300.
 *
 * The cost is that traffic noses into a busy junction rather than waiting
 * politely behind the line, which is also what drivers do.
 */
export const TRAFFIC_CREEP = 2

/**
 * How long a vehicle stays blocked before it tries to go round, and how fast
 * it drifts back to the middle of its lane afterwards.
 *
 * Short, because two jammed cars stop everything behind them. Long enough that
 * ordinary queueing at a red doesn't have the whole line weaving.
 */
export const SWERVE_AFTER = 1.5
export const SIDESTEP_RECOVER = 1.2

/**
 * An incident in the road - a crash, with the ambulances round it.
 *
 * WHY THIS EXISTS
 * ---------------
 * Mike, driving: "when the car crash mission occurs, traffic was completely
 * blocked". Two crashed cars sit across a lane, an ambulance parks alongside
 * for ten seconds, and everything behind it queues for ever - because the only
 * way past was the kerbward shoulder, and there is not enough of it.
 *
 * THREE THINGS HAPPEN, IN THIS ORDER
 * ----------------------------------
 * 1. Traffic is ROUTED AWAY at the junction before. The cheap one and the safe
 *    one: it adds no new reason to stop, so it cannot deadlock, and it is what
 *    happens at a real incident - you get waved down a different street. A
 *    penalty rather than a ban, so a lane that is the only way out is still
 *    taken.
 * 2. Whatever is already committed goes round on the SHOULDER, as it does for
 *    any obstruction, but without waiting SWERVE_AFTER seconds first.
 * 3. Only if that fails does a vehicle CROSS THE CENTRE LINE - and only with a
 *    clear gap in the oncoming traffic, and only from the blocked side.
 *
 * THE ORDER MATTERS MORE THAN ANY OF THE THREE
 * --------------------------------------------
 * Crossing the centre line was tried once before as the general swerve, and it
 * is written up at the swerve itself: a car drifted onto the oncoming side and
 * stopped there, where it blocked the traffic coming the other way AND was
 * blocked by it. Nine vehicles sat in one such knot for 232 seconds of a
 * 300-second run. So it is last, it is one-sided, and it needs a gap.
 *
 * One-sided is what makes it safe. The oncoming direction NEVER gives way, so
 * it never stops, so gaps keep appearing - which is what turns "both wait for
 * each other" into "one at a time past the obstruction". It is how a real
 * single-lane closure works, and it is why there is no negotiation here at
 * all: negotiation is the thing that deadlocks.
 */
export const INCIDENT_RADIUS = 10

/**
 * How heavily a route past the incident is marked down.
 *
 * Bigger than anything the ordinary wander produces (`-turn + rand()*1.6`, so
 * about 1.6 at most) and bigger than several hops of the going-home table (10
 * each), so an incident outweighs a few junctions of detour. Not Infinity: a
 * lane that is the only way out of a junction must still be choosable, or the
 * avoidance becomes a new way to be stuck - which is the thing it exists to
 * prevent.
 */
export const INCIDENT_PENALTY = 42

/**
 * How much clear oncoming road a vehicle needs before it pulls out across the
 * line, and how far over it may go.
 *
 * 26 units is about two seconds of closing at the fleet's cruise plus the
 * length of the obstruction. The clamp is over half the lane rather than the
 * 0.28 the ordinary swerve gets, because the whole point is to use the other
 * side.
 */
export const ONCOMING_CLEAR = 26
export const INCIDENT_CROSS = 0.55

/**
 * How far a vehicle may be shuffled back along its own lane to break a lock.
 *
 * The last resort, and the reason a jam can never be permanent: reversing
 * along the road you are already on always eventually clears whatever you are
 * inside. Rarely more than a unit is needed.
 */
export const UNJAM_REVERSE = 6

/**
 * How long a vehicle may be completely blocked before it is taken off the road
 * and put back somewhere clear.
 *
 * The last line of defence, and deliberately crude. Every specific cause of a
 * jam found so far has been fixed at the cause, and each time another turned
 * up: a long vehicle on a short lane where two lanes converge simply cannot
 * always be got out by rules about who gives way. Rather than leave one
 * standing in the road for the rest of the session, it leaves - as though it
 * had driven off - and a vehicle of the same kind arrives elsewhere.
 *
 * With thirty-one vehicles on eight hundred units of map, one reappearing out
 * of sight is invisible. If this fires often, something upstream is wrong:
 * tests/traffic.mjs reports how many times it happened.
 */
export const RESPAWN_AFTER = 25

/**
 * The backstop: standing still this long gets a vehicle moved whatever its
 * reason.
 *
 * Exempting lawful waits from the valve above was right - it stopped cars
 * queued at a red being teleported - but on its own it let one vehicle stand
 * for 162 seconds, because every car in a chain can plausibly claim to be
 * waiting for the one in front. Comfortably longer than a queue at a red: the
 * signal cycle is 18 seconds, so a queue that takes two greens to clear has
 * waited about 30 - but not so long that a car frozen at the kerb reads as a
 * bug, which a full minute does.
 */
export const STUCK_LIMIT = 35

/** How much clear road a relocated vehicle needs in front of it. */
export const RELOCATE_CLEAR_AHEAD = 22

/**
 * How far away a vehicle may be rescued to, and how close the player may be
 * when it happens.
 *
 * Mike: "Sometimes I see vehicles that just disappear into thin air." That is
 * this valve, and it was doing two things that made it visible.
 *
 * It picked a lane uniformly at random out of all 175 in the world, so a
 * measured relocation moved a vehicle a MEDIAN of 200-odd units and as much as
 * 598 - most of the way across the map. A car that leaves the street you are
 * on and reappears on another island has plainly vanished. Rescued to a lane
 * round the corner instead, the same car has simply driven off while you were
 * not looking, which is what it is supposed to look like.
 *
 * And it fired regardless of whether anyone could see. The cheapest possible
 * fix for "things disappear in front of me" is to not do it in front of
 * anyone: inside RELOCATE_UNSEEN of the player the valve holds off and tries
 * again shortly. A vehicle genuinely wedged in the player's view is a vehicle
 * the player can drive round, and it will still be rescued the moment they
 * look away.
 */
/**
 * How much a cul-de-sac is marked down when a wandering vehicle picks a turn.
 *
 * Bigger than the widest spread `straightish` can produce (a straight-on
 * option scores at most 1.6, a U-turn at worst -3.14), so a dead end always
 * loses to anything else at the same junction - and still gets chosen when it
 * is the only way on, which at the end of a spur it is.
 */
export const DEAD_END_PENALTY = 6

/** How fast a vehicle may be going as it turns round at the end of a spur. */
export const UTURN_SPEED = 2.5

/** How far a rescued vehicle must drive before its rescue counts as worked. */
export const RESCUE_SETTLED = 120

export const RELOCATE_NEARBY = 140
export const RELOCATE_UNSEEN = 70

/**
 * How long a service vehicle stays in its bay, and how long it works the
 * streets before going home again.
 *
 * Deliberately uneven, so the bays aren't all full or all empty at once.
 */
// Long enough that the bays actually look used. At an 18-second dwell against
// a 90-second shift only one vehicle in the whole world was ever parked at a
// given moment, so the car parks read as empty however well the coming and
// going worked.
export const STATION_DWELL = 70
export const STATION_PATROL = 75

/** How fast a vehicle creeps on and off the apron. Slow: it's manoeuvring. */
export const PARKING_SPEED = 3.5

/**
 * How long the run from the apron into a bay is, in the units the parking
 * progress is measured in. The real distance comes from the bay geometry;
 * this only sets how long the manoeuvre takes.
 */
export const PARKING_LEG = 11

/**
 * How far behind the junction patch a car waits at a red.
 *
 * Enough that its nose is clear of the crossing traffic rather than level
 * with it.
 */
export const STOP_LINE_MARGIN = 1.6

/** Bus stops: how far apart, and how clear of a junction they stay. */
export const BUS_STOP_SPACING = 90
export const BUS_STOP_CLEARANCE = 22
export const BUS_DWELL = 6

/**
 * How many of each, and why it is not the number Mike first asked for.
 *
 * He asked for 94 - 30 sedans, 10 convertibles, 10 pickups, 20 SUVs, 8 police,
 * 6 ambulances, 6 fire, 4 buses. These are those proportions at about 0.72.
 *
 * AND IT DID NOT GO UP when the junctions were fixed, which was the whole
 * point of fixing them. That is worth writing down rather than quietly
 * leaving as a number.
 *
 * The junction work removed every stub lane - the shortest lane on the map
 * went from 12.1 to 19.7 - and at 68 the traffic is measurably better for it
 * (slowest vehicle covers 731 units in five minutes against 591 before,
 * median 1403 against 1194). But pushing past 68 does not hold:
 *
 *   fleet   relocations in 5 min   note
 *      68           4              clean
 *      72          15              and the crash test jams: 5 cars at the wreck
 *      75           5              clean here, but 4 cars sitting at the wreck
 *      81           7              one vehicle stuck 52s
 *
 * Two things to take from that. The simulation is chaotic - 72 is worse than
 * 75, which is worse than 81 on relocations - so a single run at a single
 * fleet is a sample, not a capacity, and picking the largest number that
 * passes is reading noise. And the binding constraint is no longer stub
 * lanes: it is that the map has few ALTERNATIVE routes, so shutting one lane
 * (which `tests/incident.mjs` does deliberately) backs up everything behind
 * it. More lanes will not fix that; more ways round will.
 *
 * Where the ceiling has actually come from:
 *
 *   113 lanes, 42 junctions   the sparse map                 fleet 52
 *   190 lanes, 65 junctions   the denser street grid          fleet 68
 *   163 lanes, 54 junctions   junctions no longer doubled up  fleet 68
 *
 * "Given up on" is the patience valve teleporting a vehicle that has been
 * stuck too long - a crude escape hatch, and the number to watch, because it
 * hides jams rather than reporting them.
 */
export const TRAFFIC_FLEET = {
  sedan: 22,
  convertible: 7,
  pickup: 7,
  suv: 15,
  police: 6,
  ambulance: 4,

  // FIVE, BECAUSE THERE ARE FIVE FIRE STATIONS.
  //
  // This was four, and it matched until the arteries widened: the ring roads
  // moved, the plots moved with them, and the world sited one more fire
  // station than there were engines to put in it. `stations.mjs` caught it as
  // blog-fire never being anybody's home.
  //
  // Mike's rule is that a fire station is where fire engines live, so a
  // station with no engine is a building that does nothing - the number has to
  // follow the map rather than sit beside it. It cannot be DERIVED from
  // `getStations()` here, because that function needs the terrain and the
  // terrain needs this file loaded, so it is written down and `stations.mjs`
  // asserts the relationship instead: if the map ever sites a sixth, the suite
  // says so rather than quietly leaving it empty.
  fire: 5,
  bus: 3,
  // Tow trucks DO drive around the city, unlike the monster truck and the
  // racing car. They have to: Mike's rule for an unattended wreck is that an
  // AI tow truck turns up and clears it, and the AI ambulance's version of
  // that works by there being ambulances in the traffic to turn up.
  //
  // TWO, and the number was measured rather than picked. `stations.mjs` counts
  // how long any pair of vehicles stays interpenetrated, and over eight spawns
  // of ten minutes each the longest such run came out:
  //
  //     no tow trucks   0 0 0 0 0 0 1 10     (a sedan and a fire engine)
  //     one             0 0 0 0 0 0 0 92
  //     two             0 0 0 0 0 0 0 0
  //     three           0 0 0 0 0 0 11 173
  //
  // Not monotonic, which is the tell: this is a spawn lottery in a pre-existing
  // part of the traffic model - long vehicles occasionally wedge, and adding
  // any vehicle reshuffles who is standing where - rather than something the
  // tow truck introduced. The no-tow column has the same failure with a fire
  // engine in it. Two is the count that came out clean on every spawn tried,
  // and two is plenty to answer a wreck.
  tow: 2
}

/** How long each kind of vehicle is, for headway and for the meshes. */
export const TRAFFIC_LENGTHS = {
  sedan: 4.4,
  convertible: 4.2,
  // A pickup is a cab and a bed; an SUV is a tall estate. Both longer than a
  // sedan and no wider than an ambulance, so both still fit a 5.5-unit street.
  pickup: 5.2,
  suv: 4.8,
  police: 4.6,
  ambulance: 6,
  // A wrecker: a cab, a service body and a wheel-lift that sticks out past the
  // tail. 6.4 is the BODY - the boom adds nearly two more when it is run out,
  // and that overhang is deliberately not in this number, because this number
  // sizes a collider and a collider that includes the boom would stop the
  // truck reversing up to the car it is trying to pick up.
  tow: 6.4,
  fire: 7,
  bus: 11,

  // The two the player can pick but the city never drives. They are in this
  // table because it is what the garage lists and what sizes a collider - and
  // deliberately NOT in TRAFFIC_FLEET above, which is what puts a kind into
  // the rush hour. A monster truck in the school run would be a different
  // game.
  monster: 5.4,
  race: 5.0,

  // Two wheels. Short, and the collider is the same plain box every kind
  // gets, so a bike's "length" is its wheelbase and a bit: a motorcycle is
  // nearly all wheelbase. Player-only, like the two above, and for the same
  // reason - a scooter in the traffic model would need the headway, the
  // lane-sharing and the knock code to learn what a filtering bike is.
  motorcycle: 2.3,
  scooter: 1.9,

  /**
   * The monorail, and why this number is 11 rather than 33.
   *
   * A train is three eleven-unit cars, so the thing you SEE is 33 long. This
   * table sizes a collider and, far more importantly, `GARAGE_DEPTH` is a max
   * over it - so a 33 here would grow the player's garage by twenty-two units,
   * which moves the plot it stands on, which moves the town around it. The
   * monster truck already did that once at 100mm too wide.
   *
   * It costs nothing to be honest about: a driven monorail is held on the beam
   * by the timetable, not by physics, so its collider is never asked a
   * question it could get wrong. Eleven is one car - which is also exactly
   * what the garage previews when you pick it, and a driver's cab is the right
   * thing to be shown.
   */
  monorail: 11
}

/**
 * And how wide, which matters more than it looks.
 *
 * Lanes sit a quarter of the road's width either side of the centre line, so
 * two vehicles passing in opposite directions are `width / 2` apart - 2.75
 * units on a 5.5-wide street. Anything wider than that would clip its
 * oncoming neighbour, and it would look like a collision because it is one.
 */
export const TRAFFIC_WIDTHS = {
  sedan: 1.9,
  convertible: 1.9,
  pickup: 2.1,
  suv: 2.05,
  police: 2,
  ambulance: 2.2,
  tow: 2.3,
  fire: 2.4,
  bus: 2.5,
  // Wide stance and narrow shell - the two silhouettes are most of how you
  // tell these apart at a distance.
  //
  // 2.5 and not a centimetre more, which is the bus's width and therefore the
  // widest thing in the world. GARAGE_DOOR_WIDTH is derived from the widest
  // vehicle, so 2.6 grew the player's garage by 100mm - which moved the plot
  // it stands on, which moved the town around it, which changed how often the
  // service vehicles reached their own bays. `stations.mjs` caught it: 20
  // comings and goings in ten minutes against a clean run's pass.
  //
  // The truck looks wider than the bus anyway, because its wheels are tracked
  // outside the bodywork.
  monster: 2.5,
  race: 1.95,
  monorail: 2.4,
  // A bike's width is its handlebars, and this is the collider too. Narrower
  // than that and the box is a plank balanced on its edge, which the upright
  // spring can hold but the solver argues with on every kerb. 0.8 is the
  // narrowest thing in the world and has the rider's knees inside it.
  motorcycle: 0.8,
  scooter: 0.75
}

/** Emergency lights: full flashes a second. */
export const SIREN_RATE = 2.4

// ---------------------------------------------------------------------------
// PORTS AND SHIPPING
// ---------------------------------------------------------------------------

/**
 * Islands with a shore radius at least this big get a cargo port rather
 * than a jetty. Two on the current map - EXPERIENCE and ABOUT - which is
 * the point: a working sea needs somewhere for the big ships to go and
 * somewhere they plainly don't fit.
 */
export const PORT_BIG_REACH = 100

/**
 * How far out to sea a port site is checked for open water.
 *
 * Far enough that a good frontage scores better than a merely adequate one,
 * near enough that walking it for 96 bearings on 6 islands isn't slow.
 */
export const PORT_MAX_FETCH = 340

/** Pier length and width, big port and small. */
export const PIER_LENGTH_BIG = 44
export const PIER_LENGTH_SMALL = 26
export const PIER_WIDTH_BIG = 13
export const PIER_WIDTH_SMALL = 8.5

/** How far inland the pier's root starts, so it beds into the beach. */
export const PIER_ROOT_INSET = 5

/**
 * A shipping container, and how the yard stacks them.
 *
 * Exported because World.js draws the boxes: if the two disagreed, the yard
 * that was tested for clearance would not be the yard that got built.
 * `CONTAINER_LIFT` is the height of one, so a stack sits level on the one
 * below rather than floating over it.
 */
export const CONTAINER_LONG = 6
export const CONTAINER_WIDE = 2.6
export const CONTAINER_LIFT = 2.65
export const CONTAINER_GAP = 1.1

/** How far a container's own CORNER stays from the edge of a road. */
export const CONTAINER_ROAD_CLEARANCE = 4

/** How many stacks a yard holds, nearest the shed first. */
export const CONTAINER_STACKS = 12

/** How far the cargo shed's own CORNER stays from the edge of a road. */
export const SHED_ROAD_CLEARANCE = 3

/**
 * Deck height, and how thick the deck is.
 *
 * ZERO IS NOT AN ARBITRARY CHOICE - it is the world's one sea-level datum.
 * `groundHeight()` returns 0 for every point that is not on an island, and
 * `coastFactor()` takes every island's terrain to exactly 0 at its own
 * shoreline. So every road arrives at 0 where it meets the water, and the
 * bridge decks are built with their top face at 0 for that reason.
 *
 * The quays were the one structure in the world that disagreed. Their deck top
 * sat at 0.3, which put a 30cm vertical face across the full width of the pier
 * exactly where the road ran onto it. The AI traffic never noticed: a traffic
 * vehicle's collider is kinematic and is placed at `groundAt() + height/2`
 * every frame, so it passes straight THROUGH the step. The player's chassis is
 * a dynamic cuboid, and a cuboid against a vertical face is stopped dead - so
 * Mike could watch the town's cars drive out onto a quay he could not reach.
 * Driving at it left the nose exactly 2.2 units short of the pier root - half a
 * car length - with the throttle open and the speedometer reading 18.
 *
 * The lesson is the familiar one wearing a new hat: two surfaces that have to
 * meet were given their heights independently, and no test ever asked whether
 * they did. tests/ports.mjs asks now.
 */
export const PIER_DECK_Y = 0
export const PIER_DECK_DEPTH = 1.2

/** Width of the road out along the pier. */
export const PORT_ROAD_WIDTH = 6.5

/**
 * How far off the pier head a ship waits before turning in.
 *
 * Ships approach along the pier's own direction rather than cutting in from
 * wherever they happen to be, which is what makes an arrival look like
 * navigation instead of a mesh sliding into position.
 */
export const PORT_APPROACH = 70

/** How far out from the pier's centre line a berthed ship sits. */
// A cargo hull is 9.5 wide against a 13-unit pier, so at 12 the gap between
// them was 0.75 - inside the slack the heading smoothing leaves. 13.5 gives
// 2.25, which is a fender's worth.
export const BERTH_OFFSET_BIG = 13.5
export const BERTH_OFFSET_SMALL = 8

/**
 * How far out to sea a ship lines up before running in to its berth.
 *
 * Long enough that the turn onto the final approach happens clear of the pier
 * head - a cargo ship is 46 units long and swings its bow eight units sideways
 * on a modest turn, which is more than the gap between the berth and the deck.
 */
export const BERTH_RUN_IN = 90

/**
 * The open-water ring the shipping lanes run on.
 *
 * Every island is inside it, so a leg between two points on the ring can
 * never cross land - which is what makes the routing trivially safe
 * without a single obstacle test between waypoints.
 */
export const SEA_LANE_MARGIN = 60
export const SEA_LANE_NODES = 16

/**
 * How far out a ship has to get before it counts as gone.
 *
 * Well beyond the fog, which swallows anything past about 600 units. A ship
 * leaving reaches this and is quietly re-used for an arrival somewhere else;
 * nobody sees it happen because there is nothing to see at that range.
 */
export const OFF_WORLD_RADIUS = 780
export const OFF_WORLD_NODES = 6

/** Ship speeds, in world units a second. Cargo is slower than it looks. */
export const SHIP_SPEED_CARGO = 11
export const SHIP_SPEED_BOAT = 17

/** How long a ship stays alongside. */
export const SHIP_DWELL_CARGO = 26
export const SHIP_DWELL_BOAT = 14

/** How far out a ship starts easing off for its berth. */
export const SHIP_BRAKING = 60

/** How many of each are at sea. */
export const CARGO_SHIPS = 3
export const SMALL_BOATS = 5

/** Roughly how often a voyage heads off the edge of the world instead. */
export const OFF_WORLD_CHANCE = 0.38

// ---------------------------------------------------------------------------
// THE AIRPORT
// ---------------------------------------------------------------------------

/**
 * The aircraft, and the runway sized off them.
 *
 * Derived rather than picked: a runway is a multiple of the thing that uses
 * it. The proportions are compressed the way every game compresses them - a
 * real airliner wants seventy times its own length of concrete, which here
 * would be twice the width of the world.
 */
export const PLANE_LENGTH = 26
export const PLANE_SPAN = 24
export const AIRPORT_RUNWAY_LENGTH = PLANE_LENGTH * 8
export const AIRPORT_RUNWAY_WIDTH = 24

/** The apron and terminal sit alongside the runway, never on it. */
export const AIRPORT_APRON_DEPTH = 46
export const AIRPORT_EDGE = 14
export const AIRPORT_STANDS = 4

/** How deep the terminal is, front to back. */
export const AIRPORT_TERMINAL_DEPTH = 22

/**
 * The service road that runs right round the platform, and how far its centre
 * line sits in from the deck edge.
 *
 * A LOOP RATHER THAN A SPUR, and the reason is the layout, not neatness. The
 * runway lies down the middle of the platform and the terminal is on the far
 * side of it from the world, so a road arriving from land and heading straight
 * for the terminal would cross the runway. Going round the outside is how a
 * real airport solves the same problem, and it costs nothing here: the loop
 * passes the terminal's front door on its seaward leg, so it is the forecourt
 * as well as the perimeter, and there is no dead end anywhere on it.
 */
export const AIRPORT_ROAD_WIDTH = 8.5
export const AIRPORT_ROAD_MARGIN = 7

/**
 * How tightly the loop turns its four corners.
 *
 * Held down rather than up. A wide sweep looks better on its own, but the
 * corner it is cutting is the corner of the DECK, and the runway's own corner
 * is only AIRPORT_EDGE inside that - so the wider the arc, the further it
 * swings in toward the runway. At sixteen the road's inner kerb clipped the
 * threshold corner by a unit and a half; at ten it clears it, and ten is still
 * more than twice the radius the ribbon needs to keep its width.
 */
export const AIRPORT_ROAD_CORNER = 10

/**
 * How far from a corner of that loop a causeway is allowed to land.
 *
 * A road meeting another road on a bend has no junction in it - the ribbon
 * folds and the traffic network sees one node where a driver sees two
 * choices. Landing on a straight is worth the extra few units of crossing.
 */
export const CAUSEWAY_CORNER_CLEAR = 20

/** And how much water it leaves between itself and that island's quay. */
export const CAUSEWAY_PORT_CLEAR = 16

/** How much wider than its road the causeway deck is - a verge, both sides. */
export const CAUSEWAY_DECK_MARGIN = 3

/**
 * Open water the platform needs around it, and how far a link to land may
 * reach.
 *
 * The clearance is what stops an apron overhanging a beach. The span is what
 * stops the search picking a beautiful site nothing could ever connect to:
 * the existing bridges cross about 130 units of water, so 210 is a long
 * crossing rather than an impossible one.
 */
export const AIRPORT_CLEARANCE = 30
export const AIRPORT_MAX_SPAN = 210

/** How long an aircraft sits on stand, boarding and disembarking. */
export const PLANE_TURNAROUND = 28

/** Cruise, approach and taxi speeds, world units a second. */
export const PLANE_SPEED_CRUISE = 46
export const PLANE_SPEED_APPROACH = 26
export const PLANE_SPEED_TAXI = 6

/** How many aircraft the world runs, and how high they cruise. */
export const PLANE_FLEET = 4
export const PLANE_CRUISE_HEIGHT = 120

// ---------------------------------------------------------------------------
// THE MAP DATA lives in mapData.js - that's the file you edit (or that the
// map editor overwrites). It's re-exported here so nothing else has to care
// where it came from.
// ---------------------------------------------------------------------------
export { ISLANDS, BRIDGES } from './mapData.js'

// ===========================================================================
// Everything below is machinery. You shouldn't need to edit it.
// ===========================================================================

// ---------------------------------------------------------------------------
// Shape helpers
// ---------------------------------------------------------------------------

/** The island's outline, island-local. A circle if no shape was given. */
export function islandOutline(island) {
  return getOutline(island)
}

/** Furthest the island reaches from its centre - its "worst case" radius. */
export function islandReach(island) {
  return boundingRadius(getOutline(island))
}

/** How far the coast is from the centre, along a given direction. */
export function shoreDistance(island, dx, dz) {
  return rayDistanceToBoundary(getOutline(island), dx, dz)
}

/**
 * How far inland a point is, island-local.
 * Positive means on land, negative means out at sea.
 */
export function inlandDistance(island, localX, localZ) {
  return distanceToEdge(getOutline(island), localX, localZ)
}

/** Bounding box of an island's outline, island-local. */
export function islandBounds(island) {
  return polygonBounds(getOutline(island))
}

/**
 * How wide the beach is on this island.
 *
 * Exported because three things have to agree about it: where the grass cap
 * starts, where the ground stops being flat, and where the terrain's height
 * has faded back to sea level. If they disagree you get grass standing proud
 * of the sand, or a hill that walks out into the water.
 */
export function beachWidth(island) {
  return Math.max(2, islandReach(island) * 0.13)
}

// ---------------------------------------------------------------------------
// TERRAIN
// ---------------------------------------------------------------------------

const terrainCache = new Map()

/**
 * The height field for one island: `heightAt(localX, localZ)`.
 *
 * Assembled here because this is where the roads and the plots are known;
 * the maths itself is in terrain.js, so a test can run any of it.
 *
 * Cached, and deliberately so - it walks every road on the island for every
 * query, and the ground mesh alone asks tens of thousands of times.
 */
export function getIslandTerrain(island) {
  if (!island) return null
  if (terrainCache.has(island.id)) return terrainCache.get(island.id)

  const beach = beachWidth(island)
  const inlandAt = (x, z) => inlandDistance(island, x, z)

  // The open ground: hills, faded out at the coast. Roads take their heights
  // from THIS rather than from the finished field, or each road would be
  // reading the flattening left by the last one and the answer would depend
  // on what order they happened to be in.
  const hills = (island.hills || []).filter(h => h && h.radius > 0)
  const openGround = (x, z) =>
    hillHeight(hills, x, z) * coastFactor(inlandAt(x, z), beach)

  // Solved together, not one at a time: where two roads meet they have to
  // arrive at the same height, or the ground steps between them.
  const shapes = getIslandRoads(island).map(road => ({
    points: road.points,
    width: road.width,
    // How far the DRAWN paving reaches: the carriageway plus its pavements.
    // The renderer ducks the grass under this; the height blends over a much
    // wider corridor, and using that instead sank the ground under buildings.
    pavedHalf: road.width / 2 + PAVEMENT_WIDTH
  }))
  const profiles = roadNetworkProfile(shapes, openGround)
  const roads = shapes.map((road, i) => ({ ...road, heights: profiles[i] }))

  // A terrace under every building, so it stands vertical on ground that
  // fully supports it - Mike's requirement, and the alternative is buildings
  // tilted on a slope with daylight under one corner.
  // Rectangles, not the circles round them - `rotation` on a plot is in
  // DEGREES, which is what the map file stores and what the editor shows.
  // Ground that is paved but keeps its own shape. See claimAt() in terrain.js.
  const claims = []

  const pads = [...getTownPlots(island), ...getRoadsidePlots(island)]
    .map(plot => ({
      x: plot.x,
      z: plot.z,
      halfWidth: plot.width / 2,
      halfDepth: plot.depth / 2,
      heading: ((plot.rotation || 0) * Math.PI) / 180,
      // The height of the road it fronts, so a building sits level with its
      // own street rather than perched above or below it.
      height: heightOnRoads(roads, plot.x, plot.z, openGround)
    }))

  // A district - the hub's plaza - is a paved area laid on the ground, so it
  // has to claim that ground the same way a building does. Without it the
  // plaza is drawn five centimetres over a hillside the grass is still
  // following, and the grass comes through it.
  for (const district of island.districts || []) {
    const size = (district.size || 14) / 2
    pads.push({
      x: district.x || 0,
      z: district.z || 0,
      halfWidth: size,
      halfDepth: size,
      heading: 0,
      // Paved: it draws a surface of its own, so the grass may duck under it.
      // A building's plot may not - see claimAt() in terrain.js.
      paved: true,
      height: heightOnRoads(roads, district.x || 0, district.z || 0, openGround)
    })
  }

  for (const placed of island.buildings || []) {
    pads.push({
      x: placed.x,
      z: placed.z,
      halfWidth: (placed.width || 6) / 2,
      halfDepth: (placed.depth || 6) / 2,
      heading: ((placed.rotation || 0) * Math.PI) / 180,
      height: heightOnRoads(roads, placed.x, placed.z, openGround)
    })
  }

  terracePads(pads)

  // A provisional field, cached before the stations are asked for.
  //
  // Station siting consults monorailCeiling(), which asks how high the ground
  // is - so without something already in the cache, asking for the stations
  // from here would call straight back into this function and never return.
  // The provisional field has everything except the stations, which is all
  // the siting actually needs.
  terrainCache.set(island.id,
    makeHeightField({ hills, inlandAt, beach, roads, pads, claims }))

  // Fire stations, police stations and hospitals stand on ground too. Without
  // a terrace of their own a hospital sat on the height at its centre while
  // the ground fell away around it, and you could drive underneath it.
  // Gas stations stand on ground too, and a canopy on a slope is worse than
  // a hospital on one - you drive under it. Same list, so they get the same
  // terrace by construction rather than by a second block that can drift.
  for (const station of [...getStations(), ...getFuelStations()]
         .filter(s => s.island === island)) {
    pads.push({
      x: station.x - island.x,
      z: station.z - island.z,
      halfWidth: station.width / 2,
      halfDepth: station.depth / 2,
      heading: station.heading,
      height: heightOnRoads(roads, station.x - island.x, station.z - island.z,
                            openGround)
    })

    // And the apron in front. Level, but NOT marked paved: a station's
    // forecourt overlaps the plots of nine ordinary buildings on this map,
    // and a paved claim would sink the ground under those too and leave them
    // floating. It is drawn as a raised forecourt instead - see the apron in
    // World.js, which sits above the grass rather than under it.
    const fx = Math.sin(station.heading)
    const fz = Math.cos(station.heading)
    const out = STATION_SETBACK / 2 + station.depth / 2 - 1

    pads.push({
      x: station.x - island.x + fx * out,
      z: station.z - island.z + fz * out,
      halfWidth: (station.width + 4) / 2,
      halfDepth: (STATION_SETBACK - 2) / 2,
      heading: station.heading,
      height: heightOnRoads(roads, station.x - island.x, station.z - island.z,
                            openGround)
    })
  }

  // THE PLAYER'S DRIVEWAY: PAVED, BUT NOT RE-SHAPED.
  //
  // Mike: "there's still some sort of elevation that makes the cars drive
  // strange (not smooth) on the driveway out of the garage... like its falling
  // from some elevation."
  //
  // The garage stands on the hub's plaza, which is a paved pad, and the
  // driveway road claims its own corridor - but the fourteen units of apron
  // BETWEEN them claimed nothing. The collider stands SURFACE_PAVED (0.06)
  // proud of the height field on claimed ground and SURFACE_GRASS (0.30) proud
  // off it, so the way out of the garage went:
  //
  //     in the garage   claim 1.00   lift 0.06   wheels on 0.462
  //     on the apron    claim 0.00   lift 0.30   wheels on 0.570   <- ramp UP
  //     on the drive    claim 1.00   lift 0.06   wheels on 0.060   <- then DROP
  //
  // an eighteen-centimetre climb at the door and a twenty-four-centimetre fall
  // fourteen units later. The height field itself is smooth the whole way.
  //
  // A CLAIM, not a pad, and that distinction is the whole fix. Three pad-based
  // attempts were measured and each simply moved the step: a pad levels the
  // ground as well as claiming it, and this apron falls 0.27 from the garage
  // to the road, so any level rectangle laid over it makes a cliff at whichever
  // end it does not match. What was wanted was never a terrace. It is concrete
  // laid on the ground exactly as the ground already is - see claimAt().
  const garage = sitingGarage ? null : getPlayerGarage()
  if (garage && garage.island === island.id) {
    const gx = Math.sin(garage.heading)
    const gz = Math.cos(garage.heading)
    // From the back wall to the far edge of the apron, so there is no seam at
    // the door either - inside the garage the plaza already claims the ground,
    // and the two overlap rather than meeting.
    const run = garage.depth + GARAGE_APRON
    const mid = (garage.depth / 2 + GARAGE_APRON) - run / 2

    claims.push({
      x: garage.localX + gx * mid,
      z: garage.localZ + gz * mid,
      halfWidth: Math.max(garage.width, garage.doorWidth + 4) / 2,
      halfDepth: run / 2,
      heading: garage.heading
    })
  }

  terracePads(pads)

  const field = makeHeightField({ hills, inlandAt, beach, roads, pads, claims })
  terrainCache.set(island.id, field)
  return field
}

/** The height of the nearest road, or the open ground if there isn't one near. */
function heightOnRoads(roads, x, z, openGround) {
  let best = null

  for (const road of roads) {
    const near = nearestOnPath(road.points, x, z)
    const reach = road.width / 2 + PAD_MARGIN + ROAD_SHOULDER + ROAD_BLEND
    if (near.distance > reach) continue
    if (best && near.distance >= best.distance) continue

    const a = road.heights[near.index]
    const b = road.heights[near.index + 1] ?? a
    best = { distance: near.distance, height: a + (b - a) * near.t }
  }

  return best ? best.height : openGround(x, z)
}

/**
 * How high the ground is anywhere in the world.
 *
 * Sea level over water. This is the one every caller outside the layout
 * should use - World.js for placing things, the traffic for sitting on the
 * road, the monorail for the length of its pillars.
 */
export function groundHeight(x, z) {
  const island = islandAt(x, z)
  if (!island) return 0

  const terrain = getIslandTerrain(island)
  return terrain ? terrain.heightAt(x - island.x, z - island.z) : 0
}

/** Which way the ground tilts, in world coordinates. */
export function groundSlope(x, z) {
  const island = islandAt(x, z)
  if (!island) return { dx: 0, dz: 0, grade: 0 }

  const terrain = getIslandTerrain(island)
  return terrain
    ? terrain.slopeAt(x - island.x, z - island.z)
    : { dx: 0, dz: 0, grade: 0 }
}

/** Forget the cached height fields. The editor needs this after an edit. */
export function invalidateTerrain() {
  terrainCache.clear()
  // The signals hang off the roads, so an edit that moves a road moves them.
  // Dropping them here rather than asking every caller to remember is the same
  // bargain the terrain cache already makes.
  invalidateSignals()
}

/** Look an island up by id. */
export function getIsland(id) {
  return ISLANDS.find((i) => i.id === id)
}

/** The island the car spawns on (used as the respawn target). */
export function getSpawnIsland() {
  return getIsland('hub') || ISLANDS[0]
}

/** Islands excluding the spawn hub - i.e. the ones that carry content. */
export function getContentIslands() {
  const spawn = getSpawnIsland()
  return ISLANDS.filter((i) => i !== spawn)
}

/** Straight-line distance between two islands' centres. */
export function distanceBetween(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

/**
 * Resolve a bridge definition into everything needed to build it:
 * midpoint, length, and yaw. Returns null if either island is unknown.
 */
export function resolveBridge(def) {
  const a = getIsland(def.from)
  const b = getIsland(def.to)
  if (!a || !b) return null

  const dx = b.x - a.x
  const dz = b.z - a.z
  const centreDist = Math.hypot(dx, dz)
  if (centreDist === 0) return null

  // Angle measured the same way the rest of the world uses it:
  // atan2(x, z), so that 0 points along +Z.
  const rotationY = Math.atan2(dx, dz)

  // Where the shoreline actually is along this direction. For circular
  // islands this equals the radius; for shaped ones it follows the coast,
  // so bridges always meet real land.
  const aShore = shoreDistance(a, dx, dz)
  const bShore = shoreDistance(b, -dx, -dz)

  // Start and end just inside each island's edge so the deck overlaps
  // the land slightly rather than leaving a seam.
  const startDist = aShore - 1.5
  const endDist = centreDist - bShore + 1.5
  const length = endDist - startDist
  const midDist = startDist + length / 2

  return {
    from: a,
    to: b,
    x: a.x + (dx / centreDist) * midDist,
    z: a.z + (dz / centreDist) * midDist,
    length,
    width: def.width || DEFAULT_BRIDGE_WIDTH,
    railings: def.railings !== false,
    rotationY,
    accent: a.accent
  }
}

/** Every valid bridge, resolved and ready to build. */
export function getBridges() {
  return BRIDGES.map(resolveBridge).filter(Boolean)
}

/**
 * Which bridges touch a given island, and from what direction.
 * Used to run a road from each bridge landing toward the island centre.
 */
export function getBridgeLandings(island) {
  const landings = []

  for (const def of BRIDGES) {
    if (def.from !== island.id && def.to !== island.id) continue

    const other = getIsland(def.from === island.id ? def.to : def.from)
    if (!other) continue

    const dx = other.x - island.x
    const dz = other.z - island.z
    const dist = Math.hypot(dx, dz)
    if (dist === 0) continue

    landings.push({
      // Unit vector from this island's centre toward the bridge
      dirX: dx / dist,
      dirZ: dz / dist,
      // How far the coast is in that direction, so the road reaches it
      shore: shoreDistance(island, dx, dz),
      rotationY: Math.atan2(dx, dz),
      other,
      // The bridge this landing belongs to, so callers can look up an
      // edited approach road for it
      def
    })
  }

  return landings
}

/**
 * All road segments on an island, in island-local coordinates.
 * Combines the automatic bridge-to-centre roads with any hand-authored
 * ones from the island's `roads` array.
 *
 * Each entry: { ax, az, bx, bz, width } - a line from A to B.
 */
/**
 * Condition a road path so it can be turned into a solid ribbon.
 *
 * Two things go wrong otherwise:
 *
 *  1. Uneven spacing. Corner rounding works over about the length of the
 *     segments either side of a corner, so tightly packed points leave
 *     the corner effectively sharp. Re-spacing first fixes that.
 *
 *  2. Genuinely tight bends. A road can only turn as tightly as its own
 *     half-width before the inner edge folds through itself and the
 *     surface collapses to nothing - which is exactly what a gap in the
 *     road is. Extra rounding passes ease those bends out.
 *
 * @param {Array<{x,z}>} points
 * @param {number} width  the road's width, which sets how tight is too tight
 */
export function smoothRoad(points, width = DEFAULT_ROAD_WIDTH) {
  let path = chaikinSmooth(resamplePath(points, ROAD_POINT_SPACING), 2)

  // Keep easing until no bend is tighter than the road can physically
  // take. Capped, because a path can be asked to do the impossible and
  // we would rather return something slightly kinked than loop forever.
  const minRadius = width * 0.55
  for (let pass = 0; pass < 4 && tightestRadius(path) < minRadius; pass++) {
    path = chaikinSmooth(resamplePath(path, ROAD_POINT_SPACING), 2)
  }

  return path
}

/** Smallest turning radius anywhere along a path, in world units. */
function tightestRadius(path) {
  return Math.min(...turningRadii(path))
}

export function getIslandRoads(island) {
  const roads = baseIslandRoads(island)

  // The player's drive out of the garage. Last, so it cannot affect where
  // anything else went - and see getGarageDriveway() for why it is a road at
  // all rather than a special case everything has to know about.
  const drive = getGarageDriveway()
  if (drive && drive.island === island.id) {
    roads.push({
      points: smoothRoad(drive.points, drive.width),
      width: drive.width,
      driveway: true
    })
  }

  return roads
}

/**
 * Every road on the island EXCEPT the player's drive.
 *
 * The drive is worked out from where the garage ended up, and the garage is
 * sited against the roads - so the two would ask each other for an answer
 * forever. This is the list the garage is allowed to see.
 */
function baseIslandRoads(island) {
  const fixed = getFixedRoads(island)

  // The ring first, then the generated streets, then everything else - the
  // order other code has always seen. getTownGrid() needs the same list
  // minus the streets, which is what getFixedRoads() is for: a street has
  // to fit around the ring, the quay road and the bridge approaches, and it
  // cannot ask for getIslandRoads() to find out where they are without
  // asking for itself.
  const roads = fixed.ring ? [fixed.ring] : []

  const keys = []
  const streets = []
  for (const street of getTownGrid(island)) {
    keys.push(street.key)
    streets.push({
      points: smoothRoad(street.points, street.width),
      width: street.width,
      street: true
    })
  }

  // A street you took over keeps its PLACE IN THE ROW, not just its shape.
  //
  // It is stored in `island.roads`, so the obvious thing is to emit it there,
  // at the end. That reorders the streets, and getTownPlots() walks them in
  // order and drops a frontage that would land on one already placed - so the
  // island quietly gains or loses a building the moment you click a street.
  // Putting it back where its key says it belongs makes the take-over what it
  // claims to be: a change of who is in charge of the shape, and nothing else.
  for (const road of fixed.claimed) {
    let at = keys.findIndex(k => afterStreetKey(k, road.streetKey))
    if (at < 0) at = streets.length
    keys.splice(at, 0, road.streetKey)
    streets.splice(at, 0, road)
  }

  roads.push(...streets, ...fixed.auto, ...fixed.placed)
  return roads
}

/**
 * Does street key `a` come after key `b` in the order getTownGrid() emits?
 *
 * Keys are `s{axis}.{line}.{run}` and the generator sweeps axis, then line,
 * then run - so the ordering is the three numbers, in that order.
 */
function afterStreetKey(a, b) {
  const parts = (key) => String(key).slice(1).split('.').map(Number)
  const one = parts(a)
  const other = parts(b)
  for (let i = 0; i < 3; i++) {
    if (one[i] !== other[i]) return one[i] > other[i]
  }
  return false
}

/**
 * Every road on an island except the generated street grid, in two piles.
 *
 * `ring` and `auto` - the quay road and the bridge approaches - are the
 * island's fixed infrastructure. A bridge lands where the bridge lands and
 * the quay road runs where the water is, so the grid is the part that has
 * to move out of the way, and getTownGrid() lays itself out around these.
 *
 * `placed` is what you drew by hand, and the grid deliberately IGNORES it.
 *
 * That last one is a decision, not an oversight. Taking a generated street
 * over puts a copy of it in `island.roads`, and the promise made when that
 * was built is that taking one over changes nothing but who is in charge of
 * its shape. Let the grid see `placed` and it stops being true: the copy is
 * visible to candidates that come before the street itself, so a different
 * street somewhere else gets laid out differently, and touching one road
 * silently moves another. `tests/streetedit.mjs` measures exactly this.
 */
function getFixedRoads(island) {
  const auto = []
  const placed = []
  const claimed = []

  const loop = getIslandRing(island)
  // `ringWidth` widens ONE island's ring road without touching any other.
  //
  // The speedway's circuit IS its ring road, and Mike's note was that the
  // track is too narrow - which it was: seven units, the same as a residential
  // street, for six cars racing. Widening DEFAULT_ROAD_WIDTH would have
  // widened every road in the world and moved every building set back from
  // one, so the width is a property of the island instead.
  const ring = loop && !island.noAutoRoad
    ? {
      points: loop,
      width: ringWidthOf(island),
      ring: true,
      closed: true
    }
    : null

  // The road out to the quay. An ordinary road as far as everything else
  // is concerned, but flagged so the pavements and the signals treat it as
  // a through route rather than as something to lay a kerb across.
  const portRoad = getPortRoad(island)
  if (portRoad && !island.noAutoRoad) {
    auto.push({
      points: smoothRoad(sampleSpline(portRoad.points, {
        samplesPerSpan: ROAD_SMOOTHNESS
      }), portRoad.width),
      width: portRoad.width,
      spur: true
    })
  }

  for (const landing of getBridgeLandings(island)) {
    const edited = !!getApproach(island, landing.def)

    // An island with auto roads switched off still gets any approach it
    // has been given by hand - turning them off shouldn't throw away work.
    if (island.noAutoRoad && !edited) continue

    // Same source as the road the game actually draws, so the editor
    // preview and the prop-avoidance both match what you'll drive on.
    const controls = approachControls(
      island, landing.dirX, landing.dirZ, landing.def
    )

    auto.push({
      // Smoothed for the width it is drawn at, like the run itself is in
      // getBridgeRoadPaths(): a 14-wide ribbon needs a wider bend than a
      // 7-wide one before its inner edge folds, and tests/islandroads.mjs
      // ribbons this road at its stated width.
      points: smoothRoad(
        sampleSpline(controls, { samplesPerSpan: ROAD_SMOOTHNESS }),
        ARTERIAL_WIDTH
      ),
      // THE WIDTH THE BRIDGE ROAD IS ACTUALLY DRAWN AT. This was
      // DEFAULT_ROAD_WIDTH, 7, and getBridgeRoadPaths() draws the run at
      // ARTERIAL_WIDTH, 14 - so everything that kept clear of "the
      // approach" kept clear of a road half as wide as the one on the
      // ground. Fourteen signal poles stood a clear metre and a half off
      // the 7-wide road and two units INSIDE the 14-wide one, which is
      // where Mike photographed them. tools/sweep.mjs found all fourteen.
      width: ARTERIAL_WIDTH,
      // Drawn as part of the continuous bridge road instead, but still
      // needed here so props keep clear of it
      auto: true,
      // Which bridge this approach serves, and whether it's been taken
      // over by hand. The editor needs both to offer Make editable.
      bridgeTo: landing.def.from === island.id ? landing.def.to : landing.def.from,
      edited
    })
  }

  for (const road of island.roads || []) {
    // Approach roads were handled above - they're drawn as part of the
    // continuous bridge road, so drawing them again here would lay a
    // second surface on top of the first. Same for a hand-edited ring,
    // which is emitted as the ring at the top of this function.
    if (road.approachTo || road.isRing) continue

    const controls = resolveRoadControls(road)
    if (!controls || controls.length < 2) continue

    // A town street you've taken over is still a street. It has to keep
    // saying so, or the moment you touched one it would lose its pavements,
    // its building frontages and its traffic signals - the take-over is
    // supposed to change nothing but who's in charge of the shape.
    const width = road.width
      || (road.streetKey ? DEFAULT_STREET_WIDTH : DEFAULT_ROAD_WIDTH)

    const entry = {
      points: smoothRoad(sampleSpline(controls, {
        samplesPerSpan: ROAD_SMOOTHNESS,
        closed: !!road.closed
      }), width),
      width,
      ...(road.streetKey ? { street: true, streetKey: road.streetKey } : {})
    }

    // A taken-over street goes back among the streets, in its own place -
    // see getIslandRoads(). Everything else is a road you drew.
    ;(road.streetKey ? claimed : placed).push(entry)
  }

  return { ring, auto, placed, claimed }
}

/**
 * A hand-authored road can be written either way:
 *   { points: [ {x,z}, {x,z}, {x,z} ] }   a curve through several points
 *   { from: 'centre', to: { x, z } }      a simple two-point run
 */
function resolveRoadControls(road) {
  if (Array.isArray(road.points) && road.points.length >= 2) {
    return road.points.map(resolvePoint).filter(Boolean)
  }

  const a = resolvePoint(road.from)
  const b = resolvePoint(road.to)
  return a && b ? [a, b] : null
}

/** Small stable hash, so an island always bows its roads the same way. */
export function hashString(str) {
  let h = 0
  for (let i = 0; i < String(str).length; i++) {
    h = (h * 31 + String(str).charCodeAt(i)) | 0
  }
  return Math.abs(h % 1000)
}

/**
 * Which of this island's bridge landings a given bridge is, so the road
 * bow can be seeded identically to getIslandRoads().
 */
function landingIndex(island, def, bridges = BRIDGES) {
  let index = 0
  for (const other of bridges) {
    if (other.from !== island.id && other.to !== island.id) continue
    if (other === def) return index
    index++
  }
  return 0
}

/**
 * Where a bridge road runs once it comes ashore, in ISLAND-LOCAL
 * coordinates, always ordered shore -> centre.
 *
 * Two sources, one shape:
 *
 *   - by default it's computed - a gentle bow from the landing point in to
 *     the middle, seeded off the island's name so it looks the same every
 *     time the page loads
 *   - if the island carries an `approaches` entry for this bridge, those
 *     stored points win, and the road goes exactly where you put it
 *
 * Both the game and the map editor call this, which is the point: there is
 * one definition of where these roads go, so the preview can't disagree
 * with the world.
 */
/**
 * The ring road on an island: a loop set in from the coast that the
 * bridge roads feed into, island-local and closed.
 *
 * Why a ring at all. Every bridge road used to run to the island centre,
 * so an island with five bridges got five roads converging on one point -
 * unreadable, and impossible to drive through. A ring gives each road
 * somewhere to arrive, turns the middle back into a place rather than a
 * junction, and gives you a circuit to drive.
 *
 * Returns null for islands too small to hold one, and for any island
 * with `noRing: true`.
 */
/**
 * An island's hand-edited ring, if it has one.
 *
 * Stored like the bridge approaches: an ordinary entry in the island's
 * `roads`, marked `isRing: true`. Same reasoning - the editor can then
 * select it, drag its points and delete it with the machinery it already
 * has, and deleting simply hands the loop back to the generator.
 */
export function getStoredRing(island) {
  if (!island || !Array.isArray(island.roads)) return null

  const found = island.roads.find(r => r.isRing)
  return found && Array.isArray(found.points) && found.points.length >= 3
    ? found
    : null
}

/**
 * How wide this island's ring road is.
 *
 * One function rather than `island.ringWidth || DEFAULT_ROAD_WIDTH` repeated
 * at each site, because it was repeated at three sites and two of them were
 * the plain default - see the kerb reach and the street-crowding test, both of
 * which had been wrong for the speedway since the day it got a wide ring.
 */
export function ringWidthOf(island) {
  if (island.ringWidth) return island.ringWidth

  // AN ARTERY CARRIES TRAFFIC, so an island the traffic never visits does not
  // get one. The stunt park is a closed course - `noTraffic` in mapData - and
  // widening its loop from 7 to 14 would have re-shaped the course itself to
  // relieve congestion that cannot exist on it.
  if (island.noTraffic) return DEFAULT_ROAD_WIDTH

  // AND THE ISLAND HAS TO BE BIG ENOUGH TO TURN ONE ROUND.
  //
  // A road ribbon folds where its turning radius drops below half its width,
  // and a ring is pinned between two things it cannot argue with: the coast on
  // the outside, and its own kerb needing to stay on land. On a small, deeply
  // indented island those leave bends the smoothing cannot open out - the loop
  // in getIslandRing() re-clamps to the shore limit on every pass, so a
  // rounder ring is not always available.
  //
  // Measured at ARTERIAL_WIDTH across all eight islands, exactly one failed:
  // blog, radius 70, whose ring came out with a 4.32-unit bend against the
  // 7.70 a 14-wide ribbon needs. Every other town island - skills at 79, hub
  // at 80, contact 84, about 88, projects 100 - cleared it.
  //
  // So the threshold is stated as what was measured rather than as a formula:
  // below this, the island keeps an ordinary two-lane ring. Blog is small and
  // quiet, and a village does not need a dual carriageway.
  if ((island.radius || 0) < ARTERIAL_MIN_RADIUS) return DEFAULT_ROAD_WIDTH

  return ARTERIAL_WIDTH
}

export function getIslandRing(island) {
  if (!island || island.noRing) return null

  // A ring you've taken over by hand wins outright. It isn't re-derived
  // from the coastline, so moving a headland won't drag your road with it.
  const stored = getStoredRing(island)
  if (stored) {
    const loop = stored.points.map(p => ({ x: p.x, z: p.z }))

    // Drop a repeated closing point: the spline wraps on its own.
    const first = loop[0]
    const last = loop[loop.length - 1]
    if (Math.hypot(first.x - last.x, first.z - last.z) < 1e-6) loop.pop()
    if (loop.length < 3) return null

    // Run the curve THROUGH the handles rather than rounding the corners
    // off them. Corner rounding pulls the loop inwards at every handle,
    // so taking a ring over visibly shrank it - by 3.3 units on a big
    // island, half a road width. A spline through the points doesn't
    // move them at all.
    let curve = sampleSpline(loop, {
      samplesPerSpan: ROAD_SMOOTHNESS,
      closed: true
    })

    // Ease it only if you've actually drawn something too tight to drive.
    // Easing unconditionally would drag the loop off the handles you
    // placed, for no benefit on a ring that was already fine.
    for (let pass = 0; pass < 8; pass++) {
      if (Math.min(...turningRadii(curve)) >= DEFAULT_ROAD_WIDTH * 0.75) break
      curve = chaikinClosed(resamplePath(curve, ROAD_POINT_SPACING), 1)
    }

    return curve
  }

  const outline = getOutline(island)
  const reach = boundingRadius(outline)

  // How far in from the coast, as a FRACTION of the coast distance in
  // each direction - not a fixed number of units.
  //
  // A fixed inset works out as a fraction of the island's longest axis,
  // which on a stretched island is more than the short axis has to give.
  // The sides then bottom out at the minimum width while the ends stay
  // wide, and the ring becomes two big lobes joined by a pinch - 2-unit
  // hairpins on a 7-unit road. Taking a proportion of the local shore
  // distance keeps the loop in step with the shape whatever it is.
  //
  // `ringInset` on an island still means an absolute number of units.
  const fraction = island.ringInsetFraction !== undefined
    ? island.ringInsetFraction
    : RING_INSET_FRACTION

  if (reach * (1 - fraction) < DEFAULT_ROAD_WIDTH * 1.6) return null

  // Built in polar form: for each direction out from the centre, take the
  // coast distance and come in by `inset`.
  //
  // The obvious approach - inset the outline polygon - does not survive
  // contact with a real coastline. Pulling a wobbly shape inward by 15
  // units makes it cross itself, and a self-crossing loop has a cusp in
  // it that no amount of smoothing removes; you get a 1.6-unit hairpin
  // where the road doubles back. Sweeping a radius around the centre
  // cannot self-intersect, because there is exactly one ring point per
  // direction.
  const STEPS = 96
  const radii = []

  // How far the ring may reach on each bearing, whatever the fraction says.
  // The kerb is what has to stay on land, not the centre line: half a road
  // plus a pavement, and then RING_SHORE_CLEAR of grass beyond that.
  //
  // THE RING'S OWN WIDTH, not the world's default. This read
  // `DEFAULT_ROAD_WIDTH / 2` and was already wrong before the arterials: the
  // speedway has carried `ringWidth: 13` for some time, so its kerb has been
  // computed three units narrower than the road actually is and its circuit
  // has been reaching that much closer to the water than the rule allows.
  const kerb = ringWidthOf(island) / 2 + PAVEMENT_WIDTH
  const limit = []

  for (let i = 0; i < STEPS; i++) {
    const angle = (i / STEPS) * Math.PI * 2
    const shore = rayDistanceToBoundary(outline, Math.cos(angle), Math.sin(angle))
    const pulled = island.ringInset !== undefined
      ? shore - island.ringInset
      : shore * (1 - fraction)
    limit.push(shore - kerb - RING_SHORE_CLEAR)
    radii.push(Math.max(DEFAULT_ROAD_WIDTH, Math.min(pulled, limit[i])))
  }

  // The cap has to be re-applied, not merely applied. Smoothing averages
  // neighbouring radii, and averaging across a bay pushes the loop straight
  // back out over the water it was just pulled off - which is the whole reason
  // this is a function rather than one line above.
  const cap = () => {
    for (let i = 0; i < STEPS; i++) {
      radii[i] = Math.max(DEFAULT_ROAD_WIDTH, Math.min(radii[i], limit[i]))
    }
  }

  // Smooth the radius around the loop so bays and headlands become gentle
  // swells rather than corners. Circular, so there's no seam.
  //
  // How much smoothing is needed depends on how ragged the coast is, so
  // rather than guess a number of passes, keep going until the loop is
  // actually drivable. A deeply indented island simply ends up with a
  // rounder ring, which is the right answer.
  const toPoints = () => {
    const ring = radii.map((r, i) => {
      const angle = (i / STEPS) * Math.PI * 2
      return { x: Math.cos(angle) * r, z: Math.sin(angle) * r }
    })
    ring.push({ ...ring[0] })
    return chaikinClosed(ring, 2)
  }

  let ring = toPoints()

  // WIDE ENOUGH FOR THE ROAD THAT WILL BE ON IT.
  //
  // The target was `DEFAULT_ROAD_WIDTH`, a hardcoded 7, and a ring is now
  // ARTERIAL_WIDTH. A road ribbon folds where the turning radius drops below
  // half its width, so a 14-wide ring needs 7 and this asked for 7 - no margin
  // at all, and blog's ring came out with a 4.32-unit bend that
  // tests/islandroads.mjs caught as a fold. Asking for the full width keeps
  // the same generous margin the default always had.
  const needRadius = ringWidthOf(island)

  for (let pass = 0; pass < 40; pass++) {
    if (Math.min(...turningRadii(ring)) >= needRadius) break

    const next = radii.map((r, i) => {
      const prev = radii[(i - 1 + STEPS) % STEPS]
      const after = radii[(i + 1) % STEPS]
      return prev * 0.25 + r * 0.5 + after * 0.25
    })
    radii.splice(0, STEPS, ...next)
    cap()
    ring = toPoints()
  }

  return ring
}

/** Does this island get a town laid out on it? */
export function isTown(island) {
  if (!island) return false
  return island.grid !== undefined ? island.grid : island.theme === 'town'
}

/**
 * A grid of streets inside the ring, island-local.
 *
 * Only for town islands - a grid on a jungle island would look absurd -
 * and only inside the ring, so the ring stays the edge of the built-up
 * area and the coast stays open.
 *
 * Each street is clipped to the ring and stops exactly on it, which is
 * what makes the junctions work: getIslandJunctions() sees the ends
 * touching the loop and lays a patch there without being told to.
 *
 * Islands can set `grid: false` to opt out, `blockSize` to change how big
 * the blocks are, and `gridAngle` (degrees) to turn the whole grid.
 *
 * Every street carries a `key`. Nothing here uses it, but the editor does:
 * a generated street isn't stored anywhere, so there is no object to click,
 * and the key is what lets one be named - taken over into the island's
 * `roads` so it can be dragged, or listed in `noStreets` so it stays gone.
 * See takenOverStreets() below for why the keys have to be stable.
 */
export function getTownGrid(island) {
  if (!isTown(island) || island.noAutoRoad) return []

  const ring = getIslandRing(island)
  if (!ring) return []

  const spacing = island.blockSize || DEFAULT_BLOCK_SIZE

  // Seeded off the island's name, so a town is laid out the same way on
  // every visit but no two towns line up with each other.
  const angle = island.gridAngle !== undefined
    ? (island.gridAngle * Math.PI) / 180
    : (hashString(island.id) % 90) * (Math.PI / 180)

  const bounds = polygonBounds(ring)
  const span = Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ)
  const streets = []

  // The roads a street has to fit around, and every junction they already
  // make with each other. Both grow as streets are accepted, because a
  // street is a road to the ones that come after it.
  const fixed = getFixedRoads(island)
  const settled = [
    ...(fixed.ring ? [fixed.ring] : []),
    ...fixed.auto.filter(r => r.points && r.points.length >= 2)
  ]
  const junctions = settled.map(() => [])

  for (let a = 0; a < settled.length; a++) {
    for (let b = a + 1; b < settled.length; b++) {
      for (const p of roadCrossings(settled[a], settled[b])) {
        junctions[a].push(p)
        junctions[b].push(p)
      }
    }
  }

  // Every reason a street can be wrong, in one place - because a street that
  // gets MOVED has to face all of them again, on where it ended up.
  //
  // Half-applying this cost an afternoon. The junction rule swings a street's
  // end along the ring, which rotates the whole street; re-testing only the
  // angle let one come to rest running alongside the ring, where its lane and
  // the ring's lane occupied the same tarmac and the cars on them
  // interpenetrated for 477 frames out of ten minutes. Same list, twice.
  const acceptable = (street) =>
    // Not running alongside a road already there. The ring is the usual
    // culprit: a grid line clipped near the edge of the island can shadow it
    // for most of its length, leaving two carriageways with a sliver of
    // pavement between them.
    // The ring's REAL width. Hardcoding the default here meant a street could
    // be laid alongside a wide ring with nothing but a sliver of pavement
    // between them, which is the exact failure the comment above describes.
    !crowdsAnother(street, [{ points: ring, width: ringWidthOf(island) }, ...streets]) &&
    // Not meeting the ring at a glancing angle.
    !meetsTooShallow(street, ring) &&
    // Not crossing a district.
    //
    // A plaza is a square, and a street through the middle of one is not a
    // street, it is a square with a road in it. On the hub it is also where
    // the player's garage goes: `getPlayerGarage()` sweeps the plaza for a
    // spot whose whole footprint is off the roads, and the first time the hub
    // had a grid there was no such spot anywhere - the game came up with
    // nowhere to start.
    !crossesDistrict(island, street)

  // Two sets of parallel lines at right angles, swept across the island
  for (const axis of [0, 1]) {
    const dirX = axis ? Math.cos(angle) : -Math.sin(angle)
    const dirZ = axis ? Math.sin(angle) : Math.cos(angle)
    const perpX = -dirZ
    const perpZ = dirX

    const lines = Math.ceil(span / spacing)

    for (let i = -lines; i <= lines; i++) {
      const offset = i * spacing
      const ox = perpX * offset
      const oz = perpZ * offset

      // Walk the full length of this line and keep the stretches that
      // fall inside the ring. A concave island can give more than one.
      let runIndex = -1
      for (const run of runsInsideRing(ring, ox, oz, dirX, dirZ, span)) {
        runIndex++
        const candidate = {
          points: [run.from, run.to],
          width: DEFAULT_STREET_WIDTH,
          street: true,
          // Which sweep line this came off, and which stretch of it. Counted
          // before any of the tests below, so rejecting a street doesn't
          // renumber the ones after it.
          key: `s${axis}.${i}.${runIndex}`
        }

        // Shadowing another road, grazing the ring, or cutting through a
        // district - see acceptable() above for what each of those costs.
        if (!acceptable(candidate)) continue

        // Or landing its junctions on top of ones already there. Returns the
        // street moved or shortened, or null if there is nothing left of it
        // worth keeping - and whatever comes back has been through
        // acceptable() again, on where it ended up.
        const fitted = spaceJunctions(candidate, settled, junctions, acceptable)
        if (!fitted) continue

        streets.push(fitted)

        // It is a road now, so the next candidate has to fit around it too.
        settled.push(fitted)
        const mine = []
        for (let a = 0; a < settled.length - 1; a++) {
          for (const p of roadCrossings(settled[a], fitted)) {
            junctions[a].push(p)
            mine.push(p)
          }
        }
        junctions.push(mine)
      }
    }
  }

  // Drop the ones you've taken over or removed - LAST, after every street
  // has been through the tests above.
  //
  // Filtering earlier would be quietly wrong: crowdsAnother() weighs each
  // candidate against the streets already accepted, so removing one changes
  // what happens to its neighbours. Take over a street and the street next
  // to it, previously rejected for shadowing it, would appear out of
  // nowhere. Generate the full grid, then hide what's been claimed.
  const claimed = takenOverStreets(island)
  return claimed.size ? streets.filter(s => !claimed.has(s.key)) : streets
}

/**
 * Where two roads meet, at the tolerance their widths call for.
 *
 * The same rule getIslandJunctions() lays its asphalt patches by, so the
 * junctions this counts are the junctions you can see on the ground.
 */
function roadCrossings(a, b) {
  const radius = Math.hypot(a.width / 2, b.width / 2) + 0.6
  return pathCrossings(a.points, b.points, radius)
}

/**
 * Keep a new street from putting a junction on top of one already there.
 *
 * THE PROBLEM THIS SOLVES. A lane runs from one junction to the next, so
 * two junctions thirteen units apart make a thirteen-unit lane, and a
 * thirteen-unit lane holds exactly one vehicle. Stop on it and nothing
 * behind you can enter: the lane is a plug, and above about seventy
 * vehicles the plugs stop clearing. Shorter than LANE_MIN_LENGTH and it is
 * worse - no lane is built at all, and the road has a hole in it.
 *
 * The lights had already reached the same conclusion by a different route.
 * `getTrafficSignals` clusters junctions within SIGNAL_MERGE_DISTANCE and
 * gives them ONE set of lights, because a driver reads them as one
 * intersection. So the two halves of the system disagreed: one junction to
 * the signals, two to the road network, and the gap between the two
 * opinions is where the traffic jammed.
 *
 * THE RULE. No junction within SIGNAL_MERGE_DISTANCE of another on the same
 * road. Applied here, when the street is generated, rather than patched up
 * afterwards - because a junction is a place two roads cross, and the only
 * honest way to remove one is to stop the roads crossing there.
 *
 * THREE ANSWERS, IN THIS ORDER.
 *
 *   1. **Move the end.** A street ending fifteen units along the ring from
 *      where a bridge comes ashore is the common case, and the fix is to
 *      slide it along the ring - either onto the bridge's junction, giving
 *      one four-armed crossroads instead of two three-armed ones, or clear
 *      of it, leaving a stretch long enough to queue on. Either way the
 *      street survives intact. This is the merge the task asks for, done by
 *      moving a road rather than by declaring two junctions to be one and
 *      leaving the tarmac where it was.
 *   2. **Trim back.** If neither place will do - the swing would leave the
 *      street grazing the ring, or the crowding is with a road it only
 *      crosses - cut it back to its last useful crossing instead. The tail
 *      beyond that is a stub, and the street still ends on a road.
 *   3. **Drop it.** Nothing left to save.
 *
 * A street needs two junctions to be worth having: fewer than that and it
 * either goes nowhere or dead-ends, and a dead end is a worse answer than
 * no street, because traffic has to turn round on it.
 *
 * @returns the street, possibly moved or shortened, or null to reject it
 */
function spaceJunctions(candidate, settled, junctions, acceptable) {
  let street = candidate

  // Moving one end can settle the other - and can unsettle it - so this
  // repeats. Bounded, because a street with both ends chasing junctions
  // could otherwise swing back and forth for ever.
  for (let pass = 0; pass < 3; pass++) {
    const moved = relocateCrowdedEnd(street, settled, junctions, acceptable)
    if (!moved) break
    street = moved
  }

  const marks = junctionMarks(street, settled)
  const crowded = crowdingTest(marks, junctions)

  // Trim from the ends inwards. Each cut can settle the one behind it, so
  // this repeats rather than testing once.
  let changed = true
  while (changed && marks.length) {
    changed = false
    if (crowded(marks[0])) { marks.shift(); changed = true }
    if (marks.length && crowded(marks[marks.length - 1])) { marks.pop(); changed = true }
  }

  if (marks.length < 2) return null

  // Anything still crowded is in the MIDDLE of the street, where there is
  // no tail to cut. The street goes.
  if (marks.some(crowded)) return null

  const from = marks[0]
  const to = marks[marks.length - 1]

  // Untouched if both ends were already junctions - and it must be
  // untouched, or every street on the map would lose a rounding error off
  // each end and stop meeting the ring.
  const ends = [street.points[0], street.points[street.points.length - 1]]
  if (Math.hypot(from.x - ends[0].x, from.z - ends[0].z) < 1e-6 &&
      Math.hypot(to.x - ends[1].x, to.z - ends[1].z) < 1e-6) {
    return street
  }

  if (Math.hypot(to.x - from.x, to.z - from.z) < JUNCTION_SPACING) return null

  // Trimming shortens a street, which cannot make it shadow anything new -
  // but it CAN change where it meets the ring, so it faces the same list.
  const trimmed = {
    ...street,
    points: [{ x: from.x, z: from.z }, { x: to.x, z: to.z }]
  }
  return acceptable(trimmed) ? trimmed : null
}

/** Where a street meets everything already there, in order along it. */
function junctionMarks(street, settled) {
  const marks = []

  settled.forEach((road, index) => {
    for (const point of roadCrossings(street, road)) {
      const along = distanceAlongPath(street.points, point.x, point.z)
      if (along === null) continue
      marks.push({ along, x: point.x, z: point.z, road: index })
    }
  })

  marks.sort((a, b) => a.along - b.along)

  // The same crossing can be reported twice - once as an intersection and
  // once as an endpoint landing on the other path.
  const kept = []
  for (const mark of marks) {
    const twin = kept.find(k => k.road === mark.road &&
      Math.hypot(k.x - mark.x, k.z - mark.z) < NODE_MERGE_TOLERANCE)
    if (!twin) kept.push(mark)
  }

  // A junction near the end of a street IS the end of the street.
  //
  // The crossing maths returns where the centre lines actually meet, which
  // on a street clipped to the ring sits a unit or two inside the street's
  // own last point. Left as they are, those near misses are a slow leak:
  // "is this mark the end?" answers no, so an end can never be moved onto a
  // junction, and "was the street left alone?" also answers no, so every
  // street on the map gets trimmed by a unit and stops touching the ring.
  const ends = [street.points[0], street.points[street.points.length - 1]]
  for (const mark of kept) {
    for (const end of ends) {
      if (Math.hypot(mark.x - end.x, mark.z - end.z) < NODE_MERGE_TOLERANCE) {
        mark.x = end.x
        mark.z = end.z
      }
    }
  }

  return kept
}

/**
 * Is this junction too close to another one - close enough to leave a stub
 * of road between them, but not close enough to BE them?
 *
 * Both halves matter. Under NODE_MERGE_TOLERANCE the two are one junction
 * and there is nothing wrong; between there and SIGNAL_MERGE_DISTANCE is
 * the band that produces a lane too short to queue on.
 *
 * REJECTING at 22 and AIMING at 26 is deliberate, and the difference is not
 * fussiness. This decides whether a street is acceptable where it is;
 * `placesToPut` decides where to move one that isn't. Making the second
 * stricter costs nothing - the street is being moved anyway, so it may as
 * well land somewhere comfortable - while making the first stricter deletes
 * streets, and a town with fewer streets carries less traffic, which is the
 * problem this was all meant to solve. Tried both at 26: three streets went,
 * one of them the hub's, and the relocations went from 3 to 20.
 */
function crowdingTest(marks, junctions) {
  const between = (ax, az, bx, bz) => {
    const gap = Math.hypot(ax - bx, az - bz)
    return gap >= NODE_MERGE_TOLERANCE && gap < SIGNAL_MERGE_DISTANCE
  }

  return (mark) => {
    // Against what is already on that road...
    for (const point of junctions[mark.road]) {
      if (between(point.x, point.z, mark.x, mark.z)) return true
    }
    // ...and against this street's own other junctions, which would put the
    // short lane on the new street instead of on the old one.
    for (const other of marks) {
      if (other === mark) continue
      if (between(other.x, other.z, mark.x, mark.z)) return true
    }
    return false
  }
}

/**
 * Slide a crowded end of a street ALONG the road it finishes on, until it
 * is either exactly on the junction it was crowding or properly clear of it.
 *
 * Only along that same road - the ring, usually. That keeps the move honest:
 * the street still finishes on the road it always finished on, so nothing is
 * invented and it is never dragged off across open ground.
 *
 * TWO PLACES TO GO, and both are tried, nearest move first:
 *
 *   - **onto it.** One four-armed crossroads instead of two three-armed ones,
 *     which is the better result: one junction, one set of lights.
 *   - **clear of it**, far enough along that the stretch between them is a
 *     lane you can queue on.
 *
 * The second exists because the first can be refused. Swinging an end fifteen
 * units along the ring rotates the whole street, and a street that ends up
 * meeting the ring at 25 degrees is two roads squeezed together rather than a
 * crossroads - so `meetsTooShallow` turns it down, rightly. Without somewhere
 * else to go, the street was then dropped: the hub went from three streets to
 * one, which left the player's garage stranded 26 units from the nearest road
 * with a 52% grass bank between. Sliding a few units further along costs
 * almost no rotation and keeps the street.
 *
 * @returns a street with one end moved, or null if neither end can be
 */
function relocateCrowdedEnd(street, settled, junctions, acceptable) {
  const marks = junctionMarks(street, settled)
  if (marks.length < 2) return null

  const crowded = crowdingTest(marks, junctions)
  const ends = [street.points[0], street.points[street.points.length - 1]]

  for (const [which, mark] of [[0, marks[0]], [1, marks[marks.length - 1]]]) {
    // Only a mark that IS this end of the street. An interior crossing has
    // no end to move.
    if (Math.hypot(mark.x - ends[which].x, mark.z - ends[which].z) >= 1e-6) continue
    if (!crowded(mark)) continue

    const road = settled[mark.road]
    const others = junctions[mark.road]
    const other = ends[1 - which]

    for (const target of placesToPut(mark, road, others)) {
      const moved = which === 0
        ? [{ x: target.x, z: target.z }, { ...other }]
        : [{ ...other }, { x: target.x, z: target.z }]

      // A street swung round is still a street: long enough to be worth
      // driving, and not turned into something that only grazes the road it
      // now ends on.
      const shifted = { ...street, points: moved }
      if (Math.hypot(moved[1].x - moved[0].x, moved[1].z - moved[0].z) <
          JUNCTION_SPACING * 2) {
        continue
      }
      if (!acceptable(shifted)) continue

      return shifted
    }
  }

  return null
}

/**
 * Where a crowded end could go instead, along the road it ends on, nearest
 * first: the junctions it is crowding, then clear ground further along.
 *
 * "Clear" here means JUNCTION_SPACING, not the SIGNAL_MERGE_DISTANCE that
 * decided it had to move. Landing on the bare minimum is what put a street
 * 22.2 units from the CONTACT port spur, which after the lane offset was a
 * 21.2-unit lane on the inside of a bend, which was where a sedan spent five
 * minutes covering 113 units.
 */
function placesToPut(mark, road, others) {
  const out = []

  for (const point of others) {
    const gap = Math.hypot(point.x - mark.x, point.z - mark.z)
    if (gap < NODE_MERGE_TOLERANCE || gap >= SIGNAL_MERGE_DISTANCE) continue
    out.push({ x: point.x, z: point.z, move: gap })
  }

  // Walking the road itself, rather than stepping along a straight line from
  // the end: a ring bends, and a point 20 units along it is not 20 units away
  // in a straight line. The road is where the junction has to be.
  const path = measurePath(road.points)
  const from = distanceAlongPath(road.points, mark.x, mark.z)

  if (from !== null && path.length > 1) {
    const closed = !!road.closed
    for (let step = 2; step <= JUNCTION_SPACING * 2; step += 2) {
      for (const way of [1, -1]) {
        const at = pointAlong(path, from + step * way, closed)
        const clear = others.every(p => {
          const gap = Math.hypot(p.x - at.x, p.z - at.z)
          return gap < NODE_MERGE_TOLERANCE || gap >= JUNCTION_SPACING
        })
        if (clear) out.push({ x: at.x, z: at.z, move: step })
      }
      // Nearest first, and one full ring of candidates at each distance is
      // enough - no point walking on once both directions are clear.
      if (out.some(o => o.move === step)) break
    }
  }

  return out.sort((a, b) => a.move - b.move)
}

/**
 * Does this street run through one of the island's districts?
 *
 * Walked rather than solved: a district is an axis-aligned box and a street is
 * a straight line, so the algebra is easy enough - but the box is expanded by
 * the paving blend and the street has a width, and sampling gets both without
 * two more terms to get wrong.
 */
function crossesDistrict(island, candidate) {
  const districts = island.districts || []
  if (!districts.length) return false

  const [from, to] = candidate.points
  const length = Math.hypot(to.x - from.x, to.z - from.z)
  if (length < 1e-6) return false

  const steps = Math.max(2, Math.ceil(length / 3))

  for (const d of districts) {
    const half = (d.size || 14) / 2 + PAD_BLEND + candidate.width / 2
    const dx = d.x || 0
    const dz = d.z || 0

    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const x = from.x + (to.x - from.x) * t
      const z = from.z + (to.z - from.z) * t
      if (Math.abs(x - dx) < half && Math.abs(z - dz) < half) return true
    }
  }

  return false
}

/**
 * Street keys the generator should keep quiet about, because you've dealt
 * with them by hand: either taken over into `roads`, or removed outright.
 */
export function takenOverStreets(island) {
  const keys = new Set()
  if (!island) return keys

  for (const road of island.roads || []) {
    if (road.streetKey) keys.add(road.streetKey)
  }
  for (const key of island.noStreets || []) keys.add(key)

  return keys
}

/**
 * Where buildings go in a town: in rows along the streets, square to the
 * kerb, at a constant setback.
 *
 * The scatter that used to fill town islands put buildings at random
 * angles in random places, which reads as debris rather than a street.
 * Walking the roads and placing plots along them is what makes a row of
 * frontages line up.
 *
 * Returns island-local { x, z, rotation, width, depth, facing } where
 * `facing` is the direction the front looks, and rotation is in degrees
 * to match the map format.
 */
export function getTownPlots(island) {
  if (!isTown(island)) return []
  const all = getIslandRoads(island)
  return roadsidePlots(island,
    all.filter(r => r.street || r.ring),
    all.filter(r => r.street || r.ring || r.auto || r.spur || r.driveway))
}

/**
 * The same rows of frontages, for an island that isn't a town.
 *
 * Islands with `theme: 'mixed'` used to get their buildings from the random
 * scatter, which meant a random angle and a random distance from the road -
 * a field of houses pointing in every direction while the town islands next
 * door were laid out in neat rows. Nothing about lining a building up to a
 * kerb is specific to a town, so the same machinery does both now.
 *
 * Sparser than a town, and taken from the ring and the port road, because a
 * non-town island has no street grid to work from.
 */
export function getRoadsidePlots(island) {
  if (!island || isTown(island)) return []

  const every = ROADSIDE_DENSITY[island.theme] || 0
  if (!every) return []

  const all = getIslandRoads(island)
  const roads = all.filter(r => r.ring || r.street || r.spur)
  if (!roads.length) return []

  return roadsidePlots(island, roads,
    all.filter(r => r.street || r.ring || r.auto || r.spur || r.driveway))
    .filter((_, i) => i % every === 0)
}

/**
 * Plots along a given set of roads. The shared half of both of the above.
 *
 * `streets` are the roads plots FRONT; `avoid` is every road they have to keep
 * off, which is not the same list. The two were one list, and the difference
 * is the bridge approaches: they are marked `auto` because they are drawn as
 * part of the continuous bridge run rather than separately, so they never
 * appeared in either - and a building cannot front a bridge approach, but it
 * certainly should not be built in one. Nobody noticed while the hub had no
 * town on it. It has five bridges.
 */
function roadsidePlots(island, streets, avoid = streets) {
  if (!streets.length) return []

  const outline = getOutline(island)
  const plots = []

  // Where each bridge comes ashore, island-local
  const landings = getBridgeLandings(island).map(l => {
    const reach = Math.max(2, l.shore - 1)
    return { x: l.dirX * reach, z: l.dirZ * reach }
  })

  const depth = island.plotDepth || DEFAULT_PLOT_DEPTH
  const width = island.plotWidth || DEFAULT_PLOT_WIDTH

  streets.forEach((road, roadIndex) => {
    // Setback measured from the centre line: half the road, the pavement,
    // then half the building. Constant for every plot, which is what
    // makes the frontages line up.
    const setback = road.width / 2 + PAVEMENT_WIDTH + depth / 2

    const path = resamplePath(road.points, width + PLOT_GAP)

    // Skip the first and last - a building right on a junction blocks the
    // corner and looks wrong from every direction.
    for (let i = 1; i < path.length - 1; i++) {
      // The plot's position comes from the coarse walk, but the direction
      // it faces must come from the road itself.
      //
      // Taking the tangent across the coarse spacing means measuring a
      // 23-unit chord, which on a curved ring points up to 28 degrees away
      // from the kerb the building actually sits on - visibly skewed.
      const tan = tangentAt(road.points, path[i].x, path[i].z)
      if (!tan) continue
      const tx = tan.x
      const tz = tan.z

      // One plot each side, facing back toward the road
      for (const side of [1, -1]) {
        const nx = -tz * side
        const nz = tx * side

        const x = path[i].x + nx * setback
        const z = path[i].z + nz * setback

        // Reject the inside of a tight bend.
        //
        // Where the road curves tighter than the setback, stepping inward
        // lands you near the centre of the curve - the plot ends up closer
        // to a different part of the same road than to the stretch it was
        // meant to front, so it faces off at an angle and crowds its
        // neighbours. Physically there is no room for a building there.
        const nearest = nearestOnPath(road.points, x, z)
        if (!nearest ||
            Math.hypot(nearest.x - path[i].x, nearest.z - path[i].z) > setback * 0.5) {
          continue
        }

        // Clear of every bridge landing. Arriving at an island is the one
        // view every visitor gets; a building on the kerb right where the
        // bridge lands stands squarely in it.
        if (landings.some(l => Math.hypot(l.x - x, l.z - z) < LANDING_CLEARANCE)) {
          continue
        }

        // On land, clear of the coast
        if (distanceToEdge(outline, x, z) < depth) continue

        // And clear of a district.
        //
        // A plaza is a paved area that claims its ground, and the claim runs
        // PAD_BLEND past its edge so the paving can meet the grass without a
        // step. A building standing inside that skirt gets a moat: the grass
        // has ducked to let paving through and the paving does not reach that
        // far. It only appeared when the hub got a street grid - the plaza has
        // been there since the first map with nothing to collide with.
        if ((island.districts || []).some(d => {
          const half = (d.size || 14) / 2 + PAD_BLEND + depth / 2
          return Math.abs(x - (d.x || 0)) < half && Math.abs(z - (d.z || 0)) < half
        })) continue

        // Clear of every OTHER road, not just the one it fronts.
        //
        // Without this, plots near an intersection sit almost on the
        // cross street - they measured 6.9 units from its centre line
        // against a 9.9 setback, so they'd be built halfway into it and
        // face the wrong way relative to the road you'd see them from.
        const others = avoid.filter(r => r !== road)
        if (others.length &&
            distanceToNearestRoad(others, x, z) < depth / 2 + PAVEMENT_WIDTH) {
          continue
        }

        // Face the road as seen FROM WHERE THE BUILDING ENDS UP, not from
        // where it started. Stepping 10 units off a curve moves you along
        // it as well as away from it, so the kerb in front of the finished
        // plot runs at a slightly different angle to the one at the start.
        const settled = tangentAt(road.points, x, z) || { x: tx, z: tz }
        const fx = -(-settled.z * side)
        const fz = -(settled.x * side)

        plots.push({
          x: Math.round(x * 10) / 10,
          z: Math.round(z * 10) / 10,
          // The front faces back at the road
          rotation: Math.round((Math.atan2(fx, fz) * 180) / Math.PI),
          width,
          depth,
          // Which road this plot fronts, so the frontage can be checked
          // against the right one
          roadIndex
        })
      }
    }
  })

  // Two streets running close together can both claim the same ground
  return dropOverlapping(plots, width * 0.9)
}

/**
 * The direction a path runs at the point nearest (x, z), measured on the
 * path's own points rather than any coarser sampling of it.
 */
export function tangentAt(points, x, z) {
  // THE NEAREST POINT ON THE PATH, not the nearest VERTEX - and the difference
  // is a crooked building.
  //
  // This used to take the closest vertex and the chord across its neighbours,
  // which is fine for a point ON the path and badly conditioned for one well
  // off it. On the inside of a curve, dozens of vertices are within a few
  // centimetres of equally near, so which one "wins" can jump several vertices
  // for a fraction of a unit of movement - and the plot's stored position is
  // rounded to a tenth of a unit, so the placement and any later check could
  // land on different vertices and disagree by degrees about which way the
  // road runs.
  //
  // Invisible while every road was 7 wide, because the setback is
  // `width / 2 + PAVEMENT_WIDTH + depth / 2` and a building was 9.9 units off
  // its kerb. At ARTERIAL_WIDTH it is 13.4, far enough out for the ambiguity
  // to bite: tests/town.mjs measured a hub frontage 4.47 degrees off square
  // against a bound of 3.
  //
  // Projecting onto each segment is O(n) either way and has no ties to break.
  let best = null
  let bestDist = Infinity

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-12) continue

    // How far along this segment the foot of the perpendicular falls, clamped
    // to the segment so the ends behave like the vertices they are.
    const t = Math.max(0, Math.min(1,
      ((x - a.x) * dx + (z - a.z) * dz) / lenSq))
    const px = a.x + dx * t
    const pz = a.z + dz * t
    const d = Math.hypot(px - x, pz - z)

    if (d < bestDist) {
      bestDist = d
      const len = Math.sqrt(lenSq)
      best = { x: dx / len, z: dz / len }
    }
  }

  return best
}

/**
 * Footpaths reaching buildings that no road goes past, island-local.
 *
 * Generated town plots always front a street - that's how they're placed.
 * Buildings you put down by hand don't: drop one in the middle of a block
 * and it sits on grass with no way to reach it on foot. This runs a narrow
 * path from each of those out to the nearest road.
 *
 * Returns { points: [from, to], width } - the same shape as a road, so it
 * can be drawn with the same ribbon code.
 */
export function getWalkways(island) {
  if (!island) return []

  const roads = getIslandRoads(island)
  if (!roads.length) return []

  const walkways = []

  for (const building of island.buildings || []) {
    const bx = building.x || 0
    const bz = building.z || 0
    const half = Math.max(building.width || 6, building.depth || 6) / 2

    // Which road is nearest, and where on it
    let target = null
    let gap = Infinity

    for (const road of roads) {
      const near = nearestOnPath(road.points, bx, bz)
      if (!near) continue
      const d = Math.hypot(near.x - bx, near.z - bz) - road.width / 2
      if (d < gap) { gap = d; target = near }
    }

    if (!target) continue

    // Already on a pavement: no path needed. Further than this and it
    // isn't a back lot, it's a building in a field - a long path to it
    // would look stranger than none.
    if (gap <= half + PAVEMENT_WIDTH * 1.5) continue
    if (gap > MAX_WALKWAY_LENGTH) continue

    // Start at the building's wall, not its centre, or the path would
    // appear to run out from underneath it.
    let dx = target.x - bx
    let dz = target.z - bz
    const len = Math.hypot(dx, dz)
    if (len < 1e-6) continue
    dx /= len
    dz /= len

    walkways.push({
      points: [
        { x: bx + dx * half, z: bz + dz * half },
        { x: target.x, z: target.z }
      ],
      width: WALKWAY_WIDTH
    })
  }

  return walkways
}

/** Remove plots that landed on top of each other. */
function dropOverlapping(plots, minGap) {
  const kept = []
  for (const p of plots) {
    if (kept.some(k => Math.hypot(k.x - p.x, k.z - p.z) < minGap)) continue
    kept.push(p)
  }
  return kept
}

/**
 * Does this street spend most of its length hugging another road?
 *
 * Crossing one is fine - that's a junction. Running parallel a few units
 * away is not, so the test is how MUCH of the street is too close, not
 * whether any of it is.
 */
function crowdsAnother(candidate, others) {
  const [from, to] = candidate.points
  const length = Math.hypot(to.x - from.x, to.z - from.z)
  if (length < 1e-6) return true

  const dirX = (to.x - from.x) / length
  const dirZ = (to.z - from.z) / length

  const STEP = 2
  let run = 0

  for (let travelled = 0; travelled <= length; travelled += STEP) {
    const x = from.x + dirX * travelled
    const z = from.z + dirZ * travelled

    // Ignore the approach to each end: every street meets the ring there,
    // so of course it's close - that's the junction, not crowding.
    //
    // Expressed as a fraction of the street so it matches how this is
    // measured in tests/town.mjs. A fixed number of units disagreed with
    // it on long streets, and the generator accepted one the test then
    // rejected.
    const along = travelled / length
    if (Math.min(along, 1 - along) < 0.15) continue

    for (const other of others) {
      const near = nearestOnPath(other.points, x, z)
      if (!near) continue

      const gap = Math.hypot(near.x - x, near.z - z)
        - candidate.width / 2 - other.width / 2
      if (gap >= MIN_ROAD_SEPARATION) continue

      // Close is only a problem if they're going the SAME WAY. Two roads
      // crossing at an angle are a junction; two roads a few units apart
      // running parallel are a mistake.
      const tan = tangentAt(other.points, x, z)
      if (!tan) continue
      if (Math.abs(dirX * tan.x + dirZ * tan.z) > 0.9) { run += STEP; break }
    }
  }

  return run > MAX_PARALLEL_RUN
}

/**
 * Does this street run into the ring at a glancing angle?
 *
 * Both ends are checked. A street that grazes the ring converges with it
 * over a long distance instead of crossing it, which reads as two roads
 * squeezed together rather than as a junction.
 */
function meetsTooShallow(candidate, ring) {
  const [from, to] = candidate.points
  const length = Math.hypot(to.x - from.x, to.z - from.z)
  if (length < 1e-6) return true

  const dirX = (to.x - from.x) / length
  const dirZ = (to.z - from.z) / length
  const limit = Math.cos((MIN_JUNCTION_ANGLE * Math.PI) / 180)

  for (const end of [from, to]) {
    const tan = tangentAt(ring, end.x, end.z)
    if (!tan) continue
    // Parallel means dot product near 1; a right angle means near 0
    if (Math.abs(dirX * tan.x + dirZ * tan.z) > limit) return true
  }

  return false
}

/**
 * The stretches of a line that lie inside the ring.
 *
 * Sampled rather than solved: a ring is a many-sided polygon and an
 * island can be concave, so a line may enter and leave more than once.
 * Walking it and noting where it crosses is simpler than the algebra and
 * cannot miss a lobe.
 */
function runsInsideRing(ring, ox, oz, dirX, dirZ, span) {
  const STEP = 1.5
  const runs = []
  let start = null

  for (let t = -span; t <= span; t += STEP) {
    const x = ox + dirX * t
    const z = oz + dirZ * t
    const inside = pointInPolygon(ring, x, z)

    if (inside && start === null) start = t
    if ((!inside || t + STEP > span) && start !== null) {
      const from = { x: ox + dirX * start, z: oz + dirZ * start }
      const to = { x, z }

      // Ignore slivers clipped off a corner of the ring - a three-unit
      // stub of road leading nowhere is worse than no road.
      if (Math.hypot(to.x - from.x, to.z - from.z) >= MIN_STREET_LENGTH) {
        runs.push({ from, to })
      }
      start = null
    }
  }

  return runs
}

// ---------------------------------------------------------------------------
// Traffic
// ---------------------------------------------------------------------------

/**
 * What colour a signal is showing to one group of arms, right now.
 *
 * The single source of truth for the light cycle. The renderer lights the
 * lamps from this and the cars decide whether to stop from this, so they
 * cannot disagree - which they did, back when each worked it out for itself
 * from its own copy of the arithmetic.
 */
export function signalState(signal, group, elapsed) {
  // DEMAND-DRIVEN, once something has driven it. See driveSignals().
  //
  // A junction that has been stepped carries `phase` - the group it is
  // currently showing green to - and the answer comes from that rather than
  // from the clock. Until then, and for every caller that never steps anything
  // (the editor, the map tools, a test that only wants to know a lane HAS a
  // signal), the original fixed cycle still answers. That fallback is not
  // politeness: it keeps `getTrafficSignals()` a pure function of the map for
  // everything that treats it as one.
  const control = signal.control
  if (control && control.phase !== undefined) {
    if (group !== control.phase) return 'red'
    return control.changeAt !== undefined ? 'amber' : 'green'
  }

  const t = (elapsed + (signal.offset || 0)) % TRAFFIC_CYCLE
  const half = TRAFFIC_CYCLE / 2
  const firstGroupsTurn = t < half
  const intoPhase = firstGroupsTurn ? t : t - half

  if ((group === 0) !== firstGroupsTurn) return 'red'
  return intoPhase > half - TRAFFIC_AMBER ? 'amber' : 'green'
}

/**
 * The shortest a green may last, in seconds.
 *
 * Not a courtesy: a junction that can flip every frame flips every frame, and
 * a light that strobes is worse than a light that is wrong. Long enough that
 * a car which has just been released actually gets across.
 *
 * ALL THREE NUMBERS BELOW WERE SWEPT, not chosen. `tools/signalHealth.mjs`
 * runs the city and reports the fraction of vehicle-time spent moving. Five
 * seeds, four minutes each - two seeds was not enough and said so, reporting a
 * 9-point spread between neighbouring settings that five seeds flattened out:
 *
 *     BASELINE fixed 12s cycle    53.8%   (51.8 - 55.8)
 *     min 5  max 9   gap 1.2      62.6%   (57.2 - 69.9)
 *     min 7  max 11  gap 1.4      64.0%   (60.9 - 69.5)   <- this
 *     min 5  max 10  gap 1.2      60.5%   (50.6 - 70.6)
 *     min 6  max 10  gap 1.4      61.1%   (55.4 - 67.8)
 *
 * 7/11/1.4 wins on the mean AND on the floor, which is the one that matters:
 * its worst seed beats the fixed cycle's best seed. 5/10/1.2 has a comparable
 * mean and a 20-point range, which is a setting that is sometimes excellent
 * and sometimes worse than doing nothing.
 */
export const SIGNAL_MIN_GREEN = 7

/**
 * How long the green arm has to be EMPTY before the light gives up on it.
 *
 * This is the piece the first version did not have, and without it the whole
 * thing measured worse than the fixed cycle it replaced: 60.3% of vehicle-time
 * stopped against 45.1%. The reason is worth writing down because it is not
 * obvious from the rule that caused it.
 *
 * "Change when your own side is done" was implemented as "change when nothing
 * is within sight of the line on the green arm". On a main road carrying a
 * steady stream, something is ALWAYS within sight of the line - so the
 * condition never fired, every junction ran to SIGNAL_MAX_GREEN, and the side
 * roads waited longer than the six seconds the old fixed cycle gave them.
 * Rest-on-green turned into starve-the-side-road.
 *
 * What a real vehicle-actuated signal does instead is watch for a GAP: the
 * green is extended while traffic keeps coming, and surrendered when the
 * stream breaks. That is what this measures - the arm has to be clear for this
 * long, not merely clear on one frame.
 */
export const SIGNAL_GAP = 1.4

/**
 * The longest a green may last while somebody is waiting on the other side.
 *
 * With no cap, a steady stream on the main road starves the side road for ever
 * - which is a worse failure than the one being fixed, because at least a
 * fixed cycle eventually comes round. This is the fairness floor.
 */
export const SIGNAL_MAX_GREEN = 11

/**
 * How close a vehicle has to be to the line to count as wanting a green.
 *
 * The same sight distance the cars themselves use to decide whether a signal
 * concerns them, so a junction cannot be waiting for demand its own approach
 * rules have not registered yet.
 */
export const SIGNAL_DEMAND_SIGHT = TRAFFIC_STOP_SIGHT

/**
 * Run every signal in the world from what is actually waiting at it.
 *
 * Mike: "I still see a bunch of traffic jams." Measured before this existed,
 * over 3 seeds x 5 minutes with 70 vehicles:
 *
 *     45.1% of all vehicle-time stopped
 *     61.2% of that stopped time at a red light
 *     117 of 167 public lanes signalled - 70% of the network
 *     74.2% of all GREEN time shown to an empty road
 *     23.1% of all RED time with a queue behind it
 *
 * Which is what a fixed twelve-second cycle does to a city of seventy cars
 * spread over a hundred and sixty-seven lanes: most arms are empty most of the
 * time, so most green is spent on nobody while a queue sits at the red beside
 * it. Multi-lane roads do nothing for that - a red light stops two lanes as
 * easily as one.
 *
 * Three rules, in order of how much they are worth:
 *
 *   1. REST ON GREEN. Never change to a group with nothing waiting. A junction
 *      nobody is using simply stays green on whichever arm it last served, so
 *      a car arriving at an empty crossroads drives through it. This is the
 *      one that matters, and it also de-signals the dead junctions without
 *      removing a single pole from the map.
 *   2. CHANGE WHEN YOUR OWN SIDE IS DONE. Green with nobody on it and a queue
 *      on the other side changes as soon as SIGNAL_MIN_GREEN allows.
 *   3. AND CHANGE ANYWAY EVENTUALLY. SIGNAL_MAX_GREEN, so a busy main road
 *      cannot starve a side road for ever.
 *
 * Called from stepTraffic before anything reads a light, so every vehicle in
 * a step sees the same aspect.
 */
/**
 * The three numbers, in one place a measurement harness can reach.
 *
 * Exported as a mutable object rather than as three constants because tuning
 * these is the whole job and the only honest way to tune them is to run the
 * city and look. `tools/signalHealth.mjs` sweeps this; nothing in the game
 * writes to it.
 *
 * `enabled: false` puts every junction back on the fixed twelve-second cycle,
 * which is what the before/after numbers are measured against.
 */
export const SIGNAL_TUNING = {
  enabled: true,
  minGreen: SIGNAL_MIN_GREEN,
  maxGreen: SIGNAL_MAX_GREEN,
  gap: SIGNAL_GAP
}

export function driveSignals(lanes, vehicles, elapsed, delta,
                             tuning = SIGNAL_TUNING) {
  if (tuning && tuning.enabled === false) return

  // Who is waiting where. One pass over the vehicles rather than a search per
  // junction - there are more junctions than there are cars.
  const demand = new Map()

  for (const v of vehicles) {
    if (v.parking) continue
    const lane = lanes[v.lane]
    if (!lane || !lane.signal) continue
    if (lane.length - v.at > SIGNAL_DEMAND_SIGHT) continue

    let counts = demand.get(lane.signal)
    if (!counts) { counts = [0, 0]; demand.set(lane.signal, counts) }
    counts[lane.signalGroup] = (counts[lane.signalGroup] || 0) + 1
  }

  // Every signal any lane points at, whether or not anyone is at it - a
  // junction with no demand still has to be given a phase, or it stays on the
  // clock for ever and the rest of this does nothing.
  const all = new Set()
  for (const lane of lanes) if (lane.signal) all.add(lane.signal)

  for (const signal of all) {
    const waiting = demand.get(signal) || [0, 0]
    const control = signal.control
    if (!control) continue

    // A FRESH SIMULATION, or the first step of this one.
    //
    // The signals are cached per island and outlive any one run, so a second
    // `makeTraffic()` starting at zero would otherwise inherit the last run's
    // phases. Self-healing beats asking every caller to remember - and
    // `tests/incident.mjs` is why it has to be right rather than roughly
    // right: it runs the same simulation twice and requires the two to agree
    // to the metre.
    //
    // `since > elapsed` WAS THE TEST AND IT LEAKED. A junction that rested on
    // green for a whole run never updated `since`, so it ended the run still
    // holding the 0 it was given on the first frame - and `0 > 0` is false, so
    // the next run inherited its phase instead of choosing one from demand.
    // Three identical runs measured 31694, 31979, 31979: the first differed
    // from the other two, which is the signature of state surviving a run that
    // should not have.
    //
    // `lastSeen` is updated every step whatever the junction decides, so it
    // cannot go stale the way `since` could, and the clock going backwards is
    // then an unambiguous "this is a different simulation".
    const seen = control.lastSeen
    control.lastSeen = elapsed

    if (control.phase === undefined || (seen !== undefined && elapsed < seen)) {
      // First step. Start on whichever side is busier, so the world does not
      // open with half its junctions facing the wrong way.
      control.phase = waiting[1] > waiting[0] ? 1 : 0
      control.since = elapsed
      control.clearFor = 0
      control.changeAt = undefined
      continue
    }

    // Mid-change: the amber is running.
    if (control.changeAt !== undefined) {
      if (elapsed >= control.changeAt + TRAFFIC_AMBER) {
        control.phase = control.phase === 0 ? 1 : 0
        control.since = elapsed
        control.clearFor = 0
        control.changeAt = undefined
      }
      continue
    }

    const mine = waiting[control.phase] || 0
    const theirs = waiting[control.phase === 0 ? 1 : 0] || 0
    const green = elapsed - control.since

    // How long the green arm has been empty. A GAP, not an instant - see
    // SIGNAL_GAP for the measurement that made the difference.
    control.clearFor = mine ? 0 : (control.clearFor || 0) + delta

    // RULE 1. Nothing wants the other side, so there is nothing to change for.
    if (!theirs) continue

    // RULE 2 and 3.
    const done = green >= tuning.minGreen && control.clearFor >= tuning.gap
    const overdue = green >= tuning.maxGreen

    if (done || overdue) control.changeAt = elapsed
  }
}

/**
 * The road network as directed lanes: what a car can actually drive along.
 *
 * Built from getRoadNetwork(), so it inherits the same connections the
 * editor draws and the same rule that none of it is stored.
 *
 * Three things make this more than an offset copy of the roads:
 *
 *  - **Each road is cut at every junction on it.** Without that a car on a
 *    through road passes a crossroads with no decision to make, so it can
 *    never turn off and never has a stop line to stop at.
 *  - **Each piece becomes two lanes**, one per direction, offset a quarter
 *    of the road's width to the right of travel. Right-hand traffic.
 *  - **Each lane knows what it can turn into**, and whether the junction at
 *    its far end has lights, and which phase it has to wait for.
 */
export function getLaneNetwork() {
  const net = getRoadNetwork()
  const lanes = []

  // Which nodes fall on each segment, and how far along
  const cuts = net.segments.map(() => [])

  net.nodes.forEach((node, nodeIndex) => {
    for (const segIndex of node.segments) {
      const seg = net.segments[segIndex]
      const along = distanceAlongPath(seg.points, node.x, node.z)
      if (along !== null) cuts[segIndex].push({ nodeIndex, along })
    }
  })

  let pieces = 0

  net.segments.forEach((seg, segIndex) => {
    const measured = measurePath(seg.points)
    const marks = cuts[segIndex].sort((a, b) => a.along - b.along)

    // A closed path's first and last point are the SAME point, so a junction
    // sitting on the seam can be found at nought units along or at the whole
    // length of the loop, and which of the two you get comes down to whether
    // the node's own coordinates ended up a billionth off one side or the
    // other. Fold it to the start.
    //
    // Not a theoretical worry: the airport's perimeter loop is deliberately
    // started at the causeway junction, so the only cut on it lands exactly on
    // the seam. Landing at the far end instead produced one piece running from
    // 623.9 to 623.9 - zero length, skipped - and the airport got no lanes at
    // all while every existing test went on passing.
    if (seg.closed) {
      let folded = false
      for (const mark of marks) {
        if (mark.along > measured.length - 1e-3) { mark.along = 0; folded = true }
      }
      if (folded) marks.sort((a, b) => a.along - b.along)
    }

    // Where the pieces begin and end. An open road runs from its own start
    // to its own end; a ring has no ends, so its first junction serves as
    // both - and if it has none at all it stays one continuous loop.
    const breaks = []
    if (!seg.closed) breaks.push({ nodeIndex: null, along: 0 })
    for (const m of marks) breaks.push(m)
    if (!seg.closed) breaks.push({ nodeIndex: null, along: measured.length })

    if (seg.closed) {
      if (!marks.length) breaks.push({ nodeIndex: null, along: 0 },
                                     { nodeIndex: null, along: measured.length })
      else breaks.push({ nodeIndex: marks[0].nodeIndex, along: measured.length })
    }

    for (let i = 0; i < breaks.length - 1; i++) {
      const from = breaks[i]
      const to = breaks[i + 1]
      const length = to.along - from.along
      if (length < LANE_MIN_LENGTH) continue

      const centre = slicePath(measured, from.along, to.along)
      if (centre.length < 2) continue

      const offset = seg.width / 4

      // Both directions of one stretch of road share a piece id.
      //
      // They used to be matched by the x of their first point, which is a
      // DIFFERENT point for each direction - so "the opposite lane" resolved
      // to whatever else happened to share that coordinate, and the U-turn
      // link at a dead end pointed 67 units away.
      const piece = pieces++

      const one = makeLane(centre, offset, seg, from.nodeIndex, to.nodeIndex, piece)
      const other = makeLane(centre.slice().reverse(), offset, seg,
                             to.nodeIndex, from.nodeIndex, piece)

      // MEASURED AFTER THE OFFSET, not before it.
      //
      // A lane sits a quarter of the road's width to the right of the centre
      // line, so on a bend the inside one is shorter than the piece it came
      // from - and the length test above is on the piece. An eleven-unit piece
      // on a tight junction curve produced a 10.45-unit lane, which is shorter
      // than a lane is allowed to be and shorter than some of the vehicles
      // meant to queue on it. It only surfaced once the denser grid started
      // cutting the ring at more places.
      //
      // Both or neither: a piece with one direction and not the other is a
      // one-way street nobody asked for.
      if (one.length < LANE_MIN_LENGTH || other.length < LANE_MIN_LENGTH) {
        pieces--
        continue
      }

      lanes.push(one)
      lanes.push(other)
    }
  })

  // Two roads can legitimately run close together - a street is allowed 26
  // units alongside the ring - and where they do, their lanes occupy the
  // same tarmac. Cars on them then veto each other's every move and the
  // whole island jams: three vehicles spent 266 of 300 seconds stationary on
  // one ring piece with a street lying on top of it.
  //
  // The roads stay as they are, because they look fine. What goes is the
  // duplicate LANE, so traffic only ever has one way through that space.
  const doubled = new Set()

  for (let i = 0; i < lanes.length; i++) {
    if (doubled.has(i)) continue
    for (let j = i + 1; j < lanes.length; j++) {
      if (doubled.has(j)) continue
      if (lanes[i].segment === lanes[j].segment) continue
      if (!lanesShareTarmac(lanes[i], lanes[j])) continue

      // Keep the ring, it's the arterial; otherwise keep the longer one
      const dropJ = lanes[i].kind === 'ring' || lanes[i].length >= lanes[j].length
      doubled.add(dropJ ? j : i)
      if (!dropJ) break
    }
  }

  const kept = lanes.filter((_, i) => !doubled.has(i))
  lanes.length = 0
  lanes.push(...kept)

  // Which lanes the public is not allowed on.
  //
  // The stunt park and the speedway are closed courses. They are ordinary
  // islands in every other respect - a ring road, a bridge that lands on it,
  // a junction where the two meet - because being ordinary is what keeps
  // tests/network.mjs and tests/town.mjs honest: a bridge that lands on
  // nothing is exactly the bug they exist to catch, and carving an exception
  // for two islands would have blinded them to it everywhere else.
  //
  // What these islands do not get is traffic. Marked here rather than in
  // makeTraffic() alone, because keeping a saloon from STARTING on a racing
  // circuit is not the same as keeping it OFF one: without this the fleet
  // simply drove over the bridge and found the track on its own.
  //
  // The bridge counts as closed too. It leads nowhere else.
  const shut = (id) => {
    const island = ISLANDS.find((i) => i.id === id)
    return !!(island && island.noTraffic)
  }
  for (const lane of lanes) {
    const seg = lane.segment
    lane.noTraffic = seg.kind === 'bridge'
      ? (shut(seg.bridge.from) || shut(seg.bridge.to))
      : shut(lane.island)
  }

  // What each lane can become at its far end
  for (const lane of lanes) {
    lane.next = []
    if (lane.toNode === null) continue

    // A closed lane is left with nowhere to go, and nothing is ever put on
    // one, so it never has to have anywhere to go. Giving it the U-turn
    // fallback below would be worse than useless: an empty lane whose only
    // continuation is itself reversed is a 180-degree "turn" that
    // tests/vehiclelights.mjs would then check the indicator handedness of.
    if (lane.noTraffic) continue

    for (let i = 0; i < lanes.length; i++) {
      const other = lanes[i]
      if (other === lane) continue
      if (other.noTraffic) continue
      if (other.fromNode !== lane.toNode) continue

      // And the two must actually meet. Sharing a node index is not enough:
      // buildNetwork can attach a closed ring to a node that its geometry only
      // passes within a tolerance of, which produced a "connection" whose ends
      // were 56 units apart. A car taking it teleported across the island.
      const end = lane.points[lane.points.length - 1]
      const start = other.points[0]
      if (Math.hypot(end.x - start.x, end.z - start.z) >
          laneJoinTolerance(lane, other)) continue
      // Not straight back the way you came - the same piece of road, the
      // other way. Identified by piece id; comparing coordinates got this
      // wrong, because the two directions start at opposite ends.
      if (other.piece === lane.piece) continue
      lane.next.push(i)
    }

    // The opposite direction of the same piece of road. Kept on every lane,
    // not just the dead ends: it's the last resort for a vehicle that has
    // been pinned for a long time, which can then turn round and leave. A
    // U-turn reads as a decision; a car stuck for ever reads as a bug.
    lane.back = lanes.findIndex(o => o.piece === lane.piece && o !== lane)

    // A dead end: turning round is the only thing to do at all.
    if (!lane.next.length && lane.back >= 0) lane.next.push(lane.back)
  }

  attachSignals(lanes)
  markDeadEnds(lanes)

  return { lanes, nodes: net.nodes, segments: net.segments }
}

/**
 * Do two lanes run over the same ground for most of the shorter one?
 *
 * Sampled rather than solved, and deliberately strict about "most": two roads
 * crossing share a point and that's a junction, not a duplicate. The
 * threshold is under half a road width, so the two directions of the same
 * road - which sit width/2 apart by design - could never trip it even if they
 * were compared.
 */
function lanesShareTarmac(a, b) {
  const shorter = a.length <= b.length ? a : b
  const other = shorter === a ? b : a

  // Measured as an absolute LENGTH of shared tarmac, not as a fraction.
  //
  // The fraction version required 60% of a lane to be doubled up and found
  // nothing, while two pairs on this map ran alongside each other for 16 and
  // 18 units - enough for a car on one to be permanently interpenetrated with
  // a car on the other. And it was unrecoverable: backing off along a lane
  // that runs PARALLEL to the obstruction never increases the gap, so the
  // unjam reverse couldn't separate them either. Seven vehicles sat in that
  // knot for 235 of 300 seconds.
  let together = 0
  const step = 2

  for (let d = 0; d <= shorter.length; d += step) {
    const p = pointAlong(shorter, d)
    const near = nearestOnPath(other.points, p.x, p.z)
    if (near && Math.hypot(near.x - p.x, near.z - p.z) < LANE_SHARED_GAP) {
      together += step
    }
  }

  return together >= LANE_SHARED_LENGTH
}

/** One directed lane, offset to the right of the centre line it follows. */
function makeLane(centre, offset, seg, fromNode, toNode, piece) {
  const tangents = pathTangentsLocal(centre)
  // Lanes keep their full offset the whole way, on their own side of the road.
  //
  // Tapering them together at the junctions was tried, so that consecutive
  // lanes met at a point and a turning car had no sideways jump. It closed the
  // gap perfectly and halved the traffic: converging lanes put oncoming cars
  // nose to nose at every junction, the collision veto fired constantly, and
  // the median distance covered fell from 1518 to 174.
  //
  // The sideways step at a turn is real and belongs there - a car changing
  // from one road's right-hand lane to another's genuinely has to cross. It's
  // smoothed where it should be, in the renderer, over about a tenth of a
  // second. See updateTraffic in World.js.
  const points = centre.map((p, i) => ({
    x: p.x - tangents[i].z * offset,
    z: p.z + tangents[i].x * offset
  }))

  return {
    ...measurePath(points),
    segment: seg,
    kind: seg.kind,
    island: seg.island,
    width: seg.width,
    fromNode,
    toNode,
    piece,
    reversed: false,
    next: [],
    signal: null,
    signalGroup: 0,
    stops: []
  }
}

/** Tangents along a path. Local copy so the layout doesn't need curves.js. */
function pathTangentsLocal(points) {
  const out = []
  for (let i = 0; i < points.length; i++) {
    const a = points[Math.max(0, i - 1)]
    const b = points[Math.min(points.length - 1, i + 1)]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const len = Math.hypot(dx, dz)
    out.push(len < 1e-9
      ? (out[out.length - 1] || { x: 0, z: 1 })
      : { x: dx / len, z: dz / len })
  }
  return out
}

/** How far along a polyline the nearest point to (x, z) is, or null. */
function distanceAlongPath(points, x, z) {
  let best = null
  let bestDist = Infinity
  let travelled = 0

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const lenSq = dx * dx + dz * dz
    const len = Math.sqrt(lenSq)

    if (lenSq > 1e-12) {
      let t = ((x - a.x) * dx + (z - a.z) * dz) / lenSq
      t = Math.max(0, Math.min(1, t))
      const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t))
      if (d < bestDist) { bestDist = d; best = travelled + len * t }
    }

    travelled += len
  }

  return best
}

/** The stretch of a measured path between two distances along it. */
function slicePath(measured, from, to) {
  const out = [pointAlong(measured, from)]

  for (let i = 0; i < measured.points.length; i++) {
    const d = measured.cumulative[i]
    if (d > from + 1e-6 && d < to - 1e-6) out.push({ ...measured.points[i] })
  }

  out.push(pointAlong(measured, to))
  return out.map(p => ({ x: p.x, z: p.z }))
}

/**
 * Give every lane its stop line: which signal governs its far end, and which
 * phase of that signal it has to wait for.
 *
 * The phase is matched by DIRECTION. A signal's arms each point back down
 * the road they govern, so the arm a lane belongs to is the one pointing
 * most nearly opposite the lane's own direction of travel.
 */
/**
 * Which lanes are cul-de-sacs: the only way out is back the way you came.
 *
 * Eleven of the 175, fed by twenty-one others - the quay spurs, the driveways,
 * the odd street that stops at the water. A vehicle that drives down one has
 * no choice but to turn round at the end, and that is where 113 of the 120
 * U-turns in a five-minute run came from. Mike, driving it: "they drive weird
 * routes (sudden U Turns)."
 *
 * It is not a routing bug - a dead end really does end - so the answer is not
 * to forbid the turn. It is to stop WANDERING traffic choosing to go down
 * there in the first place, the way a driver with nowhere particular to be
 * does not turn into a close, and to make the turn that does still happen look
 * like a manoeuvre rather than a car spinning on the spot.
 *
 * Marked here, once, at network build time: it is a fact about the shape of
 * the roads and it cannot change while the game runs.
 */
function markDeadEnds(lanes) {
  for (const lane of lanes) {
    lane.deadEnd = false
    if (lane.next.length !== 1) continue
    const out = pointAlong(lane, lane.length).heading
    const into = pointAlong(lanes[lane.next[0]], 0).heading
    lane.deadEnd = Math.abs(angleDelta(into, out)) > 2.4
  }
}

function attachSignals(lanes) {
  const all = []
  for (const island of ISLANDS) {
    for (const signal of getTrafficSignals(island)) {
      all.push({
        ...signal,
        x: island.x + signal.x,
        z: island.z + signal.z
      })
    }
  }

  for (const lane of lanes) {
    const end = lane.points[lane.points.length - 1]
    const before = lane.points[Math.max(0, lane.points.length - 2)]
    const dirX = end.x - before.x
    const dirZ = end.z - before.z
    const len = Math.hypot(dirX, dirZ) || 1

    let best = null
    let bestDist = Infinity

    // Close, not merely nearby. A lane end sits on a junction node and a
    // signal sits on the junction it governs, so a real match is a couple of
    // units. Allowing the full merge distance meant a lane picked up the
    // lights of the NEXT junction along and its cars waited at a red for a
    // crossroads they weren't at.
    for (const signal of all) {
      const d = Math.hypot(signal.x - end.x, signal.z - end.z)
      if (d > signal.radius + 8) continue
      if (d < bestDist) { bestDist = d; best = signal }
    }

    if (!best) continue

    // The arm pointing back at us
    let arm = null
    let bestDot = -2
    for (const a of best.arms) {
      const dot = -(a.x * (dirX / len) + a.z * (dirZ / len))
      if (dot > bestDot) { bestDot = dot; arm = a }
    }
    if (!arm || bestDot < 0.3) continue

    lane.signal = best
    lane.signalGroup = arm.group

    // Where to stop: clear of the junction patch, measured from the patch
    // itself rather than from this lane's width.
    //
    // It used to be `width * 0.75` back from the node, which happens to be
    // enough on a seven-unit road and is NOT enough on a five-and-a-half unit
    // street meeting one - the patch reaches 5.05 units out and the car
    // stopped at 4.53, half a unit inside the intersection, blocking the
    // traffic crossing it. The junction's own radius is the only figure that
    // knows how far it reaches.
    lane.stopLine = Math.max(0, lane.length - (best.radius + STOP_LINE_MARGIN))
  }
}

/**
 * Fire stations, police stations and hospitals, and the bays their vehicles
 * come and go from.
 *
 * Each one sits beside a lane, set back off the kerb, with its bays between
 * the building and the road so a vehicle can turn in off the carriageway.
 * Sites are scored the same way everything else here is: on land, clear of
 * every road, clear of the monorail, clear of each other.
 *
 * Every bay carries the lane it opens onto and how far along it - that's what
 * lets a vehicle pull in without any pathfinding, by leaving its lane at a
 * known point and driving a straight line to a known place.
 */
/**
 * Sited once and kept, like the helipads and the garage.
 *
 * This function re-sites every station in the world from scratch: it sweeps
 * candidate sites on every island, asks the monorail how much headroom each
 * has, and scores them. `getIslandTerrain()` calls it once per island and
 * `getBusStops()` now calls it too - so without this the world paid for the
 * whole search a dozen times over, and adding one caller took thirty seconds
 * of start-up.
 *
 * See the note inside about why the network argument does not key the cache.
 */
let stationCache = null

export function getStations(network) {
  // ONE cache, whatever network it is handed.
  //
  // Keying on the network object was tried and is worse than useless here:
  // getLaneNetwork() is not cached either, so every `getStations()` with no
  // argument built a fresh network, missed the cache, and re-sited the world -
  // twenty-four seconds a time, and getTrafficSignals() now asks once per
  // island. The stations are a deterministic function of the map, so the
  // argument cannot change the answer; it is kept because callers already pass
  // the network they happen to hold.
  if (stationCache) return stationCache

  const lanes = network || getLaneNetwork()
  const stations = []
  const route = getMonorailRoute()

  // One of each on the biggest towns, then spread the rest around
  const wanted = []
  const towns = ISLANDS.filter(isTown)
    .sort((a, b) => islandReach(b) - islandReach(a))
  const others = ISLANDS.filter(i => !isTown(i) && i.theme !== 'plain')

  // ROUND-ROBIN, and rotated per island, because the order stations are asked
  // for is the order they get the good sites.
  //
  // It used to be fire, police, hospital on the first island, then the same
  // three on the next. Every island's fire station took the best frontage, and
  // STATION_SPACING then pushed the other two into whatever was left - so with
  // four towns instead of two the world came out with five fire stations, two
  // police stations and ONE hospital, which is an ambulance run across the
  // map. Nothing is wrong with any of those placements individually; the bias
  // is entirely in the order of the list.
  //
  // Three passes, with the kind rotated by the island's position, so no kind
  // is systematically last and no island is systematically served.
  const KINDS = ['fire', 'police', 'hospital']
  for (let round = 0; round < KINDS.length; round++) {
    towns.forEach((island, i) => {
      wanted.push({ island, kind: KINDS[(round + i) % KINDS.length] })
    })
  }
  others.forEach((island, i) => {
    wanted.push({ island, kind: ['police', 'fire', 'hospital'][i % 3] })
  })

  for (const { island, kind } of wanted) {
    const spec = STATION_KINDS[kind]
    const site = findStationSite(lanes, island, spec, stations, route)
    if (!site) continue

    // spec first, site second: the site's `bays` array must win
    stations.push({
      ...spec, ...site, kind, island, id: `${island.id}-${kind}`,
      // How many lanes it takes to get back to this station's own lane, from
      // anywhere. Without it a vehicle only goes home if its wandering happens
      // to take it past the door - which over ten minutes happened twice out
      // of twenty-two.
      toHome: hopsToLane(lanes, site.lane)
    })
  }

  stationCache = stations
  return stations
}

/**
 * The gas stations.
 *
 * Sited with exactly the machinery the emergency stations use - findStationSite
 * walks the lanes, so a forecourt fronts a road by construction rather than by
 * being dropped somewhere and hoped about. They are kept apart from the
 * emergency stations as well as from each other by passing both lists as
 * `taken`, because a fire station and a gas station on the same frontage is
 * two forecourts fighting for the same apron.
 *
 * One per town, then the quieter islands, so there is somewhere to fill up on
 * every landmass you can drive on. Running dry on an island with no pump and
 * no bridge in reach would be a tow truck's problem forever.
 */
export const FUEL_STATION = {
  // Wider than it is deep: a gas station is a canopy and a kiosk, not a
  // building with a yard. The depth is the kiosk; the canopy stands out over
  // the bays in front of it, which is where STATION_SETBACK already leaves
  // room.
  width: 16, depth: 9,
  // Two pumps, ONE BEHIND THE OTHER rather than side by side.
  //
  // You pull in parallel to the pumps, the way you do at a real one, rather
  // than nose-first at the kiosk the way a fire engine faces its garage -
  // that is Mike's note about the bus sitting across the forecourt. But a bay
  // then takes a vehicle's LENGTH along the frontage, and two of those side
  // by side is 26 units on a 16-unit plot: the canopy came out 28 wide and
  // hung over the carriageway on both sides, which is the white block in the
  // road he photographed.
  //
  // So they stack in DEPTH instead, which is the one dimension a forecourt
  // has to spare. bayWidth is now the length of a bay along the frontage:
  // TRAFFIC_LENGTHS.bus is 11, so 13 leaves a margin at each end.
  bayCount: 2, bayWidth: 13, doorWidth: 3,
  garage: false, vehicle: null
}

/**
 * How close a pump may sit to another station when the island has no room to
 * do better. Enough to clear the widest station (24) and this one (16) with
 * a couple of units of daylight, and no more.
 */
export const FUEL_CROWDED_SPACING = 28

/**
 * The concrete in front of a gas station: how big, and how far out.
 *
 * The same shape of answer as stationApron(), and here for the same reason -
 * a slab sized in the renderer is a slab over the road. Mike photographed
 * exactly that: a white block running out of the forecourt into the
 * carriageway.
 *
 * `offset` is from the station's CENTRE along its heading. The near edge sits
 * on the kiosk's front wall; the far edge stops a pavement and a verge short
 * of the kerb.
 */
export function fuelApron(station) {
  if (!station) return null

  // MEASURED, not assumed.
  //
  // The first version took STATION_SETBACK - PAVEMENT_WIDTH - a verge, on the
  // reading that the setback is the gap between the front wall and the kerb.
  // It is not: findStationSite() measures it from the LANE's centre line, and
  // the real clearance from a sited station to the nearest carriageway came
  // out at about 12 rather than 17.6. The apron built on the wrong number ran
  // 6.4 units into the road - the white block Mike photographed - and then,
  // once a check was added, rejected every site in the world.
  //
  // So ask the map. A station that has been sited knows where it is, and the
  // concrete reaches as far as it can without touching tarmac.
  let room = STATION_SETBACK - PAVEMENT_WIDTH
  if (station.island && Number.isFinite(station.x)) {
    const roads = getIslandRoads(station.island)
    if (roads && roads.length) {
      room = distanceToNearestRoad(roads, station.x - station.island.x,
                                   station.z - station.island.z)
    }
  }

  const depth = room - station.depth / 2 - APRON_PAVEMENT_GAP
  if (depth <= 1) return null

  return {
    // ONE bay's length plus a margin - they stack in depth, so the frontage
    // only ever has to hold one of them. Multiplying by bayCount here is what
    // put a 28-unit canopy on a 16-unit plot.
    width: station.bayWidth + 3,
    depth,
    offset: station.depth / 2 + depth / 2
  }
}

/**
 * How much bare ground is left between the concrete and the nearest road.
 *
 * Measured the same way the apron is sized, so the two cannot disagree: the
 * promise is "there is always a gap", and this is the gap.
 */
export function fuelApronClearance(station) {
  const apron = fuelApron(station)
  if (!apron || !station.island || !Number.isFinite(station.x)) return null

  const roads = getIslandRoads(station.island)
  if (!roads || !roads.length) return null

  const room = distanceToNearestRoad(roads, station.x - station.island.x,
                                     station.z - station.island.z)
  return room - (station.depth / 2 + apron.depth)
}

let fuelCache = null

/**
 * One gas station from a site, with its bays turned a quarter turn.
 *
 * bayPositions() points a bay at the BUILDING, which is right for a fire
 * engine reversing out of its own door and wrong for a pump: you pull in
 * alongside it. Turned here, once, at the source, so the painted outline, the
 * pump placement and the parked vehicle all agree without any of them knowing
 * about the others.
 */
function makeFuelStation(site, island) {
  const station = {
    ...FUEL_STATION, ...site,
    kind: 'fuel',
    island,
    id: `${island.id}-fuel`
  }

  // bayPositions() spreads bays ACROSS the frontage and points each at the
  // building, which is right for garage doors and wrong for pumps twice over.
  // These are laid out here instead: both centred on the frontage, at two
  // depths, each lying along the road.
  const fx = Math.sin(site.heading)
  const fz = Math.cos(site.heading)
  const apron = fuelApron(station)
  const near = station.depth / 2 + 3.5
  const far = apron ? station.depth / 2 + apron.depth - 3.5 : near + 7
  // Two rows only if there is room for two. The apron sizes itself to the
  // site, and on a tight one `near` and `far` came out half a unit apart -
  // two bays in the same place, which is one bay and a bug.
  const rows = (station.bayCount > 1 && far - near >= station.bayWidth * 0.55)
    ? [near, far]
    : [near]

  station.bays = rows.map((out, index) => ({
    x: site.x + fx * out,
    z: site.z + fz * out,
    // A quarter turn off the way the station faces: alongside the pumps.
    heading: site.heading + Math.PI / 2,
    // Where you turn in from, which is the row itself seen from the road end.
    approach: {
      x: site.x + fx * out - fz * (station.bayWidth / 2 + 3),
      z: site.z + fz * out + fx * (station.bayWidth / 2 + 3)
    },
    index
  }))

  // Each bay's pump, and where the attendant waits between customers.
  // Decided here with the bays rather than in the renderer, because the
  // attendant walks between them and gasGame.js has to know where they are.
  const edge = apron ? station.depth / 2 + apron.depth : far + FUEL_BAY_WIDE
  station.bays.forEach((bay, i) => {
    const out = rows[i]
    const pumpOut = fuelPumpOut(rows, i, station.depth / 2, edge)
    bay.pump = {
      x: site.x + fx * pumpOut,
      z: site.z + fz * pumpOut,
      // Which way the pump faces: at the bay, across the island.
      heading: pumpOut > out ? site.heading + Math.PI : site.heading
    }
    // Off the END of the island, along the bay - the one place on a forecourt
    // that is neither a bay nor in front of a pump.
    const bx = Math.sin(bay.heading)
    const bz = Math.cos(bay.heading)
    const along = FUEL_ISLAND_LONG / 2 + 0.9
    bay.attendantHome = {
      x: bay.pump.x + bx * along,
      z: bay.pump.z + bz * along
    }
  })

  return station
}

/**
 * The painted bay, and the pump island beside it.
 *
 * FUEL_BAY_LONG is the longest vehicle plus a margin, because the bus has to
 * fit the same bay a sedan does. FUEL_BAY_WIDE is across it.
 */
export const FUEL_BAY_LONG = TRAFFIC_LENGTHS.bus + 1.5
export const FUEL_BAY_WIDE = 3.4
export const FUEL_ISLAND_LONG = 3.4
export const FUEL_ISLAND_WIDE = 1.4

/**
 * How far out from the kiosk's centre a bay's pump island goes.
 *
 * BESIDE the bay, never in it. Stage one stood the pump at the END of the
 * painted box, 5.6 along a 12.5-unit bay - which a sedan cleared and a bus
 * parked straight through, and which left no side of the car for a hose to
 * reach. Now it is in the strip of concrete between the bay's outline and
 * whatever is next to it: the road side if there is room (the apron is
 * sized so that there is), otherwise the kiosk side.
 */
function fuelPumpOut(rows, i, kioskFront, apronEdge) {
  const out = rows[i]
  const half = FUEL_BAY_WIDE / 2
  // Just off the painted line - not in the middle of whatever concrete is
  // left, which on a deep apron put the pump 4.6 from the bay and the hose
  // across half the forecourt.
  const off = half + FUEL_PUMP_GAP + FUEL_ISLAND_WIDE / 2
  const fits = FUEL_ISLAND_WIDE / 2 + 0.1

  const roadEnd = i + 1 < rows.length ? rows[i + 1] - half : apronEdge
  const kioskEnd = i > 0 ? rows[i - 1] + half : kioskFront

  if (out + off + fits <= roadEnd) return out + off
  if (out - off - fits >= kioskEnd) return out - off
  // Nowhere clear: hard against the road side of the outline, which is at
  // least where a car door is rather than a wheel.
  return out + off
}

/** The strip of bare concrete between the painted line and the island. */
export const FUEL_PUMP_GAP = 0.25

/**
 * Would a gas station here put its forecourt in a road?
 *
 * The four corners of the concrete, against every road on the island - not
 * just the one it fronts. A station beside a junction passed every test that
 * looked at the building and still laid 6.4 units of apron across the side
 * street, which is the white block in the road.
 */
function fuelApronIsClear(island, x, z, heading) {
  const roads = getIslandRoads(island)
  if (!roads || !roads.length) return true

  // The apron sizes itself to whatever room there is, so the question here is
  // only whether there is enough room to be worth siting on: the kiosk, a bay
  // to pull onto, and a verge. Anything less and the pumps are on the kerb.
  const needed = FUEL_STATION.depth / 2 + 7 + APRON_PAVEMENT_GAP

  const fx = Math.sin(heading)
  const fz = Math.cos(heading)
  const half = (FUEL_STATION.bayWidth + 3) / 2

  if (distanceToNearestRoad(roads, x - island.x, z - island.z) < needed) {
    return false
  }

  // And the frontage has to be clear ACROSS as well as in front - a station
  // beside a junction has room towards its own road and none towards the
  // other one.
  for (const side of [-1, 1]) {
    const cx = x - fz * side * half + fx * (FUEL_STATION.depth / 2 + 3)
    const cz = z + fx * side * half + fz * (FUEL_STATION.depth / 2 + 3)
    if (distanceToNearestRoad(roads, cx - island.x, cz - island.z) < 1) {
      return false
    }
  }

  return true
}

export function getFuelStations(network) {
  // Cached like getStations(), and for the same reason written up there: the
  // siting is a deterministic function of the map, and re-running it is
  // twenty-four seconds.
  if (fuelCache) return fuelCache

  const lanes = network || getLaneNetwork()
  const route = getMonorailRoute()

  // Emergency stations count as taken ground. They are sited first because
  // they are fussier - a hospital needs a 24-unit frontage and a gas station
  // does not - so letting them pick first costs the pumps nothing.
  const taken = getStations(lanes).map(s => ({ x: s.x, z: s.z }))
  const stations = []

  const towns = ISLANDS.filter(isTown)
    .sort((a, b) => islandReach(b) - islandReach(a))
  const others = ISLANDS.filter(i => !isTown(i) && i.theme !== 'plain')

  // TWO PASSES, and the second one is the point.
  //
  // The first asks for a site clear of every station already placed. On a town
  // that already has two emergency stations, STATION_SPACING (55) rules out
  // every frontage on the island and the pass returns nothing - which is how
  // the first run came out with pumps on three islands out of six, and none on
  // about, hub or contact.
  //
  // So islands that find nothing are asked again with only the OTHER PUMPS as
  // taken ground. A gas station near a police station is a bit of a huddle; an
  // island with no gas station at all is a tow truck's problem forever, and
  // Mike asked for several of these through the world.
  const missed = []

  for (const island of [...towns, ...others]) {
    const site = findStationSite(lanes, island, FUEL_STATION, taken, route,
                                 STATION_SPACING,
                                 (x, z, h) => fuelApronIsClear(island, x, z, h))
    if (!site) { missed.push(island); continue }

    // spec first, site second - the site's `bays` array must win. The same
    // trap getStations() has a paragraph about: spreading the spec last
    // replaces the list of bays with the number 2.
    stations.push(makeFuelStation(site, island))
    taken.push({ x: site.x, z: site.z })
  }

  for (const island of missed) {
    // Still every station, but at a spacing that only has to keep the
    // BUILDINGS apart rather than give each one its own stretch of street.
    // Dropping `taken` entirely was tried and put a pump on the same site as
    // an emergency station - distance 0.0, two buildings in one place -
    // because findStationSite scores sites the same way for both and simply
    // picked the winner twice.
    const site = findStationSite(lanes, island, FUEL_STATION, taken, route,
                                 FUEL_CROWDED_SPACING,
                                 (x, z, h) => fuelApronIsClear(island, x, z, h))
    if (!site) continue

    stations.push(makeFuelStation(site, island))
    taken.push({ x: site.x, z: site.z })
  }

  fuelCache = stations
  return stations
}

/**
 * Every pump bay in the world, flattened, for the thing that asks "where is
 * the nearest one".
 *
 * Flattened here rather than in gasGame.js, which has no idea what a station
 * is and should not learn.
 */
export function getFuelBays(network) {
  const out = []

  for (const station of getFuelStations(network)) {
    for (const bay of station.bays || []) {
      out.push({
        x: bay.x, z: bay.z,
        heading: bay.heading,
        approach: bay.approach,
        pump: bay.pump,
        attendantHome: bay.attendantHome,
        index: bay.index,
        station: station.id,
        island: station.island.name || station.island.id
      })
    }
  }

  return out
}

/** What each kind of station looks like and how many vehicles it holds. */
// `bayCount`, not `bays`. The site produced by findStationSite carries a
// `bays` ARRAY, and spreading the spec over it replaced the list of bays with
// the number 3 - so every station had bays that couldn't be iterated.
export const STATION_KINDS = {
  // `doorWidth` is narrower than the bay so there is a pier of brickwork
  // between one door and the next - at the full bay width the three openings
  // meet and the front of a fire station is one 19.5-unit hole. It is still
  // the number the ENGINE has to fit through, so it lives here with the bay
  // spacing rather than being picked in the renderer.
  fire: {
    width: 22, depth: 15, bayCount: 3, bayWidth: 6.5, doorWidth: 5.6,
    garage: true, vehicle: 'fire'
  },
  police: {
    width: 18, depth: 13, bayCount: 4, bayWidth: 4.2, doorWidth: 2.6,
    garage: false, vehicle: 'police'
  },
  hospital: {
    width: 24, depth: 16, bayCount: 3, bayWidth: 5, doorWidth: 2.6,
    garage: false, vehicle: 'ambulance'
  }
}

/** Clear ground a station keeps from any road, and from another station. */
export const STATION_ROAD_CLEARANCE = 3
export const STATION_SPACING = 55

/**
 * The signboard over a station's doors: how big it is and how high it hangs.
 *
 * Here rather than in World.js for the reason written on STATION_KINDS - the
 * renderer draws what the layout decided, and a board sized by eye is a board
 * across the opening a fire engine drives through. That is not hypothetical:
 * a fire station is 8.5 up with a 5.2 door head and a roof band eating the
 * top 1.65, which leaves a strip 1.3 units tall to put a sign in. Anything
 * that assumes room for a 2.2-unit board on every station covers the door of
 * the one kind of station whose door matters most.
 *
 * The board is 4:1 - the words are the long part and a badge sits square at
 * one end of them - and the height is what gives, since the front of every
 * station is far wider than four times the gap it has to fit in.
 */
export const STATION_SIGN_GAP = 1.75       // clear below the roof band
export const STATION_SIGN_CLEAR = 0.25     // clear above the door head
export const STATION_SIGN_MAX_H = 2.2
export const STATION_SIGN_MIN_H = 0.8
export const STATION_SIGN_ASPECT = 4
export const STATION_SIGN_MARGIN = 1.2     // bare wall each side of the board

/**
 * How much bare ground the forecourt leaves between itself and the pavement.
 *
 * It used to leave none. The slab was drawn `STATION_SETBACK - 2` deep, which
 * on a 17.6 setback puts its far edge 2.0 out from the kerb - and the
 * pavement is 2.4 wide, so the forecourt covered the pavement and ran to the
 * kerb line with nothing left for the slack in where a station actually gets
 * sited. It is also drawn a third of a unit above the road, so where it
 * overlapped it made a pale shelf standing over the tarmac that the car had
 * to climb. Mike photographed one at a junction.
 *
 * A metre, which is enough to read as a verge rather than a mistake.
 */
export const APRON_PAVEMENT_GAP = 1

/**
 * The concrete forecourt in front of one station: how big, and how far out.
 *
 * `offset` is from the station's CENTRE along its heading, which is how
 * everything else about a station is measured. The near edge sits on the
 * front wall, so the slab starts where the building stops.
 *
 * Here rather than in World.js for the reason on STATION_KINDS: the renderer
 * draws what the layout decided. A slab sized by eye is a slab over the road.
 */
export function stationApron(station) {
  if (!station) return null

  // Out from the front wall, stopping short of the pavement rather than on
  // top of it.
  const depth = STATION_SETBACK - PAVEMENT_WIDTH - APRON_PAVEMENT_GAP
  if (depth <= 1) return null

  return {
    // The station's own width. It was width + 4, which hung two units over
    // the plot on each side and onto whatever was next door.
    width: station.width,
    depth,
    offset: station.depth / 2 + depth / 2
  }
}

/**
 * The ground in front of a station's doors, which nothing may stand on.
 *
 * Mike: "check the services buildings like police stations, hospitals and fire
 * stations to make sure that their entrances are not blocked by things like
 * lamp posts, signal lights or bus stations."
 *
 * They were, and by all three. Nothing was doing anything wrong: a station
 * fronts a street, and lamps, bus stops and signal poles are all placed ALONG
 * streets - so the one piece of kerb an engine has to cross is exactly the
 * kerb the street furniture is spread along. Measured on the finished world, a
 * bus shelter with its bench and pole stood fourteen units in front of the
 * hub hospital, square across the way out.
 *
 * The rectangle runs from the front wall to the kerb and is a little wider
 * than the building, because a pole beside the last bay still blocks it. Say
 * it once, here, and let everything that dresses a street ask.
 */
export const STATION_DOOR_MARGIN = 2.5

export function blocksStationEntrance(x, z, stations = getStations(), margin = 0) {
  for (const station of stations) {
    const fx = Math.sin(station.heading)
    const fz = Math.cos(station.heading)
    const out = station.depth / 2 + STATION_SETBACK / 2

    const dx = x - (station.x + fx * out)
    const dz = z - (station.z + fz * out)
    const along = Math.abs(dx * fx + dz * fz)
    const across = Math.abs(dx * -fz + dz * fx)

    if (along <= STATION_SETBACK / 2 + margin &&
        across <= station.width / 2 + STATION_DOOR_MARGIN + margin) {
      return true
    }
  }
  return false
}

/**
 * How far the forecourt's far edge ends up from the kerb it faces.
 *
 * Separated out so a test can state the promise - "it does not reach the
 * pavement" - as a measurement rather than by re-deriving the arithmetic and
 * agreeing with itself.
 */
export function apronClearance(station) {
  const apron = stationApron(station)
  if (!apron) return null

  // The kerb is STATION_SETBACK out from the front wall.
  const farEdge = apron.offset + apron.depth / 2 - station.depth / 2
  return STATION_SETBACK - farEdge
}

/**
 * Where one station's board goes, or null if there is nowhere for it.
 *
 * `height` and `doorHeight` are the BUILT numbers, not the asked-for ones,
 * for the same reason the fire records the roof it got rather than the roof
 * it wanted.
 *
 * Returns `{ width, height, y }` in world units, `y` measured from the
 * station's own base - which is where the group that carries it sits.
 */
export function stationSignBoard(station, height, doorHeight) {
  if (!station || !(height > 0)) return null

  const ceiling = height - STATION_SIGN_GAP
  const floor = (doorHeight || 0) + STATION_SIGN_CLEAR
  const room = ceiling - floor

  // No strip of wall between the door head and the roof band. Better no sign
  // than a sign over the door.
  if (room < STATION_SIGN_MIN_H) return null

  let boardHeight = Math.min(STATION_SIGN_MAX_H, room)
  let boardWidth = boardHeight * STATION_SIGN_ASPECT

  // A narrow station crops the width, and the height follows it down so the
  // lettering keeps its proportions instead of being squeezed.
  const widest = (station.width || 0) - STATION_SIGN_MARGIN
  if (widest > 0 && boardWidth > widest) {
    boardWidth = widest
    boardHeight = boardWidth / STATION_SIGN_ASPECT
  }

  if (boardHeight < STATION_SIGN_MIN_H * 0.5) return null

  // Hung from the top of the strip, not centred in it: on a hospital the
  // strip is nine units tall and a centred board lands on the cross the
  // building already has.
  return {
    width: boardWidth,
    height: boardHeight,
    y: ceiling - boardHeight / 2
  }
}

/**
 * How far a station stands back from the kerb, leaving room for its bays.
 *
 * DERIVED FROM THE BLOCK, because a station has to fit in one. It was a flat
 * 15, which was fine while a block was 34 units deep and stopped being fine at
 * 28.3: a 16-deep hospital set back 15 puts its back wall 27.4 units from the
 * lane it fronts, and the next street's kerb is at 25.6. Every candidate site
 * on every town island failed "clear of every road", and the world went from
 * seven stations to four with no hospital anywhere in it - which quietly ends
 * the ambulance run, because there is nowhere to take the patient.
 *
 * The sum is the block, less half the street behind, less the clearance, less
 * half the deepest station, less the pavement and the lane's own offset in
 * front. Floored at 8, which is what the bays and the apron in front need: if
 * the blocks are ever made smaller than a station, the answer has to be a
 * smaller station rather than one built into the next street.
 */
const DEEPEST_STATION = Math.max(
  ...Object.values(STATION_KINDS).map(s => s.depth))

export const STATION_SETBACK = Math.max(8,
  DEFAULT_BLOCK_SIZE
    - DEFAULT_STREET_WIDTH / 2
    - STATION_ROAD_CLEARANCE
    - DEEPEST_STATION / 2
    - PAVEMENT_WIDTH
    - DEFAULT_ROAD_WIDTH / 4)

/**
 * Somewhere on this island to put one, beside a lane and off the road.
 *
 * Walks the lanes rather than the compass: a station has to open onto a road,
 * so starting from the roads is both faster and guarantees the one property
 * that matters.
 */
function findStationSite(network, island, spec, taken, route,
                         spacing = STATION_SPACING, accept = null) {
  const roads = getIslandRoads(island)
  const reach = Math.hypot(spec.width / 2, spec.depth / 2)

  let best = null

  for (let index = 0; index < network.lanes.length; index++) {
    const lane = network.lanes[index]
    if (lane.island !== island.id) continue
    if (lane.kind !== 'ring' && lane.kind !== 'road') continue
    if (lane.length < 40) continue

    for (let at = 18; at < lane.length - 18; at += 9) {
      const on = pointAlong(lane, at)

      // Out to the kerb side, which is the vehicles' own side of the road
      const sx = -Math.cos(on.heading)
      const sz = Math.sin(on.heading)
      const out = lane.width / 4 + PAVEMENT_WIDTH + STATION_SETBACK

      const x = on.x - sx * out
      const z = on.z - sz * out

      // The building's own RECTANGLE, not the circle around it.
      //
      // Testing the centre against half the diagonal demands 16 units of
      // clear ground for a fire station, and a town with streets every 34
      // units never has that anywhere - which is why the first version of
      // this placed no stations at all. A 22x15 building set back 15 units
      // from a lane fits perfectly well; it just doesn't fit inside a circle
      // of its own diagonal.
      const heading = Math.atan2(sx, sz)
      if (!rectangleIsClear(island, roads, x, z, heading,
                            spec.width, spec.depth, STATION_ROAD_CLEARANCE)) {
        continue
      }
      if (route && monorailCeiling(route, x, z) < 14) continue

      // Not on top of the player's garage.
      //
      // The garage is sited on ground clear of the roads, and "clear of the
      // roads" is exactly what this is looking for too - so the two went
      // hunting for the same spot and the hub's hospital, 24 by 16, came to
      // rest overlapping it by 3.2 units. It read as a building growing out
      // through the garage roof.
      //
      // Rectangles, not the circles round them. A 24x16 hospital and an
      // 11.7x17 garage have circles that overlap for another ten units after
      // the buildings have stopped touching, and rejecting all of that would
      // push the hospital off the island.
      if (clashesWithGarage(island, x, z, heading, spec.width, spec.depth)) {
        continue
      }

      if (taken.some(t => Math.hypot(t.x - x, t.z - z) < spacing)) continue

      // Room in front for the bays, which sit between the building and the road
      const apron = {
        x: on.x - sx * (lane.width / 4 + PAVEMENT_WIDTH + 4),
        z: on.z - sz * (lane.width / 4 + PAVEMENT_WIDTH + 4)
      }
      if (inlandDistance(island, apron.x - island.x, apron.z - island.z) < 3) continue

      // A caller may have a shape of its own to fit - a gas station's
      // forecourt is wider than its kiosk and reaches further, and a site
      // that suits the building can still put the concrete across the side
      // street at a junction. Asked here rather than by filtering the winner
      // afterwards, because the winner is the ONLY site that comes back.
      if (accept && !accept(x, z, heading)) continue

      // Prefer a spot well clear of everything, so the yard has room
      const score = distanceToNearestRoad(roads, x - island.x, z - island.z)
      if (!best || score > best.score) {
        best = {
          x, z, score,
          // Facing the road, which is the way the doors open
          heading,
          lane: index,
          at,
          bays: bayPositions(on, sx, sz, lane, spec)
        }
      }
    }
  }

  return best
}

/**
 * How many lane changes it takes to reach `target` from every other lane.
 *
 * A breadth-first search backwards along the connections, so it is exact
 * rather than a guess at which way home is - and a greedy "head towards the
 * station" rule would corner itself on a one-way ring anyway.
 *
 * Infinity for a lane with no route home at all.
 */
/**
 * Which lane passes closest to a point, and how to get there from anywhere.
 *
 * Used to send fire engines to a fire. Deliberately the SAME pair of
 * functions that already send a service vehicle home at the end of its
 * shift - a callout is "drive to that lane", which is a problem this file
 * solved once already, and solving it twice is how the two answers start
 * disagreeing.
 */
export function routeToPoint(network, x, z) {
  let best = -1
  let bestGap = Infinity

  network.lanes.forEach((lane, i) => {
    // Sampled along the lane rather than judged by its ends: a long lane can
    // pass within a few units of a building while both of its ends are half
    // an island away.
    const steps = Math.max(2, Math.ceil(lane.length / 8))
    for (let s = 0; s <= steps; s++) {
      const at = pointAlong(lane, (lane.length * s) / steps)
      const gap = Math.hypot(at.x - x, at.z - z)
      if (gap < bestGap) { bestGap = gap; best = i }
    }
  })

  if (best < 0) return null
  return { lane: best, gap: bestGap, hops: hopsToLane(network, best) }
}

function hopsToLane(network, target) {
  const lanes = network.lanes
  const hops = new Array(lanes.length).fill(Infinity)

  // Which lanes lead INTO each lane
  const into = lanes.map(() => [])
  lanes.forEach((lane, i) => {
    for (const next of lane.next) into[next].push(i)
  })

  hops[target] = 0
  const queue = [target]

  while (queue.length) {
    const at = queue.shift()
    for (const from of into[at]) {
      if (hops[from] !== Infinity) continue
      hops[from] = hops[at] + 1
      queue.push(from)
    }
  }

  return hops
}

/**
 * Is an oriented rectangle clear of the coast and of every road?
 *
 * Sampled around the outline rather than tested corner-only: a road can pass
 * through the middle of a long edge without coming near either corner, which
 * is exactly how a building ends up with a street through its lobby.
 */
function rectangleIsClear(island, roads, x, z, heading, width, depth, margin) {
  const fx = Math.sin(heading)
  const fz = Math.cos(heading)
  const sx = -fz
  const sz = fx

  for (let u = -1; u <= 1; u += 0.25) {
    for (let v = -1; v <= 1; v += 0.25) {
      // Only the outline needs testing, not the interior
      if (Math.abs(u) < 1 && Math.abs(v) < 1) continue

      const px = x + sx * (u * width / 2) + fx * (v * depth / 2)
      const pz = z + sz * (u * width / 2) + fz * (v * depth / 2)

      if (inlandDistance(island, px - island.x, pz - island.z) < 2) return false
      if (distanceToNearestRoad(roads, px - island.x, pz - island.z) < margin) {
        return false
      }
    }
  }

  return true
}

/**
 * Where each vehicle parks, and the point on the apron it drives to first.
 *
 * Two points, not one: a vehicle turns off the road onto the apron, then goes
 * straight back into its bay. Coming out it reverses the same way. That is
 * what keeps a fire engine square to its garage door instead of swinging
 * through the frame, and it means no pathfinding is involved at all.
 */
function bayPositions(on, sx, sz, lane, spec) {
  const fx = Math.sin(on.heading)
  const fz = Math.cos(on.heading)
  const bays = []

  const apronOut = lane.width / 4 + PAVEMENT_WIDTH + 3.5
  const bayOut = STATION_SETBACK - (spec.garage ? 1 : 3)

  for (let i = 0; i < spec.bayCount; i++) {
    const across = (i - (spec.bayCount - 1) / 2) * spec.bayWidth

    bays.push({
      // On the apron, straight out from the bay - the turning-in point
      approach: {
        x: on.x - sx * apronOut + fx * across,
        z: on.z - sz * apronOut + fz * across
      },
      // In the bay itself
      x: on.x - sx * bayOut + fx * across,
      z: on.z - sz * bayOut + fz * across,
      // Nose towards the building, so it drives in forwards and backs out
      heading: Math.atan2(-sx, -sz),
      index: i
    })
  }

  return bays
}

/**
 * Where the buses stop.
 *
 * On the ring and the streets only - a bus stop on a bridge or halfway out a
 * pier serves nobody. Spaced out along each lane, and never within a stop's
 * length of the lane's end, so a stopped bus is never sitting in a junction.
 */
/** How much kerb a shelter, its bench and its pole actually take up. */
export const BUS_STOP_REACH = 5

export function getBusStops(network = getLaneNetwork()) {
  const stops = []

  // Asked for ONCE. getStations() is not cached - it re-sites every station in
  // the world on every call - and asking it per candidate stop turned this
  // function from milliseconds into minutes.
  const stations = getStations(network)
  // Gas stations too: a bus shelter across a forecourt is the same mistake
  // as one across a fire station's doors. But a stop in a pump's way is SLID
  // along the kerb rather than dropped. Dropping the four stops the pumps
  // landed on changed where the buses pause, and that alone was enough to
  // fail traffic.mjs (a rescue across the map) and incident.mjs (the rescue
  // valve firing on a clear road). Sliding keeps every route's stops, so the
  // traffic is the traffic it was before there were pumps.
  const pumps = getFuelStations(network)

  network.lanes.forEach((lane, index) => {
    if (lane.kind !== 'ring' && lane.kind !== 'road') return
    if (lane.length < BUS_STOP_SPACING * 0.6) return
    // NOT ON A CLOSED COURSE. The speedway's ring is the racing circuit and
    // the stunt island's ring is the way round the jumps; no bus runs on
    // either (`noTraffic` keeps every AI vehicle off them), so a shelter
    // there is a shelter nobody will ever stop at. Mike photographed them:
    // "a lot of unnecessary items in the speedway like bus stops in the
    // middle of the road." Nine stops went - seven on the speedway, two on
    // the stunt island.
    if (lane.noTraffic) return

    const count = Math.max(1, Math.floor(lane.length / BUS_STOP_SPACING))
    for (let i = 1; i <= count; i++) {
      let at = (lane.length * i) / (count + 1)
      if (at < BUS_STOP_CLEARANCE || lane.length - at < BUS_STOP_CLEARANCE) continue

      let point = pointAlong(lane, at)

      // NOT ACROSS A STATION'S DOORS. See blocksStationEntrance(): a shelter,
      // its bench and its pole take up eight units of kerb, and the kerb a
      // station opens onto is the one place in the city that has to stay
      // clear. The stop is simply dropped rather than nudged along - a bus
      // route with one fewer stop on a long lane is nothing; a fire station
      // with a bus shelter across it is a fire station that cannot turn out.
      //
      // Measured against the shelter's own reach rather than a bare point, or
      // a stop just outside the box still puts its pole inside it.
      if (blocksStationEntrance(point.x, point.z, stations, BUS_STOP_REACH)) continue

      // The nearest clear bit of kerb either side, a shelter's length at a
      // time, never into the clearance at either end of the lane. Dropped
      // only if there is none.
      if (blocksStationEntrance(point.x, point.z, pumps, BUS_STOP_REACH)) {
        let moved = null
        for (let step = 1; step <= 8 && !moved; step++) {
          for (const sign of [1, -1]) {
            const to = at + sign * step * BUS_STOP_REACH
            if (to < BUS_STOP_CLEARANCE || lane.length - to < BUS_STOP_CLEARANCE) continue
            const p = pointAlong(lane, to)
            if (!blocksStationEntrance(p.x, p.z, stations, BUS_STOP_REACH) &&
                !blocksStationEntrance(p.x, p.z, pumps, BUS_STOP_REACH)) {
              moved = { at: to, point: p }
              break
            }
          }
        }
        if (!moved) continue
        at = moved.at
        point = moved.point
      }

      stops.push({
        lane: index, at,
        x: point.x, z: point.z, heading: point.heading,
        island: lane.island,
        // How far the KERB is from here - the edge of the road, to the right
        // of the direction of travel. A lane sits a quarter of the road's
        // width off centre, so the kerb is another quarter away, and it is a
        // different distance on a 5.5-unit street and a 14-unit arterial.
        // The shelter is placed from this.
        //
        // It used to add PAVEMENT_WIDTH as well, which made it the BACK of
        // the pavement and not the kerb, and World.createBusStops() then
        // stepped that far to the LEFT - across both lanes - so on a wide
        // road every shelter in the world stood in the oncoming carriageway.
        // Mike photographed it three times. Measured by tools/sweep.mjs
        // against the drawn asphalt: 31 of 34 posts on it.
        kerb: lane.width / 4
      })
      lane.stops.push({ at, index: stops.length - 1 })
    }
  })

  return stops
}

/**
 * Put vehicles on the road.
 *
 * Spread across the lanes rather than piled onto the first few, and never
 * two in the same place - a car that starts inside another one is a collision
 * you can't drive out of.
 */
export function makeTraffic(network, fleet = TRAFFIC_FLEET, stops = null,
                            stations = null, seed = 424242) {
  const vehicles = []
  const lanes = network.lanes
  if (!lanes.length) return vehicles

  // A bay of its own for every service vehicle that can have one. Handed out
  // round-robin so the stations fill evenly rather than the first one taking
  // everything.
  // Named `spareBays`, not `free`. `spawn` below already has a local `free`
  // for the lanes it hasn't used yet, and the inner one shadowed this - so
  // every vehicle looked up its bay in a list of lane indices, found nothing,
  // and not one of fifty-two got a home.
  // Round-robin means ONE BAY FROM EACH station, then the next bay from each -
  // not every bay of the first station and then every bay of the second. The
  // comment above has always said round-robin; the code piled them up by
  // station, so with eight police cars and three police stations of four bays,
  // the first two stations took all eight and the third never saw a vehicle.
  // A station nobody comes home to looks exactly like a broken station.
  const spareBays = {}
  const byKind = {}

  for (const station of stations || []) {
    const kind = station.vehicle
    byKind[kind] = byKind[kind] || []
    byKind[kind].push(station)
  }

  for (const [kind, list] of Object.entries(byKind)) {
    spareBays[kind] = []
    const deepest = Math.max(...list.map(s => s.bays.length))

    for (let slot = 0; slot < deepest; slot++) {
      for (const station of list) {
        if (station.bays[slot]) {
          spareBays[kind].push({ station, bay: station.bays[slot] })
        }
      }
    }
  }

  // The spawn's own random stream. SEEDABLE, which it was not until the tow
  // truck was added to the fleet.
  //
  // The reason is worth writing down. `relocations` - the count of vehicles the
  // simulation gave up on and teleported - is the metric that catches jams, and
  // it turns out to be both chaotic AND front-loaded: most of them happen in
  // the first few minutes while the fleet settles out of its spawn, and the
  // count over any one window swings between 2 and 34 for the same world.
  // Measured as ONE run it proved that tow trucks at 10 units a second jam the
  // city, that at 11 they do not, and that at 12 they do again. All three of
  // those were noise.
  //
  // One number from one seed is an anecdote. With this, a test can run the same
  // fleet from a dozen different spawns and assert on what usually happens.
  let state = (seed | 0) % 2147483647
  if (state <= 0) state += 2147483646
  const rand = () => {
    state = (state * 16807) % 2147483647
    return (state - 1) / 2147483646
  }

  // Buses only run where there are stops to call at. `noTraffic` is set in
  // getLaneNetwork() - the closed courses, and the bridges that only serve
  // them. Nothing is ever placed on one and nothing can turn onto one.
  const busLanes = lanes
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.stops.length && !l.noTraffic)
    .map(({ i }) => i)

  const streetLanes = lanes
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => l.length > TRAFFIC_HEADWAY * 3 && !l.noTraffic)
    .map(({ i }) => i)

  if (!streetLanes.length) return vehicles

  // One vehicle per lane while there are lanes to spare.
  //
  // Picking freely put several on the same short lane, and a knot like that
  // never came undone: measured over five minutes, the same fleet size flowed
  // three times better or worse depending purely on where it started. Spread
  // out, the numbers stopped depending on luck.
  const used = new Set()

  const spawn = (kind) => {
    const pool = kind === 'bus' ? (busLanes.length ? busLanes : streetLanes) : streetLanes
    const free = pool.filter((i) => !used.has(i))
    const choose = free.length ? free : pool

    // A SERVICE VEHICLE STARTS AT ITS OWN STATION.
    //
    // Mike: "I'm not seeing the environment's firetrucks, ambulances and
    // police cars do their own missions... if I see a fire, I don't see other
    // environmental fire trucks coming in to put out of the fire."
    //
    // The homing worked and the callouts worked; the SPAWN did not. Every one
    // of the fourteen service vehicles was placed on a lane picked at random
    // from the whole world, and measured on the finished map not one of them
    // started on its own island: the hub's fire engine began 264 units away,
    // the CONTACT engine 582. So no island had cover, every callout was a
    // cross-water trip through the city traffic, and a fire on the hub went
    // unattended for four minutes because the nearest engine was crawling over
    // a bridge in a queue.
    //
    // Homed first, then the general pool. It is drawn BEFORE the loop below so
    // the number of rand() calls per spawn is unchanged whichever branch runs -
    // moving a draw reshuffles the whole city, which is the lesson orderedNext()
    // is covered in.
    const home = (spareBays[kind] && spareBays[kind].length)
      ? spareBays[kind].shift()
      : null

    // The lanes worth starting on: its own station's lane first, then anything
    // else on the same island. A vehicle that begins where it lives spends its
    // shift on the streets it serves.
    let start = choose
    if (home && home.station) {
      const island = home.station.island
      const mine = pool.filter((i) =>
        lanes[i] === lanes[home.station.lane] || lanes[i].island === (island && island.id))
      if (mine.length) start = mine
    }

    // Somewhere with room. Ten tries, then give up on this one rather than
    // force it in on top of something.
    for (let attempt = 0; attempt < 10; attempt++) {
      const laneIndex = start[Math.floor(rand() * start.length)]
      const lane = lanes[laneIndex]
      const at = TRAFFIC_HEADWAY + rand() * (lane.length - TRAFFIC_HEADWAY * 2)

      const crowded = vehicles.some(v =>
        v.lane === laneIndex && Math.abs(v.at - at) < TRAFFIC_HEADWAY * 3)
      if (crowded) continue

      used.add(laneIndex)

      vehicles.push({
        kind,
        home,
        // Staggered, so they don't all head for the station together
        patrol: STATION_PATROL * (0.4 + rand()),
        parked: 0,
        lane: laneIndex,
        at,
        speed: 0,
        cruise: TRAFFIC_SPEEDS[kind] * (0.9 + rand() * 0.2),
        length: TRAFFIC_LENGTHS[kind],
        wide: TRAFFIC_WIDTHS[kind],
        dwell: 0,
        nextStop: -1,
        // Indicators: -1 left, 0 off, +1 right, and how long the lamp has
        // left to run. Given a number here rather than left undefined, so
        // nothing downstream has to guard against a vehicle that has not yet
        // turned a corner.
        signal: 0,
        signalFor: 0,
        // A settled heading, so the first frame doesn't snap it round
        heading: pointAlong(lane, at).heading,
        siren: kind === 'police' || kind === 'ambulance' || kind === 'fire',
        rand
      })
      return
    }
  }

  for (const [kind, count] of Object.entries(fleet)) {
    for (let i = 0; i < count; i++) spawn(kind)
  }

  return vehicles
}

/**
 * Move the traffic on by `delta` seconds.
 *
 * A vehicle's speed is whatever the most restrictive of these allows:
 *
 *   - its own cruising speed
 *   - the back of the vehicle in front, on this lane or the next one
 *   - a red or amber light at the end of this lane
 *   - anything already in the junction it is about to enter
 *   - the player's car, if that's what's in front
 *   - a bus stop it hasn't called at yet
 *
 * `player` is optional: pass `{ x, z }` and the traffic will treat it as
 * something to avoid, which is what stops a bus shunting you down the road
 * when you pull out in front of it.
 */
/**
 * Does this lane run past the incident?
 *
 * Sampled along the lane rather than measured to its ends: a lane that starts
 * and finishes well clear can still run straight through the middle of the
 * crash, and scoring only the endpoints would route traffic into it.
 */
function lanePastIncident(lane, incident) {
  if (!incident) return false
  const steps = Math.max(2, Math.min(8, Math.ceil(lane.length / 12)))
  for (let i = 0; i <= steps; i++) {
    const p = pointAlong(lane, (i / steps) * lane.length)
    if (Math.hypot(p.x - incident.x, p.z - incident.z) < INCIDENT_RADIUS) return true
  }
  return false
}

/**
 * Is the oncoming side clear enough to pull out into?
 *
 * "Oncoming" is decided by heading rather than by which lane anything is on,
 * because the lanes either side of a street are separate objects here and
 * nothing links them. Anything pointing back at you within ONCOMING_CLEAR
 * ahead counts, and that is the whole check - no negotiation, because
 * negotiation is what deadlocks.
 */
function oncomingClear(me, snapshot) {
  const fx = Math.sin(me.heading)
  const fz = Math.cos(me.heading)

  for (let i = 0; i < snapshot.length; i++) {
    const other = snapshot[i]
    if (other.v === me.v) continue

    const dx = other.x - me.x
    const dz = other.z - me.z
    const ahead = dx * fx + dz * fz
    if (ahead < 0 || ahead > ONCOMING_CLEAR) continue
    // Beside the road rather than on it - a car on a parallel street is not
    // oncoming traffic.
    if (Math.abs(dx * fz - dz * fx) > 7) continue

    const facing = Math.cos(other.heading - me.heading)
    if (facing < -0.5) return false
  }
  return true
}

/** Alert the nearest vehicle occupying the path ahead. No position or speed is forced. */
export function honkAtTraffic(network, vehicles, player) {
  if (!player || !Number.isFinite(player.heading)) return null
  const fx = Math.sin(player.heading), fz = Math.cos(player.heading)
  let target = null, nearest = 28
  for (const v of vehicles) {
    if (v.parking || v.dwell > 0) continue
    const at = trafficPosition(network, v)
    const dx = at.x - player.x, dz = at.z - player.z
    const ahead = dx * fx + dz * fz
    const side = Math.abs(dx * fz - dz * fx)
    // A bus broadside across the road can block us even when its centre
    // is outside our lane. Project its body onto our heading and its normal.
    const angle = at.heading - player.heading
    const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle))
    const halfWidth = (v.length * sin + v.wide * cos) / 2
    const halfDepth = (v.length * cos + v.wide * sin) / 2
    const clearance = Math.max(0, ahead - halfDepth)
    if (ahead <= 0 || clearance >= nearest || side > 1.4 + halfWidth) continue
    target = v
    nearest = clearance
  }
  // Pass the request along a stationary queue. The car with space at
  // the head can act even when the first driver we reach cannot.
  const alerted = new Set()
  for (let v = target; v && !alerted.has(v); v = v.waitingOn) {
    if (v.parking || v.dwell > 0) break
    alerted.add(v)
    v.hornFor = 3
    if (v.speed >= 1 || !['queue', 'queue ahead', 'giving way', 'junction busy'].includes(v.why)) break
  }
  return target
}

// A stopped driver stranded broadside can back out along their own lane.
// Check the whole manoeuvre before starting, then check each step again in
// case another vehicle uses the gap. The player retains room to drive past.
function yieldAcrossPlayer(network, v, player, snapshot, obstacles, dt, now) {
  if (!player || !Number.isFinite(player.heading)) return false
  const reversing = v.backTo !== undefined
  if (!reversing && (Math.abs(player.speed || 0) > 1 || v.speed > 0.3 ||
      (v.stopped || 0) < (v.hornFor > 0 ? 0.5 : 6) || (v.nextYield || 0) > now ||
      !['blocked', 'queue', 'queue ahead', 'giving way'].includes(v.why))) return false
  const pos = trafficPosition(network, v)
  const kind = player.kind || 'sedan'
  const size = {length: player.length || TRAFFIC_LENGTHS[kind] || 4.4,
                wide: player.wide || TRAFFIC_WIDTHS[kind] || 1.9}
  const playerBox = vehicleBox(player, size)
  const positionAt = at => trafficPosition(network, {...v, at})
  const safe = where => !blocked(where, v, snapshot, obstacles) &&
    !boxesOverlap(vehicleBox(where, v), playerBox)
  if (!reversing) {
    if (Math.hypot(player.x - pos.x, player.z - pos.z) > 22 ||
        Math.abs(Math.sin(pos.heading - player.heading)) < 0.7) return false
    // The rectangle sweeps from the player's nose to twelve metres ahead.
    const reach = 12
    const path = {...playerBox, halfLength: reach / 2}
    path.x += path.fx * (playerBox.halfLength + reach / 2)
    path.z += path.fz * (playerBox.halfLength + reach / 2)
    if (!boxesOverlap(path, vehicleBox(pos, v))) return false
    v.nextYield = now + 1
    for (let back = 0.5; back <= v.length + 4 && v.at - back >= 0; back += 0.5) {
      const where = positionAt(v.at - back)
      if (!safe(where)) return false
      if (!boxesOverlap(path, vehicleBox(where, v))) {
        v.backTo = v.at - back
        break
      }
    }
    if (v.backTo === undefined) return false
  }
  const next = Math.max(v.backTo, v.at - 2 * dt)
  if (!safe(positionAt(next))) {
    delete v.backTo
    v.nextYield = now + 2
    return false
  }
  v.at = next
  v.speed = 0
  v.why = 'backing up'
  v.waitingOn = null
  if (next === v.backTo) {
    delete v.backTo
    v.yieldUntil = now + 3
    v.nextYield = now + 12
  }
  return true
}

export function stepTraffic(network, vehicles, delta, elapsed, player = null,
                            incident = null) {
  const lanes = network.lanes
  if (!lanes.length) return vehicles

  // THE LIGHTS, FIRST - and "first" means the first statement in the step, not
  // merely early in it.
  //
  // It was placed a hundred lines further down to begin with, which LOOKED
  // early and was after `heldAtRed`. That cost a whole afternoon. On the very
  // first step of a run, `heldAtRed` found `phase === undefined` and fell back
  // to the clock; on the first step of the NEXT run the phase was still set
  // from the previous one, so the same frame took the demand branch instead.
  // Two runs of an identical fleet then diverged on step zero - three runs
  // measured 31694, 31979, 31979 - and `tests/incident.mjs`, which requires
  // two identical runs to agree to the metre, caught it.
  //
  // The invariant is simply stated: nothing in a step may read a signal before
  // that signal has been driven for that step.
  driveSignals(lanes, vehicles, elapsed, delta)

  // Who is on each lane, in order. Rebuilt each step because they move; with a
  // few dozen vehicles that costs nothing and cannot go stale.
  const byLane = new Map()
  for (const v of vehicles) {
    if (!byLane.has(v.lane)) byLane.set(v.lane, [])
    byLane.get(v.lane).push(v)
  }
  for (const list of byLane.values()) list.sort((a, b) => a.at - b.at)

  // Who is being held at a red light. Worked out before anything else,
  // because it decides who may claim a junction.
  const heldAtRed = new Set()
  for (const v of vehicles) {
    const lane = lanes[v.lane]
    if (!lane.signal) continue

    const toEnd = lane.length - v.at
    if (toEnd > TRAFFIC_STOP_SIGHT) continue

    // Amber counts as red unless the vehicle is nearly on the line already,
    // in which case it carries on rather than stopping in the box.
    //
    // A "can it actually stop from this speed" rule was tried here instead
    // and was worse in both directions: a car standing AT the line has no
    // braking distance and no distance to the line, so it read itself as
    // committed and drove through the red, and once the speed of the thing
    // was taken into account it released cars into occupied junctions.
    // Vehicles brake hard enough that the simple rule is sufficient.
    // A fleeing car does not stop for lights. That is what makes a pursuit a
    // pursuit: patrol cars queue at the red and lose it, and the player has
    // to decide each junction whether to follow it through.
    //
    // It is not an exception to the deadlock rule - the rule is that only a
    // red light, the vehicle in front and the collision veto may stop a
    // vehicle, and this REMOVES a reason to stop rather than adding one. The
    // robber still gives way to the car in front and is still vetoed out of
    // anything it would hit, so it cannot drive through the side of a bus.
    if (v.robber) continue

    // NOT AN EXEMPTION FOR SHORT LANES, and it was written as one first.
    //
    // "A lane you cannot stand on is part of the junction, so carry through"
    // is a tidy sentence and it costs eighteen red lights in five minutes. A
    // vehicle that entered on a green and met a red halfway along a twelve-
    // unit lane has nowhere legal to be either way, and choosing to run the
    // light trades a blocked box for a vehicle crossing traffic that has the
    // green. The blocked box clears in one cycle. The other one is a crash.
    //
    // So the whole of the short-lane rule is the half below: don't go in.
    const state = signalState(lane.signal, lane.signalGroup, elapsed)
    // WHETHER IT HAS ALREADY PASSED THE STOP LINE, not "is it within eight
    // units of the end".
    //
    // The eight was a width in disguise, like LANE_JOIN_TOLERANCE before it.
    // A junction's patch is `hypot(wa / 2, wb / 2) + 0.6` across, which is 5.55
    // where two 7-unit roads meet and 10.5 where two arteries do - so on a wide
    // junction a vehicle eight units from the lane end is already INSIDE the
    // box, well past its own stop line, and telling it to stop there would
    // park it across the traffic that has the green. Told to carry on, it was
    // still crossing when the light went red: tests/traffic.mjs caught exactly
    // one jumped red in five minutes.
    //
    // `lane.stopLine` is where the vehicle is actually asked to stop, set from
    // the junction's own radius, so the distance from there to the end of the
    // lane is precisely "how much of this lane is inside the junction".
    const committed = lane.stopLine !== undefined
      ? lane.length - lane.stopLine
      : 8

    if (state === 'red' || (state === 'amber' && toEnd > committed)) {
      heldAtRed.add(v)
    }
  }

  // AND WHICH OF THEM IS ACTUALLY ON THE LINE.
  //
  // One per red arm: the frontmost vehicle of those held there. The give-way
  // rule below needs this distinction and nothing else does, so it is drawn
  // here, where `heldAtRed` and `byLane` are both finished and the per-vehicle
  // loop has not started - which is what keeps it independent of the order
  // the vehicles happen to be in.
  //
  // Why the distinction earns its keep, measured over ten minutes:
  //
  //   give way to everyone, as before   5,161 vehicle-samples stuck
  //   to nobody with a red ahead        1,963
  //   to nobody STANDING at a red       2,375
  //   to nobody ON a red stop line        625
  //
  // The last is the best by a factor of three, and the reason is the queue
  // BEHIND the line. Those vehicles are strung back along an arm that crosses
  // the junction, so they are genuinely in the way and yielding to them is
  // what keeps the box clear. Exempt them too and cars nose in, get vetoed by
  // the collision check, and jam nose to nose - which this file has learned
  // the hard way twice already is far harder to clear than a polite wait.
  const onRedLine = new Set()
  for (const list of byLane.values()) {
    const front = list[list.length - 1]
    if (front && heldAtRed.has(front)) onRedLine.add(front)
  }

  // Where each junction is claimed, so an unsignalled one gets some
  // give-and-take rather than a pile-up.
  //
  // A vehicle waiting at a red does NOT get to claim the junction it is
  // waiting for. That was a proper deadlock: whoever was nearest owned the
  // node, a car stopped four units short of it on a red arm was always the
  // nearest, and so it held the junction shut against the arm that had the
  // green. Cars sat facing a green light for minutes. The rule is now that
  // you can only claim a junction you are actually free to enter.
  // A standing vehicle cannot claim one either. Excluding only the ones held
  // at a red was tried, on the reasoning that a stopped car should still keep
  // other arms out - and it put the median distance covered back down to 288
  // from 1283, because a car stopped for ANY reason then held the junction
  // shut. Only something actually moving into a junction gets to own it; two
  // stopped vehicles inside one are dealt with afterwards, by the unjam below.
  // Which lanes are showing something other than green right now.
  //
  // Worked out once for the whole step rather than per vehicle per option:
  // orderedNext() needs it to decline a short lane that is shut, and asking
  // signalState() inside that loop would ask the same question a few hundred
  // times a frame for the same answer.
  const shutLanes = new Set()
  for (let i = 0; i < lanes.length; i++) {
    const l = lanes[i]
    if (!l.signal) continue
    if (signalState(l.signal, l.signalGroup, elapsed) !== 'green') shutLanes.add(i)
  }

  const busyNodes = new Map()
  for (const v of vehicles) {
    if (heldAtRed.has(v) || v.speed < 0.4) continue
    const lane = lanes[v.lane]
    const toGo = lane.length - v.at
    if (toGo < JUNCTION_GUARD && lane.toNode !== null) {
      const claim = busyNodes.get(lane.toNode)
      // Whoever is closest to the junction owns it
      if (!claim || toGo < claim.toGo) busyNodes.set(lane.toNode, { v, toGo })
    }
  }

  // Everyone's position at the START of the step, so each vehicle is judged
  // against the same picture. Evaluating against positions that have already
  // been updated gives whoever happens to be first in the list an advantage,
  // and makes the result depend on array order.
  // WHERE EVERYONE WAS, captured before ANYTHING in this step moves them.
  //
  // `resolveOverlaps()` puts a vehicle back here when its move turned out to
  // be unsafe, so this has to be the state at the top of the step or the undo
  // is not an undo.
  //
  // `sidestep` belongs in here too. Rolling back the position but keeping the
  // swerve left a vehicle parked inside the one it had just swerved into -
  // 7,530 overlapping frames from one missing field.
  //
  // AND SO DOES THE KNOCK, for the same reason and with one extra subtlety.
  // It was first captured AFTER the decay below, which meant "undoing" a step
  // restored the very displacement that step had just applied. Setting it to
  // null instead was tried and traded one bug for a worse one: a knock has a
  // YAW, so dropping it snaps the vehicle's heading in a single frame, and
  // tests/traffic.mjs measured a bus turning 4.2 degrees in one frame against
  // a bound of 4 - the exact "jagged turn" class of defect this project has
  // fixed twice before. Restoring last frame's value is smooth by
  // construction: it is one frame of a damped spring, backwards.
  //
  // Copied, not referenced, because stepKnock() mutates in place.
  const was = vehicles.map(v => ({
    lane: v.lane,
    at: v.at,
    sidestep: v.sidestep || 0,
    knock: v.knock ? { ...v.knock } : null
  }))

  // BEING SHOVED WEARS OFF. After `was` and before the snapshot, so the undo
  // above sees the start of the step and everything below - the veto, the
  // queueing, the junction claims - sees where the vehicle is NOW rather than
  // where it was when it got hit. See impacts.js for the spring.
  for (const v of vehicles) {
    if (v.knock) v.knock = stepKnock(v.knock, delta)
    if (v.hornFor > 0) v.hornFor = Math.max(0, v.hornFor - delta)
  }

  const snapshot = vehicles.map(v => ({ v, ...trafficPosition(network, v) }))
  const indexOf = new Map(vehicles.map((v, i) => [v, i]))

  // The crash itself, as something to bump into. Without this the traffic
  // drove straight through two wrecked cars, which looked worse than the jam
  // it was meant to be causing - and there was nothing for the avoidance
  // above to avoid, so none of it would ever have fired.
  const obstacles = incident && incident.blocks ? incident.blocks : null


  for (const v of vehicles) {
    const lane = lanes[v.lane]

    // A CALL TURNS THEM OUT.
    //
    // Mike: "if I see a fire, I don't see other environmental fire trucks
    // coming in to put out of the fire."
    //
    // They were asleep in their garages. `v.mission` - the hops table a
    // callout writes - is only ever consulted by `orderedNext()`, which is
    // only reached by a vehicle already driving on a lane. An engine sitting
    // in its bay hit the `dwell` branch below and stayed there for the full
    // STATION_DWELL of seventy seconds, then did an entire patrol before the
    // routing got a look at it. Measured on the finished world: with a fire
    // on the hub and an engine a hundred metres away at the hub's own fire
    // station, no engine reached the fire in FOUR MINUTES.
    //
    // A fire station whose engines finish their nap before turning out is not
    // a fire station. So the three places a vehicle can be asleep all now ask
    // whether it has been called, and a call wins:
    //
    //   PARKED IN A BAY   the parking run reverses - see stepParking(), which
    //                     already knows how to back out, because that is what
    //                     it does at the end of every dwell.
    //   DWELLING          the dwell is cut short and the backing-out starts.
    //   ON PATROL         it does not turn in to go home while it is on a
    //                     call, which it otherwise would - the shift clock
    //                     keeps running while a crew is at a fire.
    const called = !!v.mission

    if (v.parking) {
      // ANY phase but 'out' - and getting that wrong is the whole bug in
      // miniature. The run is `in` for a second and a half, then `waiting` for
      // up to seventy seconds, then `out`. An engine in its bay is almost
      // always in `waiting`, so a fix that only reversed `in` would turn out
      // exactly the engines that had just arrived and leave every other one
      // asleep - which is the behaviour it was meant to remove.
      //
      // Turned round rather than teleported: an engine that pops onto the
      // carriageway is worse to look at than one that takes a second and a
      // half to reverse off its own apron.
      if (called && v.parking.phase !== 'out') v.parking.phase = 'out'
      stepParking(v, delta)
      continue
    }

    if (v.dwell > 0) {
      if (called) {
        v.dwell = 0
        v.parking = { phase: 'out', progress: 1 }
        v.speed = 0
        stepParking(v, delta)
        continue
      }
      v.dwell -= delta
      v.speed = 0
      continue
    }

    // Time to go home? Only from the lane the station opens onto, and only
    // near the point it opens at - which is what makes the turn-in a straight
    // line off the carriageway rather than a piece of pathfinding.
    //
    // Never while on a call. The shift clock goes on running, so a crew that
    // has been out all day still goes home the moment the call is over.
    if (v.home && !called) {
      v.patrol -= delta
      if (v.patrol <= 0 && v.lane === v.home.station.lane) {
        const gap = v.home.station.at - v.at

        // Slow on the run-in. A vehicle at full speed covers half the window
        // in a frame, and one it overshoots has to go all the way round the
        // network again - which is where the eight-minute trips home came
        // from. A shade past the entrance still counts as arrived.
        if (gap > -2 && gap < 8) {
          v.parking = { phase: 'in', progress: 0 }
          v.speed = 0
          continue
        }
        if (gap > 0 && gap < 18) v.approach = Math.min(v.approach ?? 99, 5)
      }
    }

    // How long it has been standing still, which the patience valve reads
    v.stopped = v.speed < 0.3 ? (v.stopped || 0) + delta : 0

    // And how much credit a recent rescue still has. A vehicle that has been
    // driving properly for a while has clearly been fixed, so the next rescue
    // it needs starts polite again. Counted in distance rather than time: a
    // vehicle sitting still for thirty seconds has not proved anything.
    if (v.rescuedRecently > 0 && v.speed > 1) {
      v.rescuedCredit = (v.rescuedCredit || 0) + v.speed * delta
      if (v.rescuedCredit > RESCUE_SETTLED) {
        v.rescuedRecently--
        v.rescueFailed = 0
        v.rescuedCredit = 0
      }
    }

    if (yieldAcrossPlayer(network, v, player, snapshot, obstacles, delta, elapsed)) continue
    if (v.yieldUntil > elapsed) { v.speed = 0; continue }

    let limit = v.cruise
    // Why it is going as slowly as it is. Costs a string assignment and has
    // already paid for itself twice: a system this stateful is very hard to
    // reason about from the outside, and a stalled car looks identical
    // whatever is stalling it.
    v.why = 'cruise'
    const hold = (speed, reason) => {
      if (speed < limit) { limit = speed; v.why = reason }
    }

    // Set above when a service vehicle is nearly at its own station door
    if (v.approach !== undefined) {
      hold(v.approach, 'turning in')
      v.approach = undefined
    }
    const toEnd = lane.length - v.at
    const mineAt = snapshot[indexOf.get(v)]

    // The vehicle in front, on this lane
    const here = byLane.get(v.lane) || []
    const mine = here.indexOf(v)
    v.waitingOn = null
    if (mine >= 0 && mine < here.length - 1) {
      const ahead = here[mine + 1]
      hold(gapSpeed(ahead.at - v.at - (ahead.length + v.length) / 2, v), 'queue')
      // Who it is waiting for, so the patience valve can tell a queue at a red
      // light from a genuine knot. See lawfulWait().
      if (v.why === 'queue') v.waitingOn = ahead
    }

    // And on the lane it is about to join, so cars don't materialise into
    // the back of a queue as they turn a corner
    //
    // Only vehicles genuinely sitting in the entrance count. Anything
    // further along an onward lane is not in the way, and treating it as
    // though it were caused a deadlock that took 288 seconds out of every
    // 300 on the short ring pieces: two cars on adjacent 12-unit lanes each
    // sat "at the start of the other's onward lane" and both waited for
    // ever. The patience valve is here too, for the same reason.
    // Don't block the box.
    //
    // A vehicle still BEHIND its stop line waits properly - a hard stop, no
    // creep - if the road beyond the junction is occupied. Once past the line
    // it is committed and keeps creeping until it is clear.
    //
    // This is the whole of the gridlock fix. With a creep floor applied
    // regardless, cars nosed into an intersection they couldn't clear, caught
    // the red there, and sat across the path of the traffic that then had a
    // green. Chains of three and four vehicles stayed put for 85 seconds and
    // longer, which is exactly what Mike described.
    const committed = lane.stopLine === undefined || noseGap(lane, v) <= 0
    const toStopLine = noseGap(lane, v)

    // WHICH WAY IT IS ACTUALLY GOING, decided on the approach rather than at
    // the line.
    //
    // This is the single biggest cause of what Mike reported as cars that
    // "stutter or have irregular movement": 43% of all visible speed swings
    // bottomed out on the rule below. The onward lane used to be chosen at the
    // moment of crossing, so twenty-six units earlier - which is where that
    // rule runs - nothing knew which way the car was going, and it therefore
    // braked for a vehicle sitting in the entrance of ANY branch out of the
    // junction, including the three it was not going to take. The instant that
    // stranger moved, the constraint vanished and the car surged.
    //
    // A driver picks their exit on the approach. So does this now, and the
    // choice is remembered - `onwardFrom` guards that it is made exactly ONCE
    // per lane, which matters for more than tidiness: orderedNext() draws one
    // v.rand() per option, and calling it twice for the same junction would
    // shift every subsequent route in the city.
    if (toEnd < TRAFFIC_STOP_SIGHT && lane.next.length) {
      if (v.onwardFrom !== v.lane) {
        v.bypassedExit = null
        v.onward = orderedNext(lanes, lane, v, incident, shutLanes)
        v.onwardFrom = v.lane
      }
    } else if (v.onwardFrom !== v.lane) {
      v.onward = null
    }

    // Only the branch it has chosen. Falling back to every branch when it has
    // not chosen yet keeps the old behaviour for the one frame that can happen
    // in, rather than briefly seeing nothing at all.
    // A route picked on approach can lead into a stationary queue. Waiting
    // for the crossing step to try another exit is too late: the full exit
    // may be the very reason this car never reaches that step.
    if (toEnd < TRAFFIC_STOP_SIGHT && v.onward?.length > 1 &&
        (v.stopped > 6 || v.hornFor > 0) && !heldAtRed.has(v)) {
      const exitIsOpen = index => {
        if (shutLanes.has(index) && !laneHolds(lanes[index], v)) return false
        const first = byLane.get(index)?.[0]
        return !first || (first.at > (v.length + first.length) / 2 + TRAFFIC_HEADWAY &&
          !queueBlocksExit(lane, v, first))
      }
      if (!exitIsOpen(v.onward[0])) {
        const free = v.onward.findIndex(exitIsOpen)
        if (free > 0) {
          v.bypassedExit = v.onward[0]
          v.onward.unshift(...v.onward.splice(free, 1))
        }
      }
    }
    const watching = (v.onward && v.onward.length) ? [v.onward[0]] : lane.next

    if (toEnd < TRAFFIC_STOP_SIGHT) {
      for (const nextIndex of watching) {
        for (const other of byLane.get(nextIndex) || []) {
          // A stationary queue can leave the entrance open but still leave
          // the rear of a long vehicle across the path of crossing traffic.
          if (!committed && queueBlocksExit(lane, v, other)) {
            const gap = toStopLine - 0.4
            hold(gap < 0.5 ? 0 : stopSpeed(gap, v), 'queue ahead')
            if (v.why === 'queue ahead') v.waitingOn = other
          }
          const entrance = (other.length + v.length) / 2 + 2
          if (other.at > entrance) continue

          const room = gapSpeed(toEnd + other.at - (other.length + v.length) / 2, v)
          hold(committed ? Math.max(TRAFFIC_CREEP, room)
                         : Math.min(room, stopSpeed(toStopLine - 0.4, v)),
               'queue ahead')
          if (v.why === 'queue ahead') v.waitingOn = other
        }
      }
    }

    // A U-TURN IS A MANOEUVRE, NOT A CORNER.
    //
    // At the end of a cul-de-sac the only way on is back the way you came, and
    // taken at cruising speed that draws as a car pivoting on the spot - which
    // is the other half of what "sudden U Turns" looked like. Slowed to a
    // walking pace for the last few units, it draws as a car turning round,
    // which is what it is. stopSpeed rather than a flat limit so it eases down
    // rather than dropping to it.
    if (lane.deadEnd) hold(Math.max(UTURN_SPEED, stopSpeed(toEnd, v)), 'turning round')

    // Lights. Amber counts as red for anything not already committed - a
    // vehicle inside the stopping distance carries on, which is what a
    // driver does.
    if (heldAtRed.has(v)) {
      // Stop line: clear of the junction patch, which is where a car waits.
      // stopSpeed, not gapSpeed - a car should come to rest AT the line, not
      // a headway short of it, or the queue reaches back round the block.
      // Snapped to a full stop once it's within a few centimetres, rather
      // than left to approach the line asymptotically. sqrt(2 a d) is still
      // over a unit a second when d is a hundredth of a unit, so a car
      // settling onto the line kept nudging across it - which reads as
      // jumping the light, and measured as 198 violations in five minutes
      // that were really one car twitching.
      // Aimed a little short of the line and snapped once it's close, so the
      // car comes to rest just behind it. Aiming AT the line meant every car
      // rolled a few centimetres over: sqrt(2 a d) is still 2 units a second
      // when d is a hundredth of a unit, and the step is taken before the
      // next speed is worked out.
      const gap = noseGap(lane, v) - 0.4
      hold(gap < 0.5 ? 0 : stopSpeed(gap, v), 'red light')
    }

    // THE SHORT-LANE RULE: do not pull into a stretch you cannot stand on if
    // the light at the far end of it is against you.
    //
    // This is "don't block the box" moved one junction back. The existing box
    // rule looks at the VEHICLES sitting in the entrance ahead; this looks at
    // the road itself, because a short lane blocks the box whether or not
    // anybody else is on it - the vehicle's own tail is what does the
    // blocking. A bus stopping on a twelve-unit lane leaves five and a half
    // units of itself lying across the crossroads it has just come out of, and
    // everything with a green through THAT junction waits for a light it
    // cannot see.
    //
    // Every onward option is asked, not just the favourite. A driver at a
    // junction with one short arm shut and another open takes the open one, so
    // holding for the shut arm would be waiting for a road it is not going to
    // use. orderedNext() applies the matching penalty, so the choice and this
    // hold cannot disagree. Only when there is nowhere it could go does it
    // wait, and it waits at its own stop line where it is out of the way.
    if (toStopLine > 0 && toEnd < TRAFFIC_STOP_SIGHT && lane.next.length) {
      const somewhereToGo = lane.next.some(index =>
        laneHolds(lanes[index], v) || !shutLanes.has(index))
      if (!somewhereToGo) hold(stopSpeed(toStopLine - 0.4, v), 'short lane ahead')
    }

    // Somebody else already in the junction ahead
    if (lane.toNode !== null && toEnd < JUNCTION_GUARD) {
      const claim = busyNodes.get(lane.toNode)
      // A hard stop, not a creep. This rule has a single unambiguous owner
      // per junction, so there is no symmetry to break and nothing to
      // deadlock: whoever holds the junction goes, everyone else waits. A
      // creep floor here let a second vehicle nose in anyway and jam against
      // the first, and the collision veto then held both of them there.
      if (claim && claim.v !== v) {
        hold(committed ? gapSpeed(toEnd - 4, v)
                       : Math.min(gapSpeed(toEnd - 4, v),
                                  stopSpeed(toStopLine - 0.4, v)),
             'junction busy')
      }
    }

    // And then the catch-all: anything at all in front of me, whatever lane
    // it happens to be on.
    //
    // Lane-following alone isn't enough, and the reason is in the road layout
    // rather than the traffic. A street is allowed to run alongside the ring
    // for up to 26 units, so two lanes can genuinely overlap in space while
    // being unrelated in the graph - and cars on them drove through each
    // other. Crossing traffic at an unsignalled junction is the same problem.
    //
    // Whoever is behind gives way. Only when BOTH have the other in front -
    // which happens for a few units either side of a crossing point, and is
    // a genuine imminent collision - is the tie broken by vehicle number, so
    // the lower-numbered one goes. That matters: an earlier version broke
    // every conflict by number, which meant a car with a low number would
    // cheerfully drive into the back of a stationary fire engine with a high
    // one.
    const myIndex = indexOf.get(v)

    for (let i = 0; i < snapshot.length; i++) {
      const other = snapshot[i]
      if (other.v === v || other.v.lane === v.lane) continue
      // A stationary car on the rejected exit cannot claim the turn we
      // chose instead. The footprint check below still protects both cars.
      if (v.onwardFrom === v.lane && other.v.lane === v.bypassedExit && other.stopped) continue

      const gap = forwardGap(mineAt, other, v)
      if (gap === null) continue

      const mutual = forwardGap(other, mineAt, other.v) !== null
      if (mutual && myIndex < i) continue

      // A vehicle that has been standing still for a long time stops giving
      // way. The two-dimensional veto below still prevents it hitting
      // anything, so the worst this can do is make it nose forward - and it
      // means no rule added here can ever leave something stuck for good.
      if (v.stopped > TRAFFIC_PATIENCE || v.hornFor > 0) continue

      // NOBODY GIVES WAY TO A RED LIGHT.
      //
      // This is the single biggest jam on the map, and it is the one the
      // honest `why` below made visible. Measured at the hub bridge - lane
      // 159, the longest lane there is - the vehicle at its stop line was
      // STOPPED for 90% of its own green, and in 775 of 883 samples it was
      // giving way: 668 of them to a vehicle standing at the RED LIGHT on a
      // crossing arm of the same junction.
      //
      // That vehicle was never going to move. It had a red. So the bridge
      // yielded for the whole of its green to something that could only move
      // once the bridge's own light had gone back to red - and the bridge let
      // 18 vehicles out in ten minutes while comparable lanes managed 65 to
      // 133. It was not congested; it was 30% full. It was simply polite.
      //
      // A signal has already allocated right of way at this junction, so
      // giving way to a vehicle it is holding counts the same priority twice.
      // Nothing is risked by ignoring it: the two-dimensional veto below
      // still refuses any move that would put the two of them in the same
      // place, which is the mechanism that is actually meant to stop a
      // collision. Give way is about courtesy at an UNSIGNALLED crossing.
      //
      // `onRedLine`, not `heldAtRed`: the vehicle ON the stop line, not every
      // vehicle queued behind it. See where that set is built for the four
      // variants that were measured and why this is the one.
      if (onRedLine.has(other.v)) continue

      // THROUGH hold(), NOT `Math.min(limit, ...)`.
      //
      // This was the one rule in stepTraffic that could stop a vehicle dead
      // without writing down why, and it was the biggest jam on the map. A
      // car held here reported `cruise` - "nothing is limiting me" - while
      // standing still, which had two consequences, both of them bad:
      //
      //   - `lawfulWait()` reads `why` and `waitingOn`. Giving way is as
      //     lawful as a red light, but it looked like neither, so the queue
      //     behind a give-way built up `blockedFor` and the patience valve
      //     teleported cars out of a queue that was about to move anyway.
      //   - `waitingOn` was never set, so the waiting graph ENDED at the
      //     vehicle actually causing the hold-up. Every diagnostic walked the
      //     chain, stopped at a car claiming to be cruising, and reported it
      //     as the blocker. Three plausible culprits were measured and
      //     cleared before this one was even visible.
      //
      // `hold` applies exactly the same minimum - it only lowers the limit -
      // so the speed of every vehicle is unchanged. What changes is that the
      // simulation can now see its own biggest cause of stopping.
      hold(gapSpeed(gap, v), 'giving way')
      if (v.why === 'giving way') v.waitingOn = other.v
    }

    // The player
    if (player) {
      const ahead = aheadDistance(lane, v, player)
      if (ahead !== null) hold(gapSpeed(ahead - v.length / 2 - 2.5, v), 'player')
    }

    // A bus stop it hasn't called at.
    //
    // This uses stopSpeed, not gapSpeed. gapSpeed leaves a headway - it's
    // for following another vehicle - so a bus braked to a halt seven units
    // short of every stop and never reached one, which meant it never
    // triggered the dwell and never opened its doors.
    if (v.kind === 'bus') {
      for (const stop of lane.stops) {
        if (stop.index === v.nextStop) continue
        const gap = stop.at - v.at
        if (gap < -1 || gap > TRAFFIC_STOP_SIGHT) continue
        hold(stopSpeed(gap, v), 'bus stop')
        if (gap < 1.2) {
          v.dwell = BUS_DWELL
          v.nextStop = stop.index
          v.at = stop.at
          v.speed = 0
        }
      }
    }

    // Accelerate or brake towards the limit
    const target = Math.max(0, limit)
    if (target > v.speed) v.speed = Math.min(target, v.speed + TRAFFIC_ACCEL * delta)
    else v.speed = Math.max(target, v.speed - TRAFFIC_BRAKE * delta)

    // The last word: would this step put the vehicle inside another one?
    //
    // Everything above works in one dimension - distance along a lane - and
    // that is blind at the moment a vehicle changes lane, because it arrives
    // somewhere its old lane knew nothing about. A car turning out of a
    // junction landed on top of a stationary fire engine standing on a spur
    // that happens to overlap the ring. So the move is checked in two
    // dimensions before it is allowed.
    //
    // Where the step crosses a junction, EVERY onward lane is tried, in
    // preference order. Checking only the favourite froze eleven vehicles of
    // thirty-one: one exit was occupied, the vehicle vetoed its own move for
    // ever, and a queue built up behind it.
    let onward = null

    // The indicator runs down here; it is set at the crossing below.
    if (v.signalFor > 0) {
      v.signalFor -= delta
      if (v.signalFor <= 0) { v.signalFor = 0; v.signal = 0 }
    }

    if (v.speed > 0) {
      const step = v.speed * delta
      const crossing = v.at + step >= lane.length && lane.next.length > 0
      // The choice made on the approach, reused. Only asked afresh if the
      // vehicle somehow arrived without one - a lane shorter than
      // TRAFFIC_STOP_SIGHT that it entered already past the sight line.
      const options = crossing
        ? ((v.onwardFrom === v.lane && v.onward)
            ? v.onward
            : orderedNext(lanes, lane, v, incident, shutLanes))
        : [null]

      // Straight ahead first, then a step to one side, then further out.
      //
      // A vehicle that cannot move forward tries to go ROUND. Without this,
      // two that jammed nose to nose both vetoed every move for ever and
      // everything behind them backed up. Pulling out is what a driver does
      // when the way ahead is blocked, and because every candidate still goes
      // through the collision veto, going round can never cause a crash.
      // Middle of the lane first, then out towards the KERB - never towards
      // the oncoming lane.
      //
      // Swerving either way let a car drift into the oncoming side and stop
      // there, where it blocked the traffic coming the other way AND was
      // blocked by it. Nine vehicles ended up in one such knot for 232 of the
      // 300 seconds. Positive sidestep is kerbward, the same direction the
      // lane is already offset, so a swerve can only ever use the shoulder.
      let swerves = (v.blockedFor || 0) > SWERVE_AFTER || v.hornFor > 0
        ? [0, v.sidestep || 0, 0.9, 1.6, 2.2]
        : [v.sidestep || 0, 0]

      // At an incident the shoulder is offered straight away rather than after
      // SWERVE_AFTER, and the oncoming side after that - see INCIDENT_RADIUS.
      // The crossing candidates go LAST and only with a gap, so the ordinary
      // ways past are always tried first and the other side is a last resort
      // rather than a habit.
      const mine = snapshot[indexOf.get(v)]
      const atIncident = !!incident && mine &&
        Math.hypot(mine.x - incident.x, mine.z - incident.z) <
          INCIDENT_RADIUS + v.length
      let mayCross = false

      if (atIncident) {
        // BOTH ways, and this was wrong the first time in a way the numbers
        // caught: the list offered only kerbward steps, and the crash sits ON
        // the kerb side - so every candidate made things worse, the avoiding
        // pass could never succeed, and six vehicles were driving through the
        // wreck at any moment with nobody ever crossing the line. That read as
        // the crossing rule being broken when it was simply never reached.
        //
        // The inward steps here are inside the ordinary 0.28 clamp: they move
        // WITHIN the lane, not onto the other side of the road. Only the two
        // after them cross, and only with a gap.
        swerves = [v.sidestep || 0, 0, -0.7, -1.2]
        // The gap in the oncoming traffic is still checked, because the
        // clamp below allows a wider inward step once there is one - but the
        // candidates stay inside the carriageway either way. Offering the
        // other side of the road outright measured 92 vehicle-on-vehicle
        // overlaps against none on a clear run: cars pulled out level with
        // each other and there was nowhere for either to go.
        mayCross = oncomingClear(mine, snapshot)
      }

      // THE WRECK IS A PREFERENCE, NOT A WALL. This is the whole shape of the
      // solution and it took three attempts to get here, so the failures are
      // worth keeping.
      //
      // As a hard veto it was correct and unusable. Cars standing where the
      // crash appeared were welded in place - 17,256 vehicle-frames inside a
      // crashed car. Exempting anything already inside fixed that and was too
      // generous: everything that stopped just short GRAZED it, counted as
      // inside, and drove straight on through. Letting the exempt ones move
      // only outwards fixed THAT and produced the same result by a longer
      // route, because "outwards" is satisfied by carrying on and coming out
      // the far side.
      //
      // Every one of those is the same mistake: an absolute rule about a thing
      // sitting in the road, in a simulation whose central discipline is that
      // only three things may stop a vehicle dead. So the wreck stops being one
      // of them. A vehicle at an incident tries first to find a way past that
      // MISSES the wreck - which, with the crash shunted to one side of the
      // road, it usually can - and if it genuinely cannot, it goes anyway.
      //
      // The cost is that a car occasionally clips the wreck. The alternative is
      // a city that stops, which is what Mike reported and what this is for.
      let allowed = false

      // Two passes: avoiding the wreck, then ignoring it. Ordered, not
      // combined, so "go round it" is always tried before "go through it".
      const passes = (obstacles && atIncident) ? [obstacles, null] : [null]

      for (const solid of passes) {
      for (const option of options) {
        for (const sidestep of swerves) {
          // Stay on the tarmac. Further off the lane than this and a car
          // climbs the pavement to get past - except across the line at an
          // incident, which is the whole point and is why it needed a gap.
          const limit = (mayCross && sidestep < 0)
            ? lane.width * INCIDENT_CROSS
            : lane.width * 0.28
          if (Math.abs(sidestep) > limit) continue

          const where = whereAfter(lanes, lane, v, step, option, sidestep)
          if (blocked(where, v, snapshot, solid)) continue

          onward = option
          v.sidestep = sidestep
          allowed = true
          break
        }
        if (allowed) break
      }
        if (allowed) break
      }

      if (!allowed) { v.speed = 0; v.why = 'blocked' }
      v.blockedFor = allowed ? 0 : (v.blockedFor || 0) + delta
    } else {
      v.blockedFor = (v.blockedFor || 0) + delta
    }

    // Waiting your turn is not being stuck. A queue at a long red built up
    // twenty-five seconds of "blocked" and the valve teleported the car at the
    // back of it - including service vehicles two seconds from their own
    // station door, which is why one ambulance in three never got home.
    if (lawfulWait(v)) v.blockedFor = 0

    // Been stuck far too long: leave, and come back somewhere clear.
    if (v.blockedFor > RESPAWN_AFTER || v.stopped > STUCK_LIMIT) {
      // Almost home already: turn in from where it is stood rather than be
      // sent across the map to find its way back, which is what stretched one
      // trip home to eight minutes. It is a short shuffle forward on the
      // apron, not a jump - hence the limit on how far short it can be.
      if (v.home && v.patrol <= 0 && v.lane === v.home.station.lane) {
        const gap = v.home.station.at - v.at
        if (gap > -2 && gap < 25) {
          v.parking = { phase: 'in', progress: 0 }
          v.blockedFor = 0
          v.stopped = 0
          v.speed = 0
          continue
        }
      }

      const stoodAt = pointAlong(lane, v.at)
      if (relocate(network, v, snapshot, byLane, incident, obstacles,
                   player, stoodAt)) {
        v.blockedFor = 0
        v.stopped = 0
        v.sidestep = 0
        v.speed = 0
        v.why = 'relocated'
        v.relocations = (v.relocations || 0) + 1
        continue
      }

      // Nowhere clear to go right now. Back off and ask again in a couple of
      // seconds: retrying every frame means scanning every lane against every
      // vehicle thirty times a second, which took the simulation from seconds
      // to minutes.
      v.blockedFor = Math.min(v.blockedFor, RESPAWN_AFTER - 5)
      v.stopped = Math.min(v.stopped, STUCK_LIMIT - 5)
    }

    // Always drifting back to the middle, blocked or not. Only recovering
    // while unblocked meant a car that swerved and then stopped kept its
    // offset for ever, which is how it came to camp on the wrong side.
    if (v.sidestep) {
      const back = SIDESTEP_RECOVER * delta
      v.sidestep = Math.abs(v.sidestep) <= back
        ? 0
        : v.sidestep - Math.sign(v.sidestep) * back
    }

    v.at += v.speed * delta

    // Onto the next lane
    if (v.at >= lane.length) {
      const over = v.at - lane.length
      if (onward === null) {
        v.at = lane.length
        v.speed = 0
      } else {
        // The indicator, set from the turn the vehicle is ACTUALLY taking.
        //
        // It would be better to signal before the junction, and that was
        // built first: the onward lane was chosen a couple of seconds early
        // and remembered, so the same function made the same choice with the
        // same randomness, only sooner. It read correctly and it cost
        // nothing - except that moving the `v.rand()` draws re-shuffled every
        // vehicle's route, and one car in the re-shuffled 94-vehicle run
        // crossed a red light. Measured over four durations the old code
        // never did and the new one did twice. A red light is one of only
        // three things allowed to stop a vehicle here, so an indicator is not
        // worth paying for with one.
        //
        // Signalling from the committed turn instead costs the simulation
        // exactly nothing - the traffic numbers are bit-identical to before
        // this existed - and looks almost the same, because the heading eases
        // round at 2.6 rad/s and the car is still visibly turning for most of
        // the time the lamp is lit.
        const turn = turnDirection(
          pointAlong(lane, lane.length).heading,
          pointAlong(lanes[onward], 0).heading)
        if (turn) { v.signal = turn; v.signalFor = SIGNAL_HOLD }

        v.lane = onward
        v.at = Math.min(over, lanes[onward].length)
        v.nextStop = -1
      }
    }

  }

  // Everything above decided where to go from where everyone was at the START
  // of the step, which is what keeps the traffic flowing - judged against
  // positions that have already advanced, vehicles are far more timid and the
  // whole city slows to a crawl. The cost is that two of them can move into
  // the same empty space, because it was empty when they both looked.
  //
  // So it's resolved afterwards instead: any pair that ended up overlapping,
  // the later-numbered one goes back where it was. Cheap, keeps the optimism,
  // and makes an overlap impossible rather than unlikely.
  resolveOverlaps(network, vehicles, was)

  // AND THE PLAYER IS JUST ANOTHER BOX IN IT.
  //
  // Last, because it works on where everything ACTUALLY ended up. Running it
  // before resolveOverlaps meant a car knocked clear of the player was
  // promptly rewound into it as an "overlap", and the two of them chattered.
  bumpPlayer(network, vehicles, player, delta)

  return vehicles
}

/**
 * The player hitting the traffic, and the traffic hitting the player.
 *
 * Mike: "whenever a car hits me, I sometimes go flying or at least my vehicle
 * is budged out of the way. Can we make this go both ways so that any car
 * hitting another car will make both cars react?"
 *
 * `player` is optional and has been `{ x, z }` for most of this project's
 * life - the traffic only ever needed a point to queue behind. For an impact
 * it also wants `heading`, `speed`, and `kind`, and it stays back-compatible:
 * with no heading there is no box, and this does nothing at all. That matters
 * because half the tests in this repo pass a bare `{ x, z }`.
 *
 * The player's half of the exchange is written back onto the same object as
 * `player.impact`, rather than returned, because `stepTraffic()` returns the
 * vehicle list and a hundred call sites read it. World.js builds this object
 * fresh every frame, so there is nothing to go stale.
 */
function bumpPlayer(network, vehicles, player, delta) {
  if (!player || typeof player.heading !== 'number') return

  const kind = player.kind || 'sedan'
  const pfx = Math.sin(player.heading)
  const pfz = Math.cos(player.heading)
  const pmass = massOf(kind)
  const pspeed = player.speed || 0

  const pbox = {
    x: player.x, z: player.z,
    fx: pfx, fz: pfz,
    halfLength: (player.length || TRAFFIC_LENGTHS[kind] || 4.4) / 2,
    halfWidth: (player.wide || TRAFFIC_WIDTHS[kind] || 1.9) / 2
  }

  // Only the ones near enough to be worth the separating-axis test. A circle
  // is the right broad phase here and the wrong one everywhere else in this
  // file: it is being used to SKIP work, not to decide a collision, so being
  // generous costs nothing but a few wasted tests.
  const reach = pbox.halfLength + 8

  for (const v of vehicles) {
    if (v.parking) continue

    const at = trafficPosition(network, v)
    if (Math.abs(at.x - player.x) > reach || Math.abs(at.z - player.z) > reach) {
      v.touchingPlayer = false
      continue
    }

    const hit = contactBetween(pbox, vehicleBox(at, v))
    if (!hit) { v.touchingPlayer = false; continue }

    const vfx = Math.sin(at.heading)
    const vfz = Math.cos(at.heading)

    const a = { mass: pmass, vx: pfx * pspeed, vz: pfz * pspeed }
    const b = { mass: massOf(v.kind), vx: vfx * v.speed, vz: vfz * v.speed }

    const response = impactResponse(a, b, hit.nx, hit.nz)
    const closing = response.closing

    // A HIT AND A LEAN ARE DIFFERENT THINGS, and treating them the same is
    // what makes contact buzz. Above IMPACT_SPEED this is a collision and
    // gets the momentum exchange once, on the frame it starts. Below it - or
    // for as long as the two stay touching afterwards - they simply ease
    // apart, which is a rate rather than an impulse and so cannot resonate.
    const fresh = !v.touchingPlayer
    v.touchingPlayer = true

    // Where along the vehicle it was hit, so a clip on the nose slews it round
    // and a hit square on the flank does not.
    const arm = (player.x - at.x) * vfx + (player.z - at.z) * vfz

    if (fresh && closing > IMPACT_SPEED) {
      // A BANG. The full exchange, once, on the frame contact starts.
      v.knock = addKnock(v.knock, response.b.dvx, response.b.dvz, arm)
      v.speed = stunnedSpeed(
        speedAfterImpact(v.speed, response.b.dvx, response.b.dvz, vfx, vfz),
        response.b.dvx, response.b.dvz)

      // The player's half. Applied in World.js, because the player is a real
      // dynamic body and setting its velocity from in here would mean this
      // module knowing about Rapier.
      player.impact = {
        dvx: response.a.dvx,
        dvz: response.a.dvz,
        // What it hit, so the caller can make a noise about it.
        kind: v.kind,
        closing
      }

      // Being hit is a reason to stop, and it is not one of the three that
      // `blockedFor` counts - so a car knocked into the kerb by the player
      // must not start its stuck timer over it.
      v.blockedFor = 0
    } else if (closing > 0) {
      // A PUSH. Still closing, so momentum keeps crossing - at a rate rather
      // than as a second impulse. This is what makes a car shiftable: without
      // it you get one hop and then a vehicle that holds its ground however
      // hard you lean on it, which is the most obvious possible way to notice
      // the physics only work one way.
      const share = PUSH_RATE * delta
      v.knock = addKnock(
        v.knock, response.b.dvx * share, response.b.dvz * share, arm * 0.5)
      v.speed = speedAfterImpact(
        v.speed, response.b.dvx * share, response.b.dvz * share, vfx, vfz)
      v.blockedFor = 0

      // The player feels the push too, or a car being shoved would be a car
      // that costs nothing to shove.
      player.impact = {
        dvx: response.a.dvx * share,
        dvz: response.a.dvz * share,
        kind: v.kind,
        closing,
        // So the caller does not sound a crash thirty times a second while
        // the two are merely rubbing along each other.
        sustained: true
      }
    } else {
      // Touching but no longer closing: just ease them apart.
      const push = separation(hit.depth, massOf(v.kind), pmass) * delta
      v.knock = addKnock(v.knock, hit.nx * push * 8, hit.nz * push * 8, 0)
    }
  }
}

/** Put back anything that ended the step inside something else. */
function resolveOverlaps(network, vehicles, was) {
  const rewind = (i) => {
    vehicles[i].lane = was[i].lane
    vehicles[i].at = was[i].at
    vehicles[i].sidestep = was[i].sidestep
    vehicles[i].knock = was[i].knock ? { ...was[i].knock } : null
    vehicles[i].speed = 0
    vehicles[i].why = 'blocked'
  }

  // Three passes. The first sends the later vehicle of each pair back where it
  // was; the last resort sends BOTH back and straightens them up.
  //
  // One pass isn't enough because everyone decided from the same start-of-step
  // picture: two vehicles can move into the same gap, and the one sent back may
  // find its old place now taken by the one that stayed. Where that happens,
  // neither move was safe and neither is kept.
  for (let pass = 0; pass < 3; pass++) {
    const boxes = vehicles.map(v => vehicleBox(trafficPosition(network, v), v))
    let clashes = 0

    for (let a = 0; a < vehicles.length; a++) {
      for (let b = a + 1; b < vehicles.length; b++) {
        if (!boxesOverlap(boxes[a], boxes[b])) continue
        clashes++

        rewind(b)
        boxes[b] = vehicleBox(trafficPosition(network, vehicles[b]), vehicles[b])
        if (!boxesOverlap(boxes[a], boxes[b])) continue

        // Where it was is occupied too, so going back there is no escape.
        // Straighten up and back off along its own lane until it is clear.
        //
        // This is the guarantee that a lock cannot become permanent. Without
        // it, one pair that interpenetrated at a junction stayed welded
        // together for the rest of the run - 7,530 frames of the 9,000 - and
        // nothing behind them moved either.
        vehicles[b].sidestep = 0

        // AND THE SHOVE GOES WITH IT, in THIS branch only.
        //
        // A knock carries a yaw, so dropping one snaps the vehicle's heading
        // in a frame - which is why `rewind()` above restores last frame's
        // knock instead of clearing it, and why clearing it there cost a bus
        // 4.2 degrees in one frame. Here the vehicle is already being
        // straightened up and shuffled along its lane, and it has got this far
        // precisely because nothing gentler worked.
        //
        // Raising the pass count from three to five was tried first and
        // changed nothing: the pair is not short of attempts, it is wedged by
        // a displacement none of the attempts can undo. tests/impacts.mjs
        // measured two overlapping pairs with the player ramming the fleet on
        // 14-wide arteries, where a sidestep alone reaches four units.
        vehicles[b].knock = null

        // AND IT SHOWS. Two AI vehicles that got this far are genuinely
        // interpenetrating - the optimistic double-booking above was already
        // dealt with by the rewind - so this is the only place in the traffic
        // model where one car has really hit another, and until now it looked
        // like nothing at all.
        //
        // Deliberately NOT applied to every pair that trips the rewind. Most
        // of those are two cars that merely aimed at the same gap and never
        // touched, and knocking them made the whole city twitch at junctions:
        // 41 knocks a second across the fleet, against 0.6 here.
        //
        // The knock also helps rather than fights the unjam below, because it
        // pushes them along the axis of least overlap - which is the direction
        // the shuffle is looking for anyway.
        const contact = contactBetween(boxes[a], boxes[b])
        if (contact) {
          const ma = massOf(vehicles[a].kind)
          const mb = massOf(vehicles[b].kind)
          const kick = Math.min(4, contact.depth * 3)
          vehicles[a].knock = addKnock(vehicles[a].knock,
            -contact.nx * kick * (mb / (ma + mb)),
            -contact.nz * kick * (mb / (ma + mb)), 0)
          vehicles[b].knock = addKnock(vehicles[b].knock,
            contact.nx * kick * (ma / (ma + mb)),
            contact.nz * kick * (ma / (ma + mb)), 0)
        }

        // Backwards first, then forwards. Backwards alone was not enough: a
        // vehicle a metre PAST a junction node sits at at≈0 on its new lane
        // and has nothing to reverse into, so it stayed welded in place for
        // the rest of the run. Where two lanes converge, one of the two
        // directions always separates them.
        let freed = false
        const lane = network.lanes[was[b].lane]

        for (let shift = 0.4; shift <= UNJAM_REVERSE && !freed; shift += 0.4) {
          for (const direction of [-1, 1]) {
            const at = was[b].at + direction * shift
            if (at < 0 || at > lane.length) continue
            vehicles[b].at = at
            boxes[b] = vehicleBox(trafficPosition(network, vehicles[b]), vehicles[b])
            if (!boxesOverlap(boxes[a], boxes[b])) { freed = true; break }
          }
        }

        if (freed) continue

        // AND NOW THE OTHER ONE, which is what the comment at the top of this
        // function has always claimed happens and what the code has never
        // actually done. Only `b` was ever touched.
        //
        // That hole is invisible almost all the time, because `b` can nearly
        // always find a clear metre. It showed up as ONE overlapping frame in
        // five minutes of seventy vehicles, and the pair was diagnostic: a
        // convertible on lane 69 at 30.58 still MOVING at 2.33 with a 0.50
        // swerve on, overlapping a pickup stopped on lane 64 - which is one of
        // lane 69's onward lanes. The pickup had already been rewound and had
        // nowhere to go; the convertible had driven into it and, having the
        // lower index, was never asked to give anything back.
        //
        // `a` moved into `b` here as surely as the other way round, so if `b`
        // cannot get clear then `a`'s move was the unsafe one and it goes back
        // too. Neither move is kept, which is exactly what the comment says.
        rewind(a)
        boxes[a] = vehicleBox(trafficPosition(network, vehicles[a]), vehicles[a])
        if (!boxesOverlap(boxes[a], boxes[b])) continue

        vehicles[a].sidestep = 0
        vehicles[a].knock = null
        const laneA = network.lanes[was[a].lane]

        for (let shift = 0.4; shift <= UNJAM_REVERSE && !freed; shift += 0.4) {
          for (const direction of [-1, 1]) {
            const at = was[a].at + direction * shift
            if (at < 0 || at > laneA.length) continue
            vehicles[a].at = at
            boxes[a] = vehicleBox(trafficPosition(network, vehicles[a]), vehicles[a])
            if (!boxesOverlap(boxes[a], boxes[b])) { freed = true; break }
          }
        }
      }
    }

    if (!clashes) break
  }
}

/**
 * The onward lanes from a junction, best first.
 *
 * A gentle preference for carrying straight on, so traffic doesn't spend its
 * whole life turning corners, plus a little randomness so it doesn't all
 * follow the same route round the island.
 */
function orderedNext(lanes, lane, v, incident = null, shut = null) {
  const dir = pointAlong(lane, lane.length).heading

  // A service vehicle whose shift is over heads for its station, choosing the
  // turn that shortens the route home. Everything else wanders.
  // A vehicle on a callout heads for the incident; one whose shift is over
  // heads for its station; everything else wanders.
  //
  // `v.mission` is the same shape as `station.toHome` - hops from every lane
  // to the target - and so goes through the same scoring branch rather than a
  // second one. That matters for more than tidiness: both branches draw
  // exactly one `v.rand()` per option, so giving a fire engine a callout
  // cannot shift anybody's random sequence. Moving a rand() draw is what
  // re-shuffled the whole city and cost a red light when the indicators were
  // first built.
  const goingHome = v.mission ||
                    (v.home && v.patrol <= 0 ? v.home.station.toHome : null)

  // And a robber runs AWAY from whoever is nearest behind it. Straight-line
  // distance rather than a hops table, because fleeing does not need a route:
  // it needs whichever way is not towards the police car, worked out afresh
  // every junction as the chase moves.
  const fleeFrom = v.robber ? v.fleeFrom : null

  const options = lane.next
    .map((index) => {
      const turn = Math.abs(angleDelta(pointAlong(lanes[index], 0).heading, dir))
      const straightish = -turn + v.rand() * 1.6
      let score
      if (fleeFrom) {
        // Judged where the option ENDS, not where it starts. Every lane out of
        // a junction starts in the same few units, so scoring the entrances
        // scores four numbers that barely differ and the choice comes out as
        // noise - which reads as a car dithering at every corner rather than
        // running.
        const out = pointAlong(lanes[index], lanes[index].length)
        score = Math.hypot(out.x - fleeFrom.x, out.z - fleeFrom.z) + v.rand() * 8
      } else if (goingHome) {
        score = -(goingHome[index] ?? 999) * 10 + v.rand()
      } else {
        score = straightish
        // A DRIVER WITH NOWHERE TO BE DOES NOT TURN INTO A CLOSE.
        //
        // See markDeadEnds(). A penalty rather than a veto, deliberately: some
        // of these are proper roads - one is 138 units long - and a city where
        // nothing ever drives down the quay spur is a city with eleven empty
        // streets in it. This makes a cul-de-sac the last choice at a junction
        // that has any other, which is enough: the U-turns that remain are the
        // ones a real driver would also be making.
        if (lanes[index].deadEnd) score -= DEAD_END_PENALTY
      }

      // Routed away from the incident - AFTER the draw, never instead of it.
      //
      // That is the whole reason this is a subtraction on the finished score
      // rather than a branch: every branch above draws exactly one v.rand(),
      // and a fourth branch, or an early return, would move somebody's draw
      // and re-shuffle every route in the city. Moving one draw is what cost
      // a red light when the indicators were first built. With no incident
      // the penalty is zero and the scores are bit-identical to a run with
      // none of this code in it.
      if (incident && lanePastIncident(lanes[index], incident)) {
        score -= INCIDENT_PENALTY
      }

      // And away from a lane it could not stand on that is showing red. Same
      // shape and the same reason: a subtraction on the finished score, never
      // a branch, so the draw above happens exactly once per option whatever
      // the road ahead is doing. With nothing shut the penalty is zero and the
      // scores are bit-identical to a run with none of this code in it.
      //
      // This is what keeps the choice and the 'short lane ahead' hold in step.
      // Without it a vehicle could hold for one shut arm, take a different one
      // at the junction, and the two halves would be arguing.
      if (shut && shut.has(index) && !laneHolds(lanes[index], v)) {
        score -= SHORT_LANE_PENALTY
      }

      return { index, score }
    })
    .sort((a, b) => b.score - a.score)
    .map((o) => o.index)

  // Long-pinned: turning round becomes an option, last. Every onward lane
  // being occupied is the one situation the give-way rules can't talk their
  // way out of, and the alternative is a vehicle parked at a junction for the
  // rest of the session.
  if (v.stopped > TRAFFIC_PATIENCE && lane.back >= 0 && !options.includes(lane.back)) {
    options.push(lane.back)
  }

  return options
}

/**
 * Put a hopelessly stuck vehicle somewhere else on the network.
 *
 * Reads as a car having driven off and another arriving. Only ever called
 * after RESPAWN_AFTER seconds of being completely unable to move.
 */
/**
 * Is this vehicle stopped for a reason that will clear itself?
 *
 * A red light will go green; a bus at a stop will pull away; a fire engine
 * turning into its garage is nearly there. Anything queued behind one of those
 * is waiting lawfully too, so the chain is followed - up to a dozen cars, and
 * with a guard against the ring of vehicles that are all waiting on each
 * other, which is exactly the knot the valve exists to break.
 */
function lawfulWait(v) {
  const seen = new Set()
  let at = v

  for (let hop = 0; hop < 12 && at; hop++) {
    if (seen.has(at)) return false          // a ring: a genuine deadlock
    seen.add(at)

    if (at.why === 'red light' || at.why === 'turning in') return true
    if (at.parking || at.dwell > 0) return true

    at = at.waitingOn
  }

  return false
}

function relocate(network, v, snapshot, byLane, incident = null,
                  obstacles = null, player = null, from = null) {
  const lanes = network.lanes

  // NOT WHILE ANYBODY IS WATCHING.
  //
  // See RELOCATE_UNSEEN. This is the whole of the fix for "vehicles that just
  // disappear into thin air": the valve is correct, it is just rude about
  // when it fires. Refusing near the player costs nothing - the caller backs
  // off a few seconds and asks again - and the vehicle is still rescued as
  // soon as the player has driven on.
  if (player && from &&
      Math.hypot(from.x - player.x, from.z - player.z) < RELOCATE_UNSEEN) {
    return false
  }

  // Where everyone is NOW, not where they were at the start of the step.
  //
  // Everything else in the simulation judges against the start-of-step
  // picture on purpose - it keeps the traffic flowing - and pays for it with
  // resolveOverlaps() afterwards. Relocation can't be paid for that way: the
  // vehicle's own "where it was" is the jam it is being rescued from, so
  // sending it back there is no escape. Cheap enough, at twenty-odd
  // relocations in five minutes.
  const live = snapshot.map(s => ({ v: s.v, ...trafficPosition(network, s.v) }))

  // ROUND THE CORNER, NOT ACROSS THE WORLD.
  //
  // Candidates are gathered nearest-first out to RELOCATE_NEARBY and only then
  // does it fall back to anywhere at all. Picking uniformly from all 175 lanes
  // moved a vehicle a median of 200 units, which is not a rescue, it is a
  // teleport - and it is what you see.
  const near = []
  const far = []
  for (let i = 0; i < lanes.length; i++) {
    const lane = lanes[i]

    // NOT ONTO A CLOSED COURSE.
    //
    // Mike: "other environment city vehicles (buses, cars, trucks, etc.)
    // should not be allowed to drive into the race track." They could not
    // DRIVE there - `noTraffic` prunes every link into those lanes and has
    // since the courses were built - but they could be PUT there. This picked
    // a lane at random out of all 175 and four of them are the racing circuit
    // and the stunt arena, so roughly one relocation in forty-four dropped a
    // saloon onto the track.
    //
    // Found by simulating five minutes and asking which island each vehicle
    // was standing on: one sedan, on the stunt island, with `relocations: 1`
    // against its name. The rescue valve was the only way in and nothing was
    // checking it.
    if (lane.noTraffic) continue
    if (lane.length < v.length * 3) continue
    if (v.kind === 'bus' && !lane.stops.length) continue

    if (from) {
      const mid = pointAlong(lane, lane.length / 2)
      const away = Math.hypot(mid.x - from.x, mid.z - from.z)
      // And not so close that it is a jump across the junction it is stuck at,
      // which reads as a car hopping forward through the queue.
      if (away < RELOCATE_UNSEEN) continue
      ;(away < RELOCATE_NEARBY ? near : far).push(i)
    } else {
      far.push(i)
    }
  }

  // Fifteen tries among the near lanes, then fifteen anywhere. Thirty in
  // total, as before, so the cost of a failed rescue has not moved.
  //
  // ESCALATING, and this half is not optional. A rescue round the corner is
  // kinder to look at and worse at working: it puts the vehicle back into the
  // same congested district, where it can get stuck again. Measured, that took
  // the rescue rate from 0.15 per vehicle per five minutes to 0.39, and left
  // one vehicle that had covered 63 units in five minutes because it was being
  // shuffled around inside the same jam.
  //
  // So a vehicle that has just been rescued and is stuck AGAIN skips the local
  // pool entirely and goes wherever there is room. The first rescue is polite;
  // the second one is a rescue.
  //
  // A FAILED rescue escalates too, and that half was missing. A vehicle whose
  // local attempt finds nowhere clear backs off five seconds and asks again -
  // and asked again with the same local-only pool it fails again, for ever.
  // Measured: the longest a vehicle stood still went from 36s on the unchanged
  // world to 80s, entirely on vehicles that were being politely offered
  // nowhere to go. Counted separately from successes, because "the rescue did
  // not work" and "there was no rescue" are different failures with the same
  // remedy.
  const escalate = (v.rescuedRecently || 0) > 0 || (v.rescueFailed || 0) > 0
  for (let tries = 0; tries < 30; tries++) {
    const pool = (!escalate && tries < 15 && near.length)
      ? near
      : (far.length ? far : near)
    if (!pool.length) break
    const index = pool[Math.floor(v.rand() * pool.length)]
    const lane = lanes[index]

    const at = v.length + v.rand() * (lane.length - v.length * 2)

    // Clear road AHEAD, not just a gap big enough to stand in. Dropped into
    // the back of a queue a vehicle stops again immediately, trips the valve
    // again thirty-five seconds later, and stands still for as long as if it
    // had never been moved at all.
    //
    // Asked BEFORE the collision test, because this reads the handful of
    // vehicles on one lane and that one reads all fifty-two.
    let queueAhead = false
    for (const other of (byLane && byLane.get(index)) || []) {
      if (other === v) continue
      const gap = other.at - at
      if (gap > -v.length && gap < RELOCATE_CLEAR_AHEAD) { queueAhead = true; break }
    }
    if (queueAhead) continue

    // Never put a rescued vehicle down at the incident. It is the one place
    // in the city guaranteed to be blocked, so dropping a car there trips the
    // valve again within the minute - and a car materialising inside the
    // wreck is the worst-looking bug this whole feature could have.
    const where = pointAlong(lane, at)
    if (incident &&
        Math.hypot(where.x - incident.x, where.z - incident.z) < INCIDENT_RADIUS) continue

    // Nor in the player's lap, wherever it came from.
    if (player &&
        Math.hypot(where.x - player.x, where.z - player.z) < RELOCATE_UNSEEN) continue

    if (blocked(where, v, live, obstacles)) continue

    v.lane = index
    v.at = at
    v.nextStop = -1
    v.onward = null
    v.onwardFrom = -1
    // Counts down again once the vehicle is demonstrably driving - see
    // the decay in stepTraffic. Two rescues in quick succession means the
    // first one did not work.
    v.rescuedRecently = 2
    v.rescueFailed = 0
    return true
  }

  v.rescueFailed = (v.rescueFailed || 0) + 1
  return false
}

/** Would a vehicle at `where` be inside any of the others? */
function blocked(where, v, snapshot, obstacles = null) {
  const box = vehicleBox(where, v)
  for (let i = 0; i < snapshot.length; i++) {
    if (snapshot[i].v === v) continue
    if (boxesOverlap(box, vehicleBox(snapshot[i], snapshot[i].v))) return true
  }
  // Things in the road that are not vehicles - at present, the crash. Kept as
  // a separate list rather than pushed into the snapshot: the snapshot is
  // indexed alongside `vehicles` in several places, and an extra entry in it
  // would quietly shift all of them.
  if (obstacles) {
    for (let i = 0; i < obstacles.length; i++) {
      if (boxesOverlap(box, vehicleBox(obstacles[i], obstacles[i]))) return true
    }
  }
  return false
}

/**
 * How fast you may go with `gap` units of road in front of you before the
 * back of something else. Leaves a headway, so vehicles queue rather than
 * touch.
 */
/**
 * How far a vehicle's NOSE is from its lane's stop line.
 *
 * `at` is the middle of the vehicle. Everything about stopping has to work in
 * terms of the front of it, or a long vehicle stops with half its length in the
 * junction - 5.5 units for a bus, which is most of the way across. Every kind
 * was poking in; the bus was simply the one you could see.
 */
function noseGap(lane, v) {
  return (lane.stopLine ?? lane.length) - v.at - v.length / 2
}

// Measure from the far edge of the junction patch to the rear bumper of
// the queue. Only a settled queue needs this extra storage reservation.
function queueBlocksExit(approach, vehicle, front) {
  if (approach.stopLine === undefined || front.parking ||
      !(front.dwell > 0 || front.stopped > 2)) return false
  const farEdge = approach.length - approach.stopLine
  return front.at - front.length / 2 < farEdge + vehicle.length + TRAFFIC_HEADWAY
}

/**
 * Can this vehicle come to rest on this lane without its tail in the junction
 * behind it?
 *
 * THE SHORT-LANE RULE lives on this one question. `stepTraffic()` has always
 * assumed a lane is somewhere you can queue, and on this map that is nearly
 * always true - four lanes in a hundred and twenty-one are too short for a
 * bus. On the denser street grid it stops being true: five lanes cannot hold a
 * bus behind their own stop line at all and fifty-one are shorter than a bus
 * plus its stopping distance, and each one is a plug. The vehicle stops with
 * its nose on the line and five and a half units of itself still lying across
 * the crossroads it came out of, and everything with a green through THAT
 * junction waits for a light it cannot see.
 *
 * `stopLine` is where the NOSE must stop, so the whole vehicle fits only if
 * the line is at least a vehicle-length along - plus a little, because a tail
 * exactly on the boundary is still in the junction patch.
 *
 * Deliberately asked of the vehicle and not of the lane: a lane that holds a
 * sedan easily may be unable to hold a fire engine, and the answer has to be
 * different for each of them. A single `lane.short` flag would be the same
 * mistake as one turning circle for a bus and a saloon.
 */
export const SHORT_LANE_CLEAR = 1.5

/**
 * How much a shut lane you could not stand on is discouraged at a junction.
 *
 * Big enough to beat the wander (which tops out near 1.6) and a couple of hops
 * of the going-home table (10 each) - the same reasoning as INCIDENT_PENALTY,
 * and finite for the same reason: if it is the only way out, it is still the
 * way out.
 */
export const SHORT_LANE_PENALTY = 42

export function laneHolds(lane, v) {
  return (lane.stopLine ?? lane.length) >= v.length + SHORT_LANE_CLEAR
}

function gapSpeed(gap, v) {
  return stopSpeed(gap - TRAFFIC_HEADWAY, v)
}

/**
 * How fast you may go if you have to be stopped in `gap` units - a stop
 * line, or a bus stop you actually want to arrive at.
 */
function stopSpeed(gap, v) {
  if (gap <= 0) return 0
  return Math.min(v.cruise, Math.sqrt(2 * TRAFFIC_BRAKE * gap))
}

/**
 * Where a vehicle would be after moving `step` further, following the same
 * lane choice it will actually make.
 *
 * Only used to look one step ahead for a collision, so it takes the first
 * onward lane rather than the one the vehicle will eventually pick - close
 * enough at a tenth of a second's travel, and it means this can't disagree
 * with the real choice in a way that matters.
 */
function whereAfter(lanes, lane, v, step, onward, sidestep = 0) {
  const at = v.at + step
  const on = (at <= lane.length || onward === null)
    ? pointAlong(lane, Math.min(at, lane.length))
    : pointAlong(lanes[onward], Math.min(at - lane.length, lanes[onward].length))

  if (!sidestep) return on

  return {
    x: on.x - Math.cos(on.heading) * sidestep,
    z: on.z + Math.sin(on.heading) * sidestep,
    heading: on.heading
  }
}

/**
 * How far in front of `me` the vehicle `other` is, or null if it isn't in
 * the way at all.
 *
 * Measured in my own frame: forward along my heading, sideways across it.
 * Anything beside me rather than in front of me is not an obstacle - which
 * is the whole point, because a car passing the other way is `width / 2`
 * away by design and must not be treated as something to brake for.
 */
function forwardGap(me, other, v) {
  const dx = other.x - me.x
  const dz = other.z - me.z

  const fx = Math.sin(me.heading)
  const fz = Math.cos(me.heading)

  const forward = dx * fx + dz * fz
  if (forward <= 0 || forward > TRAFFIC_STOP_SIGHT) return null

  const sideways = Math.abs(dx * fz - dz * fx)
  if (sideways > (v.wide + other.v.wide) / 2 + 0.5) return null

  // To the back of it, not its middle
  return forward - (v.length + other.v.length) / 2
}

/** Shortest signed difference between two headings. */
export function angleDelta(a, b) {
  let d = a - b
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/**
 * How far ahead of a vehicle a world point is, along its lane - or null if
 * it's behind, or off to one side and so not in the way.
 */
function aheadDistance(lane, v, point) {
  const along = distanceAlongPath(lane.points, point.x, point.z)
  if (along === null) return null

  const on = pointAlong(lane, along)
  const sideways = Math.hypot(on.x - point.x, on.z - point.z)
  if (sideways > lane.width * 0.6) return null

  const gap = along - v.at
  return gap > 0 && gap < TRAFFIC_STOP_SIGHT ? gap : null
}

/**
 * Drive a vehicle into its bay, wait, and drive it out again.
 *
 * Three legs, each a straight line: off the carriageway onto the apron,
 * straight back into the bay, then the reverse. Straight lines are the whole
 * point - a fire engine that swung into its garage would clip the door frame,
 * and squaring it up on the apron first means it goes through the opening
 * dead straight. It is also why no pathfinding is involved: the two points
 * come from the layout.
 */
function stepParking(v, delta) {
  const p = v.parking
  const rate = PARKING_SPEED * delta

  if (p.phase === 'in') {
    p.progress = Math.min(1, p.progress + rate / PARKING_LEG)
    v.speed = PARKING_SPEED
    if (p.progress >= 1) {
      p.phase = 'waiting'
      p.wait = STATION_DWELL * (0.6 + v.rand() * 0.8)
      v.speed = 0
    }
    return
  }

  if (p.phase === 'waiting') {
    v.speed = 0
    p.wait -= delta
    if (p.wait <= 0) p.phase = 'out'
    return
  }

  // Backing out
  p.progress = Math.max(0, p.progress - rate / PARKING_LEG)
  v.speed = PARKING_SPEED
  if (p.progress <= 0) {
    v.parking = null
    v.patrol = STATION_PATROL * (0.7 + v.rand() * 0.6)
    v.speed = 0
  }
}

/** Where a vehicle is now, and which way it's pointing. */
export function trafficPosition(network, v) {
  // In its station: on its own little path, not on the road at all
  if (v.parking) {
    const bay = v.home.bay
    const t = v.parking.progress
    return {
      x: bay.approach.x + (bay.x - bay.approach.x) * t,
      z: bay.approach.z + (bay.z - bay.approach.z) * t,
      heading: bay.heading,
      stopped: v.speed < 0.2,
      parking: true
    }
  }

  const lane = network.lanes[v.lane]
  // SMOOTHED. This is where a vehicle IS, which is motion - see pointAlong().
  const at = pointAlong(lane, v.at, false, true)

  // Including however far it has pulled out to get round something. This has
  // to live here rather than in the renderer: the collision veto asks for a
  // vehicle's position, and if that answer left the swerve out it would be
  // checking a place the vehicle isn't.
  const sidestep = v.sidestep || 0
  if (sidestep) {
    at.x -= Math.cos(at.heading) * sidestep
    at.z += Math.sin(at.heading) * sidestep
  }

  // AND HOWEVER FAR IT HAS BEEN SHOVED. See impacts.js.
  //
  // In world space, not lane space, and added last. A knock is not a decision
  // the vehicle made, so unlike the sidestep above it is not something the
  // collision veto gets to refuse - it is where the car IS after being hit,
  // and the veto's job from here is to keep everyone else out of it.
  //
  // It has to be inside this function for the same reason the sidestep is: the
  // veto asks trafficPosition() where a vehicle is, and an answer that left
  // the shove out would be checking a place the car is not.
  if (v.knock) {
    at.x += v.knock.x
    at.z += v.knock.z
    at.heading += v.knock.yaw
  }

  return { ...at, stopped: v.speed < 0.2 }
}

/**
 * A vehicle as an oriented rectangle.
 *
 * Exported because the test needs the same shape the simulation uses. Asking
 * "are their centres closer than a car length" is the wrong question - two
 * cars passing in opposite lanes are `width / 2` apart by design, and a test
 * built on centre distance reported every one of them as a crash.
 */
export function vehicleBox(pos, v) {
  return {
    x: pos.x,
    z: pos.z,
    // Along the vehicle, and across it
    fx: Math.sin(pos.heading), fz: Math.cos(pos.heading),
    halfLength: v.length / 2,
    halfWidth: v.wide / 2
  }
}

/** Do two oriented rectangles overlap? Separating axis, both ways round. */
export function boxesOverlap(a, b) {
  const oneWay = (p, q) => {
    const axes = [
      { x: p.fx, z: p.fz, half: p.halfLength },
      { x: p.fz, z: -p.fx, half: p.halfWidth }
    ]
    for (const axis of axes) {
      const centres = Math.abs((q.x - p.x) * axis.x + (q.z - p.z) * axis.z)
      const spread =
        Math.abs(q.fx * axis.x + q.fz * axis.z) * q.halfLength +
        Math.abs(q.fz * axis.x - q.fx * axis.z) * q.halfWidth
      if (centres > axis.half + spread) return false
    }
    return true
  }
  return oneWay(a, b) && oneWay(b, a)
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/**
 * Where an island's port goes, and everything about it.
 *
 * The site is chosen by sweeping the compass and scoring each direction,
 * rather than written down, for the same reason as everything else here: a
 * position in the data is wrong the moment you drag the island.
 *
 * What a port wants, in order of how much it matters:
 *
 *  - **Open water in front of it.** A quay facing the island next door has
 *    ships sailing into a beach. This is the heaviest term by far.
 *  - **Clear of the bridge landings.** The arrival at an island is the view
 *    every visitor gets, and a container crane in the middle of it isn't it.
 *  - **Clear of where the monorail crosses the coast**, so the beam doesn't
 *    pass over the cranes.
 *  - **A shore that isn't a cliff-edge sliver**, i.e. somewhere the pier
 *    root has land under it.
 *
 * Returns null for `port: false`, or for an island too small to hold one.
 */
export function getPort(island) {
  if (!island || island.port === false) return null

  const reach = islandReach(island)
  if (reach < 24) return null

  const big = reach >= PORT_BIG_REACH
  const pierLength = big ? PIER_LENGTH_BIG : PIER_LENGTH_SMALL
  const pierWidth = big ? PIER_WIDTH_BIG : PIER_WIDTH_SMALL

  // Where the bridges come ashore, as directions
  const landings = getBridgeLandings(island)

  // Where the monorail crosses this island's coast, as directions. Cheap
  // enough: the route is derived once and cached by the caller in practice.
  const route = getMonorailRoute()
  const beamDirs = []
  if (route) {
    for (const p of route.points) {
      const lx = p.x - island.x
      const lz = p.z - island.z
      // Points near the shore line, either side
      const inland = inlandDistance(island, lx, lz)
      if (Math.abs(inland) < 12) {
        const len = Math.hypot(lx, lz)
        if (len > 1) beamDirs.push({ x: lx / len, z: lz / len })
      }
    }
  }

  const STEPS = 96
  let best = null

  for (let i = 0; i < STEPS; i++) {
    const angle = (i / STEPS) * Math.PI * 2
    const dirX = Math.sin(angle)
    const dirZ = Math.cos(angle)

    const shore = shoreDistance(island, dirX, dirZ)
    if (shore < reach * 0.45) continue          // a notch, not a frontage

    // How far a ship could sail straight out from here before it ran into
    // something. Walked step by step rather than worked out from island
    // centres and radii: the first version compared the bearing against
    // each island's bounding circle and decided it would "sail past", which
    // was true of almost everything, so every bearing scored the same and
    // the term did nothing at all. Hub ended up with a quay facing the
    // 36-unit gap between two islands.
    let openWater = PORT_MAX_FETCH
    for (let d = 4; d <= PORT_MAX_FETCH; d += 12) {
      const px = island.x + dirX * (shore + d)
      const pz = island.z + dirZ * (shore + d)
      if (islandAt(px, pz)) { openWater = d; break }
    }
    // In practice this reads as a filter rather than a ranking: on a map
    // this open, every surviving bearing has the full fetch, and the choice
    // then comes down to the bridge and the beam. That's the right order of
    // priority anyway - it just means the number below is doing less work
    // than it looks.
    if (openWater < pierLength + PORT_APPROACH) continue

    // How far this bearing is from the nearest bridge and from the beam
    let landingGap = Math.PI
    for (const l of landings) {
      landingGap = Math.min(landingGap, angleBetween(dirX, dirZ, l.dirX, l.dirZ))
    }
    let beamGap = Math.PI
    for (const b of beamDirs) {
      beamGap = Math.min(beamGap, angleBetween(dirX, dirZ, b.x, b.z))
    }

    // Scored in units, so the terms are comparable rather than a pile of
    // arbitrary weights: how much sea, plus how far the bridge and the beam
    // are round the coast at this radius.
    const score = openWater * 0.5
      + Math.min(landingGap * shore, 90)
      + Math.min(beamGap * shore, 60) * 0.8

    if (!best || score > best.score) {
      best = { angle, dirX, dirZ, shore, score, openWater, landingGap, beamGap }
    }
  }

  if (!best) return null

  // Island-local geometry. The pier runs from inside the beach out to sea.
  const rootDist = best.shore - PIER_ROOT_INSET
  const headDist = best.shore + pierLength
  const midDist = (rootDist + headDist) / 2

  const local = (d) => ({ x: best.dirX * d, z: best.dirZ * d })
  const root = local(rootDist)
  const head = local(headDist)

  // Berths: alongside the pier, facing along it. A big port works both
  // sides, a jetty only the one.
  const offset = big ? BERTH_OFFSET_BIG : BERTH_OFFSET_SMALL
  const acrossX = -best.dirZ
  const acrossZ = best.dirX
  const berthAt = (side, alongFrac) => {
    const d = rootDist + (headDist - rootDist) * alongFrac
    return {
      x: island.x + best.dirX * d + acrossX * offset * side,
      z: island.z + best.dirZ * d + acrossZ * offset * side,
      // Bow pointing INLAND, along the pier - which is the direction a ship
      // is already travelling when it arrives, because it comes in from the
      // approach point straight out to sea. Pointing it the other way would
      // have every ship spin 180 degrees the instant it tied up.
      //
      // Departure still turns it round, but that happens over a couple of
      // seconds at the rate World.js limits ships to, and reads as a vessel
      // swinging off its berth.
      heading: Math.atan2(-best.dirX, -best.dirZ),
      side
    }
  }

  const berths = big
    ? [berthAt(1, 0.62), berthAt(-1, 0.62)]
    : [berthAt(1, 0.66)]

  return {
    island,
    id: island.id,
    big,
    dirX: best.dirX,
    dirZ: best.dirZ,
    rotationY: Math.atan2(best.dirX, best.dirZ),
    shore: best.shore,
    openWater: best.openWater,
    // World-space
    root: { x: island.x + root.x, z: island.z + root.z },
    head: { x: island.x + head.x, z: island.z + head.z },
    mid: { x: island.x + best.dirX * midDist, z: island.z + best.dirZ * midDist },
    length: headDist - rootDist,
    width: pierWidth,
    berths,
    // Where a ship waits before turning in, straight out from the head
    approach: {
      x: island.x + best.dirX * (headDist + PORT_APPROACH),
      z: island.z + best.dirZ * (headDist + PORT_APPROACH)
    },
    // Island-local, for the road that runs out along it
    localRoot: root,
    localHead: head
  }
}

/** How far a world-space point is from the nearest road on an island. */
function roadClearance(island, roads, worldX, worldZ) {
  return distanceToNearestRoad(roads, worldX - island.x, worldZ - island.z)
}

/** The angle between two unit vectors, in radians. */
function angleBetween(ax, az, bx, bz) {
  return Math.acos(Math.max(-1, Math.min(1, ax * bx + az * bz)))
}

/** Every port in the world. */
export function getPorts() {
  return ISLANDS.map(getPort).filter(Boolean)
}

let airportCache = null

/**
 * The airport: a platform on piers out at sea, with a runway, a taxiway, a
 * terminal and its stands.
 *
 * **Derived, like everything else.** Nothing about it is written in the map
 * file: move an island and the airport re-sites itself, the same way the
 * monorail reroutes and the ports re-aim. What it wants, in order:
 *
 *  1. **Open water all round it**, measured against each island's real
 *     coastline rather than the circle round it. That distinction has caught
 *     this project out five times now - most recently the hub getting a quay
 *     facing a 36-unit gap - so the platform's own half-diagonal is checked,
 *     not its centre.
 *  2. **Out of the bridge corridors.** A bridge crossing is the view every
 *     visitor gets on the way to an island, and a runway across it isn't it.
 *  3. **Within reach of land**, or nothing could ever connect to it.
 *
 * The runway lies TANGENTIALLY - across the line out from the middle of the
 * world rather than along it. Pointing it outward would push one threshold
 * another hundred units out to sea and into the shipping lane ring, which is
 * derived from the map extent and would then have to grow to dodge it.
 */
export function getAirport() {
  if (airportCache) return airportCache

  // How much open water is under a point: its distance beyond the nearest
  // island's actual shore, in the direction that island sees it.
  const openWater = (x, z) => {
    let worst = Infinity
    for (const island of ISLANDS) {
      const dx = x - island.x
      const dz = z - island.z
      worst = Math.min(worst, Math.hypot(dx, dz) - shoreDistance(island, dx, dz))
    }
    return worst
  }

  const offBridges = (x, z) => {
    let worst = Infinity
    for (const def of BRIDGES) {
      const from = getIsland(def.from)
      const to = getIsland(def.to)
      if (!from || !to) continue
      const vx = to.x - from.x
      const vz = to.z - from.z
      const len2 = vx * vx + vz * vz || 1
      let u = ((x - from.x) * vx + (z - from.z) * vz) / len2
      u = Math.max(0, Math.min(1, u))
      worst = Math.min(worst,
        Math.hypot(x - (from.x + vx * u), z - (from.z + vz * u)))
    }
    return worst
  }

  // A bound generous enough that it can never reject a site the exact test
  // would have accepted: the platform's own half-diagonal PLUS how far its
  // centre sits from the point being scored, because the runway is on one
  // side of the platform and the terminal on the other.
  // The site IS the platform's centre, so this is simply its half-diagonal.
  // Adding the runway-to-platform offset on top - which was right back when
  // the site meant the runway - demanded 190 units of open water against a
  // 210-unit reachability limit, and the search found nowhere in the world to
  // put an airport at all.
  const { length, width } = airportFootprint()
  const bound = Math.hypot(length / 2, width / 2)

  let best = null
  const reach = getMapExtent() + AIRPORT_MAX_SPAN
  for (let x = -reach; x <= reach; x += 10) {
    for (let z = -reach; z <= reach; z += 10) {
      // Cheap rejection first, on the centre. Everything that survives is then
      // measured properly - the fast test is allowed to be approximate only
      // because it is never the one that decides.
      const water = openWater(x, z)
      if (water < bound + AIRPORT_CLEARANCE) continue
      if (water > AIRPORT_MAX_SPAN) continue             // unreachable
      if (offBridges(x, z) < bound + 25) continue

      // Now ask the geometry where it actually ends up. The site is not the
      // platform's centre and the platform is not the circle around it -
      // scoring the centre against a formula for the size left one corner 26
      // units off CONTACT where 30 were asked for.
      const laid = layOutAirport({ x, z }, Math.atan2(x, z) + Math.PI / 2)
      let worstWater = Infinity
      let worstBridge = Infinity
      let reachesOut = 0
      for (const corner of platformCorners(laid)) {
        worstWater = Math.min(worstWater, openWater(corner.x, corner.z))
        worstBridge = Math.min(worstBridge, offBridges(corner.x, corner.z))
        reachesOut = Math.max(reachesOut, Math.hypot(corner.x, corner.z))
      }
      if (worstWater < AIRPORT_CLEARANCE || worstBridge < 25) continue

      // And it has to stay inside the shipping lane ring. The ring is a circle
      // of waypoints at the map extent plus a margin, and every leg between two
      // adjacent waypoints is safe BY CONSTRUCTION because there is nothing out
      // there - a platform sitting on it would quietly break that guarantee and
      // no test would catch it, because the sea graph never asks about
      // anything but islands. Keeping the airport inside the ring also keeps it
      // part of the world rather than a thing beyond the horizon.
      if (reachesOut > innermostShippingLane() - AIRPORT_CLEARANCE) continue

      // Deep water and clear of the crossings, without wandering off to the
      // horizon: the last term is what keeps it part of the world.
      const score = Math.min(worstWater, 140) + Math.min(worstBridge, 200) * 0.5 -
                    Math.hypot(x, z) * 0.15
      if (!best || score > best.score) {
        best = { x, z, water: worstWater, bridges: worstBridge, score }
      }
    }
  }

  if (!best) return (airportCache = null)

  // Tangential: across the line out from the middle of the world.
  airportCache = layOutAirport(best, Math.atan2(best.x, best.z) + Math.PI / 2)
  return airportCache
}

/**
 * How big the platform is, and how far its centre sits from the runway.
 *
 * One implementation, so the search and the layout cannot disagree about the
 * size of the thing being sited - which is exactly how a corner ended up in
 * the wrong place the first time.
 */
function airportFootprint() {
  const taxiAcross = AIRPORT_RUNWAY_WIDTH / 2 + 12
  const standAcross = taxiAcross + 20
  const terminalAcross = standAcross + AIRPORT_APRON_DEPTH / 2

  // THE TWO OUTERMOST THINGS ON THE PLATFORM, measured from the runway centre
  // line, which is what every other distance here is measured from.
  //
  // The width used to be a sum of the pieces plus AIRPORT_EDGE, and the sum
  // double-counted: it came out at 93 against 90 units of content, so the
  // runway's landward edge finished ONE unit from the edge of the deck and the
  // terminal's face two from the other. Every screenshot looked fine - a
  // runway fills its platform in a photograph - and no test asked, because the
  // stands were checked against the platform and the stands were nowhere near
  // the outside.
  //
  // It surfaced when the causeway needed somewhere to put a road: there was
  // nowhere on the whole platform a road could go. Same lesson as the pier
  // deck, one page later. Ask the geometry where the edge is.
  const landward = -AIRPORT_RUNWAY_WIDTH / 2
  const seaward = terminalAcross + AIRPORT_TERMINAL_DEPTH / 2

  return {
    taxiAcross,
    standAcross,
    terminalAcross,
    // Where the site sits in the same across coordinate everything else uses,
    // so the deck comes out symmetrical about the content rather than about
    // one arbitrary piece of it.
    offset: (landward + seaward) / 2,
    length: AIRPORT_RUNWAY_LENGTH + AIRPORT_EDGE * 2,
    width: (seaward - landward) + AIRPORT_EDGE * 2
  }
}

/** The four corners of the platform, in world coordinates. */
export function platformCorners(airport) {
  const p = airport.platform
  const hl = p.length / 2
  const hw = p.width / 2
  const out = []

  for (const [sl, sw] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
    out.push({
      x: p.x + airport.along.x * hl * sl + airport.across.x * hw * sw,
      z: p.z + airport.along.z * hl * sl + airport.across.z * hw * sw
    })
  }

  return out
}

/**
 * Where the open-water shipping lane runs.
 *
 * The same figure `buildSeaGraph()` uses, taken from the same two inputs, so
 * the airport cannot be sited onto a lane that has moved.
 */
export function shippingRingRadius() {
  return getMapExtent() + SEA_LANE_MARGIN
}

/**
 * How close to the middle of the world a ship on the lane ring ever gets.
 *
 * Not the ring's radius: the waypoints sit on the circle but a ship sails the
 * straight leg between two of them, and a chord dips inside the arc. With
 * SEA_LANE_NODES waypoints that is a factor of cos(pi / nodes) - nineteen
 * units on the current map, which is most of the clearance a platform sited
 * against the radius would have thought it had.
 *
 * The same shape of mistake as measuring a building against the circle round
 * it instead of its rectangle. Ask where the ship actually goes.
 */
export function innermostShippingLane() {
  return shippingRingRadius() * Math.cos(Math.PI / SEA_LANE_NODES)
}

/**
 * The pieces, once the site and the heading are settled.
 *
 * Everything is measured from the runway centre line outward, so the apron
 * cannot end up under the runway and a stand cannot end up off the platform -
 * the two mistakes this project keeps making when a position is worked out
 * from a formula instead of from the thing it has to sit beside.
 */
function layOutAirport(site, heading) {
  const ax = Math.sin(heading)          // along the runway
  const az = Math.cos(heading)

  // Across it, toward the apron - and it points OUT to sea, away from the
  // middle of the world.
  //
  // The runway is laid tangentially, so this axis runs either straight at the
  // islands or straight away from them. It used to run at them, which put the
  // terminal between the world and the runway: everything worth looking at -
  // the aircraft, the markings, the stands - was behind an eleven-metre wall
  // from every angle anyone would ever see it. Facing it the other way makes
  // the apron the thing you see and the terminal the backdrop.
  //
  // Worth stating because it is not a preference: this platform is only ever
  // viewed from one side. There is no land on the other.
  const acrossAngle = heading - Math.PI / 2
  const sx = Math.sin(acrossAngle)
  const sz = Math.cos(acrossAngle)

  // The site is the middle of the PLATFORM, not the middle of the runway.
  //
  // Everything below is still measured from the runway, because that is what
  // the distances mean - a stand is so far across from the runway, not so far
  // from the centre of a slab. So the whole layout is shifted by the offset
  // between the two, which puts the platform symmetrically about the site.
  //
  // Getting this wrong is why the search could not place the airport at all
  // once the terminal moved to the seaward side: the slab hung 33 units off
  // to one side of the point being scored, so it reached 67 units further out
  // than the search believed and every candidate failed the shipping lane.
  const at = (along, across) => ({
    x: site.x + ax * along + sx * (across - offset),
    z: site.z + az * along + sz * (across - offset)
  })

  const halfRun = AIRPORT_RUNWAY_LENGTH / 2
  const {
    taxiAcross, standAcross, terminalAcross, offset, length, width
  } = airportFootprint()

  // Stands spaced by a wingspan and a gap, centred on the apron.
  const pitch = PLANE_SPAN + 8
  const stands = []
  for (let i = 0; i < AIRPORT_STANDS; i++) {
    const along = (i - (AIRPORT_STANDS - 1) / 2) * pitch
    stands.push({
      index: i,
      ...at(along, standAcross),
      // Nose in, tail toward the taxiway: the aircraft faces the terminal.
      // Taken from the across axis rather than written out again, so it cannot
      // end up pointing the opposite way when that axis is flipped - which is
      // exactly what happened when the terminal was moved to the seaward side.
      heading: acrossAngle,
      hold: at(along, taxiAcross)
    })
  }

  return {
    ...site,
    heading,
    along: { x: ax, z: az },
    across: { x: sx, z: sz },
    runway: {
      from: at(-halfRun, 0),
      to: at(halfRun, 0),
      width: AIRPORT_RUNWAY_WIDTH,
      length: AIRPORT_RUNWAY_LENGTH
    },
    // Where a landing rolls out to, and where a departure lines up.
    threshold: [at(-halfRun, 0), at(halfRun, 0)],
    taxiway: {
      from: at(-halfRun + 14, taxiAcross),
      to: at(halfRun - 14, taxiAcross),
      width: 14
    },
    terminal: {
      ...at(0, terminalAcross),
      heading,
      length: AIRPORT_STANDS * pitch,
      depth: AIRPORT_TERMINAL_DEPTH
    },
    stands,
    platform: { x: site.x, z: site.z, heading, length, width }
  }
}

/**
 * The service road round the platform: a closed loop inset from the deck edge.
 *
 * Four corners, in the platform's own frame, so it stays a rectangle whatever
 * the site and heading turn out to be. Nothing about it is written down.
 *
 * The margin is checked rather than assumed - `tests/airport.mjs` measures the
 * loop's own kerbs against the runway, the terminal and the edge of the deck,
 * because "inset by seven" is only correct while the platform is wide enough
 * to be inset by seven, and it was not before AIRPORT_EDGE was fixed.
 */
export function getApronRoad(air = getAirport()) {
  if (!air) return null

  const hl = air.platform.length / 2 - AIRPORT_ROAD_MARGIN
  const hw = air.platform.width / 2 - AIRPORT_ROAD_MARGIN
  if (hl <= AIRPORT_ROAD_CORNER || hw <= AIRPORT_ROAD_CORNER) return null

  const world = (along, across) => ({
    x: air.x + air.along.x * along + air.across.x * across,
    z: air.z + air.along.z * along + air.across.z * across
  })

  const corners = [
    world(hl, hw), world(hl, -hw), world(-hl, -hw), world(-hl, hw)
  ]

  // ROUNDED, not mitred. A road ribbon folds through itself at a bend
  // tighter than its own half-width, and a right angle is infinitely tight -
  // the same failure that `smoothRoad` exists to prevent on the island
  // streets. Here the shape is known exactly, so the arc is drawn rather
  // than smoothed into existence.
  const r = AIRPORT_ROAD_CORNER
  const raw = []
  const arc = (cAlong, cAcross, from) => {
    for (let i = 0; i <= 6; i++) {
      const a = from + (Math.PI / 2) * (i / 6)
      raw.push(world(cAlong + Math.cos(a) * r, cAcross + Math.sin(a) * r))
    }
  }

  arc(hl - r, hw - r, 0)                     // +along/+across
  arc(-(hl - r), hw - r, Math.PI / 2)        // -along/+across
  arc(-(hl - r), -(hw - r), Math.PI)         // -along/-across
  arc(hl - r, -(hw - r), Math.PI * 1.5)      // +along/-across
  raw.push(raw[0])                           // a closed path repeats its start

  // Evenly spaced, including along the four straights - which the arcs alone
  // leave as single 200-unit segments. That matters twice over: the ribbon
  // builder wants even spacing to round its corners, and the network measures
  // "how far along" by walking the points, so a landing on a bare straight
  // would be found at the end of it rather than where it is.
  return {
    points: resamplePath(raw, ROAD_POINT_SPACING),
    corners,
    width: AIRPORT_ROAD_WIDTH,
    closed: true,
    halfLength: hl,
    halfWidth: hw
  }
}

/**
 * The same loop, but starting at a given point.
 *
 * getLaneNetwork() cuts a closed segment at each junction on it and runs its
 * last piece to the END OF THE POLYLINE - so the stretch between a loop's
 * first point and its first junction belongs to no lane at all. On an island
 * ring that is a few units nobody notices. Here it was the entire loop: the
 * causeway lands on the straight that closes the rectangle, so the one cut
 * came out at 552.2 of 552.2 and the airport got zero lanes while every test
 * still passed, because "there are lanes" was true of the rest of the map.
 *
 * Starting the polyline AT the junction makes that lost stretch zero long.
 */
function loopFrom(points, target) {
  const ring = points.slice(0, -1)
  if (!target || ring.length < 3) return [...ring, ring[0]]

  // The closest point ON the loop, not the closest vertex: a vertex can be
  // half a spacing away and that is the error we are here to remove.
  let bestIndex = 0
  let bestPoint = ring[0]
  let bestDist = Infinity

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const dx = b.x - a.x
    const dz = b.z - a.z
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-9) continue
    let t = ((target.x - a.x) * dx + (target.z - a.z) * dz) / lenSq
    t = Math.max(0, Math.min(1, t))
    const p = { x: a.x + dx * t, z: a.z + dz * t }
    const d = Math.hypot(target.x - p.x, target.z - p.z)
    if (d < bestDist) { bestDist = d; bestIndex = (i + 1) % ring.length; bestPoint = p }
  }

  const out = [bestPoint,
               ...ring.slice(bestIndex),
               ...ring.slice(0, bestIndex)]
  out.push({ ...bestPoint })
  return out
}

/**
 * Does a proposed crossing stay off this island's pier?
 *
 * Measured along the whole crossing against the whole pier, not between the
 * two roots and not between the two bearings: a five-degree difference is
 * nothing at the beach and thirty units at the pier head, and a bearing tells
 * you neither. Ask the geometry how close the two things get.
 */
function clearOfPort(island, from, to) {
  const port = getPort(island)
  if (!port) return true

  const need = (port.width + AIRPORT_ROAD_WIDTH) / 2 + CAUSEWAY_PORT_CLEAR
  const pier = [port.root, port.head]
  const span = Math.hypot(to.x - from.x, to.z - from.z)
  const steps = Math.max(2, Math.ceil(span / 4))

  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const x = from.x + (to.x - from.x) * t
    const z = from.z + (to.z - from.z) * t
    if (distanceToPath(pier, x, z) < need) return false
  }

  return true
}

// `undefined` means "not worked out yet"; null is a real answer meaning there
// is nowhere to put one, and caching that matters as much as caching a hit.
let causewayCache

/**
 * The causeway: the road link that makes the airport somewhere you can drive.
 *
 * Derived, like the airport itself. It runs from whichever island's shore is
 * nearest a straight of the perimeter loop, out across the water, and lands on
 * that loop - so arriving at the airport puts you on the road that passes the
 * terminal's front door without ever crossing the runway.
 *
 * Two things are deliberately NOT done here:
 *
 *  - It does not aim at the terminal. Every route from the landward side to
 *    the terminal crosses the runway; the loop is what solves that, and the
 *    causeway's only job is to reach the loop.
 *  - It does not land on a corner. A road that meets a bend has no junction in
 *    it, so the landing point is pushed CAUSEWAY_CORNER_CLEAR along the
 *    straight and the crossing is allowed to be a few units longer.
 *
 * Returns null if there is no airport, or if no island is within reach of one
 * - the same answer the search gives when it cannot site a platform at all,
 * and for the same reason: a link nothing can reach is worse than no link.
 */
export function getAirportCauseway() {
  if (causewayCache !== undefined) return causewayCache

  const air = getAirport()
  const loop = getApronRoad(air)
  if (!air || !loop) return (causewayCache = null)

  // The loop's four straights, as segments in world space. Taken from the
  // rectangle rather than from the sampled path: a landing point has to sit on
  // a straight, and every point of the sampled path is on one of the arcs as
  // easily as on a side.
  const edges = []
  for (let i = 0; i < loop.corners.length; i++) {
    edges.push({ a: loop.corners[i], b: loop.corners[(i + 1) % loop.corners.length] })
  }

  let best = null

  for (const island of ISLANDS) {
    for (const edge of edges) {
      const vx = edge.b.x - edge.a.x
      const vz = edge.b.z - edge.a.z
      const span = Math.hypot(vx, vz)
      if (span < CAUSEWAY_CORNER_CLEAR * 2 + 1) continue

      // Where the island sits along this straight, kept clear of both bends.
      let t = ((island.x - edge.a.x) * vx + (island.z - edge.a.z) * vz) / (span * span)
      const clear = CAUSEWAY_CORNER_CLEAR / span
      t = Math.max(clear, Math.min(1 - clear, t))

      const landing = { x: edge.a.x + vx * t, z: edge.a.z + vz * t }

      // The crossing is measured from the SHORE, not from the island's centre.
      const dx = landing.x - island.x
      const dz = landing.z - island.z
      const centreDist = Math.hypot(dx, dz)
      if (centreDist === 0) continue
      const shore = shoreDistance(island, dx, dz)
      const water = centreDist - shore
      if (water <= 0 || water > AIRPORT_MAX_SPAN) continue

      const dirX = dx / centreDist
      const dirZ = dz / centreDist
      const root = {
        x: island.x + dirX * (shore - 1.5),
        z: island.z + dirZ * (shore - 1.5)
      }

      // CLEAR OF THAT ISLAND'S OWN QUAY.
      //
      // A port picks the bearing with the most open water in front of it, and
      // so, in effect, does the airport - so the two want the same piece of
      // coast. Left to itself the causeway came ashore on BLOG 9.8 units from
      // the pier root at 5.6 degrees to it: two piers side by side running out
      // to sea together, which is the wrong picture on its own.
      //
      // The lane network agreed, and rather more loudly. The causeway's lanes
      // and the port road's lanes shared tarmac, so the de-duplication dropped
      // one of each pair - and a lane whose opposite has been dropped has no
      // U-turn, so blog's quay became the map's only dead end with nothing to
      // do at the end of it. The fleet median fell from 704 to 598 and
      // relocations went from 37 to 47.
      if (!clearOfPort(island, root, landing)) continue

      if (!best || water < best.water) {
        best = { island, landing, water, dirX, dirZ, shore }
      }
    }
  }

  if (!best) return (causewayCache = null)

  // Start just inside the beach, the way a bridge deck does, so the deck
  // tucks under the land instead of leaving a seam at the waterline.
  const rootDist = best.shore - 1.5
  const root = {
    x: best.island.x + best.dirX * rootDist,
    z: best.island.z + best.dirZ * rootDist
  }
  const length = Math.hypot(best.landing.x - root.x, best.landing.z - root.z)

  // WHERE THE DECK STOPS, which is not where the road stops. The road runs on
  // to the loop, seven units inside the platform; the deck has to end at the
  // platform's own edge or it would lay a second slab - and a railing - across
  // the apron. Found by walking the line rather than by subtracting the
  // margin, because the causeway meets the edge at whatever angle the island
  // happens to be at, and only a perpendicular crossing would make the two the
  // same number.
  // MEASURED ACROSS THE WHOLE DECK, not down its centre line. The crossing
  // meets the platform at whatever angle the island happens to be at, so one
  // corner of the deck reaches the edge several units before the other - and
  // the centre line reaches it somewhere in between. Stopping there left a
  // four-unit sliver of the road's kerb hanging over open water at the join,
  // which is exactly the kind of thing a screenshot never shows you.
  const halfDeck = (AIRPORT_ROAD_WIDTH + CAUSEWAY_DECK_MARGIN) / 2
  const inside = (x, z) => {
    const a = (x - air.x) * air.along.x + (z - air.z) * air.along.z
    const c = (x - air.x) * air.across.x + (z - air.z) * air.across.z
    return Math.abs(a) <= air.platform.length / 2 &&
           Math.abs(c) <= air.platform.width / 2
  }

  let deckLength = length
  for (let d = 0; d <= length; d += 0.5) {
    const x = root.x + best.dirX * d
    const z = root.z + best.dirZ * d
    // Perpendicular is (dirZ, -dirX) - see the coordinate note at the top of
    // this file: nose is +Z, so right is (-1, 0, 0).
    const ox = best.dirZ * halfDeck
    const oz = -best.dirX * halfDeck
    if (inside(x + ox, z + oz) && inside(x - ox, z - oz)) { deckLength = d; break }
  }

  causewayCache = {
    island: best.island,
    root,
    landing: best.landing,
    dirX: best.dirX,
    dirZ: best.dirZ,
    shore: best.shore,
    water: best.water,
    length,
    deckLength,
    width: AIRPORT_ROAD_WIDTH,
    rotationY: Math.atan2(best.dirX, best.dirZ),
    // The middle of the DECK, which is what World.js places a slab at.
    mid: {
      x: root.x + best.dirX * deckLength / 2,
      z: root.z + best.dirZ * deckLength / 2
    }
  }
  return causewayCache
}

/**
 * The road across the causeway, as one continuous world-space path:
 *
 *   island ring -> the shore -> across the water -> the perimeter loop
 *
 * Built the same way the bridge roads are, and for the same reason: the
 * approach and the crossing have to be ONE surface or there is a seam where
 * they meet. The island end starts on the ring so the traffic network finds a
 * junction there without being told about one.
 */
export function getCausewayRoadPath() {
  const way = getAirportCauseway()
  if (!way) return null

  const island = way.island
  const points = []

  const ring = getIslandRing(island)
  if (ring) {
    const on = nearestOnPath(ring, way.root.x - island.x, way.root.z - island.z)
    if (on) points.push({ x: island.x + on.x, z: island.z + on.z })
  }
  if (!points.length) points.push({ x: island.x, z: island.z })

  // Sampled along the crossing rather than left as two points, so the
  // smoothing pass cannot bow a straight causeway into an arc.
  const steps = Math.max(2, Math.round(way.length / 4))
  for (let i = 0; i <= steps; i++) {
    const d = (way.length * i) / steps
    points.push({
      x: way.root.x + way.dirX * d,
      z: way.root.z + way.dirZ * d
    })
  }

  return { points: smoothRoad(points, way.width), width: way.width }
}

/**
 * Where a cargo port's shed and containers stand.
 *
 * Every candidate is measured: on land, well inland, clear of every road, and
 * clear of the monorail. If nothing fits, nothing is built.
 *
 * This exists because the first version placed the shed by dead reckoning -
 * a fixed 12 units back and 12 to the side of the pier root - with no test of
 * any kind. On EXPERIENCE that put a 22 x 13 x 8 concrete shed squarely
 * across the coast road and out onto the beach. It is the same mistake as the
 * signal poles in the carriageway and the piers through the bridge deck: ask
 * the geometry where the thing ends up, never a formula for it.
 */
export function getPortYard(port) {
  if (!port || !port.big) return { shed: null, containers: [] }

  const island = port.island
  const roads = getIslandRoads(island)
  const route = getMonorailRoute()

  const fx = port.dirX
  const fz = port.dirZ
  const sx = -fz
  const sz = fx

  // A big shed if there's room for one, a smaller one if not. A cargo port
  // with no shed at all still reads as a cargo port - it has the cranes - but
  // a smaller building is better than none, and better than one on the road.
  let best = null

  for (const size of [{ width: 22, depth: 13 }, { width: 14, depth: 9 }]) {
    const reach = Math.hypot(size.width / 2, size.depth / 2)

    // Behind the pier root, both sides, out to a sensible walk from the quay
    for (let back = 4; back <= 56; back += 4) {
      for (const side of [1, -1]) {
        for (let across = port.width / 2 + 5; across <= port.width / 2 + 44; across += 3) {
          const x = port.root.x - fx * back + sx * across * side
          const z = port.root.z - fz * back + sz * across * side

          // Room for the whole footprint, not just its middle: a corner on
          // the beach looks exactly as wrong as the whole building on it.
          //
          // The rectangle, not the circle around it. Testing the centre
          // against half the diagonal is the same mistake that placed no fire
          // stations at all - and here it cut the other way: a shed corner
          // came within half a unit of the coast road on ABOUT, because a
          // circle that clears a road says nothing about where the corners
          // are once the building is turned to face it.
          if (!rectangleIsClear(island, roads, x, z, port.rotationY,
                                size.width, size.depth, SHED_ROAD_CLEARANCE)) {
            continue
          }
          const inland = inlandDistance(island, x - island.x, z - island.z)
          const clear = distanceToNearestRoad(roads, x - island.x, z - island.z)

          if (route && monorailCeiling(route, x, z) < 10) continue

          // Nearest to the quay wins, so the yard stays part of the port
          const score = -back - across * 0.5
          if (!best || score > best.score) {
            best = { x, z, heading: port.rotationY, score, clear, inland, ...size }
          }
        }
      }
    }

    if (best) break
  }

  const containers = []
  if (best) {
    // Rows of stacks beside the shed, laid out on the yard's own axes.
    //
    // The first version scattered them at random and gave each one a random
    // LEVEL of 0, 1 or 2 - so two thirds of the containers on the map stood in
    // mid-air with nothing under them, at head height beside the coast road.
    // A stack is a stack: every level below the top one is filled.
    //
    // They are also tested by their own four corners now. A 6-unit box whose
    // CENTRE is five units clear of a road has a corner two units clear of it,
    // which reads as cargo in the carriageway - which is what Mike saw.
    let seed = hashString(`${island.id}:yard`)
    const rand = () => {
      seed = (seed * 16807) % 2147483647
      return (seed - 1) / 2147483646
    }

    // Every spot on a grid in the yard's own axes, then the ones nearest the
    // shed. Laying out a fixed block beside it doesn't work: the shed stands
    // close to the water, so half of any such block is over the beach - on
    // EXPERIENCE, thirteen of twenty-four positions.
    const rowStep = CONTAINER_LONG + CONTAINER_GAP
    const columnStep = CONTAINER_WIDE + CONTAINER_GAP
    const spots = []

    for (let row = -6; row <= 6; row++) {
      const across = row * rowStep

      for (let column = -6; column <= 6; column++) {
        // Not through the shed itself
        if (Math.abs(across) < best.width / 2 + CONTAINER_LONG / 2 + 2 &&
            Math.abs(column * columnStep) < best.depth / 2 + CONTAINER_WIDE / 2 + 2) {
          continue
        }
        const along = column * columnStep
        const x = best.x + fx * along + sx * across
        const z = best.z + fz * along + sz * across

        // The box itself: CONTAINER_LONG across the yard, CONTAINER_WIDE
        // along it, square to the shed.
        if (!rectangleIsClear(island, roads, x, z, port.rotationY,
                              CONTAINER_LONG, CONTAINER_WIDE,
                              CONTAINER_ROAD_CLEARANCE)) {
          continue
        }
        if (route && monorailCeiling(route, x, z) < 9) continue

        spots.push({ x, z, from: Math.abs(across) + Math.abs(along) * 0.4 })
      }
    }

    spots.sort((a, b) => a.from - b.from)

    for (const spot of spots.slice(0, CONTAINER_STACKS)) {
      const height = 1 + Math.floor(rand() * 3)
      for (let level = 0; level < height; level++) {
        containers.push({ x: spot.x, z: spot.z, level, heading: port.rotationY })
      }
    }
  }

  return { shed: best, containers }
}

/**
 * The road out to the quay: from the ring road, across the beach, and along
 * the pier to its head.
 *
 * Island-local, and emitted by getIslandRoads() as an ordinary road, so it
 * gets its junction patch where it meets the ring, its lighting and its
 * place in the network without any special handling.
 */
export function getPortRoad(island) {
  const port = getPort(island)
  if (!port) return null

  const points = []

  // Start where the PORT'S OWN BEARING crosses the ring, not at the ring point
  // nearest the pier root.
  //
  // The two are almost the same thing while the ring is well inland, and stop
  // being the same thing as it moves out. The nearest point is off the pier's
  // line by however much the ring is curving there, so the road left the ring,
  // kinked at the root, and ran out to sea - and once the ring reached 82% of
  // the way to the coast that kink was a 2.9-unit bend on a 6.5-unit road,
  // which is a ribbon folded through itself. `islandroads.mjs` caught it.
  //
  // Taken on the bearing instead, the ring crossing, the root and the head are
  // collinear by construction and the road has no bend in it at all. The only
  // corner left is where it leaves the ring, and that is what a junction patch
  // is for.
  const ring = getIslandRing(island)
  if (ring) {
    const out = rayDistanceToBoundary(ring, port.dirX, port.dirZ)
    if (out > 0) {
      points.push({ x: port.dirX * out, z: port.dirZ * out })
    } else {
      const on = nearestOnPath(ring, port.localRoot.x, port.localRoot.z)
      if (on) points.push({ x: on.x, z: on.z })
    }
  }

  // If there's no ring, start at the island centre - something has to
  // connect the quay to the rest of the island.
  if (!points.length) points.push({ x: 0, z: 0 })

  points.push({ x: port.localRoot.x, z: port.localRoot.z })
  points.push({ x: port.localHead.x, z: port.localHead.z })

  return { points, width: PORT_ROAD_WIDTH, port }
}

// ---------------------------------------------------------------------------
// Shipping lanes
// ---------------------------------------------------------------------------

/**
 * The sea as a graph: berths, port approaches, a ring of open-water
 * waypoints, and the points where ships leave the world.
 *
 * Derived, never stored - same rule as the road network and for the same
 * reason. Drag an island and the lanes move with it.
 *
 * The shape of it is deliberately simple, and the reason is worth stating:
 * **every waypoint on the lane ring is outside every island**, because the
 * ring's radius is the map extent plus a margin. So a leg between two
 * adjacent ring waypoints can never cross land, and no obstacle test is
 * needed between them. All the geometry risk is concentrated in the short
 * legs from each port out to the ring, which ARE checked.
 *
 *   berth  -> approach  -> ring -> ... -> ring -> approach -> berth
 *   berth  -> approach  -> ring -> off-world
 *
 * Nodes carry `kind`: 'berth', 'approach', 'lane' or 'offworld'.
 */
export function getSeaGraph() {
  const nodes = []
  const edges = new Map()   // node index -> [{ to, cost }]

  const add = (node) => { nodes.push(node); edges.set(nodes.length - 1, []); return nodes.length - 1 }

  // The decks, so every edge can be asked how much air it has under it.
  //
  // Mike: "fix the ships clipping/going through the bridges." Before the decks
  // were arched they sat at sea level, so this question had no answer worth
  // having; now it does, and it is asked ONCE per edge here rather than every
  // time a ship picks a voyage. Measured, the old flat decks were sailed
  // through 2,601 times in ten minutes across three of the seven crossings.
  const bridges = getBridges()

  const join = (a, b) => {
    const cost = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z)
    const clearance = legClearance(nodes[a], nodes[b], bridges)
    edges.get(a).push({ to: b, cost, clearance })
    edges.get(b).push({ to: a, cost, clearance })
  }

  const ports = getPorts()

  // Ports: one approach node each, with its berths hanging off it
  const approachOf = new Map()
  for (const port of ports) {
    const approach = add({ kind: 'approach', port, x: port.approach.x, z: port.approach.z })
    approachOf.set(port.id, approach)

    port.berths.forEach((berth, i) => {
      const b = add({ kind: 'berth', port, berth: i, x: berth.x, z: berth.z, heading: berth.heading })

      // A holding point straight out to sea from the berth, on the berth's own
      // side of the pier, so the last leg runs PARALLEL to the quay.
      //
      // Going straight from the approach point to the berth kept the ship's
      // centre line clear of the pier but not its hull: a 46-unit ship turning
      // in sweeps its bow seven or eight units sideways, straight through the
      // deck. With a holding point the turn happens well offshore and the ship
      // comes alongside without changing heading.
      const hold = add({
        kind: 'hold', port, berth: i,
        x: berth.x + port.dirX * BERTH_RUN_IN,
        z: berth.z + port.dirZ * BERTH_RUN_IN
      })

      join(approach, hold)
      join(hold, b)
    })
  }

  // The lane ring
  const radius = getMapExtent() + SEA_LANE_MARGIN
  const lane = []
  for (let i = 0; i < SEA_LANE_NODES; i++) {
    const angle = (i / SEA_LANE_NODES) * Math.PI * 2
    lane.push(add({
      kind: 'lane',
      x: Math.sin(angle) * radius,
      z: Math.cos(angle) * radius,
      angle
    }))
  }
  for (let i = 0; i < lane.length; i++) join(lane[i], lane[(i + 1) % lane.length])

  // Off-world nodes, out past where anything can be seen
  for (let i = 0; i < OFF_WORLD_NODES; i++) {
    const angle = (i / OFF_WORLD_NODES) * Math.PI * 2
    const off = add({
      kind: 'offworld',
      x: Math.sin(angle) * OFF_WORLD_RADIUS,
      z: Math.cos(angle) * OFF_WORLD_RADIUS,
      angle
    })
    // Straight in to the nearest lane waypoint. Both are outside every
    // island, so this leg is clear by construction.
    let nearest = lane[0]
    let best = Infinity
    for (const l of lane) {
      const d = Math.hypot(nodes[l].x - nodes[off].x, nodes[l].z - nodes[off].z)
      if (d < best) { best = d; nearest = l }
    }
    join(off, nearest)
  }

  // Each port out to the lane ring. These are the legs that can cross land,
  // so they're the ones actually tested.
  for (const port of ports) {
    const a = approachOf.get(port.id)
    const candidates = lane
      .map(l => ({ l, d: Math.hypot(nodes[l].x - nodes[a].x, nodes[l].z - nodes[a].z) }))
      .sort((p, q) => p.d - q.d)

    let joined = 0
    for (const { l } of candidates) {
      if (joined >= 3) break
      if (!seaLegIsClear(nodes[a], nodes[l])) continue
      join(a, l)
      joined++
    }

    // Nothing reachable at all would leave a port no ship could use, so
    // fall back to the nearest waypoint regardless and let it look odd
    // rather than have a dead port.
    if (!joined) join(a, candidates[0].l)
  }

  // And port to port directly, where the sea allows it. This is what makes
  // short local runs look local instead of sending every ship out to the
  // horizon and back.
  for (let i = 0; i < ports.length; i++) {
    for (let j = i + 1; j < ports.length; j++) {
      const a = approachOf.get(ports[i].id)
      const b = approachOf.get(ports[j].id)
      if (seaLegIsClear(nodes[a], nodes[b])) join(a, b)
    }
  }

  // THE MARKED CHANNEL UNDER EACH ARCH.
  //
  // Without these the routing works and the world is duller for it: once a
  // deck is high enough to matter, every leg that crossed one is refused and
  // the boats simply go round. Measured over ten minutes that was 0 clipping
  // frames and 0 passes - which is half the point of building an arch.
  //
  // A node on the bridge's centre line at midspan gives the graph a legal way
  // THROUGH, at the one place the deck is at full height, exactly as a marked
  // navigation span works on a real river. Legs into and out of it leave the
  // footprint sideways, so they stay at t = 0.5 and keep the crown's full
  // clearance rather than sliding down the arch.
  //
  // Cargo is not excluded here by hand: it is 13.45 tall against 5.46 of air,
  // so `seaPath()` refuses these edges for it on the numbers. One rule, no
  // special cases.
  for (const bridge of bridges) {
    const channel = add({
      kind: 'channel', bridge,
      x: bridge.x, z: bridge.z
    })

    let joined = 0
    const reachable = [
      ...ports.map((port) => approachOf.get(port.id)),
      ...lane
    ]

    for (const other of reachable) {
      if (!seaLegIsClear(nodes[channel], nodes[other])) continue
      join(channel, other)
      joined++
    }

    // A channel nothing can reach is a node the router will never visit. It
    // costs nothing to leave in place, and dropping it would mean deleting a
    // node other indices have already been handed out around.
    if (!joined) continue
  }

  return { nodes, edges, lane, radius }
}

/**
 * The widest half-beam in the fleet, used as the margin on every clearance
 * test.
 *
 * ONE number for every edge, deliberately. Clearance is stored on the graph's
 * edges and the graph is shared by the whole fleet, so it has to be the answer
 * for the widest hull - work it out per vessel and the same edge would need a
 * different number for a boat and a cargo ship. Being conservative here costs
 * a small boat a couple of units of channel it could have used; getting it
 * wrong costs a container ship's flank through a parapet.
 */
export const WIDEST_HALF_BEAM = 5

/**
 * How much air a leg has under it, over its whole length.
 *
 * Infinity where it never passes under a deck, which is almost everywhere -
 * the lane ring sits at radius 493 and every bridge is inside 300, so only the
 * short legs from a port out to the ring, and the port-to-port shortcuts, can
 * cross one at all.
 *
 * Walked in steps for the same reason `seaLegIsClear()` is: the alternative is
 * a segment-versus-rotated-rectangle intersection that has to be right for
 * seven different bearings, and stepping asks the question the hull will ask.
 * The step is finer than the bridge is wide, so a leg cannot hop across a deck
 * between samples.
 */
export function legClearance(a, b, bridges, step = 3) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const span = Math.hypot(dx, dz)
  if (span === 0) return Infinity

  const steps = Math.max(1, Math.ceil(span / step))
  let least = Infinity

  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const x = a.x + dx * t
    const z = a.z + dz * t

    for (const bridge of bridges) {
      const frame = bridgeFrame(bridge, x, z, WIDEST_HALF_BEAM)
      if (!frame) continue
      least = Math.min(least, bridgeClearance(frame.t, bridge.length))
    }
  }

  return least
}

/**
 * Is the straight line between two points entirely water?
 *
 * Walked in steps rather than solved: the islands are arbitrary polygons,
 * and a segment-versus-polygon test would have to be right for concave bays
 * and atoll lagoons too. Stepping asks the same question the ship will ask.
 */
export function seaLegIsClear(a, b, step = 9) {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const len = Math.hypot(dx, dz)
  if (len < 1e-6) return true

  const steps = Math.max(2, Math.ceil(len / step))
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    if (islandAt(a.x + dx * t, a.z + dz * t)) return false
  }
  return true
}

/**
 * Cheapest way through the sea graph, as a list of node indices.
 *
 * Plain Dijkstra over a few dozen nodes. Returns null if there's no way,
 * which the caller has to handle - a port cut off by a change to the map
 * shouldn't crash the world.
 */
export function seaPath(graph, from, to, airDraft = 0) {
  if (from === to) return [from]

  const dist = new Map([[from, 0]])
  const prev = new Map()
  const seen = new Set()

  while (true) {
    let current = -1
    let best = Infinity
    for (const [node, d] of dist) {
      if (!seen.has(node) && d < best) { best = d; current = node }
    }
    if (current < 0) return null
    if (current === to) break
    seen.add(current)

    for (const edge of graph.edges.get(current) || []) {
      // TOO TALL TO GO UNDER IT. `clearance` is Infinity on the overwhelming
      // majority of edges - only a port's runs out to the lane ring, and the
      // port-to-port shortcuts, can pass beneath a deck at all - so this is a
      // cheap comparison that almost never bites, and when it does it is the
      // difference between a container ship going round and a container ship
      // going through.
      if (edge.clearance !== undefined && edge.clearance < airDraft) continue

      const through = best + edge.cost
      if (through < (dist.has(edge.to) ? dist.get(edge.to) : Infinity)) {
        dist.set(edge.to, through)
        prev.set(edge.to, current)
      }
    }
  }

  const route = [to]
  while (route[0] !== from) route.unshift(prev.get(route[0]))
  return route
}

/**
 * A voyage: the path a ship will follow, measured so it can be walked at a
 * constant speed.
 */
export function seaVoyage(graph, from, to, airDraft = 0) {
  const route = seaPath(graph, from, to, airDraft)
  if (!route) return null

  return {
    from,
    to,
    nodes: route,
    ...measurePath(route.map(i => ({ x: graph.nodes[i].x, z: graph.nodes[i].z })))
  }
}

// ---------------------------------------------------------------------------
// The ships
// ---------------------------------------------------------------------------

/**
 * A fleet, and the rules it sails by.
 *
 * A ship is a voyage plus how far along it is. Nothing here knows what one
 * looks like; World.js hangs a hull off each and reads the position back.
 *
 * Cargo ships only use berths at the big ports, so a container ship never
 * tries to tie up at a fishing jetty. That's the only difference in
 * behaviour between the two kinds - everything else is speed and size.
 */
export function makeShips(graph, cargo = CARGO_SHIPS, boats = SMALL_BOATS) {
  const ships = []
  const berths = graph.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.kind === 'berth')

  const bigBerths = berths.filter(({ n }) => n.port.big).map(({ i }) => i)
  const anyBerths = berths.map(({ i }) => i)
  const offworld = graph.nodes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => n.kind === 'offworld')
    .map(({ i }) => i)

  if (!anyBerths.length || !offworld.length) return ships

  // Deterministic, so the shipping looks the same on every visit. Seeded off
  // a fixed number rather than Math.random for the same reason the world is.
  let seed = 90210
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }

  // Berths already promised to a ship. makeShips used to pick freely, which
  // put a container ship and a fishing boat in the same twelve metres of
  // water on the very first frame - and because it happened at start-up
  // rather than during a voyage, no amount of care in nextVoyage() fixed it.
  const claimed = new Set()

  const spawn = (kind, atSea) => {
    const home = kind === 'cargo' ? bigBerths : anyBerths
    if (!home.length) return

    const free = home.filter((b) => !claimed.has(b))

    // Some of the fleet starts out at sea, so the harbours aren't all full
    // and motionless the moment the world loads.
    const start = (atSea || !free.length)
      ? offworld[Math.floor(rand() * offworld.length)]
      : free[Math.floor(rand() * free.length)]

    if (graph.nodes[start].kind === 'berth') claimed.add(start)

    const berth = start
    const ship = {
      kind,
      speed: kind === 'cargo' ? SHIP_SPEED_CARGO : SHIP_SPEED_BOAT,
      dwellFor: kind === 'cargo' ? SHIP_DWELL_CARGO : SHIP_DWELL_BOAT,
      // How tall it is, which is now a routing constraint. See bridgeDeck.js:
      // a cargo ship at 13.45 is more than twice the crown of any deck on this
      // map, so it never takes a leg that passes under one; a small boat at
      // 4.35 clears the navigable channel by 0.83.
      airDraft: kind === 'cargo' ? CARGO_AIR_DRAFT : BOAT_AIR_DRAFT,
      berthOptions: home,
      offworld,
      at: berth,
      voyage: null,
      distance: 0,
      // Staggered, so the whole fleet doesn't sail on the same tick. A ship
      // that starts at sea gets going straight away.
      dwell: graph.nodes[start].kind === 'berth'
        ? rand() * (kind === 'cargo' ? SHIP_DWELL_CARGO : SHIP_DWELL_BOAT) * 2
        : 0,
      speedNow: 0,
      voyages: 0,
      rand
    }
    ships.push(ship)
  }

  // Every third one starts out at sea and sails in
  for (let i = 0; i < cargo; i++) spawn('cargo', i % 3 === 2)
  for (let i = 0; i < boats; i++) spawn('boat', i % 3 === 2)

  return ships
}

/**
 * Choose where a ship goes next.
 *
 * From a berth it either runs to another berth or heads off the edge of the
 * world. From off-world it always comes back to a berth - which is what
 * makes departures and arrivals balance without anything counting them.
 */
export function nextVoyage(graph, ship, fleet = []) {
  const here = graph.nodes[ship.at]
  const pick = (list) => list[Math.floor(ship.rand() * list.length)]

  // A berth another ship is in, or on its way to. Without this two hulls
  // end up occupying the same twelve metres of water, which at a two-berth
  // port with three cargo ships happens within the first minute.
  const taken = new Set(fleet.filter(o => o !== ship).map(o => o.at))
  const free = ship.berthOptions.filter(b => !taken.has(b))

  let target

  if (here.kind === 'offworld') {
    target = free.length ? pick(free) : pick(ship.offworld)
  } else if (ship.rand() < OFF_WORLD_CHANCE) {
    target = pick(ship.offworld)
  } else {
    // Somewhere that isn't here. With one berth of its kind in the world a
    // cargo ship would otherwise sail to the berth it's already in.
    const elsewhere = free.filter((b) => graph.nodes[b].port !== here.port)
    target = elsewhere.length ? pick(elsewhere) : pick(ship.offworld)
  }

  let voyage = seaVoyage(graph, ship.at, target, ship.airDraft || 0)

  // Nowhere it can get to without going under something. Rather than leave the
  // ship sitting in its berth for the rest of the session - which is what a
  // bare `return null` does, and it is how a routing constraint quietly
  // becomes a dead port - fall back to sailing off the edge of the world,
  // which is always reachable because the lane ring is outside every bridge.
  if (!voyage && target !== ship.at) {
    const away = ship.offworld.find(
      (o) => seaPath(graph, ship.at, o, ship.airDraft || 0))
    if (away !== undefined) {
      voyage = seaVoyage(graph, ship.at, away, ship.airDraft || 0)
      target = away
    }
  }

  if (!voyage) return null

  ship.voyage = voyage
  ship.distance = 0
  ship.at = target
  ship.voyages++
  return voyage
}

/**
 * Move one ship.
 *
 * Ships ease off for a berth in the same way the trains do, and for the same
 * reason: a hull that arrives at full speed and stops dead looks like a bug
 * even when the timing is right. They don't slow for an off-world waypoint -
 * they're leaving, and by then they're far out in the fog.
 */
export function stepShip(graph, ship, delta, fleet = []) {
  if (ship.dwell > 0) {
    ship.dwell -= delta
    ship.speedNow = 0
    return ship
  }

  if (!ship.voyage) {
    if (!nextVoyage(graph, ship, fleet)) { ship.dwell = 5; return ship }
  }

  const remaining = ship.voyage.length - ship.distance
  const arriving = graph.nodes[ship.voyage.to].kind === 'berth'

  ship.speedNow = arriving
    ? ship.speed * Math.min(1, Math.max(0.08, remaining / SHIP_BRAKING))
    : ship.speed

  ship.distance += ship.speedNow * delta

  if (ship.distance >= ship.voyage.length - 0.05) {
    ship.distance = ship.voyage.length

    if (arriving) {
      // Alongside. Wait, then sail again.
      ship.dwell = ship.dwellFor
      ship.speedNow = 0
      ship.voyage = null
    } else {
      // Gone. The hull is reused for an arrival from somewhere else, which
      // nobody can see happen: off-world nodes are 780 units out and the fog
      // is opaque well before that.
      ship.at = ship.offworld[Math.floor(ship.rand() * ship.offworld.length)]
      ship.voyage = null
      ship.distance = 0
      nextVoyage(graph, ship, fleet)
    }
  }

  return ship
}

/**
 * Move the whole fleet.
 *
 * Together, not one at a time, because choosing a berth means knowing which
 * berths the others have taken.
 */
export function stepShips(graph, ships, delta) {
  for (const ship of ships) stepShip(graph, ship, delta, ships)
  return ships
}

/** Where a ship is now, and which way it's pointing. */
export function shipPosition(graph, ship) {
  if (!ship.voyage) {
    const node = graph.nodes[ship.at]
    return { x: node.x, z: node.z, heading: node.heading || 0, docked: true }
  }

  const at = pointAlong(ship.voyage, ship.distance, false, true)
  return { ...at, docked: ship.dwell > 0 }
}

// ---------------------------------------------------------------------------
// The monorail
// ---------------------------------------------------------------------------

/**
 * Which islands the line calls at, in the order it visits them.
 *
 * Worked out from where the islands actually are, not written down, for the
 * usual reason: an order in the data goes stale the moment you drag an
 * island in the editor, and a stale order shows up as a line that crosses
 * itself. Set `monorail: false` on an island to be skipped.
 *
 * Bearings alone aren't enough. Sorting the islands by their angle around
 * the middle gives a clean loop for anything arranged in a ring - but the
 * hub sits AT the middle, where a bearing means nothing, and sorting it
 * with the rest put it in an arbitrary place in the running order.
 *
 * So the ring is built from the outer islands by bearing, and each inner
 * island is then dropped into whichever leg it lengthens least. On this map
 * that threads the hub between contact and about, which is the shortest way
 * to serve a central interchange.
 */
export function getMonorailStops() {
  const stops = ISLANDS.filter((i) => i.monorail !== false)
  if (stops.length < 3) return []

  const cx = stops.reduce((s, i) => s + i.x, 0) / stops.length
  const cz = stops.reduce((s, i) => s + i.z, 0) / stops.length
  const out = stops.map((i) => Math.hypot(i.x - cx, i.z - cz))
  const mean = out.reduce((s, d) => s + d, 0) / out.length

  const bearing = (i) => Math.atan2(i.x - cx, i.z - cz)
  const ring = []
  const middle = []

  stops.forEach((island, k) => {
    ;(out[k] > mean * MONORAIL_INNER_FRACTION ? ring : middle).push(island)
  })

  // Not enough on the outside to make a ring: fall back to plain bearings,
  // which is at least deterministic.
  if (ring.length < 3) return stops.slice().sort((a, b) => bearing(a) - bearing(b))

  ring.sort((a, b) => bearing(a) - bearing(b))

  // Sorted by id so the running order doesn't depend on the file's order
  middle.sort((a, b) => (a.id < b.id ? -1 : 1))

  const tour = ring.slice()
  for (const island of middle) {
    let bestAt = 0
    let bestCost = Infinity

    for (let i = 0; i < tour.length; i++) {
      const a = tour[i]
      const b = tour[(i + 1) % tour.length]
      const cost = Math.hypot(island.x - a.x, island.z - a.z)
                 + Math.hypot(b.x - island.x, b.z - island.z)
                 - Math.hypot(b.x - a.x, b.z - a.z)
      if (cost < bestCost) { bestCost = cost; bestAt = i + 1 }
    }
    tour.splice(bestAt, 0, island)
  }

  return tour
}

/**
 * Everything about one corner of a closed polygon: the two leg directions,
 * how much of each leg the curve eats, the radius it settles on, and the
 * bisector it curves towards.
 *
 * Shared, because two things need exactly the same arithmetic - the code
 * that draws the arc, and the code that works out where to put the
 * polygon's corners so the arcs come out over the islands. When those two
 * disagree, the line and the stations part company.
 *
 * Returns null for a corner too straight or too degenerate to curve.
 */
function cornerGeometry(pts, i, radius) {
  const n = pts.length
  const prev = pts[(i - 1 + n) % n]
  const cur = pts[i]
  const next = pts[(i + 1) % n]

  const la = Math.hypot(prev.x - cur.x, prev.z - cur.z)
  const lb = Math.hypot(next.x - cur.x, next.z - cur.z)
  if (la < 1e-6 || lb < 1e-6) return null

  // Unit vectors from the corner back along each leg
  const ax = (prev.x - cur.x) / la, az = (prev.z - cur.z) / la
  const bx = (next.x - cur.x) / lb, bz = (next.z - cur.z) / lb

  const theta = Math.acos(Math.max(-1, Math.min(1, ax * bx + az * bz)))
  if (Math.PI - theta < (MONORAIL_MIN_TURN * Math.PI) / 180) return null

  const half = theta / 2
  const tan = Math.tan(half)
  const sin = Math.sin(half)
  if (tan < 1e-6 || sin < 1e-6) return null

  // How far back along each leg the curve starts, and how big it can be.
  // A short leg gives a smaller curve rather than one that overruns into
  // the next corner.
  let along = radius / tan
  let r = radius
  const room = MONORAIL_MAX_CURVE_SHARE * Math.min(la, lb)
  if (along > room) { along = room; r = along * tan }

  const bisLen = Math.hypot(ax + bx, az + bz)
  if (bisLen < 1e-6) return null

  return {
    ax, az, bx, bz, r, along, sin,
    bisX: (ax + bx) / bisLen,
    bisZ: (az + bz) / bisLen,
    // How far the middle of the arc ends up from the corner itself. This is
    // the number that decides whether a station lands on its island.
    offset: r * (1 / sin - 1)
  }
}

/**
 * Where to put the polygon's corners so that the ARCS land on the islands.
 *
 * A curve of radius R turning through an angle passes the corner at a
 * distance of R x (1/sin(half the angle) - 1) on the inside. On the
 * sharpest corner here that's 44 units, which put the `about` platform 3
 * units from the water - the station was on the beach, and its stairs would
 * have come down in the sea.
 *
 * So the corner is aimed OUTWARD by that distance, and the curve comes back
 * to the island centre. The corner itself may end up offshore; nobody sees
 * it, because only the arc is built.
 *
 * The offset depends on the angle, which depends on where the corners are,
 * so this settles in by iteration. It converges quickly - the corners move
 * tens of units on the first pass and fractions by the fourth.
 */
function aimCurvesAtCentres(stops, radius, passes = 5) {
  const n = stops.length
  let controls = stops.map((i) => ({ x: i.x, z: i.z }))

  for (let pass = 0; pass < passes; pass++) {
    const next = []
    for (let i = 0; i < n; i++) {
      const c = cornerGeometry(controls, i, radius)
      next.push(c
        ? { x: stops[i].x - c.bisX * c.offset, z: stops[i].z - c.bisZ * c.offset }
        : { x: stops[i].x, z: stops[i].z })
    }
    controls = next
  }

  return controls
}

/**
 * Round the corners of a closed polygon with arcs of a given radius.
 *
 * Straight runs joined by circular curves - the way a railway is set out on
 * paper, and the reason it works here is that the radius is something you
 * state rather than something that falls out of a smoothing pass.
 *
 * Each corner is replaced by an arc tangent to both legs. Where a leg is
 * too short to give the curve room, that corner gets a smaller radius
 * rather than overrunning into the next one.
 *
 * Takes and returns points with no repeated closing point.
 */
export function filletCorners(pts, radius) {
  const n = pts.length
  if (n < 3) return pts.map((p) => ({ ...p }))

  const out = []

  for (let i = 0; i < n; i++) {
    const cur = pts[i]
    const c = cornerGeometry(pts, i, radius)
    if (!c) { out.push({ ...cur }); continue }

    const { ax, az, bx, bz, along, r, sin, bisX, bisZ } = c

    const start = { x: cur.x + ax * along, z: cur.z + az * along }
    const end = { x: cur.x + bx * along, z: cur.z + bz * along }

    // The centre sits along the bisector, on the inside of the turn -
    // which is the right side whether the corner is convex or concave.
    const cxx = cur.x + bisX * (r / sin)
    const czz = cur.z + bisZ * (r / sin)

    let a0 = Math.atan2(start.z - czz, start.x - cxx)
    let a1 = Math.atan2(end.z - czz, end.x - cxx)

    // The short way round. The long way would send the line off round the
    // far side of the circle and back.
    let sweep = a1 - a0
    while (sweep > Math.PI) sweep -= Math.PI * 2
    while (sweep < -Math.PI) sweep += Math.PI * 2

    const steps = Math.max(4, Math.ceil(Math.abs(sweep) * r / 3))
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (sweep * s) / steps
      out.push({ x: cxx + Math.cos(a) * r, z: czz + Math.sin(a) * r })
    }
  }

  out.push({ ...out[0] })
  return out
}

/**
 * The guideway: one closed loop through every station, in WORLD
 * coordinates (unlike roads, which are island-local - the line spends most
 * of its length out over the water, belonging to no island).
 *
 * Straight spans between the islands, with a curve of a stated radius at
 * each one - see MONORAIL_CURVE_RADIUS for the two constructions that were
 * tried first and why neither survived being measured.
 *
 * A station therefore sits on the curve rather than at the island's dead
 * centre. That's a consequence of the geometry, not a choice: a line can't
 * pass through a point and turn 120 degrees around it at the same time.
 *
 * Returns null if there aren't enough islands to make a loop.
 *
 *   points     world-space polyline, evenly spaced, last === first
 *   cumulative distance along the loop at each point
 *   length     the whole loop
 *   stations   { island, x, z, heading, at } - `at` is distance along
 */
export function getMonorailRoute() {
  const stops = getMonorailStops()
  if (stops.length < 3) return null

  const curve = filletCorners(
    aimCurvesAtCentres(stops, MONORAIL_CURVE_RADIUS), MONORAIL_CURVE_RADIUS)

  // Evenly spaced, because everything downstream measures along the line:
  // where the piers stand, where the trains are, how far to the next
  // station.
  //
  // The spacing is stretched so it divides the loop a whole number of
  // times. Resampling at a fixed step leaves whatever is left over as one
  // short final segment - which on this loop was 0.45 units against 3.4,
  // and which shows in the beam as a facet at the seam.
  const total = pathLength(curve)
  const steps = Math.max(8, Math.round(total / MONORAIL_POINT_SPACING))
  const points = resamplePath(curve, total / steps)

  // Close it exactly. Even with the spacing made to fit, rounding leaves
  // the walk a hair short of the start, and a hair is a hole in the beam.
  const first = points[0]
  const last = points[points.length - 1]
  if (Math.hypot(last.x - first.x, last.z - first.z) < (total / steps) * 0.5) {
    points[points.length - 1] = { x: first.x, z: first.z }
  } else {
    points.push({ x: first.x, z: first.z })
  }

  const { cumulative, length } = measurePath(points)

  const stations = stops.map((island) => {
    // Where the loop passes closest to the island's middle. That's the
    // middle of the curve at that island, but it is found by measuring the
    // finished beam rather than worked out from the arc, so the platform
    // cannot end up anywhere the beam isn't.
    let bestAt = 0
    let bestDist = Infinity
    for (let i = 0; i < points.length; i++) {
      const d = Math.hypot(points[i].x - island.x, points[i].z - island.z)
      if (d < bestDist) { bestDist = d; bestAt = i }
    }

    const prev = points[(bestAt - 1 + points.length) % points.length]
    const next = points[(bestAt + 1) % points.length]

    return {
      island,
      id: island.id,
      name: islandName(island),
      accent: island.accent,
      x: points[bestAt].x,
      z: points[bestAt].z,
      // Which way the beam runs here, so the platform lies along it
      heading: Math.atan2(next.x - prev.x, next.z - prev.z),
      at: cumulative[bestAt],
      offCentre: bestDist
    }
  })

  // In the order the line meets them, which is what a train needs
  stations.sort((a, b) => a.at - b.at)

  return { points, cumulative, length, stations }
}

/**
 * Where the piers stand, and what each one is standing on.
 *
 * Evenly spaced along the loop, skipping the stretch under each station -
 * a station carries its own, heavier, supports and a column in the middle
 * of the platform would be in the way.
 *
 * `island` is the island a pier comes down on, or null if it's standing in
 * the sea. World.js needs to know: a pier on land wants a collider and has
 * to keep clear of the roads, and one in the water wants neither.
 */
export function getMonorailPiers(route = getMonorailRoute()) {
  if (!route) return []

  const piers = []
  const stationClear = MONORAIL_PIER_SPACING * 0.75

  for (let d = 0; d < route.length - 1; d += MONORAIL_PIER_SPACING) {
    // Not under a platform
    const nearStation = route.stations.some((s) => {
      const gap = Math.abs(s.at - d)
      return Math.min(gap, route.length - gap) < stationClear
    })
    if (nearStation) continue

    // A column standing in the middle of a street is the one thing here
    // that would look like a mistake rather than a design, so a pier that
    // lands on a road slides along the beam until it finds room. The beam
    // doesn't move; only which point of it the pier holds up.
    const found = bestPierSpot(route, d, 16)

    // Where the beam runs along a road rather than across one, no amount of
    // sliding helps: every point for the length of the block is over
    // tarmac. The pier is left out here and the gap filled below.
    if (found.road < MONORAIL_PIER_MIN_CLEARANCE ||
        found.deck < MONORAIL_PIER_MIN_CLEARANCE) continue

    piers.push(found)
  }

  // Now fill any span that ended up far longer than intended, because the
  // beam has to look supported. A gap containing a station is left alone -
  // the platform carries its own, heavier columns.
  //
  // These fills accept a column near a kerb, which the pass above would
  // have rejected. What they will not accept is one through a bridge deck:
  // that's a hole in a road you drive over, and no span length is worth it.
  const stationClear2 = stationClear
  const limit = MONORAIL_PIER_SPACING * 2.2

  piers.sort((a, b) => a.at - b.at)

  for (let i = 0; i < piers.length; i++) {
    const from = piers[i].at
    const to = i === piers.length - 1 ? piers[0].at + route.length : piers[i + 1].at
    if (to - from <= limit) continue

    const middle = (from + to) / 2
    const hasStation = route.stations.some((s) => {
      const gap = Math.abs(s.at - middle)
      return Math.min(gap, route.length - gap) < stationClear2 + MONORAIL_PIER_SPACING
    })
    if (hasStation) continue

    const fill = bestPierSpot(route, middle, (to - from) / 4)
    if (fill.deck < MONORAIL_PIER_MIN_CLEARANCE) continue

    piers.push(fill)
    piers.sort((a, b) => a.at - b.at)
    i = -1   // spans changed; start again
  }

  return piers
}

/**
 * The roomiest point on the beam within `reach` of a given distance along it.
 *
 * Stops as soon as it finds somewhere comfortable rather than searching the
 * whole window, because the nearest acceptable spot keeps the piers evenly
 * spaced and the search cheap.
 */
function bestPierSpot(route, at, reach) {
  // `sideways` moves the COLUMN off the beam's centre line, with a cross-arm
  // reaching back up to it. That's how an elevated line crosses a road
  // bridge in reality: the columns stand either side of it, not on it. It's
  // the only option on the hub-to-contact crossing, where a hundred units of
  // beam runs directly over the bridge and its approach roads.
  const make = (d, sideways = 0) => {
    const beam = monorailPointAt(route, d)
    const acrossX = -Math.cos(beam.heading)
    const acrossZ = Math.sin(beam.heading)
    const x = beam.x + acrossX * sideways
    const z = beam.z + acrossZ * sideways

    const island = islandAt(x, z)
    const clear = pierClearances(x, z, island)

    return {
      x, z, at: d, island, heading: beam.heading,
      // Where the cross-arm has to reach
      beamX: beam.x, beamZ: beam.z, offset: sideways,
      road: clear.road, deck: clear.deck,
      clearance: Math.min(clear.road, clear.deck)
    }
  }

  let best = make(at)
  if (best.clearance >= MONORAIL_ROAD_CLEARANCE) return best

  // Along the beam first: a column directly under it is always tidier than
  // one on an arm, so the sideways options are only tried once sliding has
  // failed to find anywhere comfortable.
  for (let step = 2; step <= reach; step += 2) {
    for (const shift of [step, -step]) {
      const candidate = make(at + shift)
      if (candidate.clearance > best.clearance) best = candidate
    }
    if (best.clearance >= MONORAIL_ROAD_CLEARANCE) break
  }

  if (best.clearance >= MONORAIL_ROAD_CLEARANCE) return best

  for (const sideways of [8, -8, 11, -11, 14, -14]) {
    const candidate = make(at, sideways)
    if (candidate.clearance > best.clearance) best = candidate
    if (best.clearance >= MONORAIL_ROAD_CLEARANCE) break
  }

  return best
}

/**
 * How much room a pier has at a point: the distance to the nearest thing
 * you could be driving on.
 *
 * Roads on the island it stands on, AND the bridges, AND the roads across
 * them. The bridges are the part that was missed: a pier out over water used
 * to be given a free pass, on the reasoning that there are no roads at sea -
 * except that a bridge is a road at sea, and the beam crosses several of
 * them. Columns came down through the deck.
 */
export function pierClearance(worldX, worldZ, island = islandAt(worldX, worldZ)) {
  return Math.min(...Object.values(pierClearances(worldX, worldZ, island)))
}

/**
 * The same measurement, kept apart.
 *
 * `deck` is absolute: a column through a bridge deck is a hole in the road
 * you drive over, and no span length justifies it. `road` is a preference -
 * a column near a kerb is untidy, and much better than leaving a hundred
 * units of beam with nothing under it.
 */
export function pierClearances(worldX, worldZ, island = islandAt(worldX, worldZ)) {
  let road = Infinity
  let deck = Infinity

  if (island) {
    road = distanceToNearestRoad(
      getIslandRoads(island), worldX - island.x, worldZ - island.z)
  }

  // The decks. Measured against the rectangle, not the centre line, because
  // a bridge is 8.5 wide and a pier beside the middle of it is still on it.
  for (const bridge of getBridges()) {
    const dx = worldX - bridge.x
    const dz = worldZ - bridge.z
    const cos = Math.cos(bridge.rotationY)
    const sin = Math.sin(bridge.rotationY)

    // Into the bridge's own frame: along the deck, and across it
    const along = Math.abs(dz * cos + dx * sin)
    const across = Math.abs(dx * cos - dz * sin)

    // Past either end of the deck, the distance is to the end itself
    const overhang = Math.max(0, along - bridge.length / 2)
    const sideways = Math.max(0, across - bridge.width / 2)
    deck = Math.min(deck, Math.hypot(overhang, sideways))
  }

  // And the continuous roads that run across them, which reach a little
  // further inland than the deck does
  for (const path of getBridgeRoadPaths()) {
    deck = Math.min(deck,
      distanceToPath(path.points, worldX, worldZ) - path.width / 2)
  }

  return { road, deck }
}

/**
 * Where each station's stair tower comes down.
 *
 * The platform is 16 units up, so there has to be something joining it to
 * the pavement. It goes beside the platform rather than under it, and it
 * has to miss the roads - and the fountain, on the hub, where the station
 * lands squarely on the plaza.
 *
 * Every candidate is scored and the best wins, rather than the first
 * acceptable one, because on a dense island none of them is clear and
 * "least bad" is a better answer than "the first one I tried".
 */
export function getMonorailStationTowers(route = getMonorailRoute()) {
  if (!route) return []

  return route.stations.map((station) => {
    const island = station.island
    const roads = getIslandRoads(island)

    const fx = Math.sin(station.heading)
    const fz = Math.cos(station.heading)
    const sx = -fz
    const sz = fx

    let best = null

    for (const side of [1, -1]) {
      for (const along of [0, 6, -6, 11, -11]) {
        const x = station.x + fx * along + sx * MONORAIL_TOWER_OFFSET * side
        const z = station.z + fz * along + sz * MONORAIL_TOWER_OFFSET * side

        // On this island at all? A tower on the beach is worse than one
        // squeezed between two streets.
        const inland = inlandDistance(island, x - island.x, z - island.z)
        if (inland < 4) continue

        let score = Math.min(roadClearance(island, roads, x, z), 12)

        // Room for the fountain, wherever the plaza put it
        for (const d of island.districts || []) {
          if (d.type !== 'plaza') continue
          const fxx = island.x + (d.x || 0)
          const fzz = island.z + (d.z || 0) + PLAZA_FOUNTAIN_OFFSET
          const gap = Math.hypot(x - fxx, z - fzz) - PLAZA_FOUNTAIN_RADIUS
          if (gap < 3) score -= (3 - gap) * 4
        }

        if (!best || score > best.score) {
          best = { station, island, x, z, heading: station.heading, side, along, score }
        }
      }
    }

    // Nowhere on the island passed the inland test - put it beside the
    // platform and let it be seen, rather than dropping it and leaving a
    // station nobody could reach.
    return best || {
      station, island, heading: station.heading, side: 1, along: 0, score: -Infinity,
      x: station.x + sx * MONORAIL_TOWER_OFFSET,
      z: station.z + sz * MONORAIL_TOWER_OFFSET
    }
  })
}

/**
 * How tall something at this point is allowed to be, in world units.
 *
 * Infinity everywhere except in the strip under the beam, where it's the
 * beam's underside less the clearance - about 8 units.
 *
 * This is the answer to "make the line lower without it cutting through
 * anything". The line can't dodge the buildings, because the buildings
 * aren't there yet when the route is worked out: the towns are generated
 * afterwards, from the island's shape. What CAN happen is what happens under
 * a real elevated railway - the buildings beneath it are low ones.
 *
 * So this is consulted by everything that puts something on the ground, and
 * it decides how much room there is. Which also means the rule is stated
 * once, here, rather than as a height check copied into six prop functions
 * that would drift apart.
 */
export function monorailCeiling(route, x, z) {
  if (!route) return Infinity

  // Cheap reject first. The loop is 500-odd points and this is asked for
  // every building, tree and bench in the world.
  const near = distanceToPath(route.points, x, z)
  if (near > MONORAIL_CORRIDOR) return Infinity

  // Headroom above the GROUND, not above sea level. The beam stays level
  // while the land does not, so a building on a six-unit hill has six units
  // less room under it - and if this returned the same figure everywhere,
  // that building would grow straight through the line.
  //
  // Safe to ask the terrain from here: nothing the terrain is assembled from
  // consults the monorail's ceiling, so this cannot come back round on itself.
  return MONORAIL_HEIGHT - MONORAIL_BEAM_DEPTH - MONORAIL_CLEARANCE
    - groundHeight(x, z)
}

/**
 * How many floors will fit at this point.
 *
 * Buildings are the main thing the corridor has to shorten, and they're
 * built in whole storeys, so the rounding belongs here rather than in the
 * renderer - and the test can then check the answer for every plot in the
 * world without needing a browser.
 *
 * Returns 0 if not even one floor fits, which means don't build.
 */
export function monorailFloors(route, x, z, floors, floorHeight = 2.5, roof = 0.5) {
  const ceiling = monorailCeiling(route, x, z)
  if (ceiling === Infinity) return floors

  const fit = Math.floor((ceiling - roof) / floorHeight)
  return Math.max(0, Math.min(floors, fit))
}

/**
 * What an island is CALLED, for anything a player will read.
 *
 * Found while ironing out the vehicle names, and it is the same fault one
 * level up. Five places wrote `island.name || island.id`, and the HUB's name
 * is deliberately the empty string - it has no nameplate, because the sign in
 * its plaza says MIKE SUKHYUNG LEE instead. So all five fell through to the
 * id, and the internal word "hub" went on the screen in lower case: on the
 * monorail driver's panel while every other station read BLOG or SKILLS, and
 * inside "FIRE AT HUB" and "CAR CRASH AT HUB".
 *
 * `ZoneManager` was the one place that got it right, with
 * `island.name || id.toUpperCase()`. That rule now lives here, once, and the
 * hub has a real name - CENTRAL, which is what the middle station on a railway
 * is called and reads properly in a callout.
 *
 * Upper case, because that is what island names are in this world: ABOUT,
 * EXPERIENCE, SKILLS, STUNT PARK. An island added tomorrow without a `name`
 * gets a shouted id, which is wrong but not obviously broken - and
 * `tests/cityui.mjs` will say so.
 */
export function islandName(island) {
  if (!island) return ''
  return (island.name || island.id || '').toUpperCase()
}

/** Which island a world-space point is standing on, or null for open water. */
export function islandAt(x, z) {
  for (const island of ISLANDS) {
    if (inlandDistance(island, x - island.x, z - island.z) > 0) return island
  }
  return null
}

/**
 * Wrap a polyline up with its cumulative distances, so it can be walked at
 * a constant speed.
 *
 * Shared by the monorail and the shipping lanes. They're the same problem -
 * something moving along a fixed line at a known rate - and having one
 * implementation means a fix to the awkward end cases benefits both.
 */
export function measurePath(points) {
  const cumulative = [0]
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] +
      Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z))
  }
  return { points, cumulative, length: cumulative[cumulative.length - 1] }
}

/**
 * A point some distance along a measured path, with the direction of travel.
 *
 * `wrap` for a loop, where a train can keep counting up forever and never
 * needs to know it has been round. Without it the distance is clamped, so a
 * ship that overruns its voyage sits at the end rather than flying off.
 */
export function pointAlong(path, distance, wrap = false, smooth = false) {
  const { points, cumulative, length } = path
  if (points.length < 2) return { x: points[0].x, z: points[0].z, heading: 0 }

  let d = distance
  if (wrap) {
    d %= length
    if (d < 0) d += length
  } else {
    d = Math.max(0, Math.min(length, d))
  }

  // Walk to the span containing d. Start from an estimate rather than from
  // zero: this is asked for several times a frame, per vehicle.
  let i = Math.min(points.length - 2,
    Math.max(0, Math.floor((d / Math.max(length, 1e-9)) * (points.length - 1))))
  while (i > 0 && cumulative[i] > d) i--
  while (i < points.length - 2 && cumulative[i + 1] < d) i++

  const a = points[i]
  const b = points[i + 1]
  const span = cumulative[i + 1] - cumulative[i]
  const t = span > 1e-9 ? (d - cumulative[i]) / span : 0

  // THE HEADING IS INTERPOLATED FOR ANYTHING THAT MOVES, AND SNAPPED FOR
  // ANYTHING THAT IS BUILT. `smooth` is which.
  //
  // This used to be `atan2(b.x - a.x, b.z - a.z)` - the bearing of the segment
  // you happen to be standing on - which is PIECEWISE CONSTANT. The position
  // slid smoothly along the polyline and the heading jumped at every vertex.
  //
  // Mike, watching the traffic: "some of the driving mechanics (especially
  // with buses) seem a bit wonky. They kind of jitter or make jagged turns
  // when turning on the road. I think the problem may be the way the road is
  // curved and how the vehicles need to turn in accordance to the road shape."
  // That is exactly right, and "especially with buses" is the tell: a ring
  // road is resampled every few units, so a bus eleven units long swings its
  // whole length through the vertex angle in a single frame while a saloon
  // barely shows it. Everything that walks a path was doing it - the traffic,
  // the trains, the ships, and the aircraft on approach.
  //
  // The fix is the standard one: give each VERTEX a tangent, being the average
  // of the two segments meeting there, and interpolate between the two vertex
  // tangents across the span. Directions are averaged as vectors rather than
  // as angles, because angles wrap and an average of 179 and -179 degrees is
  // not zero.
  //
  // A straight path is unaffected to the last bit: every segment direction is
  // identical, so both tangents equal it and the interpolation is a no-op.
  //
  // WHY IT IS NOT THE DEFAULT. Layout asks this question too - where a station
  // faces, which way a bus stop points, where a forecourt goes - and a layout
  // decision wants the definite local fact, not an average with its
  // neighbours. Turned on everywhere, `tools/mapFingerprint.mjs` showed the
  // stations moving and one of them disappearing altogether: a rendering fix
  // had quietly relocated buildings. Motion is smoothed; construction is not.
  if (!smooth) {
    const out = {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      heading: Math.atan2(b.x - a.x, b.z - a.z)
    }
    if (a.y !== undefined || b.y !== undefined) {
      out.y = (a.y || 0) + ((b.y || 0) - (a.y || 0)) * t
    }
    return out
  }

  const last = points.length - 1
  const dirOf = (p, q) => {
    const dx = q.x - p.x
    const dz = q.z - p.z
    const len = Math.hypot(dx, dz)
    return len > 1e-9 ? { x: dx / len, z: dz / len } : null
  }
  // On a closed path the ends are neighbours, so the seam gets a real tangent
  // instead of a corner. A closed path repeats its first point at the end,
  // which is why the wrap steps over it.
  const closed = wrap && Math.hypot(points[0].x - points[last].x,
                                    points[0].z - points[last].z) < 1e-6
  const before = i > 0 ? i - 1 : (closed ? last - 1 : -1)
  const after = i + 2 <= last ? i + 1 : (closed ? 0 : -1)

  const here = dirOf(a, b) || { x: 0, z: 1 }
  const prev = before >= 0 ? dirOf(points[before], points[before + 1]) : null
  const next = after >= 0 ? dirOf(points[after], points[after + 1]) : null

  const blend = (u, v) => {
    if (!v) return u
    const x = u.x + v.x
    const z = u.z + v.z
    const len = Math.hypot(x, z)
    // A hairpin doubling straight back on itself averages to nothing. There is
    // no sensible tangent there, so keep the segment's own.
    return len > 1e-6 ? { x: x / len, z: z / len } : u
  }
  const tanA = blend(here, prev)
  const tanB = blend(here, next)

  const out = {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    heading: Math.atan2(tanA.x + (tanB.x - tanA.x) * t,
                        tanA.z + (tanB.z - tanA.z) * t)
  }

  // Height, when the path has any. Everything that used this before was flat -
  // ships on the sea, trains on a level beam, traffic on roads that carry
  // their own height per vertex - so `y` was simply dropped. An aircraft
  // asking this for its approach would have been told it was at sea level the
  // whole way down, and the descent would have been invisible.
  //
  // Interpolated here rather than left to whatever draws it: a descent is a
  // property of the route. Same reason the train timetable lives in this file.
  //
  // Note the distance along a path is still measured in the HORIZONTAL plane
  // (see measurePath), so a climb does not shorten the ground track. That is
  // what you want for a speed: it is a ground speed.
  if (a.y !== undefined || b.y !== undefined) {
    out.y = (a.y || 0) + ((b.y || 0) - (a.y || 0)) * t
  }

  return out
}

/** The monorail loop is a measured path that wraps. */
export function monorailPointAt(route, distance) {
  return pointAlong(route, distance, true, true)
}

/**
 * The trains, ready to run, spread evenly around the loop.
 *
 * Each one starts AT a station rather than at an arbitrary fraction of the
 * way round, so no train spends its first seconds braking for a stop it has
 * already half passed.
 *
 * A train is just a distance along the line and a countdown. Nothing here
 * knows what one looks like - World.js hangs the meshes off these and reads
 * the distance back every frame.
 */
export function makeMonorailTrains(route, count = MONORAIL_TRAINS) {
  if (!route || !route.stations.length) return []

  const trains = []
  const stride = Math.max(1, Math.floor(route.stations.length / count))

  for (let i = 0; i < count; i++) {
    const station = route.stations[(i * stride) % route.stations.length]
    trains.push({
      distance: station.at,
      // Staggered, so they don't all pull out of their platforms together
      dwell: MONORAIL_DWELL * (i / count),
      speed: 0,
      stops: 0
    })
  }

  return trains
}

/**
 * Advance one train by `delta` seconds.
 *
 * Speed comes from where the train IS, not from a timer: how far to the
 * next platform, how far since the last one, and how close the train ahead
 * is. That's what stops a train creeping past its station and halting in
 * mid air, which is exactly what a timed approach does the first time the
 * frame rate dips.
 *
 * `gapAhead` is the distance to the back of the train in front, or
 * Infinity if there isn't one worth worrying about.
 *
 * Mutates the train and returns it.
 */
export function stepMonorailTrain(route, train, delta, gapAhead = Infinity) {
  if (!route || !route.stations.length) return train

  if (train.dwell > 0) {
    train.dwell -= delta
    train.speed = 0
    return train
  }

  let ahead = Infinity
  let behind = Infinity

  for (const station of route.stations) {
    // The station the train is STANDING AT is a lap away, not nought away.
    //
    // Without the epsilon a train that has just finished its dwell reads the
    // platform it is on as zero distance ahead, stops for it again, and does
    // that forever: the trains never left their first station and the line
    // sat there looking like scenery.
    let gap = station.at - train.distance
    while (gap <= 1e-3) gap += route.length
    while (gap > route.length) gap -= route.length
    if (gap < ahead) ahead = gap

    let back = train.distance - station.at
    while (back < 0) back += route.length
    while (back >= route.length) back -= route.length
    if (back < behind) behind = back
  }

  const slowing = Math.min(1, Math.max(0.06, ahead / MONORAIL_BRAKING))
  const leaving = Math.min(1, Math.max(0.12, behind / MONORAIL_PULLAWAY))
  const following = Math.min(1, Math.max(0, (gapAhead - MONORAIL_HEADWAY) / MONORAIL_HEADWAY))

  train.speed = MONORAIL_SPEED * Math.min(slowing, leaving, following)

  // Close enough that another step would overshoot the platform: stop ON it
  if (ahead <= Math.max(train.speed * delta, 0.05)) {
    train.distance += ahead
    train.dwell = MONORAIL_DWELL
    train.speed = 0
    train.stops++
  } else {
    train.distance += train.speed * delta
  }

  while (train.distance >= route.length) train.distance -= route.length
  return train
}

/**
 * Move every train, working out each one's headway for it.
 *
 * The trains have to be dealt with together, because a train's speed
 * depends on the one in front. Doing them one at a time from the outside
 * meant every caller had to sort them first, and the renderer got it wrong.
 */
export function stepMonorailTrains(route, trains, delta) {
  if (!route || !trains.length) return trains

  // Length of a whole train, so the gap is measured to its BACK
  const rake = MONORAIL_CARS * MONORAIL_CAR_LENGTH

  for (const train of trains) {
    let gapAhead = Infinity

    for (const other of trains) {
      if (other === train) continue
      let gap = other.distance - rake - train.distance
      while (gap < 0) gap += route.length
      if (gap < gapAhead) gapAhead = gap
    }

    // The gap is worked out for EVERY train including the driven one, because
    // the driven one's signal depends on it - but the timetable does not then
    // move it. Mike: "we'll be spawning into an existing train", so one of the
    // three stops obeying the schedule and starts obeying the player, and the
    // other two go on running around it.
    train.gapAhead = gapAhead
    if (train.driven) continue

    stepMonorailTrain(route, train, delta, gapAhead)
  }

  return trains
}

/**
 * The whole drivable network, in world coordinates.
 *
 * Returns:
 *   segments - every road in the world, as a world-space polyline, with
 *              where it came from so the editor can point at it
 *   nodes    - every place segments touch: { x, z, segments: [i, …] }
 *
 * This is DERIVED, never stored. Connections that live in the data go
 * stale the moment you drag an island; connections worked out from where
 * the roads actually are cannot. It costs a little to recompute and is
 * always right.
 *
 * A node with two or more segments is a junction. A node with one is a
 * dead end - which the editor draws differently, because a road you meant
 * to join to something and didn't is the mistake worth catching.
 *
 * Anything wanting to drive a car around later wants this: nodes are
 * where you can choose a direction, segments are what you follow.
 */
export function getRoadNetwork() {
  const segments = []

  for (const island of ISLANDS) {
    for (const road of getIslandRoads(island)) {
      // Approach roads are drawn as part of the bridge run, so taking
      // them here as well would double every one of them up.
      if (road.auto) continue

      // The player's drive is not part of the traffic network. It is a
      // private road: no lane is built on it, so no AI vehicle can ever be
      // put on one, and it gets no signals - see getGarageDriveway().
      if (road.driveway) continue

      segments.push({
        points: road.points.map(p => ({ x: island.x + p.x, z: island.z + p.z })),
        island: island.id,
        // Carried through because the traffic needs it: a lane sits a
        // quarter of the road's width off the centre line, so a car on a
        // 5.5-wide street and one on an 8.5-wide bridge are not the same
        // distance from the middle.
        width: road.width || DEFAULT_ROAD_WIDTH,
        kind: road.ring ? 'ring' : road.spur ? 'spur' : 'road',
        closed: !!road.ring
      })
    }
  }

  for (let i = 0; i < BRIDGES.length; i++) {
    const path = getBridgeRoadPaths()[i]
    if (!path) continue
    segments.push({
      points: path.points,
      island: null,
      width: path.width || DEFAULT_BRIDGE_WIDTH,
      kind: 'bridge',
      bridge: BRIDGES[i],
      closed: false
    })
  }

  // The airport. Both pieces go in, so the traffic drives out there and the
  // missions can route to it - the alternative is a road nothing uses, which
  // reads as scenery rather than as part of the town.
  const causeway = getCausewayRoadPath()
  if (causeway) {
    segments.push({
      points: causeway.points,
      island: null,
      width: causeway.width,
      kind: 'causeway',
      closed: false
    })
  }

  const apron = getApronRoad()
  if (apron) {
    const way = getAirportCauseway()
    const loop = loopFrom(apron.points, way && way.landing)

    // TWO HALVES, not one loop, and the reason is what happens at the
    // causeway junction. A closed segment with a single cut on it becomes ONE
    // piece running from that cut all the way round to itself - so every
    // lane-end at the airport, both directions of the loop and both of the
    // causeway, meets at the same node, and the only decision anywhere on the
    // platform is 600 units after the last one. Splitting the loop opposite
    // the causeway gives it a second junction and halves the distance between
    // choices, which is what the rest of the map looks like.
    const cut = Math.floor((loop.length - 1) / 2)
    const halves = [loop.slice(0, cut + 1), loop.slice(cut)]

    for (const points of halves) {
      segments.push({
        points,
        island: null,
        width: apron.width,
        kind: 'apron',
        closed: false
      })
    }
  }

  return buildNetwork(segments)
}

/**
 * Work out where a set of road polylines join each other.
 *
 * Split out from getRoadNetwork so the map editor can feed in the roads
 * it is currently drawing - including ones you haven't saved yet - and
 * get connections worked out by exactly the same code the game uses.
 *
 * @param {Array<{points, closed}>} segments  world-space polylines
 */
export function buildNetwork(segments) {
  // A node wherever segment ends land on, or near, another segment.
  const TOLERANCE = NODE_MERGE_TOLERANCE
  const nodes = []

  const addNode = (x, z, index) => {
    const existing = nodes.find(n => Math.hypot(n.x - x, n.z - z) < TOLERANCE)
    if (existing) {
      if (!existing.segments.includes(index)) existing.segments.push(index)
      return existing
    }
    const node = { x, z, segments: [index] }
    nodes.push(node)
    return node
  }

  segments.forEach((seg, i) => {
    const ends = seg.closed
      ? []                                  // a loop has no loose ends
      : [seg.points[0], seg.points[seg.points.length - 1]]

    for (const end of ends) {
      const node = addNode(end.x, end.z, i)

      // Anything else passing within a road's width of this end counts as
      // joined - that's what a T-junction is.
      segments.forEach((other, k) => {
        if (k === i) return
        const near = nearestOnPath(other.points, end.x, end.z)
        if (near && Math.hypot(near.x - end.x, near.z - end.z) <= TOLERANCE) {
          if (!node.segments.includes(k)) node.segments.push(k)
        }
      })
    }
  })

  // Crossings, for roads that pass through each other rather than end
  segments.forEach((a, i) => {
    segments.forEach((b, k) => {
      if (k <= i) return
      for (let p = 1; p < a.points.length; p++) {
        for (let q = 1; q < b.points.length; q++) {
          const hit = segmentIntersection(
            a.points[p - 1], a.points[p], b.points[q - 1], b.points[q]
          )
          if (hit) {
            const node = addNode(hit.x, hit.z, i)
            if (!node.segments.includes(k)) node.segments.push(k)
          }
        }
      }
    })
  })

  return { segments, nodes }
}

/**
 * Where traffic signals belong, island-local.
 *
 * Not simply "every junction": the crossing maths finds several contact
 * points where a street meets the ring at an angle, and signalling each
 * of them put a dozen poles in one place. Junctions within
 * SIGNAL_MERGE_DISTANCE are one junction as far as a driver is concerned.
 *
 * Each signal reports its `arms` - one per approach. A crossroads has
 * four, a T has three, and a bend has two and gets no lights at all.
 * That's what stops a plain corner sprouting signals.
 */
/**
 * The signals, cached per island - and this is load-bearing, not an
 * optimisation.
 *
 * `getTrafficSignals()` built a fresh set of objects on every call, and TWO
 * separate callers rely on them: `getLaneNetwork()` hangs one on each lane so
 * the cars know what to obey, and `World.createIslands()` keeps another so the
 * lamps know what to show. Two object graphs describing the same junctions.
 *
 * That was harmless while a signal was a pure function of the clock - both
 * copies computed the same answer from `elapsed` and `offset`, so nobody could
 * tell. It stops being harmless the moment a signal has STATE. A junction that
 * decides to hold its green because the other arm is empty has to make that
 * decision once, and the cars and the lamps have to read the same decision, or
 * you get cars crossing on a red the lamp is not showing - which is exactly
 * what the comment above `signalState()` says this project already fixed once.
 *
 * So: one set of objects per island, handed to both. It is also a good deal
 * faster - building them across the six islands took about 700ms every time
 * anything asked.
 */
/**
 * KEYED BY THE ISLAND OBJECT, not by its id, and that is not fussiness.
 *
 * `tests/streetedit.mjs` calls this twice with two `structuredClone`s of the
 * same island - one before an edit and one after - to check what the edit did
 * to the signals. Both clones carry id 'projects'. An id-keyed cache hands the
 * second call the FIRST one's answer and the test compares a number with
 * itself, passing whatever happens. A WeakMap sees two objects and builds two
 * answers, while the real ISLANDS members stay the same objects from one call
 * to the next, which is all the sharing this needs.
 *
 * Weak so a discarded clone does not pin its signals for the session.
 */
let signalCache = new WeakMap()

export function getTrafficSignals(island) {
  if (signalCache.has(island)) return signalCache.get(island)
  const built = buildTrafficSignals(island)
  signalCache.set(island, built)
  return built
}

/**
 * Forget the cached signals. The editor needs this after an edit.
 *
 * A WeakMap cannot be cleared, so the map itself is replaced - which drops
 * every entry at once and lets the old ones be collected.
 */
export function invalidateSignals() {
  signalCache = new WeakMap()
}

function buildTrafficSignals(island) {
  // A closed course has no traffic to control, so it gets no lights - and
  // no zebra crossings, which World.js hangs off the signals. A red light
  // on a racing circuit is a prop in the middle of the track.
  if (island.noTraffic) return []
  // Bridge approaches count. They're marked `auto` because they're drawn
  // as part of the continuous bridge run rather than separately, but where
  // one meets the ring a driver arrives at a T-junction and expects to be
  // told what to do. Leaving them out was why the hub had no lights at
  // all: its five junctions each saw only the ring, so only two arms.
  const roads = getIslandRoads(island)
    .filter(r => r.street || r.ring || r.auto || r.spur)
  if (!roads.length) return []

  // Cluster the raw junctions
  const clusters = []
  for (const j of getIslandJunctions(island)) {
    const near = clusters.find(c =>
      Math.hypot(c.x - j.x, c.z - j.z) < SIGNAL_MERGE_DISTANCE)

    if (near) {
      near.members.push(j)
      near.x = near.members.reduce((a, m) => a + m.x, 0) / near.members.length
      near.z = near.members.reduce((a, m) => a + m.z, 0) / near.members.length
      near.radius = Math.max(near.radius, j.radius)
    } else {
      clusters.push({ x: j.x, z: j.z, radius: j.radius, members: [j] })
    }
  }

  // THEN SETTLE THEM, because one greedy pass does not.
  //
  // Adding a member moves the cluster's centre, and a centre that has moved can
  // finish inside SIGNAL_MERGE_DISTANCE of a cluster it was outside when it
  // was formed. On the sparse map that never happened - the junctions were
  // nowhere near each other. On the denser one the hub ended with two signals
  // 18.6 units apart, and "signals no closer than the distance at which two
  // junctions are one junction" is the whole meaning of the constant.
  //
  // Merged pairwise until nothing moves, which terminates because every pass
  // that changes anything removes a cluster.
  for (let pass = 0; pass < 40; pass++) {
    let merged = false

    for (let i = 0; i < clusters.length && !merged; i++) {
      for (let k = i + 1; k < clusters.length && !merged; k++) {
        const a = clusters[i]
        const b = clusters[k]
        if (Math.hypot(a.x - b.x, a.z - b.z) >= SIGNAL_MERGE_DISTANCE) continue

        a.members.push(...b.members)
        a.x = a.members.reduce((s, m) => s + m.x, 0) / a.members.length
        a.z = a.members.reduce((s, m) => s + m.z, 0) / a.members.length
        a.radius = Math.max(a.radius, b.radius)
        clusters.splice(k, 1)
        merged = true
      }
    }

    if (!merged) break
  }

  const signals = []

  for (const cluster of clusters) {
    const arms = []

    // LIGHTS BELONG ON ARTERIALS, and nowhere else.
    //
    // A signal at every place two side streets cross is not how a town works
    // and it is not how this one drove. When the grid went from nine streets
    // to twenty-eight the signal count went from 22 to 65, and the ones that
    // appeared were the worst of them: minor crossroads where two streets meet
    // at whatever angle the sweep happened to produce, close enough together
    // that a car clearing one arrived at the next on a red.
    //
    // The ring, the bridge approaches and the road out to the quay are the
    // arterials - everything a driver crossing the island is actually on. A
    // junction with none of them in it is a give-way junction, which the
    // traffic already handles, and which is what a real minor crossroads is.
    let arterial = false

    for (const road of roads) {
      let nearest = Infinity
      let index = 0
      road.points.forEach((p, i) => {
        const d = Math.hypot(p.x - cluster.x, p.z - cluster.z)
        if (d < nearest) { nearest = d; index = i }
      })
      if (nearest > cluster.radius + SIGNAL_MERGE_DISTANCE * 0.7) continue

      if (road.ring || road.auto || road.spur) arterial = true

      const tan = tangentAt(road.points, cluster.x, cluster.z)
      if (!tan) continue

      // A road that STOPS here is one approach. A road that carries on
      // through is two. Counting every road as two was what turned every
      // T-junction into a four-way.
      const fromStart = index
      const fromEnd = road.points.length - 1 - index
      const terminates = !road.closed &&
        Math.min(fromStart, fromEnd) < road.points.length * 0.12

      // The road comes with the arm. An arm is an approach, an approach is a
      // road, and everything downstream - the pole, the stop line, the zebra
      // crossing - is about that road rather than about a bearing. Carrying it
      // is what lets the crossing be placed ON the road instead of at an
      // offset along a direction that may or may not still be on one.
      const sides = terminates
        ? [fromStart < fromEnd ? -1 : 1]
        : [1, -1]

      for (const sign of sides) {
        // Pick the side using the tangent at the junction, then TAKE THE
        // DIRECTION FROM WHERE THE CROSSING ACTUALLY IS.
        //
        // `tangentAt(road, cluster)` is the road's direction at the cluster's
        // CENTRE, and a merged cluster's centre is a centroid - it is not on
        // any of its roads. On a curving ring that centre can be metres from
        // the kerb, so the tangent came from a point further round the loop
        // than the approach it was meant to describe: ABOUT and EXPERIENCE
        // both produced arms 70 to 83 degrees off the carriageway their own
        // crossing was painted across, and both roads involved were the ring.
        //
        // Re-derived here, the arm's direction is the road's direction at the
        // point the approach is measured from, so the two cannot disagree -
        // and the merge below, the pole, the phase and the stop line all get
        // the better number for free.
        const seed = { x: tan.x * sign, z: tan.z * sign, road }
        const at = crossingSpot(cluster, seed)
        const there = tangentAt(road.points, at.x, at.z) || tan
        const away = (at.x - cluster.x) * there.x + (at.z - cluster.z) * there.z
        const flip = away >= 0 ? 1 : -1

        arms.push({ x: there.x * flip, z: there.z * flip, road, at })
      }
    }

    // Merge approaches pointing much the same way. Two roads crossing at
    // a shallow angle arrive from nearly the same direction, and a driver
    // reads that as one approach - two poles side by side just look like a
    // mistake.
    const distinct = []
    for (const arm of arms) {
      const same = distinct.find(d =>
        d.x * arm.x + d.z * arm.z > Math.cos((ARM_MERGE_ANGLE * Math.PI) / 180))
      if (!same) distinct.push(arm)
    }

    // Work out where each pole actually stands.
    //
    // Offsetting a fixed amount sideways from the junction centre put half
    // of them in the middle of the carriageway: the junction disc is 3.5
    // units across but the roads are 5.5 to 7 wide. So step outwards until
    // the spot is genuinely clear of every road, and drop the pole if no
    // such spot exists.
    const withPoles = []

    for (const arm of distinct) {
      const pole = clearSpotBeside(island, cluster, arm, roads)
      if (pole) withPoles.push({ ...arm, pole })
    }

    if (arterial && withPoles.length >= 3) {
      // Two phases: arms roughly in line with the first one share a phase,
      // everything else takes the other. That's what makes the crossing
      // flows complementary rather than decorative.
      //
      // Assigned HERE rather than in the renderer, because the cars have to
      // agree with the lamps about who has a green. When each worked it out
      // for itself there was nothing keeping them in step.
      const base = withPoles[0]
      for (const arm of withPoles) {
        arm.group = Math.abs(base.x * arm.x + base.z * arm.z) > 0.7 ? 0 : 1
      }

      signals.push({
        x: cluster.x, z: cluster.z, radius: cluster.radius, arms: withPoles,

        // THE MUTABLE PART, IN A BOX OF ITS OWN - and the box is the point.
        //
        // `attachSignals()` builds a world-space copy of every signal with a
        // spread, because the lanes need world coordinates and these are
        // island-local. A spread is SHALLOW, so the copy and the original end
        // up holding the same `control` object while everything else about
        // them differs. That is exactly what is wanted: the cars read the
        // copy, `World` lights its lamps from the original, and both see one
        // set of phases.
        //
        // Putting `phase` directly on the signal was the first attempt and it
        // silently did nothing - the spread copied the value, the cars drove
        // one cycle and the lamps showed another. Verified after the fix: 40
        // signals reached from the lanes, 40 from the islands, 40 sharing a
        // control.
        control: { phase: undefined, since: 0, changeAt: undefined, clearFor: 0 },
        // Where this junction is in its cycle, derived from where it is in
        // the world. It used to come from the renderer's random number
        // generator, which meant nothing outside the renderer could know it.
        offset: (hashString(
          `${island.id}:${Math.round(cluster.x)}:${Math.round(cluster.z)}`
        ) % 1000) / 1000 * TRAFFIC_CYCLE
      })
    }
  }

  return signals
}

/** How far past the junction patch a crossing is painted. */
export const CROSSING_SETBACK = 2.6

/**
 * Where an approach's zebra crossing goes: ON THE ROAD THAT APPROACH IS,
 * just clear of the junction patch.
 *
 * It used to be `cluster + arm * (radius + setback)` - a fixed step along a
 * bearing - and on a sparse map that was the same thing, because six units
 * from a junction there was only one road to be on. On the denser grid it
 * stopped being the same thing: several roads pass within a few units of a
 * junction, so the point landed on a road the arm had nothing to do with. The
 * town test measured an arm 88 degrees off the carriageway its own crossing
 * was painted across.
 *
 * Walked along the road instead, outward from the junction in the arm's
 * direction, until far enough out. The crossing is then on that road by
 * construction whatever the road does, and the stripes - which take their
 * angle from the road - are square to it for the same reason.
 *
 * Falls back to the old offset when an arm has no road, which happens only if
 * a caller builds one by hand.
 */
function crossingSpot(cluster, arm) {
  const want = cluster.radius + CROSSING_SETBACK
  const road = arm.road

  if (!road || !road.points || road.points.length < 2) {
    return { x: cluster.x + arm.x * want, z: cluster.z + arm.z * want }
  }

  // WHERE THE ROAD CROSSES A CIRCLE of radius `want` about the junction,
  // taking the crossing that lies the way the arm points.
  //
  // Walking the vertices outward from the nearest one was tried first and is
  // wrong on a ring, which is closed and has no outward: the walk runs off the
  // end of the array and stops at whichever vertex that happens to be. A road
  // passing a junction crosses that circle twice - once on each side - and the
  // arm is precisely the thing that says which of the two is this approach.
  let found = null
  let bestDot = -Infinity

  for (let i = 1; i < road.points.length; i++) {
    const a = road.points[i - 1]
    const b = road.points[i]
    const da = Math.hypot(a.x - cluster.x, a.z - cluster.z)
    const db = Math.hypot(b.x - cluster.x, b.z - cluster.z)
    if ((da < want) === (db < want)) continue      // no crossing on this span

    const t = Math.abs(db - da) < 1e-9 ? 0 : (want - da) / (db - da)
    const p = {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t
    }

    const len = Math.hypot(p.x - cluster.x, p.z - cluster.z) || 1
    const dot = ((p.x - cluster.x) / len) * arm.x + ((p.z - cluster.z) / len) * arm.z
    if (dot > bestDot) { bestDot = dot; found = p }
  }

  // Nothing crossed it: the road ends inside the circle, which makes it a stub
  // off this junction. Its far end is the best a crossing can do.
  if (!found) {
    let far = road.points[0]
    let best = -1
    for (const p of road.points) {
      const d = Math.hypot(p.x - cluster.x, p.z - cluster.z)
      const len = d || 1
      const dot = ((p.x - cluster.x) / len) * arm.x + ((p.z - cluster.z) / len) * arm.z
      if (dot > 0 && d > best) { best = d; far = p }
    }
    return { x: far.x, z: far.z }
  }

  return found
}

/**
 * A spot for a signal pole beside an approach: back from the junction and
 * off to the right, stepped outwards until it clears every carriageway.
 *
 * Returns null if nothing within reach is clear, which is better than
 * planting a pole in the road.
 */
function clearSpotBeside(island, cluster, arm, roads) {
  // Candidates in order of preference: near the junction and to the right
  // of oncoming traffic first, then further back, then the left side.
  //
  // Only searching one side at one setback failed at exactly the junctions
  // that matter most - where a bridge approach meets the ring, there's
  // another carriageway on the right, so no spot was found and the whole
  // junction went unsignalled.
  for (const back of [3.4, 6, 9, 12]) {
    for (const hand of [-1, 1]) {
      for (let side = 3; side <= 15; side += 0.75) {
        const reach = cluster.radius + back
        const x = cluster.x + arm.x * reach + arm.z * side * hand
        const z = cluster.z + arm.z * reach - arm.x * side * hand

        // Round FIRST, then test. Rounding after the test can shift the
        // pole by up to 0.05 and push a borderline spot back into the road.
        const spot = { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 }
        // Against the roads AND the junction patches - a signal pole stands
        // right next to a junction by definition, which is exactly where the
        // patch reaches past the road's edge. See distanceToAsphalt().
        if (distanceToNearestRoad(roads, spot.x, spot.z) >= POLE_CLEARANCE &&
            distanceToAsphalt(island, spot.x, spot.z) >= POLE_CLEARANCE &&
            // And ON THE ISLAND. The junction where a bridge meets the ring
            // is near the coast by definition, and a spot far enough back
            // along the approach to clear the ring can be past the shore -
            // where the only thing to stand on is the bridge deck, which is
            // a road. One pole on the hub did exactly that.
            inlandDistance(island, spot.x, spot.z) >= 1.5) {
          return spot
        }

        // NOT filtered against blocksStationEntrance(), and it was tried.
        //
        // Three of the world's hundred and thirty signal poles do stand in a
        // station's way, and rejecting those spots here works - this function
        // already searches four setbacks on both sides, so the pole simply
        // moves. What does not work is FINDING OUT: getStations() sites its
        // stations by asking the terrain how high the ground is, and
        // getIslandTerrain() asks getStations() back for the station terraces.
        // The existing cycle is broken by a provisional terrain cached
        // half-way through; adding a third caller here re-enters it before
        // that cache exists and the world never finishes loading.
        //
        // The bus stops and the street lamps - which is what was actually
        // standing across the hospital doors - are filtered where they are
        // placed, and both of those are downstream of the stations rather than
        // upstream of them.
      }
    }
  }

  return null
}

/**
 * Every place two roads on an island meet or cross, island-local.
 *
 * A road is a ribbon with square ends. Where one runs into another they
 * overlap in a rough T with visible corners, and where two cross at an
 * angle the outer corners of the crossing are left bare. Laying a disc of
 * the same asphalt at each of these points covers both cases - and because
 * the whole surface is one flat colour at one height, the disc is
 * invisible except for the corner it fills.
 *
 * Returns { x, z, radius }. Nearby hits are merged so a spur meeting a
 * ring produces one junction rather than a cluster.
 */
export function getIslandJunctions(island) {
  const roads = getIslandRoads(island)
  const hits = []

  for (let a = 0; a < roads.length; a++) {
    for (let b = a + 1; b < roads.length; b++) {
      // Big enough to reach the CORNERS of the crossing, not just the
      // edge of the wider road. Two roads crossing at right angles form a
      // diamond whose corners sit hypot(wA/2, wB/2) from the centre -
      // using max(w)/2 left those corners bare, which is what read as one
      // road's surface overlapping the other's.
      const radius = Math.hypot(roads[a].width / 2, roads[b].width / 2) + 0.6

      for (const point of pathCrossings(roads[a].points, roads[b].points, radius)) {
        hits.push({ ...point, radius })
      }
    }
  }

  // Merge anything closer together than a road is wide
  const merged = []
  for (const hit of hits) {
    const near = merged.find(m =>
      Math.hypot(m.x - hit.x, m.z - hit.z) < Math.max(m.radius, hit.radius))

    if (near) {
      near.radius = Math.max(near.radius, hit.radius)
    } else {
      merged.push({ ...hit })
    }
  }

  return merged
}

/**
 * Where two polylines cross, plus where one simply ends on the other -
 * which is the common case here, a spur running into the ring.
 */
function pathCrossings(pathA, pathB, tolerance) {
  const out = []

  for (let i = 1; i < pathA.length; i++) {
    for (let k = 1; k < pathB.length; k++) {
      const hit = segmentIntersection(
        pathA[i - 1], pathA[i], pathB[k - 1], pathB[k]
      )
      if (hit) out.push(hit)
    }
  }

  // A spur that stops just short of the ring never technically crosses it,
  // so check both endpoints against the other path too.
  for (const [path, other] of [[pathA, pathB], [pathB, pathA]]) {
    for (const end of [path[0], path[path.length - 1]]) {
      const near = nearestOnPath(other, end.x, end.z)
      if (near && Math.hypot(near.x - end.x, near.z - end.z) <= tolerance) {
        out.push({ x: end.x, z: end.z })
      }
    }
  }

  return out
}

/** Where two line segments cross, or null. */
function segmentIntersection(p1, p2, p3, p4) {
  const d1x = p2.x - p1.x, d1z = p2.z - p1.z
  const d2x = p4.x - p3.x, d2z = p4.z - p3.z

  const denom = d1x * d2z - d1z * d2x
  if (Math.abs(denom) < 1e-12) return null // parallel

  const t = ((p3.x - p1.x) * d2z - (p3.z - p1.z) * d2x) / denom
  const u = ((p3.x - p1.x) * d1z - (p3.z - p1.z) * d1x) / denom

  if (t < 0 || t > 1 || u < 0 || u > 1) return null
  return { x: p1.x + d1x * t, z: p1.z + d1z * t }
}

export function approachControls(island, dx, dz, def, bridges = BRIDGES) {
  const dist = Math.hypot(dx, dz)
  const ux = dx / dist
  const uz = dz / dist
  const shore = shoreDistance(island, dx, dz)
  const reach = Math.max(2, shore - 1)
  const landing = { x: ux * reach, z: uz * reach }

  const stored = getApproach(island, def)
  if (stored) {
    // The first point is where the road meets the bridge deck. It is
    // pinned to the landing whatever the saved file says, because a road
    // that starts anywhere else tears open a hole at the join - and a
    // stale saved point is exactly what you'd get after moving an island.
    const points = stored.points.map(p => ({ x: p.x, z: p.z }))
    points[0] = landing
    return points
  }

  // Where the road is heading: the near side of the ring if there is one,
  // otherwise the middle as before.
  const ring = getIslandRing(island)
  const target = ring
    ? nearestOnPath(ring, landing.x, landing.z) || { x: 0, z: 0 }
    : { x: 0, z: 0 }

  const curve = island.roadCurve !== undefined ? island.roadCurve : DEFAULT_ROAD_CURVE
  const seed = hashString(island.id) + landingIndex(island, def, bridges) * 37

  // A spur onto a ring is short. Bowing it as hard as a full run to the
  // centre would make it wander noticeably on its way to a target only a
  // few units away, so the bow is eased off for short roads.
  const runLength = Math.hypot(target.x - landing.x, target.z - landing.z)
  const eased = curve * Math.min(1, runLength / 18)

  return bowedPath(landing, target, eased, seed)
}

/**
 * The island's hand-edited approach for one bridge, if it has one.
 *
 * These live in the island's ordinary `roads` array, marked with
 * `approachTo: '<island id>'`:
 *
 *   roads: [
 *     { approachTo: 'hub', points: [ {x,z}, {x,z}, ... ] }
 *   ]
 *
 * Keeping them there rather than in a separate list means the map editor
 * can select, drag and delete them with the machinery it already has -
 * and deleting one simply hands the road back to the generator.
 */
export function getApproach(island, def) {
  if (!island || !def || !Array.isArray(island.roads)) return null

  const otherId = def.from === island.id ? def.to : def.from
  const found = island.roads.find(r => r.approachTo === otherId)

  return found && Array.isArray(found.points) && found.points.length >= 2
    ? found
    : null
}

/** The approach road on one island, as world-space points. */
function approachPath(island, dx, dz, def, towardCentre) {
  const dist = Math.hypot(dx, dz)
  const ux = dx / dist
  const uz = dz / dist
  const shore = shoreDistance(island, dx, dz)

  if (island.noAutoRoad && !getApproach(island, def)) {
    return [{ x: island.x + ux * shore, z: island.z + uz * shore }]
  }

  const controls = approachControls(island, dx, dz, def)
  const sampled = sampleSpline(controls, { samplesPerSpan: ROAD_SMOOTHNESS })

  // Sampled shore -> centre. Reverse when we want centre -> shore.
  const ordered = towardCentre ? sampled : [...sampled].reverse()
  return ordered.map(p => ({ x: island.x + p.x, z: island.z + p.z }))
}

/**
 * One continuous road per bridge, in world coordinates:
 *
 *   island A centre -> A shore -> across the bridge -> B shore -> B centre
 *
 * Built as a single path so there is no join between the island road and
 * the bridge deck. The corners where they meet are rounded off, and the
 * bridge span is sampled densely enough that the smoothing leaves it
 * straight - a road that wandered off a rigid deck would look worse than
 * the seam it replaced.
 */
export function getBridgeRoadPaths() {
  const paths = []

  for (const def of BRIDGES) {
    const a = getIsland(def.from)
    const b = getIsland(def.to)
    if (!a || !b) continue

    const dx = b.x - a.x
    const dz = b.z - a.z
    const dist = Math.hypot(dx, dz)
    if (dist === 0) continue

    const ux = dx / dist
    const uz = dz / dist
    const aShore = shoreDistance(a, dx, dz)
    const bShore = shoreDistance(b, -dx, -dz)

    const points = []

    // Down island A, centre first
    points.push(...approachPath(a, dx, dz, def, false))

    // Straight across the bridge. Several points keep it straight through
    // the smoothing pass.
    //
    // These MUST pick up exactly where the approach roads left off. The
    // deck itself starts slightly further back (shore - 1.5) so it tucks
    // under the land, but starting the road there would send it half a
    // unit backwards - a cusp, which collapses the ribbon to zero width
    // and leaves a hole across the road.
    const startDist = Math.max(2, aShore - 1)
    const endDist = dist - Math.max(2, bShore - 1)
    const span = endDist - startDist

    if (span > 0) {
      const steps = Math.max(2, Math.round(span / 2.5))
      for (let i = 0; i <= steps; i++) {
        const t = startDist + span * (i / steps)
        points.push({ x: a.x + ux * t, z: a.z + uz * t })
      }
    }

    // Up island B, ending at its centre
    points.push(...approachPath(b, -dx, -dz, def, true))

    // Even out the spacing before smoothing. The approach roads arrive
    // finely sampled and the bridge span coarsely, and a corner only gets
    // rounded over about the length of its neighbouring segments - so
    // where points are packed tightly the junction stays sharp, and a
    // sharp corner pinches the road ribbon shut.
    paths.push({
      // AN ARTERY. Every crossing between two islands carries the whole of
      // the traffic between them, with no way round - lane 164, a 156-unit
      // bridge lane, is the single worst lane in the world for stopped time.
      points: smoothRoad(points, ARTERIAL_WIDTH),
      width: ARTERIAL_WIDTH
    })
  }

  return paths
}

/** Turn 'centre' or { x, z } into a plain point. */
function resolvePoint(point) {
  if (point === 'centre' || point === 'center') return { x: 0, z: 0 }
  if (point && typeof point.x === 'number' && typeof point.z === 'number') {
    return { x: point.x, z: point.z }
  }
  return null
}

/**
 * Shortest distance from an island-local point to any ASPHALT on that island:
 * the roads, and the round patches laid where two of them meet.
 *
 * `distanceToNearestRoad()` below answers for the roads alone, and every
 * placer in World.js asked it. But where two roads cross, World.buildJunction()
 * lays a disc of asphalt whose radius reaches the CORNERS of the crossing -
 * `hypot(wA/2, wB/2) + 0.6` - so at a right-angled crossing of two 7-unit
 * streets the asphalt extends 5.5 from the junction's centre where the roads
 * alone reach 3.5. A lamp, a tree or a bench placed just off a road's edge
 * near a junction was placed on that disc. tools/sweep.mjs found eight.
 *
 * The junctions are cached per island because this is asked hundreds of times
 * while a town is dressed and getIslandJunctions() is not cheap.
 */
const junctionCache = new WeakMap()

export function distanceToAsphalt(island, localX, localZ) {
  let best = distanceToNearestRoad(getIslandRoads(island), localX, localZ)

  let junctions = junctionCache.get(island)
  if (!junctions) {
    junctions = getIslandJunctions(island)
    junctionCache.set(island, junctions)
  }
  for (const j of junctions) {
    const d = Math.hypot(localX - j.x, localZ - j.z) - j.radius
    if (d < best) best = d
  }
  return best
}

/**
 * Shortest distance from an island-local point to any road on that island.
 * World.js uses this to keep props from spawning in the road - and should
 * usually ask distanceToAsphalt() instead, which also knows about the
 * junction patches.
 */
export function distanceToNearestRoad(roads, localX, localZ) {
  let best = Infinity

  for (const road of roads) {
    // Distance to the curve itself, then back off by half the road width
    const dist = distanceToPath(road.points, localX, localZ) - road.width / 2
    if (dist < best) best = dist
  }

  return best
}

/** Half-extent of the whole map, so the minimap can auto-fit any layout. */
export function getMapExtent() {
  let max = 1
  for (const island of ISLANDS) {
    max = Math.max(max, Math.hypot(island.x, island.z) + islandReach(island))
  }
  return max * 1.08 // a little breathing room
}

/**
 * Sanity-check the map and report problems in the console.
 * Called once at startup so hand-editing fails loudly instead of
 * silently producing a broken world.
 */
export function validateLayout() {
  const problems = []
  const warnings = []
  const ids = new Set()

  for (const island of ISLANDS) {
    if (ids.has(island.id)) problems.push(`Duplicate island id: "${island.id}"`)
    ids.add(island.id)

    if (typeof island.x !== 'number' || typeof island.z !== 'number') {
      problems.push(`Island "${island.id}" is missing x/z`)
    }
    if (!island.radius || island.radius <= 0) {
      problems.push(`Island "${island.id}" needs a positive radius`)
    }
  }

  // Overlapping landmasses. Checked along the line between the two
  // centres, using each island's real coastline rather than its radius,
  // so a long thin island doesn't false-alarm on its narrow axis.
  for (let i = 0; i < ISLANDS.length; i++) {
    for (let j = i + 1; j < ISLANDS.length; j++) {
      const a = ISLANDS[i]
      const b = ISLANDS[j]
      const dx = b.x - a.x
      const dz = b.z - a.z
      const centreDist = Math.hypot(dx, dz)
      if (centreDist === 0) {
        problems.push(`Islands "${a.id}" and "${b.id}" sit on the same spot`)
        continue
      }

      const gap = centreDist - shoreDistance(a, dx, dz) - shoreDistance(b, -dx, -dz)

      if (gap < 0) {
        problems.push(
          `Islands "${a.id}" and "${b.id}" overlap by ${(-gap).toFixed(1)} units`
        )
      } else if (gap < 4) {
        warnings.push(
          `Islands "${a.id}" and "${b.id}" are only ${gap.toFixed(1)} units apart - ` +
          `their bridge will be very short`
        )
      }
    }
  }

  // Bridges
  for (const def of BRIDGES) {
    if (!getIsland(def.from)) problems.push(`Bridge references unknown island "${def.from}"`)
    if (!getIsland(def.to)) problems.push(`Bridge references unknown island "${def.to}"`)
    if (def.from === def.to) problems.push(`Bridge from "${def.from}" to itself`)

    const resolved = resolveBridge(def)
    if (resolved && resolved.length <= 0) {
      problems.push(
        `Bridge "${def.from}" - "${def.to}" has no length; the islands are touching`
      )
    }
  }

  // Buildings you placed by hand that the monorail will shorten.
  //
  // Generated buildings get quietly capped, which is fine - nobody chose
  // their height. One you positioned yourself is different: it will still
  // be built, but lower than you asked for, and without being told you'd
  // assume the file was being ignored.
  const route = getMonorailRoute()
  if (route) {
    for (const island of ISLANDS) {
      for (const building of island.buildings || []) {
        const x = island.x + (building.x || 0)
        const z = island.z + (building.z || 0)
        const floors = building.floors || 3
        const allowed = monorailFloors(route, x, z, floors)

        if (allowed < floors) {
          warnings.push(
            `A building on "${island.id}" at (${x.toFixed(0)}, ${z.toFixed(0)}) sits ` +
            `under the monorail, so it will be built ${allowed} floors ` +
            `instead of ${floors}. Move it clear of the line to keep its height.`
          )
        }
      }
    }
  }

  // Reachability from the spawn island
  const spawn = getSpawnIsland()
  if (spawn) {
    const reached = new Set([spawn.id])
    const queue = [spawn.id]

    while (queue.length) {
      const current = queue.shift()
      for (const def of BRIDGES) {
        let next = null
        if (def.from === current) next = def.to
        else if (def.to === current) next = def.from
        if (next && !reached.has(next) && getIsland(next)) {
          reached.add(next)
          queue.push(next)
        }
      }
    }

    for (const island of ISLANDS) {
      if (!reached.has(island.id)) {
        warnings.push(
          `Island "${island.id}" can't be driven to - it has no bridge path ` +
          `from "${spawn.id}"`
        )
      }
    }
  }

  if (problems.length) {
    console.error(
      '[Map] Problems found in islandLayout.js:\n  - ' + problems.join('\n  - ')
    )
  }
  if (warnings.length) {
    console.warn(
      '[Map] Warnings for islandLayout.js:\n  - ' + warnings.join('\n  - ')
    )
  }
  if (!problems.length && !warnings.length) {
    console.info(
      `[Map] Layout OK - ${ISLANDS.length} islands, ${BRIDGES.length} bridges.`
    )
  }

  return { problems, warnings }
}

// ---------------------------------------------------------------------------
// FLYING
// ---------------------------------------------------------------------------

/**
 * The air routes: stands, the taxiway, the two runway thresholds, the fixes
 * an aircraft flies to, and the points off the edge of the world.
 *
 * Derived from the airport the same way the sea graph is derived from the
 * ports. Nothing is stored, so moving an island re-sites the airport and the
 * routes follow it.
 */
export function getAirGraph(airport = getAirport()) {
  if (!airport) return null

  const { along, across, runway, stands, taxiway } = airport

  // The two ends of the runway, each with the fix an aircraft lines up on.
  // A threshold is a DIRECTION as much as a place: which way you land tells
  // you which way the approach lies, and getting that backwards would put
  // aircraft landing downwind into the terminal.
  const ends = [0, 1].map(i => {
    const at = i === 0 ? runway.from : runway.to
    const other = i === 0 ? runway.to : runway.from
    const dx = other.x - at.x
    const dz = other.z - at.z
    const len = Math.hypot(dx, dz) || 1
    const dir = { x: dx / len, z: dz / len }   // the way you travel on landing

    return {
      at,
      dir,
      heading: Math.atan2(dir.x, dir.z),
      // Where the wheels touch: properly into the runway, not one aircraft
      // length past the threshold. See AIRPORT_TOUCHDOWN.
      touchdown: {
        x: at.x + dir.x * AIRPORT_TOUCHDOWN,
        z: at.z + dir.z * AIRPORT_TOUCHDOWN
      },
      // Lined up on the approach, out and high.
      approach: {
        x: at.x - dir.x * AIRPORT_APPROACH_RUN,
        z: at.z - dir.z * AIRPORT_APPROACH_RUN,
        y: AIRPORT_APPROACH_HEIGHT
      },
      // And where a departure has climbed to by the time it leaves the circuit.
      climbout: {
        x: other.x + dir.x * AIRPORT_APPROACH_RUN,
        z: other.z + dir.z * AIRPORT_APPROACH_RUN,
        y: AIRPORT_APPROACH_HEIGHT
      }
    }
  })

  // Where a landing turns off, and where a departure joins: the taxiway ends.
  const exits = [taxiway.from, taxiway.to]

  // Off the edge of the world, well past the fog, at cruising height. Same
  // idea as the shipping: an aircraft that leaves is re-used as one arriving
  // from somewhere else, so departures and arrivals balance without anything
  // counting them.
  const offworld = []
  for (let i = 0; i < OFF_WORLD_NODES; i++) {
    const angle = (i / OFF_WORLD_NODES) * Math.PI * 2
    offworld.push({
      x: Math.sin(angle) * OFF_WORLD_RADIUS,
      z: Math.cos(angle) * OFF_WORLD_RADIUS,
      y: PLANE_CRUISE_HEIGHT
    })
  }

  return { airport, ends, exits, stands, offworld, along, across }
}

/**
 * How far out an aircraft is established on the approach, and how high.
 *
 * The run is what makes a landing read as a landing rather than a drop: at
 * PLANE_SPEED_APPROACH it is several seconds of visible straight-and-level
 * before the wheels touch. The height is set from that run and the gradient a
 * real approach uses - about one in sixteen - rather than picked, so
 * lengthening the approach does not quietly make it a dive.
 */
export const AIRPORT_APPROACH_RUN = 320
export const AIRPORT_APPROACH_HEIGHT = AIRPORT_APPROACH_RUN / 16

/**
 * The fleet, spread across the phases so the airport is not empty at start-up
 * and not all-at-once either.
 *
 * **Stands are claimed here, not on arrival.** The ships taught this one: the
 * bug was never during a voyage, it was `makeShips` picking start berths
 * freely and putting two hulls in the same water on frame one. Start-up state
 * needs the same invariants as the running simulation.
 */
export function makePlanes(graph, fleet = PLANE_FLEET) {
  const planes = []
  if (!graph || !graph.stands.length) return planes

  let seed = 24601
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }

  const takenStands = new Set()

  for (let i = 0; i < fleet; i++) {
    // Half the fleet starts on stand, the rest strung out on the way in, so
    // the first thing you see is an airport working rather than one waiting.
    const onStand = i % 2 === 0
    const free = graph.stands.filter(s => !takenStands.has(s.index))
    if (!free.length) break

    const stand = free[Math.floor(rand() * free.length) % free.length]
    takenStands.add(stand.index)

    const plane = {
      id: i,
      stand: stand.index,
      end: i % 2,                       // which runway direction it uses
      phase: onStand ? 'stand' : 'inbound',
      // Staggered, so four aircraft don't all push back together.
      timer: onStand ? PLANE_TURNAROUND * (0.2 + rand() * 0.8) : 0,
      progress: onStand ? 0 : rand() * 0.6,
      from: Math.floor(rand() * graph.offworld.length) % graph.offworld.length,
      boarding: onStand
    }

    plane.path = planePath(graph, plane)
    planes.push(plane)
  }

  return planes
}

/**
 * The route for whatever an aircraft is currently doing.
 *
 * Every phase is a measured path and a speed, so one piece of machinery moves
 * everything - the same `measurePath` / `pointAlong` the ships and the trains
 * use. There is no second implementation of "something moving along a fixed
 * line at a known rate" anywhere in this project and there should not be one.
 */
/**
 * Replace every corner in a polyline with a curve.
 *
 * Mike, watching a landing: "I just noticed an aircraft land and then
 * immediately turn left in an instant turn motion. It's not a smooth turn to
 * the side."
 *
 * `pointAlong()` already interpolates the heading between vertex tangents, and
 * that is enough for a road resampled every few units - the vertices are close
 * together, so the sweep is short but continuous. It is NOT enough for a
 * taxiway, where two legs meet at a right angle with nothing in between: there
 * is exactly one corner, so the whole ninety degrees is spread over the two
 * segments touching it, and if those segments are twenty units long the turn
 * happens in the length of an aircraft.
 *
 * The answer is to put a real curve in the path. Each interior corner becomes
 * a quadratic Bezier tangent to both legs - which is not a true circular arc,
 * and does not need to be: it leaves and rejoins along the legs, its curvature
 * is continuous, and at the scale of a taxiway nothing can tell the difference.
 *
 * `radius` is how far back along each leg the curve starts, clamped so a
 * short leg cannot be eaten by the curves at both of its ends.
 */
export function roundCorners(points, radius, steps = 6) {
  if (!points || points.length < 3 || radius <= 0) return points

  const out = [points[0]]
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]
    const b = points[i]
    const c = points[i + 1]

    const inLen = Math.hypot(b.x - a.x, b.z - a.z)
    const outLen = Math.hypot(c.x - b.x, c.z - b.z)
    if (inLen < 1e-6 || outLen < 1e-6) continue

    // A corner that is not a corner is left exactly alone. Without this a
    // straight line resampled into three points comes back with a Bezier
    // through the middle of it - harmless to look at and a lie about what the
    // function does, which is the sort of thing that is believed later.
    const turn = Math.abs(angleDelta(
      Math.atan2(b.x - a.x, b.z - a.z),
      Math.atan2(c.x - b.x, c.z - b.z)))
    if (turn < 0.03) { out.push(b); continue }

    // Never eat more than 45% of a leg, so two corners on one leg cannot
    // overlap and turn a straight into an S.
    const back = Math.min(radius, inLen * 0.45, outLen * 0.45)
    if (back < 0.5) { out.push(b); continue }

    const p = {
      x: b.x + (a.x - b.x) / inLen * back,
      z: b.z + (a.z - b.z) / inLen * back,
      y: b.y
    }
    const q = {
      x: b.x + (c.x - b.x) / outLen * back,
      z: b.z + (c.z - b.z) / outLen * back,
      y: b.y
    }

    out.push(p)
    for (let k = 1; k < steps; k++) {
      const t = k / steps
      const m = 1 - t
      out.push({
        x: m * m * p.x + 2 * m * t * b.x + t * t * q.x,
        z: m * m * p.z + 2 * m * t * b.z + t * t * q.z,
        y: b.y
      })
    }
    out.push(q)
  }
  out.push(points[points.length - 1])

  // Strip anything that landed on top of its neighbour: measurePath divides by
  // segment length and a zero-length one is a NaN heading.
  return out.filter((pt, i) =>
    i === 0 || Math.hypot(pt.x - out[i - 1].x, pt.z - out[i - 1].z) > 1e-6)
}

/**
 * How the runway is used.
 *
 * Mike: "the landing animation is too short. It's a very very short landing
 * and then an instant turn. Can we make the planes use the runway for takeoff
 * and landing in a longer run?"
 *
 * He was describing the numbers exactly. The wheels touched down ONE AIRCRAFT
 * LENGTH past the threshold - 26 units into a 208-unit runway - and the
 * roll-out then went to whichever taxiway end was NEAREST, which is the one
 * beside that same threshold, 27 units away and 28 of those units sideways. So
 * an arrival landed and immediately turned almost square across the runway.
 * The departure was the mirror image: it rotated 26 units after lining up.
 *
 * A runway exists to be run along. These say how much of it gets used.
 */
export const AIRPORT_TOUCHDOWN = 34
/** Where the nose lifts, as a fraction of the runway from the threshold. */
export const AIRPORT_ROTATE_AT = 0.74
/** How far back along each leg a taxi turn begins. */
export const TAXI_CORNER = 22

function planePath(graph, plane) {
  const end = graph.ends[plane.end]
  const other = graph.ends[1 - plane.end]
  const stand = graph.stands.find(s => s.index === plane.stand) || graph.stands[0]
  const runLength = graph.airport.runway.length

  // WHERE A LANDING TURNS OFF: the taxiway end FURTHEST from the touchdown, not
  // the nearest.
  //
  // `nearestPoint` was the whole of the short-landing problem. The taxiway's
  // two ends sit fourteen units in from the two thresholds, so the one nearest
  // an arrival's touchdown is the one right beside it - twenty-seven units
  // away, twenty-eight of them sideways. The aircraft touched down and turned
  // almost square across the runway in its own length.
  //
  // Taking the far end instead means the roll-out runs the length of the
  // runway, which is what a runway is for, and there is somewhere to put a
  // curve at the end of it.
  const exit = farthestPoint(graph.exits, end.touchdown)

  // A point on the runway centre line level with a taxiway end, so the turn
  // off is a right angle onto the taxiway rather than a diagonal across it.
  const onRunway = (from, dir, target) => {
    const d = (target.x - from.x) * dir.x + (target.z - from.z) * dir.z
    return { x: from.x + dir.x * d, z: from.z + dir.z * d, y: 0 }
  }
  // And a point a little way along the taxiway from one of its ends, toward
  // the other - so a phase that ends on the taxiway ends ALIGNED with it.
  const intoTaxiway = (fromEnd, by = 34) => {
    const other2 = graph.exits.find((e) => e !== fromEnd) || fromEnd
    const dx = other2.x - fromEnd.x
    const dz = other2.z - fromEnd.z
    const len = Math.hypot(dx, dz) || 1
    return { x: fromEnd.x + dx / len * by, z: fromEnd.z + dz / len * by, y: 0 }
  }

  switch (plane.phase) {
    case 'inbound':
      return measurePath([
        { ...graph.offworld[plane.from], y: PLANE_CRUISE_HEIGHT },
        { ...end.approach }
      ])

    case 'finals': {
      // A FLARE. The last stretch before the wheels touch is nearly level -
      // without it the approach is a straight line into the tarmac, and the
      // nose is still pointing down at the moment of touchdown.
      const flare = {
        x: end.touchdown.x - end.dir.x * 55,
        z: end.touchdown.z - end.dir.z * 55,
        y: 2.6
      }
      return measurePath([
        { ...end.approach },
        flare,
        { x: end.touchdown.x, z: end.touchdown.z, y: 0 }
      ])
    }

    case 'rollout': {
      // Touch down, run the runway, turn off at the far end, and finish
      // ALIGNED along the taxiway - so the phase that follows carries straight
      // on instead of starting with a ninety-degree jump.
      const turnOff = onRunway(end.at, end.dir, exit)
      return measurePath(roundCorners([
        { x: end.touchdown.x, z: end.touchdown.z, y: 0 },
        { x: turnOff.x, z: turnOff.z, y: 0 },
        { x: exit.x, z: exit.z, y: 0 },
        intoTaxiway(exit)
      ], TAXI_CORNER))
    }

    case 'taxiIn':
      return measurePath(roundCorners([
        intoTaxiway(exit),
        { x: stand.hold.x, z: stand.hold.z, y: 0 },
        { x: stand.x, z: stand.z, y: 0 }
      ], TAXI_CORNER))

    case 'taxiOut': {
      // Out to the departure threshold's end of the taxiway, turn onto the
      // runway, and stop LINED UP - not short of the threshold facing across
      // it. You take off INTO the direction the other threshold faces, which
      // is why this walks to `other`.
      const lineup = nearestPoint(graph.exits, other.at)
      const onto = onRunway(other.at, other.dir, lineup)
      // AND THEN A SHORT LEG DOWN THE RUNWAY. Without it the phase ends on the
      // leg that crosses onto the runway, so it finishes pointing ACROSS - and
      // the take-off that follows starts pointing along, which is a
      // ninety-degree jump in one frame at the exact moment you are watching.
      // Lining up is a turn, and the turn belongs to the taxi.
      const aligned = {
        x: onto.x + other.dir.x * 26,
        z: onto.z + other.dir.z * 26,
        y: 0
      }
      const path = measurePath(roundCorners([
        { x: stand.x, z: stand.z, y: 0 },
        { x: stand.hold.x, z: stand.hold.z, y: 0 },
        { x: lineup.x, z: lineup.z, y: 0 },
        { x: onto.x, z: onto.z, y: 0 },
        aligned
      ], TAXI_CORNER))
      // HOW FAR OF THIS IS A PUSHBACK. An aircraft parks nose-in to the
      // terminal, so the first thing it does is go BACKWARDS onto the taxiway -
      // and while it is doing that it is still facing the terminal, not the way
      // it is moving. Without this the heading flips 180 degrees the instant
      // the phase changes, which measured as the largest single jump left in
      // the whole cycle after everything else was fixed.
      path.pushback = Math.hypot(stand.hold.x - stand.x, stand.hold.z - stand.z)
      return path
    }

    case 'takeoff': {
      // FROM WHERE IT LINED UP, down the runway, and rotate three-quarters of
      // the way along. It used to lift off twenty-six units after lining up,
      // which is an aircraft length: a hop, not a take-off.
      const lineup = nearestPoint(graph.exits, other.at)
      // Where the taxi finished lining up, which is 26 units past the point it
      // crossed onto the runway - see taxiOut. Starting anywhere else is a
      // jump the moment the phase changes.
      const crossed = onRunway(other.at, other.dir, lineup)
      const start = {
        x: crossed.x + other.dir.x * 26,
        z: crossed.z + other.dir.z * 26,
        y: 0
      }
      const rotate = {
        x: other.at.x + other.dir.x * runLength * AIRPORT_ROTATE_AT,
        z: other.at.z + other.dir.z * runLength * AIRPORT_ROTATE_AT,
        y: 0
      }
      // A point just after rotation, so the climb starts gently rather than
      // the whole gradient appearing in one segment.
      const unstick = {
        x: rotate.x + other.dir.x * 70,
        z: rotate.z + other.dir.z * 70,
        y: AIRPORT_APPROACH_HEIGHT * 0.22
      }
      return measurePath([
        { x: start.x, z: start.z, y: 0 },
        rotate,
        unstick,
        { ...other.climbout }
      ])
    }

    case 'outbound':
      return measurePath([
        { ...other.climbout },
        { ...graph.offworld[plane.from], y: PLANE_CRUISE_HEIGHT }
      ])

    default: {
      // PARKED, FACING THE TERMINAL. This was two copies of the same point - a
      // zero-length path - and `pointAlong` cannot get a direction out of one
      // of those, so it fell back to due north. Every aircraft on stand
      // therefore swung to face north the instant it arrived, which measured
      // as a 176-degree jump between taxiing in and standing.
      //
      // A short segment along the stand's own heading gives the same position
      // and the right direction.
      const nose = {
        x: stand.x + Math.sin(stand.heading) * 0.5,
        z: stand.z + Math.cos(stand.heading) * 0.5,
        y: 0
      }
      return measurePath([{ x: stand.x, z: stand.z, y: 0 }, nose])
    }
  }
}

/** Whichever of these is furthest from a point. */
function farthestPoint(points, from) {
  let best = points[0]
  let bd = -Infinity
  for (const p of points) {
    const d = Math.hypot(p.x - from.x, p.z - from.z)
    if (d > bd) { bd = d; best = p }
  }
  return best
}

/** Whichever of these is closest to a point. */
function nearestPoint(points, to) {
  let best = points[0]
  let bd = Infinity
  for (const p of points) {
    const d = Math.hypot(p.x - to.x, p.z - to.z)
    if (d < bd) { bd = d; best = p }
  }
  return best
}

/** How fast an aircraft moves in each phase. */
/**
 * How fast an aircraft should be going, given where it is in its phase.
 *
 * Mike: "for the airplanes, can you make the takeoff, landing and taxiing
 * sequence look smoother? They're way too jagged at this point."
 *
 * The speed used to be one number per PHASE, so it stepped at every boundary:
 * an aircraft taxied at 6, then the instant the phase flipped it was doing 26
 * down the runway, and at the far end it was doing 46. Three instantaneous
 * jumps on the way out and three more on the way in. Nothing was accelerating;
 * it was teleporting between speeds.
 *
 * Now the two phases where an aircraft is actually changing speed - the
 * takeoff roll and the landing rollout - RAMP across their own length, which
 * is both smoother and what an aircraft does. `planeAccel()` then limits how
 * fast even this may change, so the remaining boundaries are rounded off too.
 */
export function planeSpeedAt(phase, progress = 0) {
  const at = Math.max(0, Math.min(1, progress))
  switch (phase) {
    case 'inbound':
    case 'outbound': return PLANE_SPEED_CRUISE
    // Slowing from cruise to approach speed down the glideslope.
    case 'finals': return PLANE_SPEED_CRUISE +
      (PLANE_SPEED_APPROACH - PLANE_SPEED_CRUISE) * Math.min(1, at * 1.6)
    // Braking: touchdown speed down to a fast taxi by the far end.
    //
    // The end speed is 1.8x taxi, not taxi, and that number is set by the
    // RUNWAY rather than by realism. Ramping all the way down to 6 dropped the
    // average rollout speed from the old flat 18.2 to about 16, the runway
    // stayed occupied longer, and tests/airport.mjs caught the consequence
    // immediately: the longest hold went from under a minute to 97 seconds.
    // Ending at 10.8 keeps the average where it was while still being a
    // deceleration rather than a step.
    case 'rollout': return PLANE_SPEED_APPROACH +
      (PLANE_SPEED_TAXI * 1.8 - PLANE_SPEED_APPROACH) * at
    // The roll: taxi speed at the hold, rotate speed at the far end.
    case 'takeoff': return PLANE_SPEED_TAXI +
      (PLANE_SPEED_CRUISE - PLANE_SPEED_TAXI) * at
    case 'taxiIn':
    case 'taxiOut': return PLANE_SPEED_TAXI
    default: return 0
  }
}

/**
 * How hard an aircraft may change speed, in units per second per second.
 *
 * A jet accelerates and brakes hard, and this is not trying to be a
 * performance model - it exists so that no phase change can produce a step,
 * which is the thing that reads as jagged.
 */
export const PLANE_ACCEL = 18

/** What each phase does when it finishes. */
const PLANE_NEXT = {
  inbound: 'finals',
  finals: 'rollout',
  rollout: 'taxiIn',
  taxiIn: 'stand',
  stand: 'taxiOut',
  taxiOut: 'takeoff',
  takeoff: 'outbound',
  outbound: 'inbound'
}

/** Which phases have the aircraft on the runway itself. */
const ON_RUNWAY = new Set(['finals', 'rollout', 'takeoff'])

/**
 * Move the fleet on.
 *
 * **One aircraft on the runway at a time**, which is the whole of the
 * separation rule and the only thing here that can block. A landing already
 * committed is never held - there is nowhere for it to wait - so the runway is
 * claimed at the point an aircraft would BEGIN using it and held until it is
 * clear. Anything else queues on the ground, where queueing is free.
 *
 * That asymmetry is deliberate and it is the same lesson the traffic learned
 * the hard way: a rule that can stop something with nowhere to stop is a rule
 * that produces a deadlock.
 */
export function stepPlanes(graph, planes, delta) {
  if (!graph) return

  // Who has the runway. A committed landing outranks anything on the ground.
  let runway = null
  for (const plane of planes) {
    if (!ON_RUNWAY.has(plane.phase)) continue
    if (!runway || plane.phase === 'finals') runway = plane
  }

  for (const plane of planes) {
    // THE SPEED IS EASED FIRST, BEFORE ANY BRANCH CAN SKIP IT.
    //
    // It was updated in the middle of the loop, after the two `continue`s that
    // handle standing at a gate and holding for the runway - so an aircraft
    // that stood at a stand for half a minute kept whatever speed it had when
    // it stopped, and one that had braked for a hold kept the zero. Either way
    // the value was stale the moment the next phase began, and the first frame
    // of the taxi out jumped from 0 to 6 in one step. Measured: exactly 6.00,
    // which is PLANE_SPEED_TAXI, which is how it was found.
    //
    // At a stand and holding on the ground the target is a dead stop, so the
    // easing does the braking too and there is one rule rather than three.
    const standing = plane.phase === 'stand'
    const groundHold = plane.holding && plane.phase === 'taxiOut'
    const want = (standing || groundHold)
      ? 0
      : planeSpeedAt(plane.phase, plane.progress)
    if (plane.speed === undefined) plane.speed = want
    const step = PLANE_ACCEL * delta
    plane.speed += Math.max(-step, Math.min(step, want - plane.speed))

    if (standing) {
      plane.timer -= delta
      plane.boarding = true
      if (plane.timer <= 0) {
        plane.boarding = false
        advance(graph, plane)
      }
      continue
    }

    // Waiting for the runway to clear. Two places can hold, and they are the
    // two places where holding is free:
    //
    //   taxiOut - stopped at the holding point, which is what it is for;
    //   inbound - still out at the approach fix, where an aircraft can be
    //             turned round and brought back in.
    //
    // Nothing holds once it is on finals. By then it is committed and there is
    // nowhere to wait, which is precisely the shape of rule the traffic
    // learned the hard way: a rule that can stop something with nowhere to
    // stop is a rule that produces a deadlock. Holding only `taxiOut` left
    // landings queueing up behind a rollout - 980 frames of two aircraft on
    // the runway in six minutes.
    const canHold = plane.phase === 'taxiOut' || plane.phase === 'inbound'
    if (canHold && plane.progress >= 0.999 && runway && runway !== plane) {
      // ON THE GROUND it brakes to a stop; IN THE AIR it does not.
      //
      // An aircraft held at the holding point is stopped at a line. One held
      // at the approach fix is flying a racetrack until it is called in - it
      // has not slowed down and it certainly has not stopped, and pretending
      // otherwise costs the whole of its acceleration back to approach speed
      // every time. With one runway and four aircraft that is enough to push
      // an arrival out of a slot it would otherwise have made, which
      // tests/airport.mjs sees as the longest hold trebling: 34 seconds
      // becomes 97. The braking itself is done by the easing above, which
      // takes `holding` into account.
      plane.holding = true
      continue
    }
    plane.holding = false

    const length = plane.path.length || 1
    plane.progress += (plane.speed * delta) / length

    if (plane.progress >= 1) {
      plane.progress = 1
      // Don't enter the runway while somebody else is on it.
      if (canHold && runway && runway !== plane) continue
      advance(graph, plane)
      // Whatever just took the runway holds it against everyone else this
      // frame, or two aircraft cleared into it in the same step.
      if (ON_RUNWAY.has(plane.phase)) runway = plane
    }
  }
}

function advance(graph, plane) {
  plane.phase = PLANE_NEXT[plane.phase] || 'stand'
  plane.progress = 0

  if (plane.phase === 'stand') {
    plane.timer = PLANE_TURNAROUND
    plane.arrivals = (plane.arrivals || 0) + 1
  }

  if (plane.phase === 'inbound') {
    // Re-used as an arrival from somewhere else, exactly as a hull is. The
    // aircraft that left is not the one that comes back, and nobody can tell.
    plane.from = (plane.from + 3) % graph.offworld.length
    plane.end = 1 - plane.end
    plane.departures = (plane.departures || 0) + 1
  }

  plane.path = planePath(graph, plane)
}

/**
 * Where an aircraft is right now, and which way it is pointing.
 *
 * Height comes from the path, so a descent is a property of the route rather
 * than a thing the renderer works out for itself - the trains taught that one:
 * anything with logic in it belongs where a test can run it.
 */
export function planePosition(graph, plane) {
  const total = plane.path.length
  const d = plane.progress * total
  const at = pointAlong(plane.path, d, false, true)

  // THE HEADING IS THE PATH'S OWN, not the bearing of a two-unit chord.
  //
  // It used to be `atan2` between here and a point two units ahead, and the
  // point ahead was NOT smoothed - so the heading was a finite difference
  // between a smooth value and a stepped one, which is a worse signal than
  // either. Two units is also a quarter of an aircraft's own length: on a
  // taxiway corner the nose was chasing a target sampled from inside the turn.
  // Facing BACKWARDS while being pushed off the stand - see `pushback`.
  const reversing = plane.phase === 'taxiOut' &&
                    plane.path.pushback !== undefined &&
                    d < plane.path.pushback
  const heading = reversing ? at.heading + Math.PI : at.heading

  // PITCH from a chord that spans the aircraft, and symmetric about it.
  //
  // Same problem in the vertical. Height is interpolated linearly per segment,
  // so the gradient over any two units is piecewise CONSTANT and jumps at
  // every vertex - a nose that steps between attitudes all the way down the
  // glideslope. Sixteen units, centred, gives a gradient that changes
  // gradually and is still short enough to follow the flare.
  const span = 8
  const back = pointAlong(plane.path, Math.max(0, d - span), false, true)
  const fore = pointAlong(plane.path, Math.min(total, d + span), false, true)
  const run = Math.hypot(fore.x - back.x, fore.z - back.z) || 1
  const pitch = Math.atan2((fore.y || 0) - (back.y || 0), run)

  return {
    x: at.x,
    y: (at.y || 0) + PIER_DECK_Y,
    z: at.z,
    heading,
    pitch,
    reversing,
    onGround: !ON_RUNWAY.has(plane.phase) || (at.y || 0) < 0.5,
    boarding: plane.phase === 'stand'
  }
}

// ---------------------------------------------------------------------------
// HELICOPTERS
// ---------------------------------------------------------------------------

/**
 * Rooftop pads, ground pads, and the machines that use them.
 *
 * A helicopter needs far less than an aircraft - no runway, no taxiway, just
 * somewhere flat and something above it that is nothing. So the whole problem
 * is clearance, and there is exactly one thing in this world that takes it
 * away: the monorail beam, which runs 9.5 to 11 units up straight over the
 * towns. A pad under it has no way out.
 */
/**
 * The pad is sized off the ROOF it has to sit on, not off the helicopter.
 *
 * A town plot is 9 by 8, so a 9-unit pad fits none of them once you want any
 * margin - and the first version placed zero rooftop pads in the entire world
 * while looking perfectly reasonable. Tied to the plot depth so it cannot come
 * adrift from it again.
 *
 * The ROTOR may overhang the pad, as it does on real rooftop pads, so that is
 * sized off the airframe instead.
 */
export const HELIPAD_SIZE = DEFAULT_PLOT_DEPTH - 2
export const HELI_ROTOR = 11
export const HELI_LENGTH = 12

/**
 * How much clear air a pad needs above it before a machine can lift off.
 *
 * A rotor's width, so the disc clears whatever it is sitting between, plus a
 * little. Anything less and the pad is decorative.
 */
export const HELIPAD_HEADROOM = HELI_ROTOR + 4

/** How many floors a rooftop pad's building gets, where the beam allows. */
export const HELIPAD_FLOORS = 5
export const FLOOR_HEIGHT = 2.5

/**
 * How tall the building under a rooftop pad has to actually be.
 *
 * Three storeys, the same bar `getHelipads()` sets when it proposes the site.
 * Restated in world units because by the time `fitRoofPads()` runs there are
 * no storeys left to count - see below.
 */
export const ROOF_PAD_MIN_HEIGHT = 3 * FLOOR_HEIGHT

/** How near a building's centre has to be to count as the one under a pad. */
export const ROOF_PAD_MATCH = 2

/** Cruise height, speeds, and how long one sits on the pad. */
export const HELI_CRUISE_HEIGHT = 46
export const HELI_SPEED_CRUISE = 22
export const HELI_SPEED_CLIMB = 7
export const HELI_TURN_RATE = 0.8
export const HELI_DWELL = 22
export const HELI_FLEET = 3

let helipadCache = null

/**
 * Every pad in the world: on rooftops where a town has them, on the ground
 * where it doesn't.
 *
 * Derived, and each one measured for the thing that actually matters - open
 * air above it. `monorailCeiling()` states how tall anything may be at a
 * point, and a pad has to clear that by a rotor's width, not merely fit under
 * it: a machine that can sit on a pad and never leave is worse than no pad.
 *
 * A ROOFTOP PAD'S `y` HERE IS A PROPOSAL, NOT AN ANSWER.
 * ------------------------------------------------------
 * Mike, having flown over the towns: "the ceilings of buildings and helipads
 * seem to be acting weird. Some are floating in the air."
 *
 * They were, by 7 units, and every rooftop pad in the world was. This function
 * works out how many storeys the beam allows at the plot - five, nearly
 * everywhere - and puts the pad at `ground + 5 * FLOOR_HEIGHT`. But nothing
 * makes the building underneath it five storeys tall. World.js builds towns
 * from .glb models scaled to the plot's WIDTH, so the height that comes out is
 * whatever that model's proportions give, and it is never 12.5; and where the
 * plot clashes with a hand-placed building it is skipped altogether, so some
 * pads had no building under them at all.
 *
 * The height cannot be settled here, because the building does not exist yet
 * and cannot: it is a mesh, measured after the loader has scaled it. So this
 * proposes the SITE and `fitRoofPads()` settles the height against what was
 * really built - the same rule the Christmas lights already follow, which is
 * why they hang off `b.height` rather than off a floor count.
 */
export function getHelipads() {
  if (helipadCache) return helipadCache

  const route = getMonorailRoute()
  const pads = []

  for (const island of ISLANDS) {
    const roads = getIslandRoads(island)

    // Rooftops first, on the islands that have towns to put them on. Plots are
    // spaced apart so two pads are never on adjacent roofs, which would read
    // as a heliport rather than as a city with a few pads on it.
    const plots = getTownPlots(island)
    let taken = 0
    for (let i = 0; i < plots.length && taken < 2; i += 7) {
      const plot = plots[i]
      const x = island.x + plot.x
      const z = island.z + plot.z

      // How tall this building may be, and therefore where its roof lands.
      const floors = monorailFloors(route, x, z, HELIPAD_FLOORS, FLOOR_HEIGHT)
      if (floors < 3) continue                    // a pad on a bungalow is odd

      const roof = groundHeight(x, z) + floors * FLOOR_HEIGHT
      const ceiling = monorailCeiling(route, x, z)
      if (ceiling !== Infinity &&
          ceiling - floors * FLOOR_HEIGHT < HELIPAD_HEADROOM) continue

      // The pad must fit the roof it sits on, with a margin either side.
      if (Math.min(plot.width, plot.depth) < HELIPAD_SIZE + 1) continue

      pads.push({
        kind: 'roof', island: island.id, x, z, y: roof,
        heading: (plot.rotation || 0) * Math.PI / 180,
        floors,
        // Flagged rather than assumed, so `fitRoofPads()` can tell a pad it
        // has not settled yet from one it has, and refuse to draw the first.
        provisional: true
      })
      taken++
    }

    // And a pad on the ground, clear of the roads and of the beam. Islands
    // without towns get one too - that is the point of them: somewhere to fly
    // to that isn't a city.
    const ground = findGroundPad(island, roads, route)
    if (ground) pads.push(ground)
  }

  helipadCache = pads
  return pads
}

/**
 * Somewhere flat on an island for a ground pad.
 *
 * Swept like the ports are, and tested as a RECTANGLE against the roads
 * rather than as the circle round it - the mistake that once placed no fire
 * stations at all, because a town with streets every 34 units has 16 clear
 * units nowhere.
 */
function findGroundPad(island, roads, route) {
  // NOT ON A COURSE. Mike: "some are in the middle of a stadium."
  //
  // One was: the STUNT PARK's pad came out at island-local (0, 37.8), which is
  // between the double's take-off at z 21.7 and its landing at z 44.7 - a
  // six-metre concrete square across the run-in of the biggest jump on the
  // island. The SPEEDWAY had the same pad in the same place relative to its
  // circuit.
  //
  // The reason is that every other test below is about ROADS, and these two
  // islands have no roads in the sense this function means. The stunt park has
  // none at all, so `distanceToNearestRoad` returns Infinity and the very
  // first candidate offered - ring 0.35, angle 0 - is accepted without
  // anything having been checked; the speedway's one road is its racing line,
  // which the pad then sits politely just off.
  //
  // There is no position to search for here, because the whole point of these
  // two islands is that their entire surface is the course: the stunt pad is
  // the coastline inset by five, and the circuit's infield is the grid. So the
  // honest rule is not "search harder" but "there is no ground here to have" -
  // and it is stated as a property of the island rather than as a list of
  // ids, because the next course island would otherwise get a pad in it too.
  if (isCourseIsland(island)) return null

  const reach = islandReach(island)

  for (let ring = 0.35; ring <= 0.75; ring += 0.1) {
    for (let a = 0; a < 360; a += 15) {
      const angle = (a * Math.PI) / 180
      const localX = Math.sin(angle) * reach * ring
      const localZ = Math.cos(angle) * reach * ring
      const x = island.x + localX
      const z = island.z + localZ

      // On land, with room for the pad and a margin.
      if (inlandDistance(island, localX, localZ) < HELIPAD_SIZE) continue

      // Clear of every road, by the pad's own half-diagonal.
      const half = Math.hypot(HELIPAD_SIZE, HELIPAD_SIZE) / 2
      if (distanceToNearestRoad(roads, localX, localZ) < half + 4) continue

      // And open air above it.
      const ceiling = monorailCeiling(route, x, z)
      if (ceiling !== Infinity && ceiling < HELIPAD_HEADROOM) continue

      return {
        kind: 'ground', island: island.id, x, z,
        y: groundHeight(x, z), heading: angle, floors: 0
      }
    }
  }

  return null
}

/**
 * An island whose ground IS a built course, and therefore not somewhere to
 * put anything on.
 *
 * Both flags together rather than either alone, because each on its own means
 * something narrower: `bare` says "sow no ground cover here", and `noTraffic`
 * says "the city's buses do not drive here". An island that is both is one
 * that was graded end to end for motorsport - the stunt park and the speedway
 * are the two - and the useful thing to know about those is that every square
 * metre of them is already spoken for.
 */
export function isCourseIsland(island) {
  return !!(island && island.bare && island.noTraffic)
}

/**
 * Settle each rooftop pad against the building that was actually built under
 * it, and drop the ones with nothing to stand on.
 *
 * `buildings` is World's own record of what it put up: `{ x, z, width, depth,
 * height, rotation }` in world coordinates, with `height` measured from the
 * building's base - which is `groundHeight(x, z)`, because that is where
 * addBuilding() puts it. Exactly the list, and exactly the convention, that
 * the festive lights already hang off.
 *
 * Four ways a proposed pad does not survive:
 *
 *   NOTHING THERE     the plot was dropped for clashing with a hand-placed
 *                     building, so the pad would hang over open ground.
 *   TOO SHORT         a pad on a bungalow is odd, and after the models are
 *                     measured plenty of "five storey" plots came out at four
 *                     units tall.
 *   ROOF TOO SMALL    a six-metre deck needs a roof to sit on. Checked against
 *                     the footprint that was BUILT, not the plot that was
 *                     asked for.
 *   NO HEADROOM       re-asked with the real height. A building that came out
 *                     shorter than planned has MORE room above it, so this can
 *                     only ever let pads through - but a taller one would eat
 *                     the rotor's clearance and has to go.
 *
 * Pure, and takes the buildings as an argument rather than reaching for them,
 * so a test can hand it a building list it made up and check every rule
 * without a browser anywhere near it.
 */
export function fitRoofPads(pads, buildings = [], opts = {}) {
  const route = opts.route === undefined ? getMonorailRoute() : opts.route
  const size = opts.size ?? HELIPAD_SIZE
  const out = []

  for (const pad of pads) {
    if (pad.kind !== 'roof') { out.push(pad); continue }

    let under = null
    let best = ROOF_PAD_MATCH
    for (const b of buildings) {
      const d = Math.hypot(b.x - pad.x, b.z - pad.z)
      if (d < best) { best = d; under = b }
    }
    if (!under) continue
    if (!(under.height >= ROOF_PAD_MIN_HEIGHT)) continue
    if (Math.min(under.width, under.depth) < size + 1) continue

    const ceiling = route ? monorailCeiling(route, pad.x, pad.z) : Infinity
    if (ceiling !== Infinity && ceiling - under.height < HELIPAD_HEADROOM) continue

    out.push({
      ...pad,
      provisional: false,
      // The roof, in world units, from the same base every decoration on this
      // building already measures from.
      y: groundHeight(pad.x, pad.z) + under.height,
      // Square to the building rather than to the plot it came from. They
      // agree today; they would not if a building were ever placed by hand
      // over a pad site, and a deck at four degrees to its own roof is the
      // kind of thing you cannot un-see.
      heading: under.rotation || 0,
      roof: { width: under.width, depth: under.depth, height: under.height }
    })
  }

  return out
}

/**
 * The machines, spread across the pads.
 *
 * **A pad is claimed at departure, not on arrival**, and claimed here at
 * start-up too. That is the ships' lesson written down once and applied every
 * time since: the bug was never during a voyage, it was `makeShips` picking
 * start berths freely and putting two hulls in the same water on frame one.
 */
export function makeHelicopters(pads = getHelipads(), fleet = HELI_FLEET) {
  const machines = []
  if (pads.length < 2) return machines

  let seed = 7331
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }

  const claimed = new Set()

  for (let i = 0; i < fleet && claimed.size < pads.length; i++) {
    let home = Math.floor(rand() * pads.length) % pads.length
    let guard = 0
    while (claimed.has(home) && guard++ < pads.length) {
      home = (home + 1) % pads.length
    }
    if (claimed.has(home)) break
    claimed.add(home)

    machines.push({
      id: i,
      pad: home,
      target: home,
      phase: 'parked',
      timer: HELI_DWELL * (0.3 + rand() * 1.2),
      progress: 0,
      heading: pads[home].heading,
      path: null
    })
  }

  return machines
}

/** Where a machine is going next: any pad but the one it is standing on. */
function nextPad(pads, from, rand) {
  if (pads.length < 2) return from
  let to = Math.floor(rand * pads.length) % pads.length
  if (to === from) to = (to + 1) % pads.length
  return to
}

/**
 * Fly them.
 *
 * Three phases and nothing else: straight up, across, straight down. A
 * helicopter is the one thing in this world that can stop in mid-air, so it
 * needs no separation rule - two of them cannot want the same piece of sky
 * for long, and they cannot want the same PAD at all, because a pad is
 * reserved before anyone sets off for it.
 */
export function stepHelicopters(pads, machines, delta, elapsed = 0) {
  if (!pads.length) return

  const reserved = new Set(machines.map(m => m.target))

  for (const machine of machines) {
    const pad = pads[machine.pad]

    switch (machine.phase) {
      case 'parked': {
        machine.timer -= delta
        if (machine.timer > 0) break

        // Somewhere to go, and it has to be free before setting off.
        const wanted = nextPad(pads, machine.pad,
                               (machine.id * 0.37 + elapsed * 0.013) % 1)
        if (reserved.has(wanted) && wanted !== machine.pad) {
          machine.timer = 2                   // wait, try again shortly
          break
        }
        reserved.add(wanted)
        machine.target = wanted
        machine.phase = 'climb'
        machine.progress = 0
        break
      }

      case 'climb': {
        machine.progress += (HELI_SPEED_CLIMB * delta) / HELI_CRUISE_HEIGHT
        if (machine.progress >= 1) {
          machine.progress = 0
          machine.phase = 'cruise'
          const to = pads[machine.target]
          machine.path = measurePath([
            { x: pad.x, z: pad.z, y: pad.y + HELI_CRUISE_HEIGHT },
            { x: to.x, z: to.z, y: to.y + HELI_CRUISE_HEIGHT }
          ])
        }
        break
      }

      case 'cruise': {
        const length = machine.path.length || 1
        machine.progress += (HELI_SPEED_CRUISE * delta) / length
        if (machine.progress >= 1) {
          machine.progress = 0
          machine.phase = 'descend'
          machine.pad = machine.target
        }
        break
      }

      case 'descend': {
        machine.progress += (HELI_SPEED_CLIMB * delta) / HELI_CRUISE_HEIGHT
        if (machine.progress >= 1) {
          machine.progress = 0
          machine.phase = 'parked'
          machine.timer = HELI_DWELL
          machine.landings = (machine.landings || 0) + 1
        }
        break
      }
    }
  }
}

/**
 * Where a machine is, and which way it points.
 *
 * Headings are TURNED, not set - the same rule the ships needed. A straight
 * set spins the airframe on the spot at the moment it starts moving, which
 * reads as a glitch rather than as a departure.
 */
export function helicopterPosition(pads, machine, delta = 0) {
  const pad = pads[machine.pad]
  let x = pad.x
  let z = pad.z
  let y = pad.y
  let want = machine.heading

  if (machine.phase === 'climb') {
    y = pad.y + HELI_CRUISE_HEIGHT * machine.progress
  } else if (machine.phase === 'descend') {
    y = pad.y + HELI_CRUISE_HEIGHT * (1 - machine.progress)
  } else if (machine.phase === 'cruise' && machine.path) {
    const at = pointAlong(machine.path, machine.progress * machine.path.length,
                          false, true)
    x = at.x
    z = at.z
    y = at.y
    want = at.heading
  }

  if (delta > 0) {
    let diff = want - machine.heading
    while (diff > Math.PI) diff -= Math.PI * 2
    while (diff < -Math.PI) diff += Math.PI * 2
    const step = HELI_TURN_RATE * delta
    machine.heading += Math.max(-step, Math.min(step, diff))
  }

  return {
    x, y, z,
    heading: machine.heading,
    // Nose down a little in the cruise, level on the pad. A helicopter that
    // flies dead flat looks like it is being dragged.
    pitch: machine.phase === 'cruise' ? 0.12 : 0,
    flying: machine.phase !== 'parked'
  }
}

// ---------------------------------------------------------------------------
// THE PLAYER'S GARAGE
// ---------------------------------------------------------------------------

/**
 * The garage the player's vehicle comes out of, and goes back into to change.
 *
 * Sized off the widest thing that has to fit through the door, which is the
 * fire engine, plus room either side. That is the fire station's lesson (item
 * 22) written down once: `doorWidth` there is 5.6 against a 2.4-wide engine
 * because the run-in has to be straight and square to the opening, and nothing
 * may swing near a door frame. Same rule, same reason.
 */
export const GARAGE_DOOR_WIDTH = Math.max(...Object.values(TRAFFIC_WIDTHS)) + 3.2
export const GARAGE_WIDTH = GARAGE_DOOR_WIDTH + 6
export const GARAGE_DEPTH = Math.max(...Object.values(TRAFFIC_LENGTHS)) + 6
export const GARAGE_HEIGHT = 7

/** How far in front of the doors a vehicle finishes rolling out. */
export const GARAGE_APRON = 14

/**
 * When the garage door opens for you, and how long it takes.
 *
 * Measured from the middle of the bay, so it takes in the whole apron and a
 * little of the driveway: the door is already moving as you turn in, which is
 * what a door with a sensor on it does. Any less and you arrive at a shut
 * door and wait; any more and it stands open across half the plaza.
 */
export const GARAGE_DOOR_NEAR = GARAGE_DEPTH / 2 + GARAGE_APRON + 8
export const GARAGE_DOOR_SECONDS = 1.6

/**
 * The drive from the garage doors out to the street.
 *
 * Wide enough for the widest vehicle with room either side, and narrower than
 * a street, because it is a drive and should read as one.
 */
export const DRIVEWAY_WIDTH = GARAGE_DOOR_WIDTH + 1.4

let garageCache = null
let drivewayCache
let sitingGarage = false

/**
 * A drive from the garage doors to the nearest street.
 *
 * WHY THIS EXISTS. The garage is sited on the plaza, on a spot whose whole
 * footprint is clear of the roads - and "clear of the roads" is exactly the
 * ground the town generator is free to put buildings on. So the way out was
 * a strip of grass between two buildings, and Mike could not get to the
 * street. The apron in front of the doors was checked; the thirty units after
 * it were nobody's job.
 *
 * IT IS A ROAD, and that is the whole trick. Adding it to getIslandRoads()
 * means everything that already knows how to keep clear of a road keeps clear
 * of this one, with nothing new to remember:
 *
 *   - the terrain gives it a road profile, so it is level across its width
 *     and gradient-limited along its length. It cannot be a bank.
 *   - building plots avoid it - getTownPlots() rejects a plot within a
 *     setback of any road it does not front
 *   - trees, lamps, brush and the seasonal and holiday props all site
 *     themselves with distanceToNearestRoad()
 *   - it gets drawn as tarmac, because roads are what World.js draws
 *
 * AND THE TRAFFIC MUST NOT USE IT. getRoadNetwork() skips it, so no lane is
 * ever built on it and no AI vehicle can be assigned to one. It has no
 * pavements, no crossings and no signals either - those are all gated on
 * `street || ring || auto || spur`, and a driveway is none of them. What it
 * does have is a junction with the street it meets, which is where the player
 * gives way. That is the rule of the road for a private drive, and it falls
 * out of meeting the street square rather than having to be enforced.
 *
 * Derived, never stored: move the garage and the drive follows.
 */
/**
 * Would a building here stand on the player's garage, or on the drive out?
 *
 * WORLD coordinates for x and z, island-local sizes - which is how the
 * station siting works, and getting that backwards would silently never find
 * a clash at all.
 *
 * Returns false while the garage is being sited, which is not a fudge: at
 * that moment there is no garage for anything to clash with.
 */
function clashesWithGarage(island, x, z, heading, width, depth) {
  if (sitingGarage) return false

  const garage = getPlayerGarage()
  if (!garage || garage.island !== island.id) return false

  const here = {
    x: x - island.x,
    z: z - island.z,
    halfWidth: width / 2,
    halfDepth: depth / 2,
    heading
  }

  const shed = {
    x: garage.localX,
    z: garage.localZ,
    halfWidth: garage.width / 2,
    halfDepth: garage.depth / 2,
    heading: garage.heading
  }

  // The building, and the apron it rolls out onto - which is as much a part
  // of the garage as the walls are. A hospital parked across the doors is the
  // same fault as one parked on them.
  const apron = {
    x: garage.localX + Math.sin(garage.heading) * (garage.depth / 2 + GARAGE_APRON / 2),
    z: garage.localZ + Math.cos(garage.heading) * (garage.depth / 2 + GARAGE_APRON / 2),
    halfWidth: garage.doorWidth / 2,
    halfDepth: GARAGE_APRON / 2,
    heading: garage.heading
  }

  return rectanglesOverlap(here, shed, STATION_ROAD_CLEARANCE) ||
         rectanglesOverlap(here, apron, 1)
}

export function getGarageDriveway() {
  if (drivewayCache !== undefined) return drivewayCache

  // Siting the garage asks about the monorail, which asks about the ground,
  // which asks for the island's roads - and this is one of them. Anything
  // that arrives here mid-siting gets told there is no drive yet, which is
  // true: there is no garage for it to lead from.
  if (sitingGarage) return null

  const garage = getPlayerGarage()
  if (!garage) return (drivewayCache = null)

  const island = getIsland(garage.island)
  if (!island) return (drivewayCache = null)

  // From the far edge of the apron - in front of the doors, past where the
  // car finishes rolling out - so the drive leads forwards and never runs
  // back through the building it starts at.
  //
  // Starting it AT the doors was tried, to make the apron part of the road and
  // so claim its ground - see the terrace below for why that ground needs
  // claiming. It does claim it, and it also drags the road's height blend six
  // units back INSIDE the building, which pulled the garage floor down to
  // street level and left the car driving down a ramp before it reached the
  // door. The apron is terraced instead, which claims the same ground without
  // touching the road network.
  const from = {
    x: garage.localX + Math.sin(garage.heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON),
    z: garage.localZ + Math.cos(garage.heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON)
  }

  // The nearest point on the nearest road. Nearest means the drive meets it
  // square, which is what makes it a junction rather than a merge - the
  // player arrives at the street across it, sees both ways, and gives way.
  let best = null
  for (const road of baseIslandRoads(island)) {
    const near = nearestOnPath(road.points, from.x, from.z)
    if (!near) continue

    const gap = Math.hypot(near.x - from.x, near.z - from.z)
    if (!best || gap < best.gap) best = { gap, x: near.x, z: near.z }
  }

  // Already on the street: the garage opens straight onto it and there is
  // nothing to build. Measured against the road's own half width plus the
  // pavement, because that is where the tarmac actually starts.
  if (!best || best.gap <= DEFAULT_ROAD_WIDTH / 2 + PAVEMENT_WIDTH) {
    return (drivewayCache = null)
  }

  drivewayCache = {
    island: island.id,
    width: DRIVEWAY_WIDTH,
    // Straight from the apron to the kerb. Two points, so smoothRoad leaves
    // it straight - a drive that wanders is a drive you can miss.
    points: [{ x: from.x, z: from.z }, { x: best.x, z: best.z }],
    length: best.gap
  }

  return drivewayCache
}

/**
 * Is this garage, and the drive out of it, clear of the monorail?
 *
 * Checked along the whole roll-out, not just at the building: the point of a
 * garage is getting out of it.
 */
function clearOfMonorail(island, localX, localZ, heading) {
  const route = getMonorailRoute()
  if (!route) return true

  const points = route.points || route
  const need = MONORAIL_CORRIDOR + GARAGE_DOOR_WIDTH / 2 + 2

  // The building's own footprint, and then every step of the way out.
  const steps = []
  for (let t = -0.5; t <= 1.05; t += 0.05) {
    steps.push({
      x: island.x + localX + Math.sin(heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON) * t,
      z: island.z + localZ + Math.cos(heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON) * t
    })
  }

  for (const step of steps) {
    for (const p of points) {
      if (Math.hypot(p.x - step.x, p.z - step.z) < need) return false
    }
  }

  return true
}

/**
 * Where it stands: on the hub, on the plaza, facing the way out.
 *
 * Derived rather than written into the map, like everything else. Three things
 * decide it and they are checked rather than assumed:
 *
 *  1. **It faces the nearest road**, so rolling out points you at somewhere to
 *     go rather than at the sea.
 *  2. **It is clear of the fountain.** The hub's plaza has one at
 *     PLAZA_FOUNTAIN_OFFSET, and a garage dropped on the plaza centre would
 *     sit on top of it.
 *  3. **The building's RECTANGLE is clear of every road** - not the circle
 *     round it. Testing the circle is what once placed no fire stations at all
 *     on a town with streets every 34 units.
 */
export function getPlayerGarage() {
  if (garageCache) return garageCache

  const island = getIsland('hub') || ISLANDS[0]
  if (!island) return null

  sitingGarage = true
  try {
    return (garageCache = siteGarage(island))
  } finally {
    sitingGarage = false
  }
}

function siteGarage(island) {
  const roads = baseIslandRoads(island)
  const ring = getIslandRing(island)
  if (!ring) return null

  // The plaza, if there is one - that is the middle of the island and the
  // place a player would look for it.
  const plaza = (island.districts || []).find(d => d.type === 'plaza')
  const centre = { x: plaza ? (plaza.x || 0) : 0, z: plaza ? (plaza.z || 0) : 0 }

  // Sweep round the plaza for a spot that is clear of the fountain and whose
  // whole footprint is off the roads.
  const half = Math.hypot(GARAGE_WIDTH, GARAGE_DEPTH) / 2
  const fountain = { x: centre.x, z: centre.z + PLAZA_FOUNTAIN_OFFSET }
  const reach = plaza ? Math.max(10, plaza.size - GARAGE_DEPTH / 2 - 2) : 18

  let best = null

  for (let ring0 = 0.45; ring0 <= 1.0; ring0 += 0.15) {
    for (let a = 0; a < 360; a += 10) {
      const angle = (a * Math.PI) / 180
      const localX = centre.x + Math.sin(angle) * reach * ring0
      const localZ = centre.z + Math.cos(angle) * reach * ring0

      // Clear of the fountain, by both their half-sizes.
      if (Math.hypot(localX - fountain.x, localZ - fountain.z) < half + 4) continue

      // Face the nearest road, so the way out is obvious.
      const near = nearestOnPath(ring, localX, localZ)
      if (!near) continue
      const heading = Math.atan2(near.x - localX, near.z - localZ)

      if (!rectangleIsClear(island, roads, localX, localZ, heading,
                           GARAGE_WIDTH, GARAGE_DEPTH, 3)) continue

      // And clear of the monorail - the building AND the way out.
      //
      // This was missed first time round, and it is the same shape of mistake
      // as everything else on the tally: the siting asked about roads and
      // about the fountain, and never asked about the thing standing over the
      // plaza. The first site put the roll-out 3.2 units from the beam's
      // centre line, inside its 6-unit corridor, where a pier stands every 27
      // units. Piers slide along the beam to miss ROADS; an apron is not a
      // road, so one could have stood squarely in the doorway.
      if (!clearOfMonorail(island, localX, localZ, heading)) continue

      // The apron in front has to be clear too, or you roll out into a wall.
      const apronX = localX + Math.sin(heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON / 2)
      const apronZ = localZ + Math.cos(heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON / 2)
      if (!rectangleIsClear(island, roads, apronX, apronZ, heading,
                            GARAGE_DOOR_WIDTH, GARAGE_APRON, 1)) continue

      const toRoad = Math.hypot(near.x - localX, near.z - localZ)
      const score = -toRoad
      if (!best || score > best.score) {
        best = { localX, localZ, heading, score, toRoad }
      }
    }
  }

  if (!best) return null

  return {
    island: island.id,
    x: island.x + best.localX,
    z: island.z + best.localZ,
    localX: best.localX,
    localZ: best.localZ,
    heading: best.heading,
    width: GARAGE_WIDTH,
    depth: GARAGE_DEPTH,
    height: GARAGE_HEIGHT,
    doorWidth: GARAGE_DOOR_WIDTH,
    // Where a vehicle sits inside, and where it finishes rolling out.
    bay: {
      x: island.x + best.localX,
      z: island.z + best.localZ,
      heading: best.heading
    },
    apron: {
      x: island.x + best.localX + Math.sin(best.heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON),
      z: island.z + best.localZ + Math.cos(best.heading) * (GARAGE_DEPTH / 2 + GARAGE_APRON),
      heading: best.heading
    }
  }
}

/**
 * Is a point inside the garage's bay?
 *
 * A RECTANGLE, not a radius, because a garage is a rectangle - and because
 * the vehicle selector has been testing exactly this since it was written
 * (`checkEntered`) and the tow truck's drop-off has to agree with it. Two
 * different answers to "am I in the garage" is one more than this world needs,
 * and the two would drift the first time the garage changed size.
 *
 * `margin` shrinks the box; the selector wants the strict bay, and a truck
 * with a car hanging off the back wants a little forgiveness.
 */
export function inGarageBay(garage, x, z, margin = 0) {
  if (!garage) return false
  const dx = x - garage.x
  const dz = z - garage.z
  const fx = Math.sin(garage.heading)
  const fz = Math.cos(garage.heading)
  const along = dx * fx + dz * fz
  const across = dx * fz - dz * fx
  return Math.abs(along) < garage.depth / 2 - margin &&
         Math.abs(across) < garage.width / 2 - margin
}

/**
 * Where recovered wrecks are parked inside the bay.
 *
 * Mike, on where a towed car ends up: "Inside the garage bay, but once the
 * game is done, you can make the cars disappear."
 *
 * Two things decide these. They are near the DOOR end rather than the back,
 * because a towed car hangs off the yoke BEHIND the truck and the truck drives
 * in nose-first - so the car is already at the door end when it is unhooked,
 * and a slot at the back would mean sliding it the length of the garage past
 * the truck that brought it. And they are pushed out to the sides, leaving the
 * middle of the bay clear, because the middle of the bay is where the player's
 * own vehicle parks and where the picker opens.
 *
 * `heading` faces OUT of the door, which is how you would leave a car you
 * expect to move again.
 */
export function garageBaySlots(garage, count = 2) {
  if (!garage) return []
  const fx = Math.sin(garage.heading)
  const fz = Math.cos(garage.heading)
  const along = garage.depth / 2 - 4.2
  const slots = []
  for (let i = 0; i < count; i++) {
    // -1, +1 for two; evenly spread either side of the middle for more.
    const side = count === 1 ? 0 : -1 + (2 * i) / (count - 1)
    const across = side * (garage.width / 2 - 2.4)
    slots.push({
      x: garage.x + fx * along + fz * across,
      z: garage.z + fz * along - fx * across,
      heading: garage.heading
    })
  }
  return slots
}

