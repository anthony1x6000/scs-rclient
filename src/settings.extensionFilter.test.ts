import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Clearing an extension filter used to be a silent no-op for the folder being
 * uploaded: the per-dir clear deleted the entry, so the all-dirs list applied
 * again, and clearing the all-dirs list left every per-dir entry in place.
 * Either way the next upload still filtered local files out and never uploaded
 * them. These tests pin the deterministic clear semantics.
 */

const { memory } = vi.hoisted(() => ({ memory: new Map<string, unknown>() }));

vi.mock("@tauri-apps/plugin-store", () => ({
  load: async () => ({
    get: async (key: string) => memory.get(key),
    set: async (key: string, value: unknown) => {
      memory.set(key, value);
    },
    save: async () => {},
  }),
}));

import {
  clearSubdirExtensionFilterOverride,
  getExtensionFilterState,
  setGlobalExtensionFilter,
  setSubdirExtensionFilter,
} from "./settings";
import { resolveExtensionFilter } from "./extensionFilter";

beforeEach(() => {
  memory.clear();
});

describe("clearing an extension filter", () => {
  it("stores a per-dir clear that overrides the all-dirs list for that folder", async () => {
    await setGlobalExtensionFilter("whitelist", ["html"]);
    await setSubdirExtensionFilter("whitelist", "course/a", []);

    const state = await getExtensionFilterState();
    expect(state.perDirWhitelist["course/a"]).toEqual([]);
    expect(resolveExtensionFilter("course/a", state)).toBeNull();
    // Other folders keep inheriting the all-dirs list.
    expect(resolveExtensionFilter("course/b", state)).toEqual({
      mode: "whitelist",
      extensions: ["html"],
    });
  });

  it("clears every per-dir whitelist when the all-dirs whitelist is cleared", async () => {
    await setSubdirExtensionFilter("whitelist", "course/a", ["html"]);
    await setSubdirExtensionFilter("whitelist", "course/b", ["txt"]);
    await setGlobalExtensionFilter("whitelist", []);

    const state = await getExtensionFilterState();
    expect(state.globalWhitelist).toEqual([]);
    expect(state.perDirWhitelist).toEqual({});
    expect(resolveExtensionFilter("course/a", state)).toBeNull();
    expect(resolveExtensionFilter("course/b", state)).toBeNull();
  });

  it("leaves the other mode's lists untouched when clearing one mode", async () => {
    await setGlobalExtensionFilter("blacklist", ["bin"]);
    await setSubdirExtensionFilter("blacklist", "course/a", ["zip"]);
    await setSubdirExtensionFilter("whitelist", "course/a", ["html"]);

    await setGlobalExtensionFilter("whitelist", []);

    const state = await getExtensionFilterState();
    expect(state.globalBlacklist).toEqual(["bin"]);
    expect(state.perDirBlacklist["course/a"]).toEqual(["zip"]);
    expect(state.perDirWhitelist).toEqual({});
    expect(resolveExtensionFilter("course/a", state)).toEqual({
      mode: "blacklist",
      extensions: ["zip"],
    });
  });

  it("restores all-dirs inheritance when the per-dir clear is removed", async () => {
    await setGlobalExtensionFilter("whitelist", ["txt"]);
    await setSubdirExtensionFilter("whitelist", "course/a", []);
    expect(resolveExtensionFilter("course/a", await getExtensionFilterState())).toBeNull();

    await clearSubdirExtensionFilterOverride("whitelist", "course/a");
    expect(resolveExtensionFilter("course/a", await getExtensionFilterState())).toEqual({
      mode: "whitelist",
      extensions: ["txt"],
    });
  });

  it("replaces a per-dir clear with a new per-dir list", async () => {
    await setGlobalExtensionFilter("whitelist", ["txt"]);
    await setSubdirExtensionFilter("whitelist", "course/a", []);
    await setSubdirExtensionFilter("whitelist", "course/a", [".HTML"]);

    const state = await getExtensionFilterState();
    expect(state.perDirWhitelist["course/a"]).toEqual(["html"]);
    expect(resolveExtensionFilter("course/a", state)).toEqual({
      mode: "whitelist",
      extensions: ["html"],
    });
  });

  it("does not shadow a later all-dirs list when there was nothing to clear", async () => {
    await setSubdirExtensionFilter("whitelist", "course/a", ["html"]);
    await setSubdirExtensionFilter("whitelist", "course/a", []);
    expect((await getExtensionFilterState()).perDirWhitelist["course/a"]).toBeUndefined();

    await setGlobalExtensionFilter("whitelist", ["txt"]);
    expect(resolveExtensionFilter("course/a", await getExtensionFilterState())).toEqual({
      mode: "whitelist",
      extensions: ["txt"],
    });
  });

  it("keeps per-dir lists when the all-dirs list is set, not cleared", async () => {
    await setSubdirExtensionFilter("whitelist", "course/a", ["html"]);
    await setGlobalExtensionFilter("whitelist", ["txt"]);

    const state = await getExtensionFilterState();
    expect(state.perDirWhitelist["course/a"]).toEqual(["html"]);
    expect(resolveExtensionFilter("course/a", state)).toEqual({
      mode: "whitelist",
      extensions: ["html"],
    });
  });
});
