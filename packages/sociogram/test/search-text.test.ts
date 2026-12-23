import { describe, expect, it } from "vitest";
import { excerpt } from "../src/search-text.js";

describe("excerpt", () => {
  it("marks the first occurrence, ignoring case unless asked", () => {
    expect(excerpt("Joanna Annika", "ann", false, 0)).toEqual({ before: "Jo", match: "ann", after: "a Annika" });
    expect(excerpt("Joanna Annika", "Ann", true, 0)).toEqual({ before: "Joanna ", match: "Ann", after: "ika" });
    expect(excerpt("Joanna", "zz", false, 0)).toEqual({ before: "", match: "", after: "Joanna" });
    expect(excerpt("Joanna", "", false, 0)).toEqual({ before: "", match: "", after: "Joanna" });
  });

  it("cuts both sides to the length, without splitting a character", () => {
    expect(excerpt("abcdefXYZghijkl", "xyz", false, 3)).toEqual({ before: "…def", match: "XYZ", after: "ghi…" });
    expect(excerpt("😀😀😀x😀😀😀", "x", false, 2)).toEqual({ before: "…😀😀", match: "x", after: "😀😀…" });
    expect(excerpt("abcdefgh", "zz", false, 3)).toEqual({ before: "", match: "", after: "abcdef…" });
  });

  it("matches by NFC form, and marks nothing where lower-casing changes the length", () => {
    expect(excerpt("Café", "café", false, 0)).toEqual({ before: "", match: "Café", after: "" });
    expect(excerpt("İstanbul", "stan", false, 0)).toEqual({ before: "", match: "", after: "İstanbul" });
  });
});
