import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { buildStructuredDiff } from "../diff.js";
import type { DiffReviewComment, ReviewFile, ReviewState } from "../types.js";
import { buildCommentPanelEmptyStateLines, buildCommentPanelTextLines, buildDisplayRows, buildEditorLaunchCommand, buildFooterLines, buildHelpPanelLines, buildSideBySideDisplayRows, formatFocusStatus, formatPaneTitle, formatSelectedLineTargetLabel, getCancelAction, getDraftCommentCount, getEditorLineForTarget, getHalfPageStep, getPaneLayout, getRelatedFileMarker, getRelatedFilePaths, getSideBySidePairedLineTarget, renderCenteredOverlay, ReviewApp } from "../ui/review-app.js";

function makeFile(path: string, flags?: Partial<ReviewFile>): ReviewFile {
  return {
    id: path,
    path,
    worktreeStatus: null,
    hasWorkingTreeFile: true,
    inGitDiff: false,
    inLastCommit: false,
    inAllFiles: true,
    gitDiff: null,
    lastCommit: null,
    allFiles: null,
    ...flags,
  };
}

function makeState(draft?: Partial<ReviewState["draft"]>): ReviewState {
  return {
    activeScope: "git-diff",
    activeFileId: "src/app.ts",
    searchQuery: "",
    focus: "diff",
    wrapLines: false,
    hideUnchanged: false,
    selectedCommentIndex: 0,
    selectedLineTargetByScopeFile: {},
    draft: {
      allComment: "",
      allIntent: "fix",
      comments: [],
      ...draft,
    },
  };
}

const lineComment: DiffReviewComment = {
  id: "line:git-diff:src/app.ts:added:2",
  fileId: "src/app.ts",
  scope: "git-diff",
  side: "added",
  intent: "fix",
  startLine: 2,
  endLine: 2,
  body: "Rename this.",
};

describe("buildDisplayRows", () => {
  it("keeps deleted and added rows independently commentable when line numbers overlap", () => {
    const diff = buildStructuredDiff(
      ["alpha", "removed", "kept"].join("\n") + "\n",
      ["alpha", "kept"].join("\n") + "\n",
      3,
    );

    const rowsAtLineTwo = buildDisplayRows(diff).filter((row) => row.displayLineNumber === 2);

    expect(rowsAtLineTwo).toHaveLength(2);
    expect(rowsAtLineTwo.map((row) => ({ kind: row.kind, commentLineNumber: row.commentLineNumber, commentSide: row.commentSide }))).toEqual([
      { kind: "removed", commentLineNumber: 2, commentSide: "deleted" },
      { kind: "context", commentLineNumber: 2, commentSide: "added" },
    ]);
  });
});

describe("side-by-side diff helpers", () => {
  it("pairs replacement rows into old and new cells", () => {
    const diff = buildStructuredDiff(
      ["alpha", "old value", "omega"].join("\n") + "\n",
      ["alpha", "new value", "omega"].join("\n") + "\n",
      3,
    );

    const rows = buildSideBySideDisplayRows(diff);
    const replacement = rows.find((row) => row.kind === "change" && row.oldCell?.text === "old value");

    expect(replacement?.oldCell).toMatchObject({ side: "deleted", lineNumber: 2, text: "old value" });
    expect(replacement?.newCell).toMatchObject({ side: "added", lineNumber: 2, text: "new value" });
  });

  it("finds the paired side for replacement selections", () => {
    const diff = buildStructuredDiff(
      ["alpha", "old value", "omega"].join("\n") + "\n",
      ["alpha", "new value", "omega"].join("\n") + "\n",
      3,
    );

    expect(getSideBySidePairedLineTarget(diff, { side: "deleted", line: 2 })).toEqual({ side: "added", line: 2 });
    expect(getSideBySidePairedLineTarget(diff, { side: "added", line: 2 })).toEqual({ side: "deleted", line: 2 });
  });

  it("describes the selected side and range", () => {
    expect(formatSelectedLineTargetLabel({ side: "deleted", line: 4 })).toBe("selected deleted line 4");
    expect(formatSelectedLineTargetLabel({ side: "added", line: 8, endLine: 10 })).toBe("selected added lines 8-10");
  });
});

describe("getEditorLineForTarget", () => {
  it("maps deleted lines to the nearest surviving working-tree line", () => {
    const diff = buildStructuredDiff(
      ["alpha", "removed", "kept"].join("\n") + "\n",
      ["alpha", "kept"].join("\n") + "\n",
      3,
    );

    expect(getEditorLineForTarget(diff, { side: "deleted", line: 2 })).toBe(2);
  });
});

