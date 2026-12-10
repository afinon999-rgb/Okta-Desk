// Test-only native executable. Preserve the Java-to-Windows argv boundary,
// then pass the same jq argument to the installed GitHub CLI on a loopback API.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

func main() {
	args := os.Args[1:]
	local := os.Getenv("DESK_FIXTURE_URL")
	if len(args) < 2 || args[0] != "api" || !strings.HasPrefix(local, "http://127.0.0.1:") || os.Getenv("GH_TOKEN") != "" || os.Getenv("GITHUB_TOKEN") != "" {
		fmt.Fprintln(os.Stderr, "expected an isolated GitHub metadata request")
		os.Exit(2)
	}
	found := false
	for i, value := range args {
		if value == "user" || strings.HasPrefix(value, "user/") || strings.HasPrefix(value, "repos/") {
			args[i] = local + "/" + value
			found = true
			break
		}
	}
	if !found {
		fmt.Fprintln(os.Stderr, "missing fixture endpoint")
		os.Exit(2)
	}
	child := exec.Command(os.Getenv("DESK_FIXTURE_REAL_GH"), args...)
	child.Env = append(os.Environ(), "GH_TOKEN=offline-placeholder")
	child.Stdin, child.Stdout, child.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := child.Run(); err != nil {
		if failure, ok := err.(*exec.ExitError); ok {
			os.Exit(failure.ExitCode())
		}
		fmt.Fprintln(os.Stderr, "could not start the installed gh executable")
		os.Exit(2)
	}
}
