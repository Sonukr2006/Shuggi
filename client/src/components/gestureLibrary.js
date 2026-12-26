/**
 * @fileoverview Gesture Library for Shuggi AI Avatar
 *
 * Defines keyframe-based gesture animations for VRM humanoid bones.
 * All rotation values are Euler angles in radians targeting VRM humanoid bone names:
 * - leftUpperArm, leftLowerArm, leftHand (mapped as shoulder, elbow, wrist)
 * - rightUpperArm, rightLowerArm, rightHand (mapped as shoulder, elbow, wrist)
 *
 * Coordinate system (VRM standard):
 * - X: pitch (forward/backward rotation)
 * - Y: yaw (inward/outward rotation)
 * - Z: roll (twist rotation)
 *
 * @module gestureLibrary
 */

/**
 * @typedef {Object} ArmPose
 * @property {[number, number, number]} shoulder - Euler angles [x, y, z] in radians for upperArm bone
 * @property {[number, number, number]} elbow - Euler angles [x, y, z] in radians for lowerArm bone
 * @property {[number, number, number]} wrist - Euler angles [x, y, z] in radians for hand bone
 */

/**
 * @typedef {Object} Keyframe
 * @property {number} time - Relative time in ms from gesture start
 * @property {ArmPose} leftArm - Left arm pose at this keyframe
 * @property {ArmPose} rightArm - Right arm pose at this keyframe
 */

/**
 * @typedef {Object} GestureSequence
 * @property {string} category - Gesture category: "emphasis" | "listing" | "open-palm" | "pointing" | "thinking"
 * @property {number} variation - Index into variations array
 * @property {Keyframe[]} keyframes - Array of keyframes defining the animation
 * @property {number} duration - Total gesture duration in ms
 * @property {number} transitionIn - Blend-in duration in ms (200-500ms)
 * @property {number} transitionOut - Blend-out duration in ms (up to 600ms)
 */

/**
 * Neutral resting position — arms hanging naturally at sides.
 * Used as the baseline pose and return target after gestures complete.
 *
 * Slight natural offsets applied to avoid a stiff T-pose appearance:
 * - Shoulders rotated slightly inward and forward
 * - Elbows carry a very slight natural bend
 * - Wrists relaxed with minimal downward angle
 *
 * @type {{ leftArm: ArmPose, rightArm: ArmPose }}
 */
export const NEUTRAL_POSITION = {
  leftArm: {
    shoulder: [0.05, 0.0, 0.1],   // slight forward tilt, slight outward roll
    elbow: [0.0, 0.0, 0.0],       // natural hang
    wrist: [0.0, 0.0, 0.0],       // relaxed
  },
  rightArm: {
    shoulder: [0.05, 0.0, -0.1],  // slight forward tilt, slight inward roll (mirrored)
    elbow: [0.0, 0.0, 0.0],       // natural hang
    wrist: [0.0, 0.0, 0.0],       // relaxed
  },
};

/**
 * Emphasis gesture category — strong, assertive hand movements.
 * Used when the response contains exclamation marks or emphatic language.
 */
const emphasisGestures = [
  // Variation 0: Palm-down chop — right hand chops downward for emphasis
  {
    category: 'emphasis',
    variation: 0,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, 0.0, -Math.PI / 6],
          elbow: [-Math.PI / 4, 0.0, 0.0],
          wrist: [-Math.PI / 8, 0.0, 0.0],
        },
      },
      {
        time: 300,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.0, -Math.PI / 4],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, 0.1],
        },
      },
      {
        time: 600,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, 0.1, -Math.PI / 5],
          elbow: [-Math.PI / 5, 0.0, 0.0],
          wrist: [Math.PI / 12, 0.0, 0.0],
        },
      },
      {
        time: 900,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 900,
    transitionIn: 250,
    transitionOut: 400,
  },
  // Variation 1: Fist pump — right arm raises with clenched fist
  {
    category: 'emphasis',
    variation: 1,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, 0.0, -Math.PI / 8],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, Math.PI / 6],
        },
      },
      {
        time: 350,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 3, 0.1, -Math.PI / 4],
          elbow: [-Math.PI / 2, 0.0, 0.0],
          wrist: [0.0, 0.0, Math.PI / 4],
        },
      },
      {
        time: 700,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.05, -Math.PI / 5],
          elbow: [-Math.PI / 2.5, 0.0, 0.0],
          wrist: [0.0, 0.0, Math.PI / 5],
        },
      },
      {
        time: 1000,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1000,
    transitionIn: 300,
    transitionOut: 450,
  },
];

