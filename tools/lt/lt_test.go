package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setup(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		p := filepath.Join(dir, name)
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, []byte(body), 0o644)
	}
	return dir
}

func run(t *testing.T, root string, stdin string, args ...string) (string, int) {
	t.Helper()
	var out strings.Builder
	code := Run(root, args, strings.NewReader(stdin), &out)
	return out.String(), code
}

func TestViewNumbersLines(t *testing.T) {
	root := setup(t, map[string]string{"a.py": "x = 1\ny = 2\nz = 3\n"})
	out, code := run(t, root, "", "view", "a.py", "2", "3")
	if code != 0 || !strings.Contains(out, "2| y = 2\n") || !strings.Contains(out, "3| z = 3\n") || strings.Contains(out, "x = 1") {
		t.Fatalf("code %d out %q", code, out)
	}
	if !strings.Contains(out, "a.py: 3 lines") {
		t.Fatalf("no header: %q", out)
	}
}

func TestReplaceLinesShowsResultAndKeepsTheRest(t *testing.T) {
	root := setup(t, map[string]string{"a.py": "a = 1\nb = 2\nc = 3\nd = 4\n"})
	out, code := run(t, root, "B = 20\nB2 = 21\n", "replace", "a.py", "2", "3")
	got, _ := os.ReadFile(filepath.Join(root, "a.py"))
	if code != 0 || string(got) != "a = 1\nB = 20\nB2 = 21\nd = 4\n" {
		t.Fatalf("code %d file %q out %q", code, got, out)
	}
	if !strings.Contains(out, "3| B2 = 21") || !strings.Contains(out, "4| d = 4") {
		t.Fatalf("changed region not shown: %q", out)
	}
}

func TestReplaceWithNothingDeletes(t *testing.T) {
	root := setup(t, map[string]string{"a.txt": "1\n2\n3\n"})
	if _, code := run(t, root, "", "replace", "a.txt", "2", "2"); code != 0 {
		t.Fatal(code)
	}
	got, _ := os.ReadFile(filepath.Join(root, "a.txt"))
	if string(got) != "1\n3\n" {
		t.Fatalf("%q", got)
	}
}

func TestBadRangeSaysWhatIsValid(t *testing.T) {
	root := setup(t, map[string]string{"a.txt": "1\n2\n"})
	out, code := run(t, root, "x\n", "replace", "a.txt", "3", "9")
	if code == 0 || !strings.Contains(out, "has 2 lines") {
		t.Fatalf("code %d out %q", code, out)
	}
}

func TestInsertAfterLineAndAtTop(t *testing.T) {
	root := setup(t, map[string]string{"a.txt": "1\n2\n"})
	run(t, root, "1.5\n", "insert", "a.txt", "1")
	run(t, root, "0\n", "insert", "a.txt", "0")
	got, _ := os.ReadFile(filepath.Join(root, "a.txt"))
	if string(got) != "0\n1\n1.5\n2\n" {
		t.Fatalf("%q", got)
	}
}

func TestCreateMakesFoldersAndOverwrites(t *testing.T) {
	root := setup(t, nil)
	if _, code := run(t, root, "print(1)\n", "create", "pkg/m.py"); code != 0 {
		t.Fatal(code)
	}
	got, _ := os.ReadFile(filepath.Join(root, "pkg/m.py"))
	if string(got) != "print(1)\n" {
		t.Fatalf("%q", got)
	}
}

func TestPathsOutsideTheRootAreRefused(t *testing.T) {
	root := setup(t, map[string]string{"a.txt": "1\n"})
	for _, p := range []string{"../x.txt", "/etc/passwd"} {
		out, code := run(t, root, "", "view", p)
		if code == 0 || !strings.Contains(out, "outside") {
			t.Fatalf("%s: code %d out %q", p, code, out)
		}
	}
	// an absolute path inside the root is fine (LFM writes full paths)
	if _, code := run(t, root, "", "view", filepath.Join(root, "a.txt")); code != 0 {
		t.Fatal("absolute path inside root refused")
	}
}

