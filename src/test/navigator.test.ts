import { describe, expect, it } from "vitest";
import { navigatorLabel, shortenNavigatorPath } from "../ui/review-app.js";

describe("navigator path shortening", () => {
  it("distinguishes repeated filenames even when the immediate parent is identical", () => {
    const paths = ["src/api/shared/index.ts", "src/ui/shared/index.ts"];
    expect(paths.map(path => navigatorLabel(path, 14, paths))).toEqual(["api/index.ts", "ui/index.ts"]);
  });

  it("keeps short paths intact", () => {
    expect(shortenNavigatorPath("src/index.ts", 20)).toBe("src/index.ts");
  });

  it("preserves the basename when truncating", () => {
    expect(shortenNavigatorPath("src/ui/components/review-app.ts", 18)).toBe("…/review-app.ts");
  });

  it("keeps as much trailing path context as fits", () => {
    expect(shortenNavigatorPath("src/ui/components/review-app.ts", 28)).toBe("…/components/review-app.ts");
  });
});
