package main

import (
	"os"
	"regexp"
	"testing"
)

// TestVersionMatchesChangelog keeps VERSION and the first CHANGELOG.md heading
// in step, so CI never tags a release without notes.
func TestVersionMatchesChangelog(t *testing.T) {
	if !regexp.MustCompile(`^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`).MatchString(addonVersion) {
		t.Fatalf("apps/backend/VERSION %q must be in X.Y.Z format", addonVersion)
	}
	changelog, err := os.ReadFile("../../CHANGELOG.md")
	if err != nil {
		t.Fatal(err)
	}
	heading := regexp.MustCompile(`(?m)^## ([^\r\n]+)\r?$`).FindSubmatch(changelog)
	if heading == nil || string(heading[1]) != addonVersion {
		t.Errorf("the first release heading in CHANGELOG.md must be %q", "## "+addonVersion)
	}
}
