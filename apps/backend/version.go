package main

import (
	_ "embed"
	"strings"
)

// versionFile is the released version of Stream Mate. CI reads the same file
// to tag releases. Bump it with a new CHANGELOG.md section for every change
// users can notice. See RELEASING.md.
//
//go:embed VERSION
var versionFile string

var addonVersion = strings.TrimSpace(versionFile)