func TestMissingFileNamesNearMatches(t *testing.T) {
	root := setup(t, map[string]string{"shop/money.py": "x\n"})
	out, code := run(t, root, "", "view", "money.py")
	if code == 0 || !strings.Contains(out, "shop/money.py") {
		t.Fatalf("code %d out %q", code, out)
	}
}

func TestPythonSyntaxErrorReportedAfterEdit(t *testing.T) {
	root := setup(t, map[string]string{"a.py": "def f():\n    return 1\n"})
	out, _ := run(t, root, "    return (1\n", "replace", "a.py", "2", "2")
	if !strings.Contains(out, "syntax error") {
		t.Fatalf("no syntax report: %q", out)
	}
}

func TestFindListsFileLineText(t *testing.T) {
	root := setup(t, map[string]string{"a.py": "def total():\n    pass\n", "b/c.py": "x = total()\n", ".git/x": "total\n"})
	out, code := run(t, root, "", "find", "total")
	if code != 0 || !strings.Contains(out, "a.py:1: def total():") || !strings.Contains(out, "b/c.py:1: x = total()") || strings.Contains(out, ".git") {
		t.Fatalf("code %d out %q", code, out)
	}
}

// #98: LFM's first call was view_file on the task folder; "is a directory" told it nothing.
func TestViewFolderListsFiles(t *testing.T) {
	root := setup(t, map[string]string{"a.py": "x\n", "pkg/b.py": "y\n", ".git/HEAD": "z\n"})
	out, code := run(t, root, "", "view", ".")
	if code != 0 || !strings.Contains(out, "a.py\n") || !strings.Contains(out, "pkg/b.py\n") || strings.Contains(out, ".git") {
		t.Fatalf("code %d out %q", code, out)
	}
}

// #98: 40 LFM tool errors were near-miss paths: the full path without the last folder (.../daily-totals/report.py for
// .../daily-totals/workspace/report.py), the task folder written twice (kv-cli/workspace/kv.py), or /workspace/x.py.
// A path whose trailing parts name one file in the task folder is read as that file, and the reply says so.
func TestNearMissPathsResolveByTheirEnd(t *testing.T) {
	root := setup(t, map[string]string{"report.py": "x = 1\n", "pkg/m.py": "y = 2\n"})
	for _, p := range []string{filepath.Join(filepath.Dir(root), "report.py"), "kv-cli/workspace/report.py", "/workspace/pkg/m.py", "/elsewhere/pkg/m.py"} {
		out, code := run(t, root, "", "view", p)
		if code != 0 || !strings.Contains(out, "(read "+p+" as ") || !strings.Contains(out, "1| ") {
			t.Fatalf("%s: code %d out %q", p, code, out)
		}
	}
	// create: a path outside the folder is written inside it, under its file name
	out, code := run(t, root, "print(1)\n", "create", "/workspace/test_fix.py")
	if code != 0 || !strings.Contains(out, "as test_fix.py") {
		t.Fatalf("code %d out %q", code, out)
	}
	if _, err := os.Stat(filepath.Join(root, "test_fix.py")); err != nil {
		t.Fatal(err)
	}
	// a folder above the task folder (LFM's guess at where it is): the task folder's files
	if out, code := run(t, root, "", "view", filepath.Dir(root)); code != 0 || !strings.Contains(out, "report.py\n") || !strings.Contains(out, "(read ") {
		t.Fatalf("code %d out %q", code, out)
	}
	// nothing by that name: still refused or missing, nothing written outside
	if out, code := run(t, root, "", "view", "/etc/passwd"); code == 0 || !strings.Contains(out, "outside") {
		t.Fatalf("code %d out %q", code, out)
	}
}