/**
 * Listing gesture category — sequential hand positions for enumerating items.
 * Used when the response contains numbered lists, bullets, or dashes.
 */
const listingGestures = [
  // Variation 0: Finger counting — right hand counts off points
  {
    category: 'listing',
    variation: 0,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, 0.1, -Math.PI / 5],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 8, 0.0, -Math.PI / 8],
        },
      },
      {
        time: 400,
        leftArm: {
          shoulder: [-Math.PI / 10, 0.0, Math.PI / 8],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [0.0, 0.0, Math.PI / 10],
        },
        rightArm: {
          shoulder: [-Math.PI / 5, 0.15, -Math.PI / 5],
          elbow: [-Math.PI / 2.5, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, -Math.PI / 10],
        },
      },
      {
        time: 800,
        leftArm: {
          shoulder: [-Math.PI / 8, 0.05, Math.PI / 8],
          elbow: [-Math.PI / 5, 0.0, 0.0],
          wrist: [0.0, 0.0, Math.PI / 12],
        },
        rightArm: {
          shoulder: [-Math.PI / 5, 0.2, -Math.PI / 5],
          elbow: [-Math.PI / 2.5, 0.0, 0.0],
          wrist: [-Math.PI / 12, 0.05, -Math.PI / 12],
        },
      },
      {
        time: 1200,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1200,
    transitionIn: 300,
    transitionOut: 500,
  },
  // Variation 1: Hand enumeration — alternating hands mark list items
  {
    category: 'listing',
    variation: 1,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [-Math.PI / 6, 0.1, Math.PI / 6],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 8, 0.0, Math.PI / 10],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
      {
        time: 400,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, -0.1, -Math.PI / 6],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 8, 0.0, -Math.PI / 10],
        },
      },
      {
        time: 800,
        leftArm: {
          shoulder: [-Math.PI / 7, 0.1, Math.PI / 7],
          elbow: [-Math.PI / 3.5, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, Math.PI / 12],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
      {
        time: 1100,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1100,
    transitionIn: 300,
    transitionOut: 500,
  },
];

/**
 * Open-palm gesture category — welcoming, explanatory hand positions.
 * Used as the default gesture when no semantic markers are detected.
 */
const openPalmGestures = [
  // Variation 0: Both palms up — open, inviting presentation gesture
  {
    category: 'open-palm',
    variation: 0,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [-Math.PI / 8, 0.1, Math.PI / 6],
          elbow: [-Math.PI / 4, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, Math.PI / 4],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, -0.1, -Math.PI / 6],
          elbow: [-Math.PI / 4, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, -Math.PI / 4],
        },
      },
      {
        time: 500,
        leftArm: {
          shoulder: [-Math.PI / 6, 0.15, Math.PI / 5],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 5, 0.0, Math.PI / 3.5],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, -0.15, -Math.PI / 5],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 5, 0.0, -Math.PI / 3.5],
        },
      },
      {
        time: 1000,
        leftArm: {
          shoulder: [-Math.PI / 8, 0.1, Math.PI / 6],
          elbow: [-Math.PI / 4, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, Math.PI / 4],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, -0.1, -Math.PI / 6],
          elbow: [-Math.PI / 4, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, -Math.PI / 4],
        },
      },
      {
        time: 1400,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1400,
    transitionIn: 350,
    transitionOut: 500,
  },
  // Variation 1: Single hand present — right hand open palm presentation
  {
    category: 'open-palm',
    variation: 1,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 7, -0.1, -Math.PI / 5],
          elbow: [-Math.PI / 3.5, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, -Math.PI / 5],
        },
      },
      {
        time: 450,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 5, -0.15, -Math.PI / 4],
          elbow: [-Math.PI / 3, 0.0, 0.0],
          wrist: [-Math.PI / 5, 0.0, -Math.PI / 4],
        },
      },
      {
        time: 900,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 7, -0.1, -Math.PI / 5],
          elbow: [-Math.PI / 3.5, 0.0, 0.0],
          wrist: [-Math.PI / 6, 0.0, -Math.PI / 5],
        },
      },
      {
        time: 1200,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1200,
    transitionIn: 300,
    transitionOut: 450,
  },
];

