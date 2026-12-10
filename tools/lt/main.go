// lt: file tools for small models. Edits go by line number (from `lt view`), so the model never has to quote the old
// text exactly: in agentbench #95-#96, 231 of LFM2.5's 288 calls to pi's edit tool failed (100 wrong argument shape,
// 81 old text not found). Every path must be inside the root (the task folder); absolute paths inside it are fine.
//
//	lt view PATH [START [END]]      numbered lines (at most 400 at a time)
//	lt replace PATH START END       replace lines START..END with stdin (empty stdin deletes them)
//	lt insert PATH AFTER            insert stdin after line AFTER (0 = at the top)
//	lt create PATH                  write stdin to PATH (makes folders, overwrites)
//	lt find TEXT [PATH]             file:line: text for every line containing TEXT
//	lt test                         run the project's Python tests, last lines of the output
package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const viewMax = 400

type failure string

func fail(format string, a ...any) { panic(failure(fmt.Sprintf(format, a...))) }

// Run executes one command. Output (results and errors) goes to out; the return value is the exit code.
func Run(root string, args []string, stdin io.Reader, out io.Writer) (code int) {
	defer func() {
		if r := recover(); r != nil {
			msg, ok := r.(failure)
			if !ok {
				panic(r)
			}
			fmt.Fprintln(out, "error:", string(msg))
			code = 1
		}
	}()
	if len(args) == 0 {
		fail("usage: lt view|replace|insert|create|find|test ...")
	}
	root, _ = filepath.Abs(root)
	if r, err := filepath.EvalSymlinks(root); err == nil {
		root = r
	}
	cmd, rest := args[0], args[1:]
	need := func(n int, usage string) {
		if len(rest) < n {
			fail("usage: lt %s %s", cmd, usage)
		}
	}
	switch cmd {
	case "view":
		need(1, "PATH [START [END]]")
		p := inside(root, rest[0], out, false)
		if st, err := os.Stat(p); err == nil && st.IsDir() {
			listFiles(root, p, out)
			return 0
		}
		lines := readLines(root, p)
		start, end := 1, len(lines)
		if len(rest) > 1 {
			start = num(rest[1], "START")
		}
		if len(rest) > 2 {
			end = num(rest[2], "END")
		}
		if start < 1 {
			start = 1
		}
		if end > len(lines) {
			end = len(lines)
		}
		more := ""
		if end-start+1 > viewMax {
			end = start + viewMax - 1
			more = fmt.Sprintf("(showing %d-%d; ask for the rest with start=%d)\n", start, end, end+1)
		}
		fmt.Fprintf(out, "%s: %d lines\n", rel(root, p), len(lines))
		printLines(out, lines, start, end)
		fmt.Fprint(out, more)
	case "replace":
		need(3, "PATH START END  (new lines on stdin)")
		p := inside(root, rest[0], out, false)
		lines := readLines(root, p)
		start, end := num(rest[1], "START"), num(rest[2], "END")
		if start >= 1 && start <= len(lines) && end > len(lines) {
			// ladder-3m: "lines 8-20" of a 15-line file meant "to the end"
			fmt.Fprintf(out, "(%s has %d lines: replaced lines %d-%d)\n", rel(root, p), len(lines), start, len(lines))
			end = len(lines)
		}
		if start < 1 || end < start || end > len(lines) {
			fail("lines %d-%d do not exist: %s has %d lines (use start <= end, both between 1 and %d)", start, end, rel(root, p), len(lines), len(lines))
		}
		repl := stdinLines(stdin)
		if strings.Join(repl, "\n") == strings.Join(lines[start-1:end], "\n") {
			fail("nothing changed: the new text is the same as lines %d-%d of %s. Write the corrected lines", start, end, rel(root, p))
		}
		lines = append(append(append([]string{}, lines[:start-1]...), repl...), lines[end:]...)
		writeLines(p, lines)
		fmt.Fprintf(out, "replaced lines %d-%d of %s with %d lines. Now:\n", start, end, rel(root, p), len(repl))
		printEdited(out, lines, start-3, start+len(repl)+2)
		check(out, p)
	case "insert":
		need(2, "PATH AFTER  (new lines on stdin)")
		p := inside(root, rest[0], out, false)
		lines := readLines(root, p)
		after := num(rest[1], "AFTER")
		if after < 0 || after > len(lines) {
			fail("cannot insert after line %d: %s has %d lines (0 = at the top)", after, rel(root, p), len(lines))
		}
		add := stdinLines(stdin)
		lines = append(append(append([]string{}, lines[:after]...), add...), lines[after:]...)
		writeLines(p, lines)
		fmt.Fprintf(out, "inserted %d lines after line %d of %s. Now:\n", len(add), after, rel(root, p))
		printEdited(out, lines, after-2, after+len(add)+2)
		check(out, p)
	case "create":
		need(1, "PATH  (content on stdin)")
		p := inside(root, rest[0], out, true)
		os.MkdirAll(filepath.Dir(p), 0o755)
		body, _ := io.ReadAll(stdin)
		if err := os.WriteFile(p, body, 0o644); err != nil {
			fail("%v", err)
		}
		fmt.Fprintf(out, "wrote %s (%d lines)\n", rel(root, p), len(splitLines(string(body))))
		check(out, p)
	case "find":
		need(1, "TEXT [PATH]")
		base := root
		if len(rest) > 1 {
			base = inside(root, rest[1], out, false)
		}
		n := 0
		filepath.WalkDir(base, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				if p != base && skipDir(d.Name()) {
					return filepath.SkipDir
				}
				return nil
			}
			f, err := os.Open(p)
			if err != nil {
				return nil
			}
			defer f.Close()
			s := bufio.NewScanner(f)
			s.Buffer(make([]byte, 1<<20), 1<<20)
			for i := 1; s.Scan(); i++ {
				if strings.Contains(s.Text(), rest[0]) && n < 200 {
					fmt.Fprintf(out, "%s:%d: %s\n", rel(root, p), i, strings.TrimRight(s.Text(), " \t"))
					n++
				}
			}
			return nil
		})
		if n == 0 {
			fmt.Fprintf(out, "no line contains %q\n", rest[0])
		}
	case "test":
		// a time limit like bash's (#102: a deadlocked test held run_tests for 601 s)
		limit := 120
		if n, err := strconv.Atoi(os.Getenv("LT_TEST_SECONDS")); err == nil && n > 0 {
			limit = n
		}
		c := exec.Command("python3", "-m", "unittest", "discover", "-v")
		c.Dir = root
		c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		var buf bytes.Buffer
		c.Stdout, c.Stderr = &buf, &buf
		err := c.Start()
		timedOut := false
		if err == nil {
			done := make(chan error, 1)
			go func() { done <- c.Wait() }()
			select {
			case err = <-done:
			case <-time.After(time.Duration(limit) * time.Second):
				timedOut = true
				syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
				err = <-done
			}
		}
		b := buf.Bytes()
		if timedOut {
			b = append(b, []byte(fmt.Sprintf("\nThe tests did not finish in %d s and were stopped: a test hangs (a deadlock, an endless loop, input it waits for) or is far too slow. The last test named above is the one that was running.\n", limit))...)
		}
		ls := splitLines(string(b))
		if len(ls) > 80 {
			ls = append([]string{fmt.Sprintf("(last 80 of %d lines)", len(ls))}, ls[len(ls)-80:]...)
		}
		fmt.Fprintln(out, strings.Join(ls, "\n"))
		if err != nil {
			return 1
		}
	default:
		fail("unknown command %q: use view, replace, insert, create, find or test", cmd)
	}
	return 0
}

