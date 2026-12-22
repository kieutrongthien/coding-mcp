import { describe, expect, it } from "vitest";
import { applyStructuredEdits } from "../../src/services/patch/structured-edits.js";

describe("applyStructuredEdits", () => {
  it("inserts before and after an anchor", () => {
    const result = applyStructuredEdits("a\nb\nc", [
      { type: "insert_before", anchor: "b", content: "X" },
      { type: "insert_after", anchor: "c", content: "!" }
    ]);

    expect(result).toEqual({ content: "a\nXb\nc!", conflicts: [], applied: 2 });
  });

  it("replaces the first match by default and all matches with replace_all", () => {
    expect(applyStructuredEdits("foo foo", [{ type: "replace", find: "foo", replace: "bar" }]).content).toBe("bar foo");
    expect(
      applyStructuredEdits("foo foo", [{ type: "replace_exact", find: "foo", replace: "bar", replace_all: true }]).content
    ).toBe("bar bar");
  });

  it("treats the find string literally when replacing all (regex metacharacters)", () => {
    const result = applyStructuredEdits("a.b a.b axb", [{ type: "replace", find: "a.b", replace: "Z", replace_all: true }]);
    expect(result.content).toBe("Z Z axb");
  });

  it("replaces and deletes inclusive line ranges", () => {
    expect(applyStructuredEdits("1\n2\n3\n4", [{ type: "replace_range", start_line: 2, end_line: 3, content: "X" }]).content).toBe(
      "1\nX\n4"
    );
    expect(applyStructuredEdits("1\n2\n3\n4", [{ type: "delete_range", start_line: 2, end_line: 3 }]).content).toBe("1\n4");
  });

  it("records conflicts for missing anchors, missing find strings and bad ranges without aborting other edits", () => {
    const result = applyStructuredEdits("one\ntwo", [
      { type: "insert_before", anchor: "missing", content: "x" },
      { type: "insert_after", anchor: "missing", content: "x" },
      { type: "replace", find: "missing", replace: "x" },
      { type: "replace", find: "missing", replace: "x", replace_all: true },
      { type: "replace_range", start_line: 0, end_line: 1, content: "x" },
      { type: "delete_range", start_line: 1, end_line: 9 },
      { type: "replace", find: "one", replace: "uno" }
    ]);

    expect(result.content).toBe("uno\ntwo");
    expect(result.applied).toBe(1);
    expect(result.conflicts).toEqual([
      "insert_before anchor not found",
      "insert_after anchor not found",
      "replace_exact find string not found",
      "replace_exact find string not found",
      "Invalid line range",
      "Invalid line range"
    ]);
  });
});
