import { describe, expect, it } from "vitest";
import { partitionSubdirsByExistence } from "./subdirSync";

describe("partitionSubdirsByExistence", () => {
  it("keeps stored order and partitions entries missing from the mount", () => {
    const { kept, removed } = partitionSubdirsByExistence(
      ["a", "b", "c", "d"],
      ["d", "a", "c"],
    );
    expect(kept).toEqual(["a", "c", "d"]);
    expect(removed).toEqual(["b"]);
  });

  it("removes every entry when the mount has none of them", () => {
    expect(partitionSubdirsByExistence(["a", "b"], [])).toEqual({
      kept: [],
      removed: ["a", "b"],
    });
  });

  it("never imports a mount entry that was not already stored", () => {
    expect(partitionSubdirsByExistence(["a"], ["a", "new"])).toEqual({
      kept: ["a"],
      removed: [],
    });
  });

  it("handles an empty stored list", () => {
    expect(partitionSubdirsByExistence([], ["a"])).toEqual({ kept: [], removed: [] });
  });

  it("treats a nested subdir path as one entry", () => {
    expect(partitionSubdirsByExistence(["term/2024", "term/2023"], ["term/2024"])).toEqual({
      kept: ["term/2024"],
      removed: ["term/2023"],
    });
  });
});
