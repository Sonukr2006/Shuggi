/**
 * Unit tests for the Enhanced Emotion Detector
 *
 * Run with: node --test server/src/utils/emotion.test.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectEmotion } from "./emotion.js";

describe("detectEmotion", () => {
  describe("return type structure", () => {
    it("should return an object with primary, secondary, and confidence", () => {
      const result = detectEmotion("hello world");
      assert.ok(typeof result === "object" && result !== null);
      assert.ok("primary" in result);
      assert.ok("secondary" in result);
      assert.ok("confidence" in result);
    });

    it("should return primary as a string", () => {
      const result = detectEmotion("I am so happy today");
      assert.equal(typeof result.primary, "string");
    });

    it("should return secondary as string or null", () => {
      const result = detectEmotion("hello");
      assert.ok(result.secondary === null || typeof result.secondary === "string");
    });

    it("should return confidence as a number", () => {
      const result = detectEmotion("I feel great");
      assert.equal(typeof result.confidence, "number");
    });
  });

  describe("edge cases - empty/whitespace input", () => {
    it("should return neutral with confidence 1.0 for empty string", () => {
      const result = detectEmotion("");
      assert.deepEqual(result, { primary: "neutral", secondary: null, confidence: 1.0 });
    });

    it("should return neutral with confidence 1.0 for whitespace-only string", () => {
      const result = detectEmotion("   \t\n  ");
      assert.deepEqual(result, { primary: "neutral", secondary: null, confidence: 1.0 });
    });

    it("should return neutral with confidence 1.0 for null input", () => {
      const result = detectEmotion(null);
      assert.deepEqual(result, { primary: "neutral", secondary: null, confidence: 1.0 });
    });

    it("should return neutral with confidence 1.0 for undefined input", () => {
      const result = detectEmotion(undefined);
      assert.deepEqual(result, { primary: "neutral", secondary: null, confidence: 1.0 });
    });

    it("should return neutral with confidence 1.0 for non-string input", () => {
      const result = detectEmotion(123);
      assert.deepEqual(result, { primary: "neutral", secondary: null, confidence: 1.0 });
    });
  });

  describe("confidence score ranges", () => {
    it("should return confidence between 0.0 and 1.0 for single keyword", () => {
      const result = detectEmotion("I feel great about this");
      assert.ok(result.confidence >= 0.0 && result.confidence <= 1.0,
        `Expected confidence between 0 and 1, got ${result.confidence}`);
    });

    it("should return confidence between 0.0 and 1.0 for multiple keywords", () => {
      const result = detectEmotion("This is great, wonderful, awesome, and I love it!");
      assert.ok(result.confidence >= 0.0 && result.confidence <= 1.0,
        `Expected confidence between 0 and 1, got ${result.confidence}`);
    });

    it("should return higher confidence for more keyword matches", () => {
      const singleMatch = detectEmotion("That is great");
      const multipleMatches = detectEmotion("That is great, awesome, and wonderful!");
      assert.ok(multipleMatches.confidence >= singleMatch.confidence,
        `Expected multi-match confidence (${multipleMatches.confidence}) >= single-match (${singleMatch.confidence})`);
    });

    it("should never exceed 1.0 even with many keyword matches", () => {
      const result = detectEmotion(
        "great awesome glad love wonderful yay pleased delighted joyful cheerful"
      );
      assert.ok(result.confidence <= 1.0,
        `Expected confidence <= 1.0, got ${result.confidence}`);
    });
  });

  describe("primary emotion detection", () => {
    it("should detect happy emotion", () => {
      const result = detectEmotion("I'm so glad you could help! That's wonderful.");
      assert.equal(result.primary, "happy");
    });

    it("should detect excited emotion", () => {
      const result = detectEmotion("This is amazing! Absolutely incredible!");
      assert.equal(result.primary, "excited");
    });

    it("should detect sad emotion", () => {
      const result = detectEmotion("I'm sorry about that. Unfortunately things didn't work out.");
      assert.equal(result.primary, "sad");
    });

    it("should detect concerned emotion", () => {
      const result = detectEmotion("There's a risk here. Be careful about this issue.");
      assert.equal(result.primary, "concerned");
    });

    it("should detect calm emotion", () => {
      const result = detectEmotion("Let's take this slowly, step by step. Just breathe.");
      assert.equal(result.primary, "calm");
    });

    it("should detect angry emotion", () => {
      const result = detectEmotion("I'm so frustrated and annoyed right now!");
      assert.equal(result.primary, "angry");
    });

    it("should detect curious for question-only text without emotion keywords", () => {
      const result = detectEmotion("What do you think about that?");
      assert.equal(result.primary, "curious");
    });

    it("should return neutral for plain text without emotion keywords", () => {
      const result = detectEmotion("The meeting is scheduled for 3pm tomorrow.");
      assert.equal(result.primary, "neutral");
    });
  });

  describe("secondary emotion detection", () => {
    it("should detect secondary emotion when two emotions score above 0.3", () => {
      // Contains both happy keywords and excited keywords
      const result = detectEmotion(
        "I'm so glad and delighted! This is also amazing and fantastic!"
      );
      assert.ok(result.secondary !== null,
        `Expected a secondary emotion, got null. Primary: ${result.primary}`);
    });

    it("should return null secondary when only one emotion is dominant", () => {
      const result = detectEmotion("great");
      assert.equal(result.secondary, null);
    });

    it("secondary should differ from primary", () => {
      const result = detectEmotion(
        "I'm glad and delighted! But also a bit sorry and hurt about it."
      );
      if (result.secondary !== null) {
        assert.notEqual(result.primary, result.secondary);
      }
    });

    it("should detect mixed emotions in complex text", () => {
      const result = detectEmotion(
        "This is wonderful news! But I'm also worried about the risks and issues ahead."
      );
      assert.ok(result.primary !== "neutral");
      // Should have some detection of the mixed emotional content
    });
  });

  describe("multi-match scoring", () => {
    it("should count multiple occurrences of keywords in the same text", () => {
      const single = detectEmotion("I feel great");
      const repeated = detectEmotion("I feel great, this is great, everything is great");
      assert.ok(repeated.confidence >= single.confidence,
        `Repeated keyword confidence (${repeated.confidence}) should be >= single (${single.confidence})`);
    });

    it("should work with keywords embedded in longer text", () => {
      const result = detectEmotion(
        "Well, to start, I think this is absolutely wonderful. " +
        "The way you approached the problem was awesome and I love the solution."
      );
      assert.equal(result.primary, "happy");
      assert.ok(result.confidence > 0.3);
    });
  });

  describe("neutral detection", () => {
    it("should return neutral for factual statements", () => {
      const result = detectEmotion("The function takes two parameters and returns a string.");
      assert.equal(result.primary, "neutral");
      assert.equal(result.confidence, 1.0);
    });

    it("should return neutral for neutral with null secondary", () => {
      const result = detectEmotion("I will send the report by end of day.");
      assert.equal(result.secondary, null);
    });
  });

  describe("case insensitivity", () => {
    it("should detect emotions regardless of case", () => {
      const lower = detectEmotion("i am so happy");
      const upper = detectEmotion("I AM SO HAPPY");
      const mixed = detectEmotion("I am So HAPPY");

      // All should detect as happy or have the same primary
      assert.equal(lower.primary, upper.primary);
      assert.equal(upper.primary, mixed.primary);
    });
  });

  describe("backward compatibility", () => {
    it("result.primary should be a valid emotion string (like old API)", () => {
      const validEmotions = ["happy", "excited", "sad", "concerned", "calm", "angry", "curious", "neutral"];
      const result = detectEmotion("I love this so much!");
      assert.ok(validEmotions.includes(result.primary),
        `Expected primary to be a valid emotion, got: ${result.primary}`);
    });

    it("should still work as the old API by accessing .primary", () => {
      const result = detectEmotion("This is amazing!");
      // Old code would do: const emotion = detectEmotion(text); then use emotion as string
      // New code: const emotionResult = detectEmotion(text); use emotionResult.primary
      assert.equal(typeof result.primary, "string");
      assert.ok(result.primary.length > 0);
    });
  });
});