// inside resolves path against root and refuses anything outside it.
func inside(root, path string, out io.Writer, create bool) string {
	p := resolve(root, path)
	in := p == root || strings.HasPrefix(p, root+string(os.PathSeparator))
	if _, err := os.Stat(p); err != nil && (!in || !create) {
		if q := byEnd(root, path, create); q != "" {
			fmt.Fprintf(out, "(read %s as %s)\n", path, rel(root, q))
			return q
		}
	}
	if !in && !create && strings.HasPrefix(root, p+string(os.PathSeparator)) {
		fmt.Fprintf(out, "(read %s as the task folder %s)\n", path, root)
		return root
	}
	if !in {
		fail("%s is outside the task folder %s: use a path relative to it", path, root)
	}
	return p
}

// byEnd finds the file a near-miss path means: the longest end of it (its last parts) that names a file in the task
// folder (for create: whose folder exists there). "" if none.
func byEnd(root, path string, create bool) string {
	var parts []string
	for _, s := range strings.Split(filepath.ToSlash(path), "/") {
		if s != "" && s != "." && s != ".." {
			parts = append(parts, s)
		}
	}
	for i := range parts {
		q := resolve(root, filepath.Join(append([]string{root}, parts[i:]...)...))
		if q == root || !strings.HasPrefix(q, root+string(os.PathSeparator)) {
			continue
		}
		if create {
			if st, err := os.Stat(filepath.Dir(q)); err == nil && st.IsDir() {
				return q
			}
		} else if _, err := os.Stat(q); err == nil {
			return q
		}
	}
	return ""
}