// #102: run_tests had no time limit (bash stops at 120 s); a deadlocked test (thread-safe-metrics) and a slow one
// (perf-top-words) held run_tests for 601 s and 479 s, most of the task's 15 minutes.
func TestTestRunStopsAtItsTimeLimit(t *testing.T) {
	root := setup(t, map[string]string{"test_hang.py": "import time, unittest\nclass T(unittest.TestCase):\n    def test_hang(self):\n        print('started', flush=True)\n        time.sleep(30)\n"})
	t.Setenv("LT_TEST_SECONDS", "2")
	start := time.Now()
	out, code := run(t, root, "", "test")
	if code == 0 || time.Since(start) > 10*time.Second || !strings.Contains(out, "did not finish in 2 s") || !strings.Contains(out, "test_hang") {
		t.Fatalf("code %d after %s: %q", code, time.Since(start), out)
	}
}

// ladder-2m cart-two-bugs: replace_lines 8-9 dropped the "def total_cents" line, leaving "return" outside a function;
// ast.parse accepts that, so no warning came and LFM spent its next turns confused. compile() reports it.
func TestEditThatLeavesReturnOutsideAFunctionIsReported(t *testing.T) {
	root := setup(t, map[string]string{"cart.py": "class Cart:\n    def total(self):\n        return 1\n"})
	out, _ := run(t, root, "        return 2\n", "replace", "cart.py", "2", "3")
	if !strings.Contains(out, "syntax error now in this file") || !strings.Contains(out, "outside function") {
		t.Fatalf("%q", out)
	}
}

// ladder-2m slug-two-files: LFM replaced lines 1-4 of a file that had grown, leaving its old "return keep" lines below the
// new ones; the reply showed only the changed region, so it never saw them. A short file is shown whole after an edit.
func TestEditShowsAShortFileWhole(t *testing.T) {
	body := ""
	for i := 1; i <= 20; i++ {
		body += fmt.Sprintf("x%d = %d\n", i, i)
	}
	root := setup(t, map[string]string{"a.py": body})
	out, _ := run(t, root, "y = 0\n", "replace", "a.py", "1", "1")
	if !strings.Contains(out, "20| x20 = 20") || !strings.Contains(out, " 1| y = 0") {
		t.Fatalf("%q", out)
	}
	out, _ = run(t, root, "z = 0\n", "insert", "a.py", "0")
	if !strings.Contains(out, "21| x20 = 20") {
		t.Fatalf("%q", out)
	}
}

// ladder-2m slug-two-files (20 s thinking cut): twice after being told to act, LFM "replaced" report.py lines 1-5 with the
// same 5 lines. An edit that changes nothing says so.
func TestReplaceWithTheSameLinesSaysNothingChanged(t *testing.T) {
	root := setup(t, map[string]string{"r.py": "a = 1\nb = 2\n"})
	out, code := run(t, root, "a = 1\nb = 2\n", "replace", "r.py", "1", "2")
	if code == 0 || !strings.Contains(out, "nothing changed") {
		t.Fatalf("code %d %q", code, out)
	}
}

// ladder-3m discount-rules: LFM asked for lines 8-20 of a 15-line file three times and was refused each time. A range
// that starts inside the file and runs past its end is cut to the last line, and the reply says so.
func TestReplacePastTheEndIsCutToTheLastLine(t *testing.T) {
	root := setup(t, map[string]string{"p.py": "a = 1\nb = 2\nc = 3\n"})
	out, code := run(t, root, "b = 20\n", "replace", "p.py", "2", "9")
	got, _ := os.ReadFile(filepath.Join(root, "p.py"))
	if code != 0 || string(got) != "a = 1\nb = 20\n" || !strings.Contains(out, "(p.py has 3 lines: replaced lines 2-3)") {
		t.Fatalf("code %d %q file %q", code, out, got)
	}
	// a start past the end is still an error
	if _, code := run(t, root, "x\n", "replace", "p.py", "5", "9"); code == 0 {
		t.Fatal("start past the end accepted")
	}
}