describe("getHalfPageStep", () => {
  it("uses at least one row and otherwise half the visible rows", () => {
    expect(getHalfPageStep(1)).toBe(1);
    expect(getHalfPageStep(9)).toBe(4);
    expect(getHalfPageStep(10)).toBe(5);
  });
});

describe("pane layout", () => {
  it("keeps two columns from 70 cells and caps the file list", () => {
    expect(getPaneLayout(70, true)).toEqual({ navigatorWidth: 20, diffWidth: 43 });
    expect(getPaneLayout(80, false)).toEqual({ navigatorWidth: 20, diffWidth: 53 });
    expect(getPaneLayout(160, false)).toEqual({ navigatorWidth: 27, diffWidth: 126 });
    expect(getPaneLayout(69, true)).toEqual({ navigatorWidth: 65, diffWidth: 0 });
    expect(getPaneLayout(69, false)).toEqual({ navigatorWidth: 0, diffWidth: 65 });
  });

  it.each([0, 1])("returns to the inline draft after the external editor exits with %i", async (code) => {
    const start = vi.fn();
    const stop = vi.fn();
    const app = new ReviewApp({ start, stop, terminal: { rows: 26, write() {} } }, plainTheme as any, () => {}, {
      files: [makeFile("test-file.md", { inGitDiff: true })], repoRoot: ".", commentShortcuts: [], notify() {},
      loadFileContents: async () => ({ originalContent: "", modifiedContent: "first\n" }),
      loadSubmoduleReviewData: async () => ({ repoRoot: ".", files: [] }),
    });
    vi.stubEnv("VISUAL", `sh -c 'test "$(cat "$1")" = "Original draft" || exit 2; printf "Edited draft\\n" > "$1"; exit ${code}' --`);
    try {
      app.handleInput("a");
      for (const key of "Original draft") app.handleInput(key);
      app.handleInput("\x07");
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(stop).toHaveBeenCalledOnce();
      const screen = app.render(120).join("\n");
      expect(screen).toContain(code === 0 ? "Edited draft" : "Original draft");
      expect(screen).toContain(code === 0 ? "Enter save" : "draft kept");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("edits inline and keeps comments attached while switching widths and views", async () => {
    const theme = {
      ...plainTheme,
      fg(color: string, text: string) {
        return color === "text" ? `\x1b[37m${text}\x1b[39m` : text;
      },
      bg(color: string, text: string) {
        if (color === "customMessageBg") return `\x1b[44m${text}\x1b[49m`;
        if (color === "toolSuccessBg") return `\x1b[42m${text}\x1b[49m`;
        return text;
      },
    };
    const app = new ReviewApp({ terminal: { rows: 26, write() {} } }, theme as any, () => {}, {
      files: [makeFile("test-file.md", { inGitDiff: true })], repoRoot: ".", commentShortcuts: [], notify() {},
      loadFileContents: async () => ({ originalContent: "", modifiedContent: "first\nsecond\nthird\n" }),
      loadSubmoduleReviewData: async () => ({ repoRoot: ".", files: [] }),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const screen = (width = 80) => {
      const lines = app.render(width);
      expect(lines).toHaveLength(26);
      expect(lines.every(line => visibleWidth(line) === width)).toBe(true);
      return lines.join("\n");
    };
    const initialScreen = screen();
    expect(initialScreen).toMatch(/\x1b\[44m\x1b\[37m1\x1b\[39m \+ first +\x1b\[49m/);
    expect(initialScreen).toContain("\x1b[42m2 + second");
    expect(screen(60)).not.toContain("first");
    expect(screen(60)).toContain("Tab focus · Enter open · a all");
    app.handleInput("\t");
    expect(screen(60)).toContain("Tab focus · f fix · d discuss · a all");
    app.handleInput("f");
    expect(screen(60)).toContain("Tab intent · Enter save");
    for (const key of "Rename this.\r") app.handleInput(key);
    expect(screen()).toMatch(/first.*\n.*FIX.*Rename this\..*\n.*second/);
    expect(screen(60)).toContain("Tab focus · e edit · x delete · a all");
    app.handleInput("m");
    const comments = screen(120);
    expect(comments).toContain("Rename this.");
    expect(comments).not.toContain("slopchop");
    expect(comments).not.toContain("Files (1)");
    app.handleInput("\x1b");
    expect(screen(120)).toContain(" + first");
    app.handleInput("?");
    const help = screen(120);
    expect(help).toContain("Help · ↑↓ scroll");
    expect(help).not.toContain("Files (1)");
    app.handleInput("?");
    app.handleInput("]");
    app.handleInput("v");
    expect(screen(120)).toContain("Rename this.");
    app.handleInput("v");
    app.handleInput("j");
    app.handleInput("\x1b[1;2B");
    for (const key of "dWhy both?\r") app.handleInput(key);
    expect(screen()).toMatch(/third.*\n.*L2–3.*DISCUSS.*Why both/);
    expect(screen().match(/Why both/g)).toHaveLength(1);
    for (const key of "lPer file\raWhole review\r") app.handleInput(key);
    expect(screen(60)).toMatch(/ALL.*Whole review[\s\S]*FILE.*Per file[\s\S]*first/);
    app.handleInput("\x1b");
    expect(screen(60)).toContain("Files (1)");
    app.dispose();
  });
});

describe("related navigator helpers", () => {
  it("marks incoming, outgoing, and bidirectional related files", () => {
    const active = makeFile("src/active.ts", {
      allFilesOutgoingReferences: ["src/out.ts", "src/both.ts"],
      allFilesIncomingReferences: ["src/in.ts", "src/both.ts"],
    });

    expect(getRelatedFileMarker(makeFile("src/out.ts"), active, "all-files")).toBe("→");
    expect(getRelatedFileMarker(makeFile("src/in.ts"), active, "all-files")).toBe("←");
    expect(getRelatedFileMarker(makeFile("src/both.ts"), active, "all-files")).toBe("↔");
    expect(getRelatedFileMarker(makeFile("src/other.ts"), active, "all-files")).toBeNull();
  });

  it("combines incoming and outgoing related file paths", () => {
    const active = makeFile("src/active.ts", {
      allFilesOutgoingReferences: ["src/out.ts", "src/both.ts"],
      allFilesIncomingReferences: ["src/in.ts", "src/both.ts"],
    });

    expect([...getRelatedFilePaths(active)].sort()).toEqual(["src/both.ts", "src/in.ts", "src/out.ts"]);
  });
});

describe("pointer scrolling", () => {
  it.each(["regular", "fullscreen"])("centers the selected diff line when scrolling at phone width in %s Pi", async (mode) => {
    const write = vi.fn();
    const theme = {
      ...plainTheme,
      bg: (color: string, text: string) => color === "customMessageBg" ? `\x1b[44m${text}\x1b[49m` : text,
    };
    const app = new ReviewApp({ mode, terminal: { rows: 14, write } }, theme as any, () => {}, {
      files: [makeFile("test-file.md", { inGitDiff: true })], repoRoot: ".", commentShortcuts: [], notify() {},
      loadFileContents: async () => ({
        originalContent: "",
        modifiedContent: Array.from({ length: 30 }, (_, i) => `example line ${i + 1}\n`).join(""),
      }),
      loadSubmoduleReviewData: async () => ({ repoRoot: ".", files: [] }),
    });
    try {
      const codeRows = () => app.render(45).filter(line => line.includes("example line"));
      app.handleInput("\r");
      await vi.waitFor(() => expect(codeRows()[0]).toMatch(/\x1b\[44m.*example line 1 +/));
      expect(codeRows().at(-1)).toMatch(/example line 8 +/);

      if (mode === "regular") {
        expect(write).toHaveBeenCalledWith("\x1b[?1002h\x1b[?1006h");
        app.handleInput("\x1b[<65;10;11M");
        app.handleInput("\x1b[<0;10;11M");
        app.handleInput("\x1b[<32;10;1M");
        app.handleInput("\x1b[<0;10;1m");
        app.handleInput("\x1b[<32;10;5M");
      } else {
        expect(write).not.toHaveBeenCalled();
        app.handleMouse({ type: "wheel", button: "none", x: 9, y: 10, wheelDelta: 1 });
        expect(app.handleMouse({ type: "press", button: "left", x: 9, y: 10 })?.capture).toBe(true);
        app.handleMouse({ type: "drag", button: "left", x: 9, y: 0 });
        app.handleMouse({ type: "release", button: "left", x: 9, y: 0 });
        app.handleMouse({ type: "drag", button: "left", x: 9, y: 4 });
      }
      const centered = codeRows();
      expect(centered[0]).toMatch(/example line 9 +/);
      expect(centered[3]).toMatch(/\x1b\[44m.*example line 12 +/);
      expect(centered.at(-1)).toMatch(/example line 16 +/);

      app.handleInput("G");
      const end = codeRows();
      expect(end[0]).toMatch(/example line 23 +/);
      expect(end.at(-1)).toMatch(/\x1b\[44m.*example line 30 +/);
    } finally {
      app.dispose();
    }
    if (mode === "regular") expect(write).toHaveBeenLastCalledWith("\x1b[?1002l\x1b[?1006l");
    else expect(write).not.toHaveBeenCalled();
  });
});

describe("cancel helpers", () => {
  it("counts scoped comments and the review-wide note", () => {
    expect(getDraftCommentCount(makeState())).toBe(0);
    expect(getDraftCommentCount(makeState({ comments: [lineComment] }))).toBe(1);
    expect(getDraftCommentCount(makeState({ allComment: "Explain the diff.", comments: [lineComment] }))).toBe(2);
  });

  it("confirms cancellation when draft feedback exists", () => {
    expect(getCancelAction(makeState())).toBe("cancel");
    expect(getCancelAction(makeState({ comments: [lineComment] }))).toBe("confirm");
  });
});

describe("renderCenteredOverlay", () => {
  it("draws a centered overlay without replacing the background outside the popup", () => {
    const base = [
      ".......",
      ".......",
      ".......",
      ".......",
      ".......",
      ".......",
      ".......",
    ];
    const overlay = [
      "+-+",
      "|x|",
      "+-+",
    ];

    expect(renderCenteredOverlay(base, overlay, 7, 7)).toEqual([
      ".......",
      ".......",
      "..+-+..",
      "..|x|..",
      "..+-+..",
      ".......",
      ".......",
    ]);
  });
});

describe("buildEditorLaunchCommand", () => {
  it("opens the requested file and line with shell-safe quoting", () => {
    expect(buildEditorLaunchCommand("nvim", "/tmp/a b's.ts", 12)).toBe("nvim +12 -- '/tmp/a b'\\''s.ts'");
  });

  it("falls back to vi and clamps invalid line numbers", () => {
    expect(buildEditorLaunchCommand(" ", "/tmp/file.ts", 0)).toBe("vi +1 -- '/tmp/file.ts'");
  });
});

const plainTheme = {
  fg(_color: string, text: string) { return text; },
  bg(_color: string, text: string) { return text; },
};

describe("focused panel feedback", () => {
  it("marks the active panel title explicitly", () => {
    expect(formatPaneTitle("Navigator", true)).toBe("▶ Navigator");
    expect(formatPaneTitle("Diff (2 hunks)", true)).toBe("▶ Diff (2 hunks)");
    expect(formatPaneTitle("Comments", false)).toBe("Comments");
  });

  it("describes the current focus in the status footer", () => {
    expect(formatFocusStatus("navigator")).toBe("Focus: Navigator");
    expect(formatFocusStatus("diff")).toBe("Focus: Diff");
    expect(formatFocusStatus("comments")).toBe("Focus: Comments");
  });
});

describe("action and shortcut help rendering", () => {
  it("keeps the persistent footer concise and panel-scoped", () => {
    const lines = buildFooterLines(plainTheme as any, "Tab focus · / search · ? help · 1/2/3 scopes · a all · o open in $EDITOR · s submit · Esc exit", 80);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Tab focus");
    expect(lines[0]).not.toContain("…");
    expect(lines.every((line) => visibleWidth(line) <= 80)).toBe(true);
  });

  it("wraps full help text to the overlay width", () => {
    const lines = buildHelpPanelLines(plainTheme as any, 24, [
      { id: "explain-added", key: "e", label: "explain", intent: "discuss", side: "added", text: "Explain what this code is doing." },
    ], "/home/user/.pi/agent/extensions/slopchop.json");

    expect(lines).toContain("Navigation");
    expect(lines).toContain("Diff actions");
    expect(lines.some((line) => line.includes("navigator: ↑↓/j/k files") && line.includes("diff:"))).toBe(false);
    expect(lines.every((line) => visibleWidth(line) <= 22)).toBe(true);
  });

  it("wraps comments-panel guidance to the comments width", () => {
    const lines = buildCommentPanelEmptyStateLines(plainTheme as any, 24);

    expect(lines.join(" ")).toContain("Use f/d/c");
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.every((line) => visibleWidth(line) <= 22)).toBe(true);
  });

  it("accounts for comment preview indentation when wrapping", () => {
    const lines = buildCommentPanelTextLines(plainTheme as any, 24, "This preview wraps within the comments panel content area.", "muted", "   ", 3);

    expect(lines.length).toBe(3);
    expect(lines.every((line) => line.startsWith("   "))).toBe(true);
    expect(lines.every((line) => visibleWidth(line) <= 22)).toBe(true);
  });
});