// resolve makes path absolute (relative to root) and resolves symlinks on the part that exists.
func resolve(root, path string) string {
	p := path
	if !filepath.IsAbs(p) {
		p = filepath.Join(root, p)
	}
	p = filepath.Clean(p)
	// resolve symlinks on the part that exists (/tmp -> /private/tmp)
	head, tail := p, ""
	for {
		if r, err := filepath.EvalSymlinks(head); err == nil {
			p = filepath.Join(r, tail)
			break
		}
		parent := filepath.Dir(head)
		if parent == head {
			break
		}
		tail = filepath.Join(filepath.Base(head), tail)
		head = parent
	}
	return p
}

func rel(root, p string) string {
	if r, err := filepath.Rel(root, p); err == nil {
		return r
	}
	return p
}

func readLines(root, p string) []string {
	b, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			msg := fmt.Sprintf("%s does not exist", rel(root, p))
			if m := similar(root, filepath.Base(p)); len(m) > 0 {
				msg += ". Files with that name: " + strings.Join(m, ", ")
			}
			fail("%s", msg)
		}
		fail("%v", err)
	}
	return splitLines(string(b))
}

// listFiles prints the files under dir (what view on a folder shows), skipping the folders find skips.
func listFiles(root, dir string, out io.Writer) {
	fmt.Fprintf(out, "%s is a folder. Files in it:\n", rel(root, dir))
	n := 0
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != dir && skipDir(d.Name()) {
				return filepath.SkipDir
			}
			return nil
		}
		if n++; n <= 200 {
			fmt.Fprintln(out, rel(root, p))
		}
		return nil
	})
	if n > 200 {
		fmt.Fprintf(out, "... %d files in all\n", n)
	}
}

func similar(root, name string) []string {
	var m []string
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && d.Name() == name && len(m) < 5 {
			m = append(m, rel(root, p))
		}
		return nil
	})
	sort.Strings(m)
	return m
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(s, "\n"), "\n")
}

func stdinLines(r io.Reader) []string {
	b, _ := io.ReadAll(r)
	return splitLines(string(b))
}

func writeLines(p string, lines []string) {
	body := strings.Join(lines, "\n")
	if len(lines) > 0 {
		body += "\n"
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		fail("%v", err)
	}
}

// printEdited shows the file after an edit: whole when it is short (ladder-2m: LFM missed old lines left below its new
// ones), else the changed region with a little context.
func printEdited(out io.Writer, lines []string, start, end int) {
	if len(lines) <= wholeMax {
		start, end = 1, len(lines)
	}
	printLines(out, lines, start, end)
}

const wholeMax = 80

func printLines(out io.Writer, lines []string, start, end int) {
	if start < 1 {
		start = 1
	}
	if end > len(lines) {
		end = len(lines)
	}
	w := len(strconv.Itoa(end))
	for i := start; i <= end; i++ {
		fmt.Fprintf(out, "%*d| %s\n", w, i, lines[i-1])
	}
}

func num(s, what string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		fail("%s must be a line number, got %q", what, s)
	}
	return n
}

// check reports a Python syntax error right after a change, with its line, so the next step can fix it.
func check(out io.Writer, p string) {
	if !strings.HasSuffix(p, ".py") {
		return
	}
	c := exec.Command("python3", "-c", "import sys\ntry: compile(open(sys.argv[1]).read(), sys.argv[1], 'exec', dont_inherit=True)\nexcept SyntaxError as e: print(f'line {e.lineno}: {e.msg}'); sys.exit(1)", p)
	if b, err := c.Output(); err != nil {
		fmt.Fprintf(out, "syntax error now in this file, %s", b)
	}
}

func main() {
	root := os.Getenv("LT_ROOT")
	args := os.Args[1:]
	if len(args) > 1 && args[0] == "--root" {
		root, args = args[1], args[2:]
	}
	if root == "" {
		root, _ = os.Getwd()
	}
	os.Exit(Run(root, args, os.Stdin, os.Stdout))
}

func skipDir(name string) bool {
	return strings.HasPrefix(name, ".") || name == "__pycache__" || name == "node_modules"
}
