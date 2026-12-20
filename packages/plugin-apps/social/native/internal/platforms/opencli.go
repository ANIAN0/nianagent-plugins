package platforms

import (
	"os"
	"os/exec"
	"path/filepath"
)

// Use the installed package's public self-reference, without depending on
// Moon's plugin runtime or a specific dist/ layout.
func OpenCLIDirectory() string {
	var roots []string
	if bin, err := exec.LookPath("opencli"); err == nil {
		dir := filepath.Dir(bin)
		roots = append(roots, dir, filepath.Join(dir, "..", "lib"))
	}
	if home, err := os.UserHomeDir(); err == nil {
		roots = append(roots, filepath.Join(home, ".opencli"))
	}
	for _, root := range roots {
		dir := filepath.Join(root, "node_modules", "@jackwener", "opencli")
		if _, err := os.Stat(filepath.Join(dir, "package.json")); err == nil {
			return dir
		}
	}
	return ""
}
