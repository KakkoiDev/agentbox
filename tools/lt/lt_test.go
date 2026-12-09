package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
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