/**
 * Pointing gesture category — directional gestures for referencing.
 * Used when the response references external concepts or directions.
 */
const pointingGestures = [
  // Variation 0: Index finger point — right arm extends forward with pointing finger
  {
    category: 'pointing',
    variation: 0,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, 0.0, -Math.PI / 8],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
      {
        time: 350,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.2, -Math.PI / 5],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [-Math.PI / 12, 0.0, 0.0],
        },
      },
      {
        time: 700,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.25, -Math.PI / 5],
          elbow: [-Math.PI / 8, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, 0.05],
        },
      },
      {
        time: 1000,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1000,
    transitionIn: 250,
    transitionOut: 400,
  },
  // Variation 1: Open hand direct — right hand directs with flat open palm
  {
    category: 'pointing',
    variation: 1,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 10, 0.0, -Math.PI / 7],
          elbow: [-Math.PI / 5, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, -Math.PI / 8],
        },
      },
      {
        time: 400,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 5, 0.3, -Math.PI / 5],
          elbow: [-Math.PI / 5, 0.0, 0.0],
          wrist: [-Math.PI / 8, 0.0, -Math.PI / 6],
        },
      },
      {
        time: 800,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 6, 0.2, -Math.PI / 6],
          elbow: [-Math.PI / 5, 0.0, 0.0],
          wrist: [-Math.PI / 10, 0.0, -Math.PI / 8],
        },
      },
      {
        time: 1100,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1100,
    transitionIn: 300,
    transitionOut: 450,
  },
];

/**
 * Thinking gesture category — contemplative hand-to-face gestures.
 * Used when the response contains question marks or reflective language.
 */
const thinkingGestures = [
  // Variation 0: Chin touch — right hand rises to touch chin
  {
    category: 'thinking',
    variation: 0,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, 0.0, -Math.PI / 8],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
      {
        time: 400,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.3, -Math.PI / 6],
          elbow: [-Math.PI / 1.8, 0.0, 0.0],
          wrist: [Math.PI / 8, 0.0, Math.PI / 6],
        },
      },
      {
        time: 900,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 4, 0.3, -Math.PI / 6],
          elbow: [-Math.PI / 1.8, 0.0, 0.0],
          wrist: [Math.PI / 8, 0.0, Math.PI / 6],
        },
      },
      {
        time: 1300,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1300,
    transitionIn: 350,
    transitionOut: 600,
  },
  // Variation 1: Temple touch — right hand rises to touch temple
  {
    category: 'thinking',
    variation: 1,
    keyframes: [
      {
        time: 0,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 8, 0.0, -Math.PI / 8],
          elbow: [-Math.PI / 6, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
      {
        time: 450,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 3, 0.4, -Math.PI / 5],
          elbow: [-Math.PI / 1.5, 0.0, 0.0],
          wrist: [Math.PI / 6, 0.0, Math.PI / 5],
        },
      },
      {
        time: 1000,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [-Math.PI / 3, 0.4, -Math.PI / 5],
          elbow: [-Math.PI / 1.5, 0.0, 0.0],
          wrist: [Math.PI / 6, 0.0, Math.PI / 5],
        },
      },
      {
        time: 1400,
        leftArm: {
          shoulder: [0.05, 0.0, 0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
        rightArm: {
          shoulder: [0.05, 0.0, -0.1],
          elbow: [0.0, 0.0, 0.0],
          wrist: [0.0, 0.0, 0.0],
        },
      },
    ],
    duration: 1400,
    transitionIn: 400,
    transitionOut: 600,
  },
];

/**
 * Complete gesture library organized by category.
 * Each category contains an array of GestureSequence variations.
 *
 * Categories:
 * - emphasis: Strong, assertive movements (palm-down chop, fist pump)
 * - listing: Sequential hand positions for enumerating items (finger counting, hand enumeration)
 * - open-palm: Welcoming, explanatory gestures (both palms up, single hand present)
 * - pointing: Directional reference gestures (index finger point, open hand direct)
 * - thinking: Contemplative hand-to-face poses (chin touch, temple touch)
 *
 * @type {Record<string, GestureSequence[]>}
 */
export const GESTURE_LIBRARY = {
  emphasis: emphasisGestures,
  listing: listingGestures,
  'open-palm': openPalmGestures,
  pointing: pointingGestures,
  thinking: thinkingGestures,
};
